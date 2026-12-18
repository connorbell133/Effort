//! Paint the recorded PatchDiff rows without changing their source text or line identity.
//! Syntax uses the existing settled-source highlighter on each known contiguous hunk side;
//! word differences compare paired deletion/addition lines with source byte ranges.

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::ops::Range;
use std::rc::Rc;

use rune::ColorSpan;

use super::{File, Hunk, Kind, Line, split_rows};
use crate::Shell;

// Match the existing native highlighter's per-source bound; never join unknown gaps
// or read checkout content to supply context. Both budgets affect only paint.
const SYNTAX_BYTES_PER_SIDE: usize = 128 * 1024;
const WORD_CELLS_PER_FILE: usize = 128 * 1024;
const WORD_CELLS_PER_PAIR: usize = 16 * 1024;
const MAX_WORD_LINE: usize = 1000; // Pierre's maxLineDiffLength (UTF-16 units).
const MAX_CACHED_FILES: usize = 4;
const MAX_CACHE_PATCH: usize = 2 * SYNTAX_BYTES_PER_SIDE;

#[derive(Default)]
pub(super) struct Cache(RefCell<VecDeque<Cached>>);

struct Cached {
    path: String,
    old_path: Option<String>,
    patch: String,
    dark: bool,
    ink: Rc<[HunkInk]>,
}

impl Cache {
    pub(super) fn paint(
        &self,
        s: &Shell,
        file: &File,
        hunks: &[Hunk],
        dark: bool,
    ) -> Rc<[HunkInk]> {
        let mut recent = self.0.borrow_mut();
        if let Some(index) = recent.iter().position(|cached| {
            cached.path == file.path
                && cached.old_path == file.old_path
                && cached.patch == file.patch
                && cached.dark == dark
        }) {
            let cached = recent.remove(index).expect("matching patch cache entry");
            let ink = Rc::clone(&cached.ink);
            recent.push_back(cached);
            return ink;
        }
        let mut old_budget = SYNTAX_BYTES_PER_SIDE;
        let mut new_budget = SYNTAX_BYTES_PER_SIDE;
        let mut word_budget = WORD_CELLS_PER_FILE;
        let old_path = file.old_path.as_deref().unwrap_or(&file.path);
        let ink: Rc<[HunkInk]> = hunks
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
            .collect::<Vec<_>>()
            .into();
        if file.patch.len() <= MAX_CACHE_PATCH {
            if recent.len() == MAX_CACHED_FILES {
                recent.pop_front();
            }
            recent.push_back(Cached {
                path: file.path.clone(),
                old_path: file.old_path.clone(),
                patch: file.patch.clone(),
                dark,
                ink: Rc::clone(&ink),
            });
        }
        ink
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

/// Bounded LCS of exact word/space/punctuation tokens. Unmatched contiguous ranges
/// are the emphasis, including insertions/deletions of whitespace when it changed.
/// Large or overly complex pairs stay readable with the ordinary line background.
fn word_ranges(old: &str, new: &str, budget: &mut usize) -> (Vec<Range<usize>>, Vec<Range<usize>>) {
    if old == new
        || old.encode_utf16().count() > MAX_WORD_LINE
        || new.encode_utf16().count() > MAX_WORD_LINE
    {
        return (Vec::new(), Vec::new());
    }
    let a = tokens(old);
    let b = tokens(new);
    let width = b.len() + 1;
    let cells = (a.len() + 1) * width;
    if cells > WORD_CELLS_PER_PAIR || cells > *budget {
        return (Vec::new(), Vec::new());
    }
    *budget -= cells;
    let equal = |i: usize, j: usize| old[a[i].clone()] == new[b[j].clone()];
    let mut lcs = vec![0u16; cells];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            lcs[i * width + j] = if equal(i, j) {
                1 + lcs[(i + 1) * width + j + 1]
            } else {
                lcs[(i + 1) * width + j].max(lcs[i * width + j + 1])
            };
        }
    }
    let mut kept_a = vec![false; a.len()];
    let mut kept_b = vec![false; b.len()];
    let (mut i, mut j) = (0, 0);
    while i < a.len() && j < b.len() {
        if equal(i, j) {
            kept_a[i] = true;
            kept_b[j] = true;
            i += 1;
            j += 1;
        } else if lcs[(i + 1) * width + j] >= lcs[i * width + j + 1] {
            i += 1;
        } else {
            j += 1;
        }
    }
    let changed = |tokens: Vec<Range<usize>>, kept: Vec<bool>| {
        let mut ranges: Vec<Range<usize>> = Vec::new();
        for (token, keep) in tokens.into_iter().zip(kept) {
            if keep {
                continue;
            }
            if let Some(last) = ranges.last_mut()
                && last.end == token.start
            {
                last.end = token.end;
            } else {
                ranges.push(token);
            }
        }
        ranges
    };
    (changed(a, kept_a), changed(b, kept_b))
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
            (vec![0..127], vec![0..127])
        );
        assert_eq!(budget, WORD_CELLS_PER_FILE - WORD_CELLS_PER_PAIR);
        let mut budget = 16;
        assert_eq!(
            word_ranges("a b", "a c", &mut budget),
            (vec![2..3], vec![2..3])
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
                let ink = cache.paint(&shell, &file, &hunks, dark);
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
