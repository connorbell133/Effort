//! Paint the recorded PatchDiff rows without changing their source text or line identity.
//! Syntax uses the existing settled-source highlighter on each known contiguous hunk side;
//! word differences compare paired deletion/addition lines with source byte ranges.

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::ops::Range;
use std::rc::Rc;
use std::sync::atomic::{AtomicU64, Ordering};

use rune::ColorSpan;

use super::view::CODE;
use super::{File, Hunk, Kind, Line, hunks, split_rows};
use crate::Shell;

// Match the existing native highlighter's per-source bound; never join unknown gaps
// or read checkout content to supply context. Both budgets affect only paint.
const SYNTAX_BYTES_PER_SIDE: usize = 128 * 1024;
const WORD_CELLS_PER_FILE: usize = 128 * 1024;
const WORD_CELLS_PER_PAIR: usize = 16 * 1024;
const MAX_WORD_LINE: usize = 1000; // Pierre's maxLineDiffLength (UTF-16 units).
// Every open file is painted on every render, so the memo must hold all of them: bound it by
// recorded patch bytes, not by a file count that Expand all would cycle through.
const MAX_CACHE_PATCHES: usize = 4 * 1024 * 1024;

#[derive(Default)]
pub(super) struct Cache(RefCell<VecDeque<Cached>>);

struct Cached {
    path: String,
    old_path: Option<String>,
    patch: String,
    dark: bool,
    painted: Rc<Patch>,
}

/// One file's patch, read and painted once, and each column's rows by position.
pub(super) struct Patch {
    /// New for each patch read, so a list knows when its rows are others.
    pub(super) id: u64,
    pub(super) hunks: Vec<Hunk>,
    pub(super) ink: Vec<HunkInk>,
    /// By [`Side`].
    pub(super) rows: [Vec<Row>; 3],
    /// The code width of each column's widest line, by [`Side`].
    pub(super) widths: [f32; 3],
}

#[derive(Clone, Copy)]
pub(super) enum Side {
    All,
    Old,
    New,
}

impl Side {
    pub(super) fn id(self) -> &'static str {
        match self {
            Side::All => "all",
            Side::Old => "old",
            Side::New => "new",
        }
    }
}

pub(super) struct Row {
    pub(super) hunk: usize,
    /// Its place among the hunk's rows in this column.
    pub(super) n: usize,
    pub(super) what: What,
}

#[derive(Clone, Copy)]
pub(super) enum What {
    /// The unchanged lines left out above the hunk.
    Skipped,
    /// A line of the hunk, by index.
    Line(usize),
    /// Nothing on this side beside the other side's line.
    Blank,
}

impl Patch {
    fn new(hunks: Vec<Hunk>, ink: Vec<HunkInk>) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let mut rows: [Vec<Row>; 3] = Default::default();
        for (at, hunk) in hunks.iter().enumerate() {
            let mut push = |side: Side, n, what| {
                rows[side as usize].push(Row { hunk: at, n, what });
            };
            if hunk.skipped > 0 {
                for side in [Side::All, Side::Old, Side::New] {
                    push(side, 0, What::Skipped);
                }
            }
            for n in 0..hunk.lines.len() {
                push(Side::All, n, What::Line(n));
            }
            for (n, (old, new)) in split_rows(&hunk.lines).into_iter().enumerate() {
                for (side, line) in [(Side::Old, old), (Side::New, new)] {
                    let index = line.and_then(|line| hunk.lines.element_offset(line));
                    push(side, n, index.map_or(What::Blank, What::Line));
                }
            }
        }
        // Only the line that looks longest is shaped; a row that proves wider widens its column.
        let columns = |line: &Line| -> usize {
            let cells = |c: char| if c.is_ascii() { 1 } else { 2 };
            line.text.chars().map(cells).sum()
        };
        let widths = rows.each_ref().map(|rows| {
            rows.iter()
                .filter_map(|row| match row.what {
                    What::Line(n) => Some(&hunks[row.hunk].lines[n]),
                    _ => None,
                })
                .max_by_key(|line| columns(line))
                .map_or(0.0, |line| {
                    rune::text::measure(&line.text, &[], CODE, None).0.ceil()
                })
        });
        Self {
            id: NEXT.fetch_add(1, Ordering::Relaxed),
            hunks,
            ink,
            rows,
            widths,
        }
    }
}

impl Cache {
    pub(super) fn paint(&self, s: &Shell, file: &File, dark: bool) -> Rc<Patch> {
        let mut recent = self.0.borrow_mut();
        if let Some(index) = recent.iter().position(|cached| {
            cached.path == file.path
                && cached.old_path == file.old_path
                && cached.patch == file.patch
                && cached.dark == dark
        }) {
            let cached = recent.remove(index).expect("matching patch cache entry");
            let painted = Rc::clone(&cached.painted);
            recent.push_back(cached);
            return painted;
        }
        let hunks = hunks(&file.patch);
        let mut old_budget = SYNTAX_BYTES_PER_SIDE;
        let mut new_budget = SYNTAX_BYTES_PER_SIDE;
        let mut word_budget = WORD_CELLS_PER_FILE;
        let old_path = file.old_path.as_deref().unwrap_or(&file.path);
        let ink = hunks
            .iter()
            .map(|hunk| {
                let mut old = syntax(s, &hunk.lines, old_path, true, dark, &mut old_budget);
                let mut new = syntax(s, &hunk.lines, &file.path, false, dark, &mut new_budget);
                for (deleted, added) in split_rows(&hunk.lines) {
                    let (Some(deleted), Some(added)) = (deleted, added) else {
                        continue;
                    };
                    if deleted.kind != Kind::Deletion || added.kind != Kind::Addition {
                        continue;
                    }
                    let (deletion, addition) =
                        word_ranges(&deleted.text, &added.text, &mut word_budget);
                    if let Some(number) = deleted.old
                        && !deletion.is_empty()
                    {
                        old.entry(number).or_default().words = deletion;
                    }
                    if let Some(number) = added.new
                        && !addition.is_empty()
                    {
                        new.entry(number).or_default().words = addition;
                    }
                }
                HunkInk { old, new }
            })
            .collect();
        let painted = Rc::new(Patch::new(hunks, ink));
        // A changed patch replaces its own entry.
        recent.retain(|cached| cached.path != file.path || cached.dark != dark);
        if file.patch.len() <= MAX_CACHE_PATCHES {
            let mut held: usize = recent.iter().map(|cached| cached.patch.len()).sum();
            while held + file.patch.len() > MAX_CACHE_PATCHES {
                held -= recent.pop_front().expect("held patch").patch.len();
            }
            recent.push_back(Cached {
                path: file.path.clone(),
                old_path: file.old_path.clone(),
                patch: file.patch.clone(),
                dark,
                painted: Rc::clone(&painted),
            });
        }
        painted
    }
}

#[derive(Default)]
pub(super) struct LineInk {
    pub(super) syntax: Rc<[ColorSpan]>,
    pub(super) words: Vec<Range<usize>>,
}

pub(super) struct HunkInk {
    old: HashMap<u64, LineInk>,
    new: HashMap<u64, LineInk>,
}

impl HunkInk {
    pub(super) fn line(&self, line: &Line, old: bool) -> Option<&LineInk> {
        if old {
            self.old.get(&line.old?)
        } else {
            self.new.get(&line.new?)
        }
    }
}

fn language(path: &str) -> Option<&str> {
    let name = path.rsplit('/').next()?;
    if name.eq_ignore_ascii_case("Dockerfile") || name.eq_ignore_ascii_case("CMakeLists.txt") {
        return Some(if name.eq_ignore_ascii_case("Dockerfile") {
            "dockerfile"
        } else {
            "cmake"
        });
    }
    name.rsplit_once('.')
        .map(|(_, extension)| extension)
        .filter(|extension| !extension.is_empty())
}

fn syntax(
    s: &Shell,
    lines: &[Line],
    path: &str,
    old: bool,
    dark: bool,
    budget: &mut usize,
) -> HashMap<u64, LineInk> {
    let mut output = HashMap::new();
    let Some(tag) = language(path) else {
        return output;
    };
    // A hunk is the only contiguous source available. Preserve its authored tabs, bytes and
    // language extension; project token intervals back to the exact line text, excluding LF.
    let mut source = String::new();
    let mut ranges = Vec::new();
    for line in lines {
        let Some(number) = (if old { line.old } else { line.new }) else {
            continue;
        };
        if line.text.len() >= budget.saturating_sub(source.len()) {
            break;
        }
        let start = source.len();
        source.push_str(&line.text);
        ranges.push((number, start..source.len()));
        source.push('\n');
    }
    *budget = budget.saturating_sub(source.len());
    if source.is_empty() {
        return output;
    }
    let spans = s.code.source_spans(tag, &source, dark);
    let mut cursor = 0;
    for (number, range) in ranges {
        while spans
            .get(cursor)
            .is_some_and(|span| span.end as usize <= range.start)
        {
            cursor += 1;
        }
        let mut local = Vec::new();
        for span in spans[cursor..]
            .iter()
            .take_while(|span| (span.start as usize) < range.end)
        {
            let start = (span.start as usize).max(range.start);
            let end = (span.end as usize).min(range.end);
            if start < end {
                local.push(ColorSpan::new(
                    (start - range.start) as u32,
                    (end - range.start) as u32,
                    span.color,
                ));
            }
        }
        if !local.is_empty() {
            output.insert(
                number,
                LineInk {
                    syntax: local.into(),
                    words: Vec::new(),
                },
            );
        }
    }
    output
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum TokenClass {
    Word,
    Space,
    Punctuation,
}

/// As in a word-with-space comparison, keep whitespace, words and punctuation in
/// their original byte ranges. Punctuation (including an emoji) is its own token.
fn tokens(text: &str) -> Vec<Range<usize>> {
    let mut tokens: Vec<Range<usize>> = Vec::new();
    let mut previous = None;
    for (start, character) in text.char_indices() {
        // Pierre 1.7.3's jsdiff `diffWordsWithSpace` uses these Latin word ranges.
        // Other characters, including CJK, are individually comparable tokens.
        let word = character.is_ascii_alphanumeric()
            || matches!(character,
            '_' | '\u{00ad}' | '\u{00c0}'..='\u{00d6}' | '\u{00d8}'..='\u{00f6}'
                | '\u{00f8}'..='\u{02c6}' | '\u{02c8}'..='\u{02d7}'
                | '\u{02de}'..='\u{02ff}' | '\u{1e00}'..='\u{1eff}');
        let class = if word {
            TokenClass::Word
        } else if character.is_whitespace() {
            TokenClass::Space
        } else {
            TokenClass::Punctuation
        };
        let end = start + character.len_utf8();
        if previous == Some(class) && class != TokenClass::Punctuation {
            tokens.last_mut().expect("previous token").end = end;
        } else {
            tokens.push(start..end);
        }
        previous = Some(class);
    }
    tokens
}

#[derive(Clone, Copy)]
struct WordPath {
    old: usize,
    new: usize,
    tail: Option<usize>,
}

impl WordPath {
    fn common(&mut self, old: &[&str], new: &[&str], work: &mut usize) -> Option<usize> {
        let start = self.old;
        while self.old < old.len() && self.new < new.len() {
            *work = work.checked_sub(1)?;
            if old[self.old] != new[self.new] {
                break;
            }
            self.old += 1;
            self.new += 1;
        }
        Some(self.old - start)
    }
}

#[derive(Clone, Copy)]
struct WordEdit {
    removed: bool,
    common: usize,
}

/// Follow the same shortest-edit frontier as Pierre's jsdiff 9 word diff.
/// Search increasing diagonals (old position minus new position), preferring
/// deletion on equal predecessor positions, then extend each common run greedily.
/// Prune diagonals at the graph edges, as jsdiff does. Local LCS ties can choose
/// different repeated tokens even when the edit count is identical.
fn word_alignment(old: &[&str], new: &[&str], mut work: usize) -> Option<(usize, Vec<WordEdit>)> {
    let max_edits = (old.len() + new.len()) as isize;
    let offset = max_edits + 1;
    let mut frontier = vec![None; (2 * max_edits + 3) as usize];
    let slot = |diagonal: isize| (diagonal + offset) as usize;
    let mut trace: Vec<(Option<usize>, WordEdit)> = Vec::new();
    let mut initial = WordPath {
        old: 0,
        new: 0,
        tail: None,
    };
    let prefix = initial.common(old, new, &mut work)?;
    if initial.old == old.len() && initial.new == new.len() {
        return Some((prefix, Vec::new()));
    }
    frontier[slot(0)] = Some(initial);
    let (mut min_diagonal, mut max_diagonal) = (-max_edits, max_edits);
    for distance in 1..=max_edits {
        let mut next = min_diagonal.max(-distance);
        while next <= max_diagonal.min(distance) {
            work = work.checked_sub(1)?;
            let diagonal = next;
            next += 2;
            let remove = frontier[slot(diagonal - 1)]
                .take()
                .filter(|path| path.old < old.len());
            let add = frontier[slot(diagonal + 1)].filter(|path| path.new < new.len());
            let (mut path, removed) = match (remove, add) {
                (Some(remove), Some(add)) if remove.old < add.old => (add, false),
                (Some(remove), _) => (remove, true),
                (None, Some(add)) => (add, false),
                (None, None) => {
                    frontier[slot(diagonal)] = None;
                    continue;
                }
            };
            if removed {
                path.old += 1;
            } else {
                path.new += 1;
            }
            let common = path.common(old, new, &mut work)?;
            trace.push((path.tail, WordEdit { removed, common }));
            path.tail = Some(trace.len() - 1);
            if path.old == old.len() && path.new == new.len() {
                let mut edits = Vec::new();
                let mut tail = path.tail;
                while let Some(index) = tail {
                    let (parent, edit) = trace[index];
                    edits.push(edit);
                    tail = parent;
                }
                edits.reverse();
                return Some((prefix, edits));
            }
            frontier[slot(diagonal)] = Some(path);
            if path.old == old.len() {
                max_diagonal = max_diagonal.min(diagonal - 1);
            }
            if path.new == new.len() {
                min_diagonal = min_diagonal.max(diagonal + 1);
            }
        }
    }
    None
}

/// Mark the reference edit runs in the authored byte ranges. Large or overly
/// complex pairs retain the ordinary line background. The existing token-cell
/// budget also bounds the frontier steps and equality probes, including its trace.
fn word_ranges(old: &str, new: &str, budget: &mut usize) -> (Vec<Range<usize>>, Vec<Range<usize>>) {
    if old == new
        || old.encode_utf16().count() > MAX_WORD_LINE
        || new.encode_utf16().count() > MAX_WORD_LINE
    {
        return (Vec::new(), Vec::new());
    }
    let a = tokens(old);
    let b = tokens(new);
    let cells = (a.len() + 1) * (b.len() + 1);
    if cells > WORD_CELLS_PER_PAIR || cells > *budget {
        return (Vec::new(), Vec::new());
    }
    *budget -= cells;
    let old_tokens: Vec<&str> = a.iter().map(|range| &old[range.clone()]).collect();
    let new_tokens: Vec<&str> = b.iter().map(|range| &new[range.clone()]).collect();
    let Some((prefix, edits)) = word_alignment(&old_tokens, &new_tokens, 2 * cells) else {
        return (Vec::new(), Vec::new());
    };
    let (mut i, mut j) = (prefix, prefix);
    let (mut deletion, mut addition): (Vec<Range<usize>>, Vec<Range<usize>>) =
        (Vec::new(), Vec::new());
    let mut last_removed = None;
    for edit in edits {
        let (tokens, cursor, ranges) = if edit.removed {
            (&a, &mut i, &mut deletion)
        } else {
            (&b, &mut j, &mut addition)
        };
        let range = tokens[*cursor].clone();
        if last_removed == Some(edit.removed) {
            ranges.last_mut().expect("previous edit range").end = range.end;
        } else {
            ranges.push(range);
        }
        *cursor += 1;
        i += edit.common;
        j += edit.common;
        last_removed = (edit.common == 0).then_some(edit.removed);
    }
    (deletion, addition)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn word_marks_preserve_exact_source_bytes_and_match_pierre_fixture_pairs() {
        for (old, new, deleted, added) in [
            (
                "\tlet count = 42; // blue",
                "\tlet count = 43; // green",
                vec!["42", "blue"],
                vec!["43", "green"],
            ),
            (
                "let café = \"🌙\";",
                "let café = \"⭐\";",
                vec!["🌙"],
                vec!["⭐"],
            ),
            ("a b c", "a x c", vec!["b"], vec!["x"]),
        ] {
            let mut budget = WORD_CELLS_PER_FILE;
            let (old_marks, new_marks) = word_ranges(old, new, &mut budget);
            assert_eq!(
                old_marks
                    .iter()
                    .map(|range| &old[range.clone()])
                    .collect::<Vec<_>>(),
                deleted
            );
            assert_eq!(
                new_marks
                    .iter()
                    .map(|range| &new[range.clone()])
                    .collect::<Vec<_>>(),
                added
            );
        }
    }

    #[test]
    fn every_open_file_keeps_its_paint_between_renders_within_the_byte_bound() {
        let shell = Shell::from_fixture();
        let cache = Cache::default();
        let file = |path: String, patch: String| File {
            path,
            old_path: None,
            status: crate::changes::Status::Modified,
            additions: 1,
            deletions: 1,
            binary: false,
            truncated: false,
            patch,
        };
        let paint = |file: &File| cache.paint(&shell, file, true);
        let files: Vec<_> = (0..40)
            .map(|n| {
                file(
                    format!("src/file{n}.rs"),
                    format!("@@ -1 +1 @@\n-let a = {n};\n+let b = {n};\n"),
                )
            })
            .collect();
        let first: Vec<_> = files.iter().map(paint).collect();
        for (file, first) in files.iter().zip(&first) {
            assert!(
                Rc::ptr_eq(&paint(file), first),
                "{} was painted again",
                file.path
            );
        }

        let mut changed = files[0].clone();
        changed.patch = "@@ -1 +1 @@\n-old\n+new\n".into();
        assert!(!Rc::ptr_eq(&paint(&changed), &first[0]));
        assert_eq!(
            cache.0.borrow().len(),
            files.len(),
            "a changed patch replaces its entry"
        );

        for n in 0..3 {
            let line = format!("+{}\n", "x".repeat(MAX_CACHE_PATCHES / 2));
            paint(&file(format!("large{n}"), format!("@@ -0,0 +1 @@\n{line}")));
        }
        let held: usize = cache.0.borrow().iter().map(|c| c.patch.len()).sum();
        assert!(held <= MAX_CACHE_PATCHES);
    }

    #[test]
    fn oversized_word_comparison_does_not_modify_or_emphasize_source() {
        let mut budget = WORD_CELLS_PER_FILE;
        assert_eq!(
            word_ranges("same", "same", &mut budget),
            (Vec::new(), Vec::new())
        );
        assert_eq!(
            word_ranges(&"x".repeat(1001), "y", &mut budget),
            (Vec::new(), Vec::new())
        );
        let mut exhausted = 1;
        assert_eq!(
            word_ranges("a b", "a c", &mut exhausted),
            (Vec::new(), Vec::new())
        );
        assert_eq!(exhausted, 1);

        let mut budget = WORD_CELLS_PER_FILE;
        assert_eq!(
            word_ranges(&"🌙".repeat(501), "x", &mut budget),
            (Vec::new(), Vec::new())
        );
        assert_eq!(
            word_ranges(&"!".repeat(128), &"?".repeat(128), &mut budget),
            (Vec::new(), Vec::new())
        );
        assert_eq!(budget, WORD_CELLS_PER_FILE);

        // The largest square within the existing token-cell budget still paints.
        assert_eq!(
            word_ranges(&"!".repeat(127), &"?".repeat(127), &mut budget),
            (
                vec![Range { start: 0, end: 127 }],
                vec![Range { start: 0, end: 127 }]
            )
        );
        assert_eq!(budget, WORD_CELLS_PER_FILE - WORD_CELLS_PER_PAIR);
        let mut budget = 16;
        assert_eq!(
            word_ranges("a b", "a c", &mut budget),
            (
                vec![Range { start: 2, end: 3 }],
                vec![Range { start: 2, end: 3 }]
            )
        );
        assert_eq!(budget, 0);
        assert_eq!(
            word_ranges("a b", "a c", &mut budget),
            (Vec::new(), Vec::new())
        );
    }
}

#[cfg(test)]
mod pierre_comparison {
    use super::*;
    use crate::{
        changes::{Status, hunks},
        theme::Palette,
    };
    use serde_json::{Value, json};

    const PIERRE: &str = include_str!("../../../tests/fixtures/rune/changes-patch-ink-pierre.json");

    fn ranges(value: &Value) -> Vec<Range<usize>> {
        value
            .as_array()
            .unwrap()
            .iter()
            .map(|pair| pair[0].as_u64().unwrap() as usize..pair[1].as_u64().unwrap() as usize)
            .collect()
    }

    #[test]
    fn pierre_word_matrix_records_exact_matches_and_differences() {
        let fixture: Value = serde_json::from_str(PIERRE).unwrap();
        let mut matches = 0;
        let mut differences = 0;
        for case in fixture["words"].as_array().unwrap() {
            let old = case["old"].as_str().unwrap();
            let new = case["next"].as_str().unwrap();
            let reference = (ranges(&case["deletion"]), ranges(&case["addition"]));
            let mut budget = WORD_CELLS_PER_FILE;
            let actual = word_ranges(old, new, &mut budget);
            for (source, side) in [(old, &actual.0), (new, &actual.1)] {
                assert!(side.windows(2).all(|pair| pair[0].end <= pair[1].start));
                assert!(side.iter().all(|range| !range.is_empty()
                    && range.end <= source.len()
                    && source.is_char_boundary(range.start)
                    && source.is_char_boundary(range.end)));
            }
            let matched = actual == reference;
            if matched {
                matches += 1;
            } else {
                differences += 1;
            }
            println!(
                "PIERRE_WORD {}",
                json!({"id":case["id"],"equal":matched,
                "reference":{"old":reference.0.iter().map(|r| [r.start,r.end]).collect::<Vec<_>>(),"new":reference.1.iter().map(|r| [r.start,r.end]).collect::<Vec<_>>()},
                "native":{"old":actual.0.iter().map(|r| [r.start,r.end]).collect::<Vec<_>>(),"new":actual.1.iter().map(|r| [r.start,r.end]).collect::<Vec<_>>()}})
            );
            if case["mustMatch"] == true {
                assert_eq!(actual, reference, "{}", case["id"]);
            }
        }
        println!(
            "PIERRE_WORD_SUMMARY {}",
            json!({"matches":matches,"differences":differences})
        );
        assert_eq!(matches + differences, 13);
        assert_eq!(differences, 0, "every recorded word case matches Pierre");
    }

    #[test]
    fn pierre_repeated_word_alignment_and_unchanged_ranges() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/rune/changes-word-alignment-pierre.json"
        ))
        .unwrap();
        let cases = fixture.as_array().unwrap();
        assert_eq!(cases.len(), 749);
        for case in cases {
            let old = case[0].as_str().unwrap();
            let new = case[1].as_str().unwrap();
            let expected = (ranges(&case[2]), ranges(&case[3]));
            let mut budget = WORD_CELLS_PER_FILE;
            let actual = word_ranges(old, new, &mut budget);
            assert_eq!(actual, expected, "{old:?} -> {new:?}");
            for (source, side) in [(old, &actual.0), (new, &actual.1)] {
                assert!(side.windows(2).all(|pair| pair[0].end <= pair[1].start));
                assert!(side.iter().all(|range| !range.is_empty()
                    && source.is_char_boundary(range.start)
                    && source.is_char_boundary(range.end)));
            }
            // The unchanged byte segments must be identical, including punctuation,
            // whitespace and multibyte source. Exact ranges also reject false marks.
            let unchanged = |source: &str, changed: &[Range<usize>]| {
                let mut result = String::new();
                let mut start = 0;
                for range in changed {
                    result.push_str(&source[start..range.start]);
                    start = range.end;
                }
                result.push_str(&source[start..]);
                result
            };
            assert_eq!(unchanged(old, &actual.0), unchanged(new, &actual.1));
        }
    }

    fn rgb(color: rune::Color) -> String {
        color.hex()[..7].to_ascii_lowercase()
    }

    /// Compare actual native source spans against the real renderer's syntax tokens.
    /// The shared native fence palette is intentionally not presumed to equal Pierre's
    /// theme: emit measured coverage and color differences in both appearances.
    #[test]
    fn pierre_syntax_matrix_records_native_coverage_and_palette_differences() {
        let fixture: Value = serde_json::from_str(PIERRE).unwrap();
        let shell = Shell::from_fixture();
        let cache = Cache::default();
        let (mut total_probes, mut total_colored, mut total_equal) = (0, 0, 0);
        for case in fixture["syntax"].as_array().unwrap() {
            let file = File {
                path: case["path"].as_str().unwrap().into(),
                old_path: None,
                status: Status::Modified,
                additions: 0,
                deletions: 0,
                binary: false,
                truncated: false,
                patch: case["patch"].as_str().unwrap().into(),
            };
            let hunks = hunks(&file.patch);
            for dark in [false, true] {
                let ink = &cache.paint(&shell, &file, dark).ink;
                let palette = Palette::new(dark);
                let (mut probes, mut colored, mut equal) = (0, 0, 0);
                let mut samples = Vec::new();
                for row in case["rows"].as_array().unwrap() {
                    let old = row["side"] == "old";
                    let number = row["number"].as_u64().unwrap();
                    let source = row["source"].as_str().unwrap();
                    let (hunk, line) = hunks
                        .iter()
                        .enumerate()
                        .find_map(|(hunk, lines)| {
                            lines
                                .lines
                                .iter()
                                .find(|line| {
                                    (if old { line.old } else { line.new }) == Some(number)
                                })
                                .map(|line| (hunk, line))
                        })
                        .expect("same recorded source row");
                    assert_eq!(line.text, source);
                    let native = ink[hunk]
                        .line(line, old)
                        .map(|row| row.syntax.as_ref())
                        .unwrap_or(&[]);
                    assert!(
                        native
                            .iter()
                            .all(|span| (span.start as usize) < (span.end as usize)
                                && (span.end as usize) <= source.len()
                                && source.is_char_boundary(span.start as usize)
                                && source.is_char_boundary(span.end as usize))
                    );
                    if case["id"] == "unsupported" {
                        assert!(native.is_empty());
                    }
                    for reference in row["spans"].as_array().unwrap() {
                        let start = reference["start"].as_u64().unwrap() as usize;
                        let end = reference["end"].as_u64().unwrap() as usize;
                        let expected = reference[if dark { "dark" } else { "light" }]
                            .as_str()
                            .unwrap();
                        for (relative, character) in source[start..end]
                            .char_indices()
                            .filter(|(_, character)| !character.is_whitespace())
                        {
                            let byte = start + relative;
                            let actual = native.iter().find(|span| {
                                (span.start as usize) <= byte && byte < span.end as usize
                            });
                            let actual_color = rgb(actual.map_or(palette.fg, |span| span.color));
                            probes += 1;
                            colored += usize::from(actual.is_some());
                            if actual_color == expected {
                                equal += 1;
                            } else if samples.len() < 8 {
                                samples.push(json!({"side":row["side"],"line":number,"byte":byte,"character":character.to_string(),"pierre":expected,"native":actual_color,"syntax":actual.is_some()}));
                            }
                        }
                    }
                }
                if case["id"] != "unsupported" {
                    assert!(
                        probes > 0 && colored > 0,
                        "{} should use native syntax",
                        case["id"]
                    );
                }
                println!(
                    "PIERRE_SYNTAX {}",
                    json!({"id":case["id"],"dark":dark,"probes":probes,"native_colored":colored,"exact_color_matches":equal,"different_color":probes-equal,"samples":samples})
                );
                total_probes += probes;
                total_colored += colored;
                total_equal += equal;
            }
        }
        println!(
            "PIERRE_SYNTAX_SUMMARY {}",
            json!({"probes":total_probes,"native_colored":total_colored,"exact_color_matches":total_equal,"different_color":total_probes-total_equal})
        );
        assert!(total_probes > 0 && total_colored > 0);
    }
}
