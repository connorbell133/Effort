//! Reuse the pinned lexer for bounded subranges that carry a different TextMate scope.
//! These ranges keep their original UTF-8 offsets, and are never recursively refined.
use rune_highlights::{Highlighter, Lang, Token};
use std::ops::Range;

use super::{Paint, boundaries::Neighbors, pierre_color};

// Even a source containing thousands of interpolations or mixed-script names has bounded
// additional lexer work. Beyond these limits keep the original native capture ink.
const MAX_CALLS: usize = 256;
const MAX_EXPRESSION_BYTES: usize = 1024;

const STORAGE: (u32, u32) = (0xa631be, 0xd568ea);

pub(super) struct Relexer<'a> {
    lexer: &'a mut Highlighter,
    remaining: usize,
}

impl<'a> Relexer<'a> {
    pub(super) fn new(lexer: &'a mut Highlighter) -> Self {
        Self {
            lexer,
            remaining: MAX_CALLS,
        }
    }

    /// None indicates a lexer failure, so the enclosing fence must not cache partial ink.
    pub(super) fn refine(
        &mut self,
        paint: &mut Paint,
        language: Lang,
        capture: &str,
        text: &str,
        offset: usize,
        neighbors: &Neighbors<'_>,
    ) -> Option<bool> {
        match (language.name(), capture) {
            ("python", "string") if python_field(neighbors) => {
                let Some((expression, format)) = field_parts(text) else {
                    return Some(false);
                };
                if expression.len() > MAX_EXPRESSION_BYTES || self.remaining == 0 {
                    return Some(false);
                }
                let tokens = self.tokens(language, expression)?;
                let call_arguments = flat_call_arguments(expression, &tokens);
                for (index, (range, token)) in tokens.into_iter().enumerate() {
                    // The reference member-access expression leaves the property name in
                    // foreground. The native Python lexer calls it a property.
                    let ink = if call_arguments[index] {
                        Some((0x693acf, 0x9d6afb))
                    } else if token.name() == "property" {
                        None
                    } else {
                        pierre_color(language, token.name())
                    };
                    if let Some(ink) = ink {
                        paint.push(offset + range.start..offset + range.end, ink);
                    }
                }
                paint.push(
                    offset + expression.len()..offset + expression.len() + format.len(),
                    STORAGE,
                );
                Some(true)
            }
            (
                "rust",
                "variable"
                | "variable.parameter"
                | "type"
                | "type.class"
                | "function"
                | "function.definition"
                | "function.method",
            ) => self.rust_name(paint, language, capture, text, offset, neighbors),
            _ => Some(false),
        }
    }

    fn tokens(&mut self, language: Lang, source: &str) -> Option<Vec<(Range<usize>, Token)>> {
        self.remaining -= 1;
        let (tokens, provisional) = self.lexer.highlight_checked(language, source);
        if provisional {
            return None;
        }
        let mut previous_end = 0;
        for (range, _) in &tokens {
            if range.start < previous_end
                || range.start >= range.end
                || !source.is_char_boundary(range.start)
                || !source.is_char_boundary(range.end)
            {
                return None;
            }
            previous_end = range.end;
        }
        Some(tokens)
    }

    /// TextMate's Rust name rules use ASCII word ranges even inside a Unicode identifier. Reuse
    /// lexical classification on each complete ASCII fragment; leave the Unicode scalars in
    /// foreground. Never split a string, comment, lifetime or an ordinary ASCII identifier.
    fn rust_name(
        &mut self,
        paint: &mut Paint,
        language: Lang,
        capture: &str,
        text: &str,
        offset: usize,
        neighbors: &Neighbors<'_>,
    ) -> Option<bool> {
        let value = text.trim_ascii_end();
        if value.is_ascii()
            || value.len() > MAX_EXPRESSION_BYTES
            || value
                .bytes()
                .any(|byte| byte.is_ascii() && !byte.is_ascii_alphanumeric() && byte != b'_')
        {
            return Some(false);
        }
        let mut fragments = Vec::new();
        let mut at = 0;
        while at < value.len() {
            let start = at;
            while at < value.len() && value.as_bytes()[at].is_ascii() {
                at += 1;
            }
            if start < at {
                fragments.push(start..at);
            }
            while at < value.len() && !value.as_bytes()[at].is_ascii() {
                at += 1;
            }
        }
        if fragments.len() > self.remaining {
            return Some(false);
        }
        for fragment in fragments {
            let ascii = &value[fragment.clone()];
            // An ASCII suffix immediately before the original call delimiter can still
            // receive the reference call scope. Include that delimiter only for lexing.
            let call = matches!(
                capture,
                "function" | "function.definition" | "function.method"
            ) && fragment.end == text.len()
                && neighbors.after.as_ref().is_some_and(|n| {
                    n.gap.is_empty() && n.name == "punctuation.bracket" && n.text.starts_with('(')
                });
            let call_source;
            let lex_source = if call {
                call_source = format!("{ascii}(");
                &call_source
            } else {
                ascii
            };
            for (range, token) in self.tokens(language, lex_source)? {
                if range.end <= ascii.len()
                    && let Some(ink) = pierre_color(language, token.name())
                {
                    paint.push(
                        offset + fragment.start + range.start..offset + fragment.start + range.end,
                        ink,
                    );
                }
            }
        }
        Some(true)
    }
}

/// The reference f-expression includes function-call, whose generic function-name scope also
/// covers plain positional identifiers. Limit this correction to a complete flat call.
fn flat_call_arguments(source: &str, tokens: &[(Range<usize>, Token)]) -> Vec<bool> {
    let mut arguments = vec![false; tokens.len()];
    let next = |index: usize| {
        let (previous, _) = tokens.get(index.checked_sub(1)?)?;
        let (range, token) = tokens.get(index)?;
        if !source[previous.end..range.start].trim_ascii().is_empty() {
            return None;
        }
        Some((token.name(), source[range.clone()].trim_ascii()))
    };
    for (index, (_, token)) in tokens.iter().enumerate() {
        if !matches!(token.name(), "function" | "function.method")
            || next(index + 1) != Some(("punctuation.bracket", "("))
        {
            continue;
        }
        let mut at = index + 2;
        let mut names = Vec::new();
        while let Some(("variable", name)) = next(at) {
            if name.is_empty() {
                break;
            }
            names.push(at);
            match next(at + 1) {
                Some(("punctuation.delimiter", ",")) => at += 2,
                Some(("punctuation.bracket", ")")) => {
                    for name in names {
                        arguments[name] = true;
                    }
                    break;
                }
                _ => break,
            }
        }
    }
    arguments
}

fn python_field(neighbors: &Neighbors<'_>) -> bool {
    neighbors
        .before
        .as_ref()
        .is_some_and(|n| n.name == "punctuation.special" && n.text == "{" && n.gap.is_empty())
        && neighbors
            .after
            .as_ref()
            .is_some_and(|n| n.name == "punctuation.special" && n.text == "}" && n.gap.is_empty())
}

/// Split the common, complete conversion and numeric format suffixes identified in Shiki's
/// fstring-terminator rules. Complex/nested format specs and quotes keep their native ink.
fn field_parts(text: &str) -> Option<(&str, &str)> {
    if text.contains(['\r', '\n', '\'', '"', '{', '}']) {
        return None;
    }
    let mut end = text.len();
    if let Some(colon) = text.find(':') {
        if !numeric_format(&text[colon + 1..]) {
            return None;
        }
        end = colon;
    }
    if ["!a", "!r", "!s"]
        .into_iter()
        .any(|suffix| text[..end].ends_with(suffix))
    {
        end -= 2;
    }
    if let Some(debug_expression) = text[..end].strip_suffix('=')
        && !debug_expression.ends_with(['=', '!', '<', '>', ':'])
    {
        end -= 1;
    }
    let expression = &text[..end];
    if expression.trim_ascii().is_empty()
        || expression
            .match_indices('!')
            .any(|(index, _)| !expression[index + 1..].starts_with('='))
    {
        return None;
    }
    Some((expression, &text[end..]))
}

fn numeric_format(text: &str) -> bool {
    let text = text.trim_start_matches(|ch: char| ch.is_ascii_digit());
    let rest = if let Some(precision) = text.strip_prefix('.') {
        let after = precision.trim_start_matches(|ch: char| ch.is_ascii_digit());
        if after.len() == precision.len() {
            return false;
        }
        after
    } else {
        text
    };
    rest.is_empty() || (rest.len() == 1 && b"%EFGXbcdefgnosx".contains(&rest.as_bytes()[0]))
}
