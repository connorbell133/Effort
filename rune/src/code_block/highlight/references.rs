//! Reference scopes inherited by otherwise unclassified bare identifiers.
//!
//! Java's reference theme assigns its method body and explicit call scopes different ink.
//! Ruby has lexical rules for declarations and assignment targets, with bare reads otherwise
//! retaining surrounding foreground or string ink. Neither rule resolves symbol identity.
use std::ops::Range;

use rune_highlights::Token;

use super::contexts::Ink;

type Pair = (u32, u32);
const BODY: Pair = (0x636363, 0x636363);
const FUNCTION: Pair = (0x693acf, 0x9d6afb);
const STRING: Pair = (0x199f43, 0x5ecc71);
const MAX_SIGNATURE_TOKENS: usize = 256;

struct Entry<'a> {
    index: usize,
    range: Range<usize>,
    name: &'static str,
    text: &'a str,
}

impl Entry<'_> {
    fn is(&self, name: &str, text: &str) -> bool {
        self.name == name && self.text == text
    }
}

pub(super) fn colors(
    language: &str,
    source: &str,
    tokens: &[(Range<usize>, Token)],
) -> Vec<Option<Ink>> {
    if !matches!(language, "java" | "ruby") {
        return Vec::new();
    }
    let entries: Vec<_> = tokens
        .iter()
        .enumerate()
        .filter_map(|(index, (range, token))| {
            let text = source[range.clone()].trim_ascii();
            (!text.is_empty()).then(|| Entry {
                index,
                range: range.clone(),
                name: token.name(),
                text,
            })
        })
        .collect();
    let mut colors = vec![None; tokens.len()];
    if language == "java" {
        java(&entries, &mut colors);
    } else {
        ruby(source, &entries, &mut colors);
    }
    colors
}

/// Complete explicit parameter lists, including a native capture coalescing `) {`.
fn close_parens(entries: &[Entry<'_>], start: usize) -> Option<(usize, usize)> {
    let first = entries.get(start)?;
    if first.name != "punctuation.bracket" || !first.text.starts_with('(') {
        return None;
    }
    let mut depth = 0usize;
    for (index, entry) in entries
        .iter()
        .enumerate()
        .skip(start)
        .take(MAX_SIGNATURE_TOKENS)
    {
        if entry.name != "punctuation.bracket" {
            continue;
        }
        for (at, ch) in entry.text.char_indices() {
            match ch {
                '(' => depth += 1,
                ')' => {
                    depth = depth.checked_sub(1)?;
                    if depth == 0 {
                        return Some((index, at + 1));
                    }
                }
                _ => {}
            }
        }
    }
    None
}

/// Match the complete method body braces independently of identifier spelling. A nested
/// definition (e.g. local class with a method) is intentionally outside this flat scope rule.
fn java_body(entries: &[Entry<'_>], definition: usize) -> Option<(usize, usize)> {
    let previous = entries.get(definition.checked_sub(1)?)?;
    if !matches!(previous.name, "type" | "type.builtin" | "type.class") {
        return None;
    }
    let (mut start, close) = close_parens(entries, definition + 1)?;
    let mut suffix = entries[start].text[close..].trim_ascii_start();
    if suffix.is_empty() {
        start += 1;
        let next = entries.get(start)?;
        if next.name != "punctuation.bracket" {
            return None;
        }
        suffix = next.text;
    }
    if !suffix.starts_with('{') {
        return None;
    }
    let mut depth = 0usize;
    for (index, entry) in entries.iter().enumerate().skip(start) {
        if index > start && entry.name == "function.definition" {
            return None;
        }
        if entry.name != "punctuation.bracket" {
            continue;
        }
        let text = if index == start { suffix } else { entry.text };
        for ch in text.chars() {
            match ch {
                '{' => depth += 1,
                '}' => {
                    depth = depth.checked_sub(1)?;
                    if depth == 0 {
                        return Some((start + 1, index));
                    }
                }
                _ => {}
            }
        }
    }
    None
}

#[derive(Clone, Copy)]
enum JavaScope {
    Body,
    Call,
    Preserve,
}

fn java(entries: &[Entry<'_>], colors: &mut [Option<Ink>]) {
    let mut index = 0;
    while index < entries.len() {
        if entries[index].name == "function.definition"
            && let Some((first, end)) = java_body(entries, index)
        {
            java_reads(entries, first, end, colors);
            index = end.max(index + 1);
        } else {
            index += 1;
        }
    }
}

fn java_reads(entries: &[Entry<'_>], first: usize, end: usize, colors: &mut [Option<Ink>]) {
    if first >= end {
        return;
    }
    let mut scopes = Vec::new();
    for index in first..end {
        let entry = &entries[index];
        let previous = &entries[index - 1];
        let next = entries.get(index + 1);
        let scope = scopes.last().copied().unwrap_or(JavaScope::Body);
        if entry.name == "punctuation.bracket" {
            for (offset, ch) in entry.text.char_indices() {
                match ch {
                    '(' => {
                        let outer = scopes.last().copied().unwrap_or(JavaScope::Body);
                        let inner = if offset == 0 && previous.name == "function" {
                            JavaScope::Call
                        } else if offset == 0 && previous.name == "function.method" {
                            JavaScope::Body
                        } else if offset == 0
                            && close_parens(entries, index).is_some_and(|(last, offset)| {
                                entries[last].text[offset..].trim_ascii().is_empty()
                                    && entries
                                        .get(last + 1)
                                        .is_some_and(|n| n.is("operator", "->"))
                            })
                        {
                            // Keep potentially unclassified lambda declarations in their original scope.
                            JavaScope::Preserve
                        } else {
                            outer
                        };
                        scopes.push(inner);
                    }
                    ')' => {
                        scopes.pop();
                    }
                    _ => {}
                }
            }
        } else if entry.name == "operator" && matches!(entry.text, "++" | "--") {
            // Java uses a distinct increment-decrement scope which inherits method-body
            // tint rather than Pierre's arithmetic operator tint.
            if matches!(scope, JavaScope::Body) {
                colors[entry.index] = Some(Ink::Whole(BODY));
            }
        } else if entry.name == "variable" && java_bare(entry.text) {
            // Java's reference grammar recognizes definitions and dotted object/property
            // uses before falling back to the method body. Preserve those lexical scopes.
            let definition = matches!(previous.name, "type" | "type.builtin" | "type.class")
                || previous.is("keyword.declaration", "var")
                || previous.name == "punctuation.bracket" && previous.text.ends_with(']')
                || previous.is("operator", ">")
                || next
                    .is_some_and(|n| n.is("operator", "->") || n.is("punctuation.delimiter", ":"));
            let member = previous.is("punctuation.delimiter", ".")
                || next.is_some_and(|n| n.is("punctuation.delimiter", "."));
            if !definition && !member {
                let ink = match scope {
                    JavaScope::Body => BODY,
                    JavaScope::Call => FUNCTION,
                    JavaScope::Preserve => continue,
                };
                colors[entry.index] = Some(Ink::Whole(ink));
            }
        }
    }
}

fn java_bare(value: &str) -> bool {
    let mut chars = value.chars();
    chars
        .next()
        .is_some_and(|ch| ch.is_ascii_lowercase() || matches!(ch, '_' | '$'))
        && chars.all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '$'))
}

fn ruby_bare(value: &str) -> bool {
    let mut chars = value.chars();
    chars
        .next()
        .is_some_and(|ch| ch.is_ascii_lowercase() || ch == '_')
        && chars.all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
}

fn assignment(entry: &Entry<'_>) -> bool {
    entry.name == "operator"
        && matches!(
            entry.text,
            "=" | "+="
                | "-="
                | "*="
                | "/="
                | "%="
                | "**="
                | "&="
                | "|="
                | "^="
                | "<<="
                | ">>="
                | "&&="
                | "||="
        )
}

/// The reference distinguishes assignments, formal and block parameter declarations, and bare
/// reads. Mark the declaration regions first so a repeated spelling never inherits a prior
/// binding's color (including parameter shadowing by a block parameter).
fn ruby(source: &str, entries: &[Entry<'_>], colors: &mut [Option<Ink>]) {
    let mut protected = vec![false; entries.len()];
    let mut interpolation = vec![false; entries.len()];
    let mut opened = Vec::new();
    for (index, entry) in entries.iter().enumerate() {
        if entry.name == "function.definition" {
            if let Some((last, _)) = close_parens(entries, index + 1) {
                protected[index + 1..=last].fill(true);
            } else {
                // A no-parentheses or incomplete definition has no verified parameter list.
                let mut at = index + 1;
                while at < entries.len()
                    && !source[entry.range.end..entries[at].range.start].contains(['\n', '\r'])
                {
                    at += 1;
                }
                protected[index + 1..at].fill(true);
            }
        }
        if entry.is("operator", "|") && index > 0 {
            let previous = &entries[index - 1];
            let starts_block = previous.name == "punctuation.bracket"
                && previous.text.ends_with('{')
                || previous.is("keyword.control", "do");
            if starts_block
                && let Some(last) = (index + 1..entries.len())
                    .take(MAX_SIGNATURE_TOKENS)
                    .take_while(|&i| {
                        !source[entry.range.end..entries[i].range.start].contains(['\r', '\n'])
                    })
                    .find(|&i| entries[i].is("operator", "|"))
            {
                let params = &entries[index + 1..last];
                // Complex parameter forms still keep native ink; only simple complete
                // forms have proven reference punctuation colors.
                protected[index + 1..last].fill(true);
                if !params.is_empty()
                    && params.iter().all(|p| {
                        p.name == "variable" && ruby_bare(p.text)
                            || p.is("punctuation.delimiter", ",")
                    })
                {
                    colors[entry.index] = Some(Ink::Whole(BODY));
                    colors[entries[last].index] = Some(Ink::Whole(BODY));
                }
            }
        }
        if assignment(entry) {
            // Preserve both single and simple parallel assignment target captures. Unknown
            // destructuring/compound defaults remain native rather than inferred bindings.
            let mut at = index;
            while let Some(previous) = at.checked_sub(1) {
                let target = &entries[previous];
                if target.name != "variable" || !ruby_bare(target.text) {
                    break;
                }
                protected[previous] = true;
                let Some(comma) = previous.checked_sub(1) else {
                    break;
                };
                if !entries[comma].is("punctuation.delimiter", ",") {
                    break;
                }
                at = comma;
            }
        }
        if entry.is("punctuation.special", "#{") {
            opened.push(index);
        }
        if entry.is("punctuation.special", "}")
            && let Some(start) = opened.pop()
        {
            if entry.range.end - entries[start].range.start <= 1024 {
                interpolation[start + 1..index].fill(true);
            } else {
                protected[start + 1..index].fill(true);
            }
        }
    }
    // An unfinished interpolation keeps native captures rather than treating its body as
    // ordinary Ruby source. This matters even inside an otherwise settled Markdown fence.
    if let Some(&first) = opened.first() {
        protected[first + 1..].fill(true);
    }
    // Explicit unqualified calls inherit different reference scopes for built-ins and generic
    // methods. These tokens alone cannot distinguish every case; retain native argument ink
    // in those calls. Member calls delimit only the method name in the locked Ruby grammar.
    let mut calls = Vec::new();
    for (index, entry) in entries.iter().enumerate() {
        if entry.name == "punctuation.bracket" {
            for (offset, ch) in entry.text.char_indices() {
                match ch {
                    '(' => {
                        let inherited = calls.last().copied().unwrap_or(false);
                        let unqualified = offset == 0
                            && index
                                .checked_sub(1)
                                .is_some_and(|i| entries[i].name == "function");
                        calls.push(inherited || unqualified);
                    }
                    ')' => {
                        calls.pop();
                    }
                    _ => {}
                }
            }
        } else if entry.name == "variable"
            && ruby_bare(entry.text)
            && !protected[index]
            && !calls.last().copied().unwrap_or(false)
        {
            colors[entry.index] = Some(if interpolation[index] {
                Ink::Whole(STRING)
            } else {
                Ink::Plain
            });
        }
    }
}
