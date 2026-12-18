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
        let class = if character.is_alphanumeric() || character == '_' {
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
    }
}
