//! Recover reference ink where a complete native capture sequence identifies an embedded context.
//! Only the native grammar's explicit delimiters are used. Unmatched captures keep ordinary ink.
use super::Paint;
use rune_highlights::Token;
use std::ops::Range;

type Pair = (u32, u32);
const PUNCTUATION: Pair = (0x636363, 0x636363);
const PARAMETER: Pair = (0x636363, 0xa3a3a3);
const KEYWORD: Pair = (0xd32a61, 0xff678d);
const ATTRIBUTE: Pair = (0x18a46c, 0x60d199);
const STORAGE: Pair = (0xa631be, 0xd568ea);
const FUNCTION: Pair = (0x693acf, 0x9d6afb);
const NAME: Pair = (0xd5901c, 0xffab16);
const STRING: Pair = (0x199f43, 0x5ecc71);

#[derive(Clone)]
pub(super) enum Ink {
    Plain,
    Whole(Pair),
    Runs(Vec<(Range<usize>, Pair)>),
}

impl Ink {
    pub(super) fn paint(&self, paint: &mut Paint, range: &Range<usize>) {
        match self {
            Self::Plain => {}
            Self::Whole(color) => paint.push(range.clone(), *color),
            Self::Runs(runs) => {
                for (part, color) in runs {
                    paint.push(part.clone(), *color);
                }
            }
        }
    }
}

type Native<'a> = &'a [(Range<usize>, Token)];

struct Sequence<'a> {
    source: &'a str,
    tokens: Native<'a>,
}

impl Sequence<'_> {
    fn text(&self, index: usize) -> &str {
        &self.source[self.tokens[index].0.clone()]
    }
    fn name(&self, index: usize) -> &str {
        self.tokens[index].1.name()
    }
    fn is(&self, index: usize, capture: &str, text: &str) -> bool {
        self.tokens.get(index).is_some()
            && self.name(index) == capture
            && self.text(index).trim_ascii() == text
    }
    fn contiguous(&self, first: usize, second: usize) -> bool {
        self.source[self.tokens[first].0.end..self.tokens[second].0.start]
            .trim_ascii()
            .is_empty()
    }
}

pub(super) fn colors(language: &str, source: &str, tokens: Native<'_>) -> Vec<Option<Ink>> {
    if !matches!(language, "svelte" | "vue" | "kotlin") {
        return Vec::new();
    }
    let sequence = Sequence { source, tokens };
    let mut output = vec![None; tokens.len()];
    match language {
        "svelte" => svelte(&sequence, &mut output),
        "vue" => vue(&sequence, &mut output),
        "kotlin" => kotlin(&sequence, &mut output),
        _ => unreachable!(),
    }
    output
}

fn block_keyword(text: &str) -> Option<Pair> {
    let (marker, body) = text.trim_ascii_end().split_at_checked(1)?;
    if !matches!(marker, "#" | "/" | ":" | "@") {
        return None;
    }
    match body {
        "const" if marker == "@" => Some(STORAGE),
        "if" | "else" | "else if" | "each" | "key" | "await" | "then" | "catch" | "snippet"
        | "html" | "render" | "debug" => Some(KEYWORD),
        _ => None,
    }
}

fn svelte(sequence: &Sequence<'_>, output: &mut [Option<Ink>]) {
    let mut in_tag = false;
    let mut opened = Vec::new();
    // The native grammar emits only the boundary braces as punctuation.special, even when
    // ordinary JS objects are nested inside. Adjacent boundaries may share a capture.
    let mut braces = Vec::new();
    for index in 0..sequence.tokens.len() {
        let text = sequence.text(index);
        let offset = sequence.tokens[index].0.start;
        match sequence.name(index) {
            "punctuation.bracket.html" => {
                for ch in text.chars() {
                    if ch == '<' {
                        in_tag = true;
                    } else if ch == '>' {
                        in_tag = false;
                    }
                }
            }
            "attribute" => {
                let assigned = sequence.is(index + 1, "punctuation.delimiter.html", "=");
                if let Some(runs) = svelte_directives(text, offset, assigned) {
                    output[index] = Some(Ink::Runs(runs));
                }
            }
            "punctuation.special"
                if text
                    .trim_ascii()
                    .bytes()
                    .all(|b| matches!(b, b'{' | b'}') || b.is_ascii_whitespace()) =>
            {
                for (at, ch) in text.char_indices() {
                    if ch == '{' {
                        // A block keyword must immediately follow this particular opening brace.
                        let next = index + 1;
                        let special = at + 1 == text.trim_ascii_end().len()
                            && sequence.tokens.get(next).is_some()
                            && sequence.name(next) == "keyword.control"
                            && sequence.contiguous(index, next);
                        let block = special
                            .then(|| block_keyword(sequence.text(next)))
                            .flatten();
                        let color = if block.is_some() {
                            PUNCTUATION
                        } else if in_tag
                            && !index.checked_sub(1).is_some_and(|previous| {
                                sequence.is(previous, "punctuation.delimiter.html", "=")
                            })
                        {
                            ATTRIBUTE
                        } else {
                            KEYWORD
                        };
                        opened.push((index, offset + at, color, block));
                    } else if ch == '}'
                        && let Some((start_index, start, color, block)) = opened.pop()
                    {
                        if let Some(keyword) = block {
                            let marker = start_index + 1;
                            let begin = sequence.tokens[marker].0.start;
                            let end = begin + sequence.text(marker).trim_ascii_end().len();
                            output[marker] = Some(Ink::Runs(vec![
                                (begin..begin + 1, PUNCTUATION),
                                (begin + 1..end, keyword),
                            ]));
                        }
                        braces.push((start_index, start, color));
                        braces.push((index, offset + at, color));
                    }
                }
            }
            _ => {}
        }
    }
    braces.sort_unstable_by_key(|&(index, at, _)| (index, at));
    let mut at = 0;
    while at < braces.len() {
        let index = braces[at].0;
        let end = at
            + braces[at..]
                .iter()
                .take_while(|&&(i, _, _)| i == index)
                .count();
        let offset = sequence.tokens[index].0.start;
        let mut runs = Vec::new();
        let mut next = at;
        for (relative, ch) in sequence.text(index).char_indices() {
            if !matches!(ch, '{' | '}') {
                continue;
            }
            let start = offset + relative;
            let color = if next < end && braces[next].1 == start {
                let color = braces[next].2;
                next += 1;
                color
            } else {
                PUNCTUATION
            };
            runs.push((start..start + 1, color));
        }
        output[index] = Some(Ink::Runs(runs));
        at = end;
    }
}

fn attr_name(value: &str) -> bool {
    let mut chars = value.trim_start_matches("--").chars();
    chars
        .next()
        .is_some_and(|ch| ch.is_alphabetic() || matches!(ch, '_' | '$'))
        && chars.all(|ch| ch.is_alphanumeric() || matches!(ch, '_' | '$' | '-'))
}

fn svelte_directives(
    text: &str,
    offset: usize,
    last_assigned: bool,
) -> Option<Vec<(Range<usize>, Pair)>> {
    if !text.contains(':') {
        return None;
    }
    let mut runs = Vec::new();
    let mut found = false;
    let mut at = 0;
    for word in text.split_ascii_whitespace() {
        let start = at + text[at..].find(word)?;
        at = start + word.len();
        let base = offset + start;
        let assigned = last_assigned && text[at..].trim_ascii().is_empty();
        let Some((prefix, rest)) = word.split_once(':') else {
            runs.push((base..base + word.len(), ATTRIBUTE));
            continue;
        };
        let prefix_ink = match prefix {
            "on" | "use" | "bind" | "transition" | "in" | "out" | "animate" => KEYWORD,
            "let" => STORAGE,
            "class" | "style" => ATTRIBUTE,
            _ => {
                runs.push((base..base + word.len(), ATTRIBUTE));
                continue;
            }
        };
        let mut modifiers = rest.split('|');
        let name = modifiers.next()?;
        if !attr_name(name) {
            return None;
        }
        let name_ink = match prefix {
            "on" | "transition" => STORAGE,
            "bind" if assigned && name == "this" => NAME,
            "bind" if assigned => STORAGE,
            "class" if assigned => ATTRIBUTE,
            "style" if assigned => PUNCTUATION,
            "use" | "in" | "out" | "animate" => FUNCTION,
            _ => PARAMETER,
        };
        found = true;
        let colon = base + prefix.len();
        let mut stop = colon + 1 + name.len();
        runs.extend([
            (base..colon, prefix_ink),
            (colon..colon + 1, PUNCTUATION),
            (colon + 1..stop, name_ink),
        ]);
        for modifier in modifiers {
            if modifier.is_empty()
                || !modifier
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_')
            {
                return None;
            }
            runs.extend([
                (stop..stop + 1, PUNCTUATION),
                (stop + 1..stop + 1 + modifier.len(), FUNCTION),
            ]);
            stop += 1 + modifier.len();
        }
    }
    found.then_some(runs)
}

fn vue(sequence: &Sequence<'_>, output: &mut [Option<Ink>]) {
    let mut index = 0;
    while index < sequence.tokens.len() {
        if sequence.is(index, "punctuation.special", "{{") {
            // The pinned renderer's Vue template interpolation paints its expression in
            // base foreground. Restrict the whole-expression treatment to a complete pair.
            if let Some(end) = (index + 1..sequence.tokens.len())
                .take_while(|&i| {
                    sequence.tokens[i].0.start - sequence.tokens[index].0.start <= 1024
                })
                .find(|&i| sequence.name(i) == "punctuation.special")
                .filter(|&i| sequence.is(i, "punctuation.special", "}}"))
            {
                output[index..=end].fill(Some(Ink::Plain));
                index = end + 1;
                continue;
            }
        } else if sequence.name(index) == "attribute"
            && (sequence.text(index).trim_ascii().starts_with([':', '@'])
                || sequence.text(index).trim_ascii().starts_with("v-"))
        {
            let first = index + 2;
            if sequence.is(index + 1, "punctuation.delimiter.html", "=")
                && sequence.tokens.get(first).is_some()
                && sequence.name(first) == "string"
            {
                let start = sequence.tokens[first].0.start;
                if let Some(quote @ ('"' | '\'')) = sequence.text(first).chars().next()
                    && let Some(relative) = sequence.source.as_bytes()[start + 1..]
                        .iter()
                        .take(1025)
                        .position(|&byte| byte == quote as u8)
                {
                    let closing = start + 1 + relative;
                    if let Some(end) = (first..sequence.tokens.len())
                        .take_while(|&i| sequence.tokens[i].0.start <= closing)
                        .find(|&i| sequence.tokens[i].0.end > closing)
                        && sequence.name(end) == "string"
                        && sequence.source[closing + 1..sequence.tokens[end].0.end]
                            .trim_ascii()
                            .is_empty()
                        && end > first
                    {
                        output[first..=end].fill(Some(Ink::Plain));
                        output[first] = Some(Ink::Runs(vec![(start..closing + 1, STRING)]));
                        index = end + 1;
                        continue;
                    }
                }
            }
        }
        index += 1;
    }
}

fn kotlin(sequence: &Sequence<'_>, output: &mut [Option<Ink>]) {
    let mut opened = Vec::new();
    for index in 0..sequence.tokens.len() {
        if sequence.is(index, "punctuation.special", "${") {
            opened.push(index);
        }
        if sequence.is(index, "punctuation.special", "}")
            && let Some(first) = opened.pop()
        {
            if sequence.tokens[index].0.end - sequence.tokens[first].0.start > 1024 {
                continue;
            }
            output[first] = Some(Ink::Whole(KEYWORD));
            output[index] = Some(Ink::Whole(KEYWORD));
            for (i, ink) in output.iter_mut().enumerate().take(index).skip(first + 1) {
                if (matches!(sequence.name(i), "variable" | "property")
                    && !sequence.text(i).trim_ascii().starts_with('$'))
                    || sequence.is(i, "punctuation.delimiter", ".")
                {
                    *ink = Some(Ink::Whole(PUNCTUATION));
                }
            }
        }
    }
}
