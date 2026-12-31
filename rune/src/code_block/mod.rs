//! `MarkdownCodeBlock` for transcript text: the fenced blocks in a message's projected text, and
//! each block's local controls. Explicit Run requests leave through the owner's durable write journal.

mod highlight;
mod run;
mod run_view;
pub(crate) use run_view::recoveries as run_recoveries;
pub mod view;

#[cfg(test)]
mod tests;

use std::borrow::Cow;
#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

use rune::Tx;

use crate::Shell;

/// `useCopyToClipboard({ timeout: 1200 })`: how long Copy shows Copied.
const COPIED_FOR: f64 = 1.2;

/// One stretch of a message: text, or a fenced block with its language (`text` when unnamed)
/// and its code as the renderer's Copy writes it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Part<'a> {
    Prose(&'a str),
    Code {
        language: &'a str,
        code: Cow<'a, str>,
        settled: bool,
    },
}

/// Splits `text` at CommonMark fences (three or more backticks or tildes, up to three spaces
/// in), as remark does for the renderer: each content line loses up to the fence's indentation,
/// and the code its last line ending. A fence still open at the end runs to the end, as a
/// streaming reply's does. Text with no fence is one `Prose` part, verbatim; around a block,
/// its separating line breaks go.
// shortcut: lines end at `\n` (a lone `\r` does not end one) and indentation counts spaces only;
// prose stays plain text. Upgrade with a Markdown renderer for prose.
pub fn parts(text: &str) -> Vec<Part<'_>> {
    let mut out = Vec::new();
    let mut prose = 0;
    // The open fence: its character, length, indentation, language and where its code starts.
    let mut open: Option<(char, usize, usize, &str, usize)> = None;
    let mut at = 0;
    for line in text.split_inclusive('\n') {
        let next = at + line.len();
        match open {
            None => {
                // A backtick fence's info string has no backtick (else it is inline code).
                if let Some((ch, len, indent, info)) =
                    fence(line).filter(|(ch, _, _, info)| *ch == '~' || !info.contains('`'))
                {
                    push_prose(&mut out, &text[prose..at]);
                    let language = info.split_whitespace().next().unwrap_or("text");
                    open = Some((ch, len, indent, language, next));
                }
            }
            Some((ch, len, indent, language, start)) => {
                if fence(line)
                    .is_some_and(|(c, l, _, info)| c == ch && l >= len && info.trim().is_empty())
                {
                    out.push(Part::Code {
                        language,
                        code: code(&text[start..at], indent),
                        settled: true,
                    });
                    open = None;
                    prose = next;
                }
            }
        }
        at = next;
    }
    match open {
        Some((_, _, indent, language, start)) => out.push(Part::Code {
            language,
            code: code(&text[start..], indent),
            settled: false,
        }),
        // No fence at all: the text exactly as the transcript holds it.
        None if out.is_empty() => return vec![Part::Prose(text)],
        None => push_prose(&mut out, &text[prose..]),
    }
    out
}

/// A fence line's character, length, indentation and info string.
fn fence(line: &str) -> Option<(char, usize, usize, &str)> {
    let body = line.trim_end_matches(['\n', '\r']);
    let indent = body.len() - body.trim_start_matches(' ').len();
    if indent > 3 {
        return None;
    }
    let body = &body[indent..];
    let ch = body.chars().next().filter(|c| matches!(c, '`' | '~'))?;
    let len = body.len() - body.trim_start_matches(ch).len();
    (len >= 3).then(|| (ch, len, indent, body[len..].trim()))
}

/// A block's lines without up to `indent` leading spaces each, and without the last line ending.
fn code(lines: &str, indent: usize) -> Cow<'_, str> {
    let last = |s: &str| {
        s.strip_suffix('\n')
            .map(|s| s.strip_suffix('\r').unwrap_or(s).len())
    };
    if indent == 0 {
        return Cow::Borrowed(&lines[..last(lines).unwrap_or(lines.len())]);
    }
    let mut out = String::with_capacity(lines.len());
    for line in lines.split_inclusive('\n') {
        let spaces = line.len() - line.trim_start_matches(' ').len();
        out.push_str(&line[spaces.min(indent)..]);
    }
    out.truncate(last(&out).unwrap_or(out.len()));
    Cow::Owned(out)
}

/// Text between blocks, without the blank lines that only separated it from them.
fn push_prose<'a>(out: &mut Vec<Part<'a>>, text: &'a str) {
    let text = text.trim_matches(['\n', '\r']);
    if !text.is_empty() {
        out.push(Part::Prose(text));
    }
}

/// Each block's state by its key: blocks start wrapped, as the renderer's do.
#[derive(Default)]
pub struct Blocks {
    unwrapped: HashSet<String>,
    run_notices: HashMap<String, String>,
    run_errors: HashMap<String, &'static str>,
    /// The block whose Copy shows Copied, until this clock time.
    copied: Option<(String, f64)>,
    /// Paint is a memo of exact source bytes; it owns neither fence identity nor actions.
    #[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
    painter: RefCell<highlight::Painter>,
}

impl Blocks {
    /// Reuse the settled-source lexer for file content already present in a patch.
    /// No checkout, language auto-detection or transcript state changes are involved.
    pub(crate) fn source_spans(
        &self,
        tag: &str,
        source: &str,
        dark: bool,
    ) -> std::rc::Rc<[rune::ColorSpan]> {
        #[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
        {
            self.painter.borrow_mut().spans(
                tag,
                source,
                true,
                if dark {
                    highlight::Theme::Dark
                } else {
                    highlight::Theme::Light
                },
            )
        }
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        {
            let _ = (tag, source, dark);
            std::rc::Rc::from([])
        }
    }

    pub fn wrapped(&self, key: &str) -> bool {
        !self.unwrapped.contains(key)
    }

    pub fn copied(&self, key: &str) -> bool {
        self.copied.as_ref().is_some_and(|(k, _)| k == key)
    }
}

impl Shell {
    pub(crate) fn toggle_code_wrap(&mut self, key: &str) {
        if !self.code.unwrapped.remove(key) {
            self.code.unwrapped.insert(key.to_owned());
        }
    }

    /// Copies a block's code, without its final newline, and shows Copied for a moment.
    pub(crate) fn copy_code(&mut self, key: String, code: String, tx: &mut Tx) {
        tx.copy(code);
        self.code.copied = Some((key, tx.clock() + COPIED_FOR));
        tx.wake_after(std::time::Duration::from_secs_f64(COPIED_FOR));
    }

    /// Ends Copied once its moment is over; true when that changed what is drawn.
    pub(crate) fn poll_code(&mut self, now: f64) -> bool {
        let over = self
            .code
            .copied
            .as_ref()
            .is_some_and(|(_, until)| now >= *until);
        if over {
            self.code.copied = None;
        }
        over
    }
}
