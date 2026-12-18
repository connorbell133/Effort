//! Recover declaration-name scopes from complete, flat native capture sequences.
//! Complex signatures and initializers retain their ordinary lexer colors.
use rune_highlights::Token;
use std::ops::Range;

type Capture<'a> = (&'static str, &'a str);

struct Sequence<'a> {
    source: &'a str,
    tokens: &'a [(Range<usize>, Token)],
}

impl<'a> Sequence<'a> {
    fn capture(&self, index: usize) -> Option<Capture<'a>> {
        let (range, token) = self.tokens.get(index)?;
        let text = &self.source[range.clone()];
        if text.contains(['\r', '\n']) {
            return None;
        }
        Some((token.name(), text.trim_ascii()))
    }

    fn next(&self, index: usize) -> Option<Capture<'a>> {
        let previous = self.tokens.get(index.checked_sub(1)?)?;
        let (range, _) = self.tokens.get(index)?;
        let gap = &self.source[previous.0.end..range.start];
        if !gap.trim_ascii().is_empty() || gap.contains(['\r', '\n']) {
            return None;
        }
        self.capture(index)
    }
}

#[derive(Clone, Copy)]
pub(super) enum DeclarationInk {
    Constant,
    EnumMember,
    Function,
    Parameter,
    Foreground,
}

impl DeclarationInk {
    pub(super) fn color(self) -> Option<(u32, u32)> {
        match self {
            Self::Constant => Some((0xd5901c, 0xffab16)),
            Self::EnumMember => Some((0xd47628, 0xffa359)),
            Self::Function => Some((0x693acf, 0x9d6afb)),
            Self::Parameter => Some((0x636363, 0xa3a3a3)),
            Self::Foreground => None,
        }
    }
}

fn identifier(text: &str) -> bool {
    let mut chars = text.chars();
    chars
        .next()
        .is_some_and(|ch| ch.is_alphabetic() || matches!(ch, '_' | '$'))
        && chars.all(|ch| ch.is_alphanumeric() || matches!(ch, '_' | '$'))
}

fn binding(capture: Option<Capture<'_>>) -> bool {
    matches!(capture, Some(("variable", name)) if identifier(name))
}

/// Reference JS/TS binding-element-const scopes: only bind names of a complete flat object or
/// array pattern. An object property before a colon is a key, and stays in its original scope.
fn destructured_const(sequence: &Sequence<'_>, open: usize, close: &str) -> Option<Vec<usize>> {
    let mut names = Vec::new();
    let mut at = open + 1;
    loop {
        if close == "}"
            && matches!(sequence.next(at), Some(("property", key)) if identifier(key))
            && sequence.next(at + 1) == Some(("punctuation.delimiter", ":"))
        {
            at += 2;
        }
        if !binding(sequence.next(at)) {
            return None;
        }
        names.push(at);
        at += 1;
        match sequence.next(at) {
            Some(("punctuation.bracket", text)) if text == close => break,
            Some(("punctuation.delimiter", ",")) => at += 1,
            _ => return None,
        }
    }
    matches!(
        sequence.next(at + 1),
        Some(
            ("operator", "=")
                | (
                    "keyword" | "keyword.control" | "keyword.operator",
                    "of" | "in"
                )
        )
    )
    .then_some(names)
}

/// Following declarators can be distinguished safely across a comma following a single native
/// numeric or boolean literal. Do not cross a call, expression, newline or ambiguous initializer.
fn additional_const(sequence: &Sequence<'_>, first: usize, colors: &mut [Option<DeclarationInk>]) {
    let mut at = first;
    while binding(sequence.next(at))
        && sequence.next(at + 1) == Some(("operator", "="))
        && matches!(sequence.next(at + 2), Some(("number" | "boolean", _)))
    {
        match sequence.next(at + 3) {
            Some(("punctuation.delimiter", "," | ";")) => {}
            // A complete literal at end of source is also a complete declarator.
            None if at + 3 == sequence.tokens.len() => {}
            _ => break,
        }
        if at != first {
            colors[at] = Some(DeclarationInk::Constant);
        }
        if sequence.next(at + 3) != Some(("punctuation.delimiter", ",")) {
            break;
        }
        at += 4;
    }
}

/// TypeScript's enum-declaration rule assigns identifier members their own variable scope.
/// Require a complete flat body with optional numeric initializers.
fn enum_members(sequence: &Sequence<'_>, declaration: usize) -> Option<Vec<usize>> {
    if !matches!(sequence.next(declaration + 1), Some(("type", name)) if identifier(name))
        || sequence.next(declaration + 2) != Some(("punctuation.bracket", "{"))
    {
        return None;
    }
    let mut at = declaration + 3;
    let mut names = Vec::new();
    loop {
        if !matches!(sequence.next(at), Some(("type" | "variable", name)) if identifier(name)) {
            return None;
        }
        names.push(at);
        at += 1;
        if sequence.next(at) == Some(("operator", "=")) {
            if !matches!(sequence.next(at + 1), Some(("number", _))) {
                return None;
            }
            at += 2;
        }
        match sequence.next(at) {
            Some(("punctuation.bracket", "}")) => return Some(names),
            Some(("punctuation.delimiter", ",")) => at += 1,
            _ => return None,
        }
    }
}

/// The native definition capture and a complete parenthesized list distinguish parameters from
/// arguments. Only flat unmodified parameters with simple types are considered here.
fn parameters(sequence: &Sequence<'_>, open: usize, typed: bool) -> Option<Vec<usize>> {
    if sequence.next(open) != Some(("punctuation.bracket", "(")) {
        return None;
    }
    let mut names = Vec::new();
    let mut at = open + 1;
    loop {
        if typed {
            if !matches!(sequence.next(at), Some(("type" | "type.builtin", name)) if identifier(name))
            {
                return None;
            }
            at += 1;
        }
        if !matches!(sequence.next(at), Some(("variable" | "type", name)) if identifier(name)) {
            return None;
        }
        names.push(at);
        at += 1;
        match sequence.next(at) {
            Some(("punctuation.delimiter", ",")) => at += 1,
            Some(("punctuation.bracket", text))
                if text
                    .strip_prefix(')')
                    .is_some_and(|rest| matches!(rest.trim_ascii(), "" | "{")) =>
            {
                return Some(names);
            }
            _ => return None,
        }
    }
}

pub(super) fn colors(
    language: &str,
    source: &str,
    tokens: &[(Range<usize>, Token)],
) -> Vec<Option<DeclarationInk>> {
    let js = matches!(language, "typescript" | "javascript" | "tsx" | "jsx");
    let typed = matches!(language, "java" | "csharp");
    if !js && !typed && !matches!(language, "ruby" | "lua") {
        return Vec::new();
    }
    let sequence = Sequence { source, tokens };
    let mut colors = vec![None; tokens.len()];
    for index in 0..tokens.len() {
        let Some((capture, text)) = sequence.capture(index) else {
            continue;
        };
        if js && (capture, text) == ("keyword.declaration", "const") {
            let close = match sequence.next(index + 1) {
                Some(("punctuation.bracket", "{")) => "}",
                Some(("punctuation.bracket", "[")) => "]",
                _ => {
                    additional_const(&sequence, index + 1, &mut colors);
                    continue;
                }
            };
            if let Some(names) = destructured_const(&sequence, index + 1, close) {
                for name in names {
                    colors[name] = Some(DeclarationInk::Constant);
                }
            }
        } else if matches!(language, "typescript" | "tsx")
            && capture == "keyword.declaration"
            && (text == "enum" || text.split_ascii_whitespace().eq(["const", "enum"]))
            && let Some(names) = enum_members(&sequence, index)
        {
            for name in names {
                colors[name] = Some(DeclarationInk::EnumMember);
            }
        } else if language == "ruby"
            && (capture, text) == ("keyword.declaration", "module")
            && matches!(sequence.next(index + 1), Some(("type", name)) if identifier(name))
        {
            colors[index + 1] = Some(DeclarationInk::Constant);
        } else if language == "ruby"
            && capture == "constant"
            && text.as_bytes().first().is_some_and(u8::is_ascii_uppercase)
            && identifier(text)
            && sequence.next(index + 1) == Some(("operator", "="))
        {
            colors[index] = Some(DeclarationInk::Constant);
        } else if language == "ruby"
            && (capture, text) == ("keyword.declaration", "def")
            && sequence.next(index + 1) == Some(("variable.special", "self"))
            && sequence.next(index + 2) == Some(("punctuation.delimiter", "."))
            && matches!(sequence.next(index + 3), Some(("function.definition", name)) if identifier(name))
        {
            // TextMate's entity.name.function scope includes the singleton receiver and dot.
            colors[index + 1] = Some(DeclarationInk::Function);
            colors[index + 2] = Some(DeclarationInk::Function);
        } else if (typed || matches!(language, "ruby" | "lua"))
            && capture == "function.definition"
            && let Some(names) = parameters(&sequence, index + 1, typed)
        {
            for name in names {
                colors[name] = Some(if language == "csharp" {
                    DeclarationInk::Foreground
                } else {
                    DeclarationInk::Parameter
                });
            }
        } else if language == "csharp" && capture == "keyword.declaration" {
            // Record primary constructors have parameter scopes even when capitalization
            // makes the native lexer assign the less-specific type capture to their names.
            if text.split_ascii_whitespace().any(|word| word == "record")
                && matches!(sequence.next(index + 1), Some(("type", name)) if identifier(name))
            {
                let Some(names) = parameters(&sequence, index + 2, true) else {
                    continue;
                };
                for name in names {
                    colors[name] = Some(DeclarationInk::Foreground);
                }
            // Accessible field declarations: the reference variable.field scope is foreground.
            } else if text
                .split_ascii_whitespace()
                .any(|word| matches!(word, "public" | "protected" | "internal" | "private"))
                && matches!(sequence.next(index + 1), Some(("type.builtin", name)) if identifier(name))
                && matches!(sequence.next(index + 2), Some(("variable" | "type", name)) if identifier(name))
                && matches!(
                    sequence.next(index + 3),
                    Some(("operator", "=") | ("punctuation.delimiter", ";"))
                )
            {
                colors[index + 2] = Some(DeclarationInk::Foreground);
            }
        }
    }
    colors
}
