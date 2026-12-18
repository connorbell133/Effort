//! Refine only native captures whose own grammar supplies stable subranges. These rules do not
//! scan for code outside the token range, infer declarations from nearby source, or rewrite text.

use super::Paint;

const PUNCTUATION: (u32, u32) = (0x636363, 0x636363);
const STRING: (u32, u32) = (0x199f43, 0x5ecc71);
const ENTITY: (u32, u32) = (0xd5512f, 0xff855e);
const KEYWORD: (u32, u32) = (0xd32a61, 0xff678d);

/// True when the capture received a language-specific treatment instead of its generic color.
pub(super) fn refine(
    paint: &mut Paint,
    language: &str,
    capture: &str,
    text: &str,
    offset: usize,
    follows_html_equals: bool,
    color: Option<(u32, u32)>,
) -> bool {
    match (language, capture) {
        ("diff", "attribute") => {
            let Some(close) = hunk_close(text) else {
                return false;
            };
            // Shiki's diff grammar paints two at-signs at either boundary even for a combined
            // hunk. Coordinates (and any trailing section context) keep the base foreground.
            paint.push(offset..offset + 2, PUNCTUATION);
            paint.push(offset + close..offset + close + 2, PUNCTUATION);
        }
        ("html" | "jsx" | "tsx", "string.special") => {
            let Some(entity) = entity_at(text) else {
                return false;
            };
            if !text[entity.len..].trim_ascii().is_empty() {
                return false;
            }
            paint_entity(paint, offset, entity);
        }
        // The HTML lexer identifies complete attribute strings, including their entity text.
        // Restrict this rule to its HTML '=' capture; embedded JS/CSS strings are not attributes.
        ("html", "string") if follows_html_equals => attribute_string(paint, text, offset),
        // Each of these named captures includes a grammar-defined leading punctuation marker.
        // Keep the remaining capture's generic semantic color, including its original bytes.
        ("css", "selector.class" | "selector.id" | "selector.pseudo")
        | ("c" | "cpp", "preproc") => {
            let marker = match capture {
                "selector.class" => b'.',
                "selector.pseudo" => b':',
                _ => b'#',
            };
            let Some(color) = color else { return false };
            return leading_marker(paint, text, offset, marker, color);
        }
        ("yaml", "type") => {
            // The native type capture includes the anchor/alias sigil. TextMate colors the
            // name differently for a declaration and an alias reference.
            let (marker, name_color) = match text.as_bytes().first() {
                Some(b'&') => (b'&', (0xa631be, 0xd568ea)),
                Some(b'*') => (b'*', (0xd47628, 0xffa359)),
                _ => return false,
            };
            return leading_marker(paint, text, offset, marker, name_color);
        }
        ("markdown", "text.literal") => {
            // The inline-code capture can contain its matched backtick delimiters. A split
            // multiline capture keeps generic string ink, just as a split Rust string does.
            let value = text.trim_ascii_end();
            let start = value.bytes().take_while(|&byte| byte == b'`').count();
            let close = value.bytes().rev().take_while(|&byte| byte == b'`').count();
            if start == 0 || start != close || start + close >= value.len() {
                return false;
            }
            let end = value.len() - close;
            paint.push(offset..offset + start, PUNCTUATION);
            paint.push(offset + start..offset + end, STRING);
            paint.push(offset + end..offset + value.len(), PUNCTUATION);
        }
        // Rust's declaration capture contains both 'fn' and 'let'. Pierre distinguishes the
        // Rust function declaration keyword from its type/variable-declaration storage scopes.
        ("rust", "keyword.declaration") if text.trim_ascii_end() == "fn" => {
            paint.push(offset..offset + text.trim_ascii_end().len(), KEYWORD);
        }
        ("rust", "string") => {
            let Some((prefix, opening_end, closing, end)) = rust_delimiters(text) else {
                return false;
            };
            paint.push(offset..offset + prefix, STRING);
            paint.push(offset + prefix..offset + opening_end, PUNCTUATION);
            paint.push(offset + opening_end..offset + closing, STRING);
            paint.push(offset + closing..offset + end, PUNCTUATION);
        }
        _ => return false,
    }
    true
}

fn leading_marker(
    paint: &mut Paint,
    text: &str,
    offset: usize,
    marker: u8,
    color: (u32, u32),
) -> bool {
    let end = text.trim_ascii_end().len();
    let prefix = text.bytes().take_while(|&byte| byte == marker).count();
    if prefix == 0 || prefix >= end {
        return false;
    }
    paint.push(offset..offset + prefix, PUNCTUATION);
    paint.push(offset + prefix..offset + end, color);
    true
}

/// Unified or combined-diff hunk header: one '-' range per parent and one '+' range. An
/// optional trailing function/context description is outside the punctuation delimiters.
fn hunk_close(text: &str) -> Option<usize> {
    let markers = text.bytes().take_while(|byte| *byte == b'@').count();
    if markers < 2 || !text.as_bytes().get(markers)?.is_ascii_whitespace() {
        return None;
    }
    let close = markers + text[markers..].find("@@")?;
    if !text.as_bytes()[close - 1].is_ascii_whitespace()
        || text[close..]
            .bytes()
            .take_while(|byte| *byte == b'@')
            .count()
            != markers
    {
        return None;
    }
    let mut coordinates = text[markers..close].split_ascii_whitespace();
    for _ in 1..markers {
        if !coordinate(coordinates.next()?, '-') {
            return None;
        }
    }
    if !coordinate(coordinates.next()?, '+') || coordinates.next().is_some() {
        return None;
    }
    Some(close)
}

fn coordinate(value: &str, sign: char) -> bool {
    let Some(value) = value.strip_prefix(sign) else {
        return false;
    };
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|byte| byte.is_ascii_digit());
    match value.split_once(',') {
        Some((start, count)) => digits(start) && digits(count),
        None => digits(value),
    }
}

#[derive(Clone, Copy)]
struct Entity {
    len: usize,
    numeric: bool,
}

/// A semicolon-terminated named or numeric HTML character reference. Scan only ASCII syntax;
/// invalid or unfinished references keep the underlying native color, and no entity is decoded.
fn entity_at(text: &str) -> Option<Entity> {
    let bytes = text.as_bytes();
    if bytes.first() != Some(&b'&') {
        return None;
    }
    let mut at = 1;
    let numeric = bytes.get(at) == Some(&b'#');
    if numeric {
        at += 1;
        let hexadecimal = matches!(bytes.get(at), Some(b'x' | b'X'));
        if hexadecimal {
            at += 1;
        }
        let start = at;
        while bytes.get(at).is_some_and(|byte| {
            if hexadecimal {
                byte.is_ascii_hexdigit()
            } else {
                byte.is_ascii_digit()
            }
        }) {
            at += 1;
        }
        if at == start {
            return None;
        }
    } else {
        if !bytes.get(at)?.is_ascii_alphabetic() {
            return None;
        }
        while bytes.get(at).is_some_and(u8::is_ascii_alphanumeric) {
            at += 1;
        }
    }
    (bytes.get(at) == Some(&b';')).then_some(Entity {
        len: at + 1,
        numeric,
    })
}

fn paint_entity(paint: &mut Paint, offset: usize, entity: Entity) {
    let end = offset + entity.len;
    paint.push(offset..offset + 1, PUNCTUATION);
    if entity.numeric {
        // Pierre's numeric-reference scope includes its terminating semicolon.
        paint.push(offset + 1..end, ENTITY);
    } else {
        paint.push(offset + 1..end - 1, ENTITY);
        paint.push(end - 1..end, PUNCTUATION);
    }
}

fn attribute_string(paint: &mut Paint, text: &str, offset: usize) {
    let mut plain = 0;
    let mut search = 0;
    while let Some(relative) = text[search..].find('&') {
        let at = search + relative;
        if let Some(entity) = entity_at(&text[at..]) {
            paint.push(offset + plain..offset + at, STRING);
            paint_entity(paint, offset + at, entity);
            plain = at + entity.len;
            search = plain;
        } else {
            search = at + 1;
        }
        if paint.full() {
            return;
        }
    }
    paint.push(offset + plain..offset + text.len(), STRING);
}

/// Opening and closing delimiters of a complete Rust string/character capture. Byte/C-string
/// and raw-string prefixes keep string ink; their quotes/hashes get punctuation ink. Split
/// captures around escapes or across lines stay generic rather than guessing a lexical state.
fn rust_delimiters(text: &str) -> Option<(usize, usize, usize, usize)> {
    let value = text.trim_ascii_end();
    let bytes = value.as_bytes();
    let mut prefix = usize::from(matches!(bytes.first(), Some(b'b' | b'c')));
    let raw = bytes.get(prefix) == Some(&b'r');
    prefix += usize::from(raw);
    let hashes = if raw {
        bytes[prefix..]
            .iter()
            .take_while(|&&byte| byte == b'#')
            .count()
    } else {
        0
    };
    let opening_end = prefix + hashes + 1;
    let quote = *bytes.get(opening_end - 1)?;
    if !matches!(quote, b'"' | b'\'') || (raw && quote != b'"') {
        return None;
    }
    let closing = bytes.len().checked_sub(hashes + 1)?;
    if closing < opening_end
        || bytes[closing] != quote
        || !bytes[closing + 1..].iter().all(|&byte| byte == b'#')
    {
        return None;
    }
    if !raw
        && bytes[..closing]
            .iter()
            .rev()
            .take_while(|&&byte| byte == b'\\')
            .count()
            % 2
            != 0
    {
        return None;
    }
    Some((prefix, opening_end, closing, bytes.len()))
}
