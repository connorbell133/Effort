//! Refine native captures whose grammar supplies stable subranges and immediate lexical context.
//! Neighboring captures distinguish direct bindings, table names and split string delimiters;
//! nothing here parses arbitrary surrounding source or rewrites it.

use rune_highlights::Token;
use std::ops::Range;

use super::Paint;

const PUNCTUATION: (u32, u32) = (0x636363, 0x636363);
const STRING: (u32, u32) = (0x199f43, 0x5ecc71);
const ENTITY: (u32, u32) = (0xd5512f, 0xff855e);
const KEYWORD: (u32, u32) = (0xd32a61, 0xff678d);
const NAME: (u32, u32) = (0xd5901c, 0xffab16);
const FUNCTION: (u32, u32) = (0x693acf, 0x9d6afb);
const VARIABLE: (u32, u32) = (0xd47628, 0xffa359);
const STORAGE: (u32, u32) = (0xa631be, 0xd568ea);
const NUMBER: (u32, u32) = (0x1ca1c7, 0x68cdf2);
const CONSTANT: (u32, u32) = (0xd5a910, 0xffd452);
const OPERATOR: (u32, u32) = (0x08c0ef, 0x08c0ef);

pub(super) struct Neighbor<'a> {
    pub name: &'static str,
    pub text: &'a str,
    pub gap: &'a str,
}

impl Neighbor<'_> {
    fn same_line(&self) -> bool {
        !self.gap.contains(['\n', '\r']) && self.gap.trim_ascii().is_empty()
    }

    fn escape(&self) -> bool {
        self.name == "string.escape" && self.gap.is_empty()
    }
}

pub(super) struct Neighbors<'a> {
    pub before: Option<Neighbor<'a>>,
    pub after: Option<Neighbor<'a>>,
    pub toml_table: bool,
    pub const_before_comment: bool,
}

/// True when the capture received a language-specific treatment instead of its generic color.
pub(super) fn refine(
    paint: &mut Paint,
    language: &str,
    capture: &str,
    text: &str,
    offset: usize,
    neighbors: Neighbors<'_>,
    color: Option<(u32, u32)>,
) -> bool {
    match (language, capture) {
        // The reference distinguishes assignments (including Go's split := capture) from
        // arithmetic and comparisons. A standalone colon, such as a label, is still punctuation.
        ("go", "operator")
            if matches!(
                text.trim_ascii(),
                "=" | "+="
                    | "-="
                    | "*="
                    | "/="
                    | "%="
                    | "&="
                    | "|="
                    | "^="
                    | "<<="
                    | ">>="
                    | "&^="
                    | ":="
            ) =>
        {
            paint.push(offset..offset + text.len(), NAME);
        }
        ("go", "punctuation.delimiter")
            if text == ":"
                && neighbors.after.as_ref().is_some_and(|next| {
                    next.name == "operator"
                        && next.gap.is_empty()
                        && next.text.trim_ascii_end() == "="
                }) =>
        {
            paint.push(offset..offset + text.len(), NAME);
        }
        ("go", "operator")
            if matches!(text.trim_ascii(), "==" | "!=" | "&&" | "||" | "++" | "--") =>
        {
            paint.push(offset..offset + text.len(), OPERATOR);
        }
        ("css", "number") => return css_dimensions(paint, text, offset),
        ("nix", "string") => return nix_complete_strings(paint, text, offset),
        ("nix", "property")
            if neighbors.before.as_ref().is_some_and(|previous| {
                previous.name == "punctuation.delimiter"
                    && previous.text == "."
                    && previous.gap.is_empty()
            }) =>
        {
            paint.push(offset..offset + text.len(), (0x636363, 0xa3a3a3));
        }

        ("php", "preproc") => return php_delimiters(paint, text, offset),
        ("php", "variable") => return leading_marker(paint, text, offset, b'$', VARIABLE),
        ("php", "operator") if matches!(text.trim_ascii_end(), "." | ".=" | "->") => {
            paint.push(offset..offset + text.len(), PUNCTUATION);
        }
        ("php", "number")
            if text.starts_with('.') && text.as_bytes().get(1).is_some_and(u8::is_ascii_digit) =>
        {
            paint.push(offset..offset + 1, PUNCTUATION);
            paint.push(offset + 1..offset + text.len(), NUMBER);
        }
        ("ruby", "string.special.symbol") => return ruby_symbol(paint, text, offset),
        // Named Ruby instance, class and global variables have separately styled
        // sigils in the reference grammar. Leave special/Unicode names to the
        // existing capture when the ordinary ASCII identifier is not present.
        ("ruby", "variable.special") => {
            let value = text.trim_ascii_end();
            let (marker, name) = match value.as_bytes().first() {
                Some(b'@') => (b'@', value.strip_prefix("@@").unwrap_or(&value[1..])),
                Some(b'$') => (b'$', &value[1..]),
                _ => return false,
            };
            if !symbol_name(name) {
                return false;
            }
            return leading_marker(paint, text, offset, marker, VARIABLE);
        }
        // The CMake reference keeps a quoted expansion entirely in string ink.
        // Require both adjacent native quote captures; an unquoted expansion
        // has different lexical context and must keep its existing color.
        ("cmake", "variable")
            if text
                .strip_prefix("${")
                .and_then(|name| name.strip_suffix('}'))
                .is_some_and(symbol_name)
                && neighbors.before.as_ref().is_some_and(|n| {
                    n.name == "string" && n.gap.is_empty() && n.text.starts_with('"')
                })
                && neighbors.after.as_ref().is_some_and(|n| {
                    n.name == "string" && n.gap.is_empty() && n.text.ends_with('"')
                }) =>
        {
            paint.push(offset..offset + text.len(), STRING);
        }
        ("cpp", "punctuation.delimiter") if text.contains("::") => {
            // The reference leaves namespace separators plain, even in a native range that
            // also contains other delimiters. Retain punctuation ink for those other bytes.
            let mut at = 0;
            for (start, marker) in text.match_indices("::") {
                paint.push(offset + at..offset + start, PUNCTUATION);
                at = start + marker.len();
            }
            paint.push(offset + at..offset + text.len(), PUNCTUATION);
        }
        ("markdown", "punctuation.bracket")
            if text == "]("
                && neighbors
                    .after
                    .as_ref()
                    .is_some_and(|next| next.name == "link_uri" && next.gap.is_empty()) =>
        {
            paint.push(offset..offset + 1, PUNCTUATION);
            paint.push(offset + 1..offset + 2, ENTITY);
        }
        ("markdown", "punctuation.bracket")
            if text == ")"
                && neighbors.before.as_ref().is_some_and(|previous| {
                    previous.name == "link_uri" && previous.gap.is_empty()
                }) =>
        {
            paint.push(offset..offset + 1, ENTITY);
        }
        ("svelte", "operator") if text.trim_ascii_end() == "=>" => {
            paint.push(offset..offset + text.len(), STORAGE);
        }
        ("zig", "variable.special") if text.trim_ascii_end() == "_" => {
            paint.push(offset..offset + text.len(), VARIABLE);
        }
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
        ("html", "string")
            if neighbors.before.as_ref().is_some_and(|n| {
                n.name == "punctuation.delimiter.html"
                    && n.text.trim_ascii() == "="
                    && n.gap.trim_ascii().is_empty()
            }) =>
        {
            attribute_string(paint, text, offset)
        }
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
        // The lexer identifies a simple variable immediately after a const declaration. It
        // recognizes its declaration delimiter. Complete flat patterns are handled separately.
        ("typescript" | "javascript" | "tsx" | "jsx" | "go" | "vue", "variable")
            if (neighbors.const_before_comment
                || neighbors.before.as_ref().is_some_and(|n| {
                    n.name == "keyword.declaration"
                        && n.text.trim_ascii() == "const"
                        && n.same_line()
                }))
                && neighbors.after.as_ref().is_some_and(|n| {
                    n.same_line()
                        && matches!(
                            (n.name, n.text.trim_ascii()),
                            ("operator", "=")
                                | ("punctuation.special" | "punctuation.delimiter", ":")
                                | (
                                    "keyword" | "keyword.control" | "keyword.operator",
                                    "in" | "of"
                                )
                        )
                }) =>
        {
            paint.push(offset..offset + text.len(), NAME);
        }
        // TextMate distinguishes the const storage modifier in assertions, enum declarations
        // and type parameters from the ordinary variable-declaration keyword.
        ("typescript" | "tsx", "keyword.declaration") => {
            return typescript_const_keyword(paint, text, offset, &neighbors, color);
        }
        ("powershell", "variable" | "variable.special" | "boolean" | "constant.builtin") => {
            let Some(color) = color else { return false };
            return powershell_variable(paint, capture, text, offset, color);
        }
        // The locked TextMate grammar distinguishes array/hashtable introducers from splats and
        // here-string markers. The native punctuation capture and opening bracket must adjoin.
        ("powershell", "punctuation.special")
            if text == "@"
                && neighbors.after.as_ref().is_some_and(|n| {
                    n.gap.is_empty()
                        && n.name == "punctuation.bracket"
                        && matches!(n.text.trim_ascii_end(), "(" | "{")
                }) =>
        {
            paint.push(offset..offset + 1, KEYWORD);
        }
        // TextMate includes the dot in a variable-member scope. Require the native variable or
        // property capture on its left and the property capture on its right.
        ("powershell", "punctuation.delimiter")
            if text == "."
                && neighbors.before.as_ref().is_some_and(|n| {
                    n.gap.is_empty()
                        && matches!(n.name, "variable" | "variable.special" | "property")
                        && n.text
                            .chars()
                            .next_back()
                            .is_some_and(|ch| !ch.is_whitespace())
                })
                && neighbors.after.as_ref().is_some_and(|n| {
                    n.gap.is_empty()
                        && n.name == "property"
                        && n.text.chars().next().is_some_and(|ch| !ch.is_whitespace())
                }) =>
        {
            paint.push(offset..offset + 1, (0xd47628, 0xffa359));
        }
        ("csharp", "keyword.declaration") => {
            let Some(color) = color else { return false };
            return csharp_declaration(paint, text, offset, color);
        }
        // TextMate's standalone @attribute rule applies to every name, even when the native
        // lexer coalesces several adjoining attributes into one capture.
        ("wgsl", "attribute") => {
            if text.trim_ascii().is_empty()
                || !text.split_ascii_whitespace().all(|word| {
                    word.strip_prefix('@').is_some_and(|name| {
                        !name.is_empty()
                            && name.bytes().all(|b| b.is_ascii_alphabetic() || b == b'_')
                    })
                })
            {
                return false;
            }
            for (at, _) in text.match_indices('@') {
                paint.push(offset + at..offset + at + 1, PUNCTUATION);
            }
        }
        ("wgsl", "keyword.declaration") if text.trim_ascii_end() == "fn" => {
            paint.push(offset..offset + text.len(), KEYWORD);
        }
        // WGSL's reference grammar gives the type-ascription colon foreground, and normal
        // assignment its own operator scope, independent of generic-angle and arrow punctuation.
        ("wgsl", "punctuation.delimiter") if text.trim_ascii_end() == ":" => {}
        ("wgsl", "operator") if text.trim_ascii_end() == "=" => {
            paint.push(offset..offset + text.len(), (0x08c0ef, 0x08c0ef));
        }
        ("swift", "keyword.declaration") if matches!(text.trim_ascii_end(), "let" | "var") => {
            paint.push(offset..offset + text.len(), KEYWORD);
        }
        // The typed Swift declaration grammar recognizes the declaration specifier and type,
        // while leaving the ordinary identifier between them in the base foreground.
        ("swift", "variable")
            if neighbors.before.as_ref().is_some_and(|n| {
                n.name == "keyword.declaration"
                    && matches!(n.text.trim_ascii(), "let" | "var")
                    && n.same_line()
            }) && neighbors.after.as_ref().is_some_and(|n| {
                n.name == "punctuation.delimiter" && n.text.trim_ascii() == ":" && n.same_line()
            }) => {}
        // Kotlin's generic code grammar leaves ordinary identifiers unstyled but explicitly
        // assigns string-escape variable ink to the dollar-prefixed interpolation capture.
        ("kotlin", "variable")
            if {
                let word = text.trim_ascii_end();
                word.chars()
                    .next()
                    .is_some_and(|ch| ch.is_alphabetic() || ch == '_')
                    && word.chars().all(|ch| ch.is_alphanumeric() || ch == '_')
            } => {}
        // The GraphQL variable-definition grammar gives a parameter scope to a dollar-name
        // before its type colon; references in argument values keep ordinary variable ink.
        ("graphql", "variable")
            if text.trim_ascii_end().strip_prefix('$').is_some_and(|name| {
                name.as_bytes()
                    .first()
                    .is_some_and(|b| b.is_ascii_alphabetic() || *b == b'_')
                    && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
            }) && neighbors.after.as_ref().is_some_and(|n| {
                n.name == "punctuation.delimiter" && n.text.trim_ascii() == ":" && n.same_line()
            }) =>
        {
            paint.push(offset..offset + text.len(), (0x636363, 0xa3a3a3));
        }
        // XML's entity rule has constant punctuation, distinct from HTML's gray delimiters.
        ("xml", "string.special") => return xml_entity(paint, text, offset),
        ("xml", "preproc") => return xml_processing_instruction(paint, text, offset).is_some(),
        // The Java reference treats local type inference and the lambda arrow
        // as storage syntax, and its receiver keyword as a named language value.
        ("java", "keyword.declaration" | "operator")
            if matches!(
                (capture, text.trim_ascii_end()),
                ("keyword.declaration", "var") | ("operator", "->")
            ) =>
        {
            paint.push(offset..offset + text.trim_ascii_end().len(), STORAGE);
        }
        ("java", "variable.special") if text.trim_ascii_end() == "this" => {
            paint.push(offset..offset + text.trim_ascii_end().len(), NAME);
        }
        // Java's object-type rule distinguishes capitalized type uses in declarations from
        // class/interface names and inherited-class scopes. Retain the native declaration
        // context and require the following declared name, rather than recoloring every type.
        ("java", "type")
            if text
                .trim_ascii_end()
                .as_bytes()
                .first()
                .is_some_and(|b| b.is_ascii_uppercase() || *b == b'_')
                && text
                    .trim_ascii_end()
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_')
                && neighbors.after.as_ref().is_some_and(|n| {
                    n.same_line() && matches!(n.name, "variable" | "function.definition")
                }) =>
        {
            paint.push(offset..offset + text.len(), NAME);
        }
        // C++ access specifiers are storage-type modifiers in the reference grammar, only
        // in the label-like declaration with a following colon.
        ("cpp", "keyword")
            if matches!(text.trim_ascii_end(), "public" | "protected" | "private")
                && neighbors.after.as_ref().is_some_and(|n| {
                    n.same_line() && n.name == "punctuation.delimiter" && n.text.trim_ascii() == ":"
                }) =>
        {
            paint.push(offset..offset + text.len(), (0xa631be, 0xd568ea));
        }
        ("csharp", "operator") if text.trim_ascii_end() == "=>" => {
            paint.push(offset..offset + text.len(), PUNCTUATION);
        }
        // Terraform's named-value reference scopes are ordinary read/write variables in
        // the locked grammar, even though the native lexer assigns them a special capture.
        ("terraform", "variable.special")
            if matches!(
                text.trim_ascii_end(),
                "var" | "local" | "module" | "data" | "path" | "terraform"
            ) =>
        {
            paint.push(offset..offset + text.len(), (0xd47628, 0xffa359));
        }
        // A single quoted HCL block label is captured by the reference block rule as an
        // enummember name, not a string value. Require its reserved block head and body opener.
        ("terraform", "string")
            if neighbors.before.as_ref().is_some_and(|n| {
                n.name == "keyword.declaration"
                    && matches!(
                        n.text.trim_ascii(),
                        "variable" | "output" | "module" | "provider" | "check"
                    )
                    && n.same_line()
            }) && neighbors.after.as_ref().is_some_and(|n| {
                n.name == "punctuation.bracket" && n.text.trim_ascii() == "{" && n.same_line()
            }) && text
                .trim_ascii_end()
                .strip_prefix('"')
                .and_then(|s| s.strip_suffix('"'))
                .is_some_and(|label| {
                    !label.is_empty()
                        && label
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
                }) =>
        {
            paint.push(
                offset..offset + text.trim_ascii_end().len(),
                (0xd47628, 0xffa359),
            );
        }
        ("toml", "property") => return toml_key(paint, text, offset, &neighbors),
        ("toml", "punctuation.delimiter")
            if neighbors.toml_table && text.trim_ascii_end() == "." => {}
        ("markdown", "text.literal") => {
            // The inline-code capture can contain its matched backtick delimiters. A split
            // multiline capture keeps generic string ink when the delimiters are incomplete.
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
        ("zig", "keyword.declaration") if text.trim_ascii_end() == "fn" => {
            paint.push(
                offset..offset + text.trim_ascii_end().len(),
                (0xa631be, 0xd568ea),
            );
        }
        ("python" | "rust", "operator") if text.trim_ascii_end() == "->" => {
            paint.push(offset..offset + text.len(), PUNCTUATION);
        }
        ("rust", "operator") if text.trim_ascii_end() == "+" => {
            paint.push(offset..offset + text.len(), PUNCTUATION);
        }
        ("python", "string") => return python_fstring_literal(paint, text, offset, &neighbors),
        ("rust", "string") => {
            let Some((prefix, opening_end, closing, end)) = rust_delimiters(text) else {
                return rust_split_string(paint, text, offset, &neighbors);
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

/// A direct const declaration may have complete intervening block comments. Only follow the
/// lexer-identified comments on the same line, and stop at the first other token.
pub(super) fn const_before_comment(
    source: &str,
    tokens: &[(Range<usize>, Token)],
    index: usize,
) -> bool {
    let mut start = tokens[index].0.start;
    let Some((_, previous)) = index.checked_sub(1).and_then(|i| tokens.get(i)) else {
        return false;
    };
    if previous.name() != "comment" {
        return false;
    }
    for (range, token) in tokens[..index].iter().rev() {
        let gap = &source[range.end..start];
        let text = &source[range.clone()];
        if gap.contains(['\n', '\r']) || !gap.trim_ascii().is_empty() || text.contains(['\n', '\r'])
        {
            return false;
        }
        if token.name() == "comment"
            && text.trim_ascii().starts_with("/*")
            && text.trim_ascii().ends_with("*/")
        {
            start = range.start;
            continue;
        }
        return token.name() == "keyword.declaration" && text.trim_ascii() == "const";
    }
    false
}

fn typescript_const_keyword(
    paint: &mut Paint,
    text: &str,
    offset: usize,
    neighbors: &Neighbors<'_>,
    color: Option<(u32, u32)>,
) -> bool {
    let value = text.trim_ascii_end();
    if value == "const" {
        let modifier = neighbors
            .before
            .as_ref()
            .is_some_and(|n| n.same_line() && n.name == "keyword" && n.text.trim_ascii() == "as")
            || (neighbors.before.as_ref().is_some_and(|n| {
                n.same_line() && n.name == "operator" && n.text.trim_ascii() == "<"
            }) && neighbors
                .after
                .as_ref()
                .is_some_and(|n| n.same_line() && n.name == "type"))
            || neighbors.after.as_ref().is_some_and(|n| {
                n.same_line() && n.name == "keyword.declaration" && n.text.trim_ascii() == "enum"
            });
        if modifier {
            paint.push(offset..offset + value.len(), KEYWORD);
            return true;
        }
    } else if value.split_ascii_whitespace().eq(["const", "enum"]) {
        let Some(color) = color else { return false };
        paint.push(offset..offset + "const".len(), KEYWORD);
        paint.push(
            offset + value.len() - "enum".len()..offset + value.len(),
            color,
        );
        return true;
    }
    false
}

fn xml_entity(paint: &mut Paint, text: &str, offset: usize) -> bool {
    let value = text.trim_ascii_end();
    let Some(body) = value.strip_prefix('&').and_then(|s| s.strip_suffix(';')) else {
        return false;
    };
    let valid = if let Some(hex) = body.strip_prefix("#x") {
        !hex.is_empty() && hex.bytes().all(|b| b.is_ascii_hexdigit())
    } else if let Some(decimal) = body.strip_prefix('#') {
        !decimal.is_empty() && decimal.bytes().all(|b| b.is_ascii_digit())
    } else {
        body.as_bytes()
            .first()
            .is_some_and(|b| b.is_ascii_alphabetic() || matches!(*b, b'_' | b':'))
            && body
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b':' | b'-' | b'.'))
    };
    if !valid {
        return false;
    }
    let end = offset + value.len();
    let delimiter = (0xd5a910, 0xffd452);
    paint.push(offset..offset + 1, delimiter);
    paint.push(offset + 1..end - 1, ENTITY);
    paint.push(end - 1..end, delimiter);
    true
}

/// Only complete, attribute-style XML processing instructions have enough structure in a
/// single native preproc capture to reproduce the reference tag, attribute and quote scopes.
/// Validate the entire capture first; unfamiliar instruction content keeps its generic ink.
fn xml_processing_instruction(paint: &mut Paint, text: &str, offset: usize) -> Option<()> {
    let value = text.trim_ascii_end();
    let body = value.strip_prefix("<?")?.strip_suffix("?>")?;
    let bytes = body.as_bytes();
    let mut at = bytes.iter().take_while(|b| **b == b' ').count();
    let target = at;
    while bytes
        .get(at)
        .is_some_and(|b| b.is_ascii_alphanumeric() || matches!(*b, b'_' | b'-'))
    {
        at += 1;
    }
    if at == target {
        return None;
    }
    let mut runs = vec![(0..2, PUNCTUATION), (target + 2..at + 2, ENTITY)];
    while at < bytes.len() {
        let gap = at;
        while bytes.get(at) == Some(&b' ') {
            at += 1;
        }
        if at == bytes.len() {
            break;
        }
        if at == gap || runs.len() >= super::MAX_SPANS {
            return None;
        }
        let name = at;
        while bytes
            .get(at)
            .is_some_and(|b| b.is_ascii_alphabetic() || *b == b'-')
        {
            at += 1;
        }
        if at == name {
            return None;
        }
        runs.push((name + 2..at + 2, (0x18a46c, 0x60d199)));
        while bytes.get(at) == Some(&b' ') {
            at += 1;
        }
        if bytes.get(at) != Some(&b'=') {
            return None;
        }
        runs.push((at + 2..at + 3, PUNCTUATION));
        at += 1;
        while bytes.get(at) == Some(&b' ') {
            at += 1;
        }
        let quote = *bytes.get(at)?;
        if !matches!(quote, b'\'' | b'"') {
            return None;
        }
        let end = at + 1 + bytes[at + 1..].iter().position(|b| *b == quote)?;
        if bytes[at + 1..end].contains(&b'&') {
            return None;
        }
        runs.push((at + 2..end + 3, STRING));
        at = end + 1;
    }
    runs.push((value.len() - 2..value.len(), PUNCTUATION));
    for (range, color) in runs {
        paint.push(offset + range.start..offset + range.end, color);
    }
    Some(())
}

// The locked PowerShell TextMate grammar assigns these names to support.variable.automatic
// (ordinary foreground in both Pierre themes), distinct from its constant and language scopes.
const POWERSHELL_AUTOMATIC: &[&str] = &[
    "_",
    "?",
    "$",
    "^",
    "args",
    "consolefilename",
    "event",
    "eventargs",
    "eventsubscriber",
    "foreach",
    "input",
    "lastexitcode",
    "matches",
    "myinvocation",
    "nestedpromptlevel",
    "profile",
    "psboundparameters",
    "pscmdlet",
    "psculture",
    "psdebugcontext",
    "psitem",
    "pscommandpath",
    "psscriptroot",
    "psuiculture",
    "pwd",
    "sender",
    "sourceargs",
    "sourceeventargs",
    "stacktrace",
    "switch",
    "this",
];

// TextMate variable.other.constant and variable.language groups have the same name ink;
// these sets also apply when the native lexer emits the less-specific variable capture.
const POWERSHELL_CONSTANT_OR_PREFERENCE: &[&str] = &[
    "error",
    "executioncontext",
    "host",
    "home",
    "pid",
    "pshome",
    "psversiontable",
    "shellid",
    "confirmpreference",
    "debugpreference",
    "erroractionpreference",
    "errorview",
    "formatenumerationlimit",
    "informationpreference",
    "logcommandhealthevent",
    "logcommandlifecycleevent",
    "logenginehealthevent",
    "logenginelifecycleevent",
    "logproviderhealthevent",
    "logproviderlifecycleevent",
    "maximumaliascount",
    "maximumdrivecount",
    "maximumerrorcount",
    "maximumfunctioncount",
    "maximumhistorycount",
    "maximumvariablecount",
    "ofs",
    "outputencoding",
    "psculture",
    "psdebugcontext",
    "psdefaultparametervalues",
    "psemailserver",
    "psitem",
    "psmoduleautoloadingpreference",
    "pssenderinfo",
    "pssessionapplicationname",
    "pssessionconfigurationname",
    "pssessionoption",
    "progresspreference",
    "verbosepreference",
    "warningpreference",
    "whatifpreference",
];

fn powershell_variable(
    paint: &mut Paint,
    capture: &str,
    text: &str,
    offset: usize,
    color: (u32, u32),
) -> bool {
    let value = text.trim_ascii_end();
    if matches!(capture, "variable" | "variable.special")
        && let Some(name) = value.strip_prefix('$')
    {
        if POWERSHELL_AUTOMATIC
            .iter()
            .any(|word| name.eq_ignore_ascii_case(word))
        {
            paint.push(offset..offset + 1, PUNCTUATION);
            return true;
        }
        // Named constant and language variables have the separate name ink. Retain the
        // previous conservative treatment for special names outside the automatic category.
        if POWERSHELL_CONSTANT_OR_PREFERENCE
            .iter()
            .any(|word| name.eq_ignore_ascii_case(word))
            || (capture == "variable.special"
                && name.starts_with(|ch: char| ch.is_ascii_alphabetic())
                && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'))
        {
            paint.push(offset..offset + 1, PUNCTUATION);
            paint.push(offset + 1..offset + value.len(), NAME);
            return true;
        }
    }
    if capture == "variable" {
        if let Some(name) = value.strip_prefix("${").and_then(|s| s.strip_suffix('}'))
            && !name.is_empty()
        {
            paint.push(offset..offset + 2, PUNCTUATION);
            powershell_variable_name(paint, name, offset + 2, color);
            paint.push(offset + value.len() - 1..offset + value.len(), PUNCTUATION);
            return true;
        }
        if let Some(name) = value.strip_prefix(['$', '@'])
            && powershell_scope(name).is_some()
        {
            paint.push(offset..offset + 1, PUNCTUATION);
            powershell_variable_name(paint, name, offset + 1, color);
            return true;
        }
        if let Some(name) = value.strip_prefix('@')
            && !name.is_empty()
            && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        {
            return leading_marker(paint, text, offset, b'@', color);
        }
    }
    leading_marker(paint, text, offset, b'$', color)
}

// Only the explicit scope modifiers in the reference grammar use keyword ink. Other drives
// such as env: retain the ordinary variable capture color.
fn powershell_scope(name: &str) -> Option<usize> {
    let (scope, rest) = name.split_once(':')?;
    let modifiers = ["global", "local", "private", "script", "using", "workflow"];
    (modifiers
        .iter()
        .any(|word| scope.eq_ignore_ascii_case(word))
        && !rest.is_empty())
    .then_some(scope.len())
}

fn powershell_variable_name(paint: &mut Paint, name: &str, offset: usize, color: (u32, u32)) {
    let scope = powershell_scope(name).unwrap_or(0);
    paint.push(offset..offset + scope, KEYWORD);
    paint.push(offset + scope..offset + name.len(), color);
}

// TextMate's C# storage-modifier rule. Native can coalesce several declaration keywords into a
// single capture (e.g. a modifier and a record declaration); paint their individual word ranges.
const CSHARP_MODIFIERS: &[&str] = &[
    "new",
    "public",
    "protected",
    "internal",
    "private",
    "abstract",
    "virtual",
    "override",
    "sealed",
    "static",
    "partial",
    "readonly",
    "volatile",
    "const",
    "extern",
    "async",
    "unsafe",
    "ref",
    "required",
    "file",
];

fn csharp_declaration(paint: &mut Paint, text: &str, offset: usize, color: (u32, u32)) -> bool {
    if !text
        .split_ascii_whitespace()
        .any(|word| CSHARP_MODIFIERS.contains(&word))
    {
        return false;
    }
    let mut start = offset;
    for piece in text.split_inclusive(|ch: char| ch.is_ascii_whitespace()) {
        let word = piece.trim_ascii_end();
        let ink = if CSHARP_MODIFIERS.contains(&word) {
            KEYWORD
        } else {
            color
        };
        paint.push(start..start + word.len(), ink);
        start += piece.len();
    }
    true
}

fn toml_key(paint: &mut Paint, text: &str, offset: usize, neighbors: &Neighbors<'_>) -> bool {
    let value = text.trim_ascii_end();
    if neighbors.toml_table {
        paint.push(offset..offset + value.len(), FUNCTION);
        return true;
    }
    let assignment = neighbors
        .after
        .as_ref()
        .is_some_and(|n| n.name == "operator" && n.text.trim_ascii() == "=" && n.same_line());
    // Shiki gives complete basic quoted keys base foreground and literal quoted keys property
    // ink. Our lexer provides the quotes within a property capture; escapes remain generic.
    if assignment && simple_quoted_key(value) {
        paint.push(offset..offset + 1, PUNCTUATION);
        if value.starts_with('\'') {
            paint.push(offset + 1..offset + value.len() - 1, (0xd47628, 0xffa359));
        }
        paint.push(offset + value.len() - 1..offset + value.len(), PUNCTUATION);
        return true;
    }
    false
}

fn simple_quoted_key(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() >= 2
        && matches!(bytes[0], b'\'' | b'"')
        && bytes[0] == bytes[bytes.len() - 1]
        && !bytes[1..bytes.len() - 1].contains(&bytes[0])
        && !bytes[1..bytes.len() - 1].contains(&b'\\')
}

/// Recognize TOML table headers from their complete lexer sequence, never from a partial capture
/// or an array value. Scanning starts only at a bracket capture at the beginning of a line, and
/// accepts alternating simple key and dot captures followed by matching table brackets.
pub(super) fn toml_table_end(
    source: &str,
    tokens: &[(Range<usize>, Token)],
    start: usize,
) -> Option<usize> {
    let (open, token) = &tokens[start];
    if token.name() != "punctuation.bracket" {
        return None;
    }
    let close = match source[open.clone()].trim_ascii() {
        "[" => "]",
        "[[" => "]]",
        _ => return None,
    };
    let gap = if start == 0 {
        &source[..open.start]
    } else {
        &source[tokens[start - 1].0.end..open.start]
    };
    if start != 0 && !gap.contains('\n') || !gap.trim_ascii().is_empty() {
        return None;
    }
    let mut want_key = true;
    let mut previous_end = open.end;
    for (index, (range, token)) in tokens.iter().enumerate().skip(start + 1) {
        let gap = &source[previous_end..range.start];
        let value = source[range.clone()].trim_ascii_end();
        if gap.contains(['\n', '\r']) || !gap.trim_ascii().is_empty() {
            return None;
        }
        if want_key {
            if token.name() != "property"
                || !(simple_quoted_key(value)
                    || !value.is_empty()
                        && value
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')))
            {
                return None;
            }
        } else if token.name() == "punctuation.bracket" && value.trim_ascii() == close {
            return Some(index);
        } else if token.name() != "punctuation.delimiter" || value != "." {
            return None;
        }
        previous_end = range.end;
        want_key = !want_key;
    }
    None
}

/// A native f-string opening capture retains its actual prefix. TextMate colors the storage
/// prefix separately and treats doubled braces as escapes. A literal chunk immediately after a
/// replacement-field delimiter has the same brace-escape scope.
fn python_fstring_literal(
    paint: &mut Paint,
    text: &str,
    offset: usize,
    neighbors: &Neighbors<'_>,
) -> bool {
    let continuation = neighbors
        .before
        .as_ref()
        .is_some_and(|n| n.name == "punctuation.special" && n.text == "}" && n.gap.is_empty());
    let mut start = 0;
    if !continuation {
        if neighbors.before.as_ref().is_some_and(|n| {
            n.gap.is_empty() && matches!(n.name, "string" | "string.escape" | "punctuation.special")
        }) {
            return false;
        }
        let prefix = text.bytes().take_while(u8::is_ascii_alphabetic).count();
        if !matches!(text.as_bytes().get(prefix), Some(b'\'' | b'"'))
            || !["f", "fr", "rf"]
                .iter()
                .any(|value| text[..prefix].eq_ignore_ascii_case(value))
        {
            return false;
        }
        paint.push(offset..offset + prefix, (0xa631be, 0xd568ea));
        start = prefix;
    }
    let mut plain = start;
    let bytes = text.as_bytes();
    while start + 1 < bytes.len() {
        if matches!(&bytes[start..start + 2], b"{{" | b"}}") {
            paint.push(offset + plain..offset + start, STRING);
            paint.push(offset + start..offset + start + 2, (0x16a994, 0x61d5c0));
            start += 2;
            plain = start;
        } else {
            start += 1;
        }
        if paint.full() {
            return true;
        }
    }
    paint.push(offset + plain..offset + text.len(), STRING);
    true
}

/// A Rust string capture split at an adjacent escape has explicit lexer boundaries. Paint only
/// the opening or closing quote on the edge of that capture; do not infer multiline/raw state.
fn rust_split_string(
    paint: &mut Paint,
    text: &str,
    offset: usize,
    neighbors: &Neighbors<'_>,
) -> bool {
    let before_escape = neighbors.before.as_ref().is_some_and(Neighbor::escape);
    let after_escape = neighbors.after.as_ref().is_some_and(Neighbor::escape);
    if after_escape && !before_escape {
        let bytes = text.as_bytes();
        let prefix = usize::from(matches!(bytes.first(), Some(b'b' | b'c')));
        if matches!(bytes.get(prefix), Some(b'"' | b'\'')) {
            paint.push(offset..offset + prefix, STRING);
            paint.push(offset + prefix..offset + prefix + 1, PUNCTUATION);
            paint.push(offset + prefix + 1..offset + text.len(), STRING);
            return true;
        }
    }
    if before_escape && !after_escape {
        let value = text.trim_ascii_end();
        if matches!(value.as_bytes().last(), Some(b'"' | b'\'')) {
            let closing = value.len() - 1;
            let escaped = value.as_bytes()[..closing]
                .iter()
                .rev()
                .take_while(|&&b| b == b'\\')
                .count()
                % 2
                != 0;
            if !escaped {
                paint.push(offset..offset + closing, STRING);
                paint.push(offset + closing..offset + value.len(), PUNCTUATION);
                return true;
            }
        }
    }
    false
}

/// The native CSS lexer can merge consecutive complete dimensions into a single numeric capture.
/// Split only the reference grammar's recognized unit suffixes after complete decimal numbers.
fn nix_complete_strings(paint: &mut Paint, text: &str, offset: usize) -> bool {
    let mut ranges = Vec::new();
    let mut at = 0;
    while at < text.len() {
        at += text[at..]
            .bytes()
            .take_while(u8::is_ascii_whitespace)
            .count();
        if at == text.len() {
            break;
        }
        let Some(rest) = text[at..].strip_prefix('"') else {
            return false;
        };
        let Some(end) = rest.find('"') else {
            return false;
        };
        if rest[..end].contains('\\') || rest[..end].contains("${") {
            return false;
        }
        let stop = at + 1 + end;
        ranges.push((at, stop));
        at = stop + 1;
    }
    for (start, stop) in ranges {
        paint.push(offset + start..offset + start + 1, PUNCTUATION);
        paint.push(offset + start + 1..offset + stop, STRING);
        paint.push(offset + stop..offset + stop + 1, PUNCTUATION);
    }
    true
}

fn css_dimensions(paint: &mut Paint, text: &str, offset: usize) -> bool {
    let mut runs = Vec::new();
    let mut found_unit = false;
    let mut at = 0;
    let bytes = text.as_bytes();
    while at < bytes.len() {
        while bytes.get(at).is_some_and(u8::is_ascii_whitespace) {
            at += 1;
        }
        if at == bytes.len() {
            break;
        }
        let start = at;
        while bytes
            .get(at)
            .is_some_and(|byte| !byte.is_ascii_whitespace())
        {
            at += 1;
        }
        let word = &text[start..at];
        if !word.is_ascii() || runs.len() >= super::MAX_SPANS {
            return false;
        }
        let Some(number) = css_number_end(word.as_bytes()) else {
            return false;
        };
        let unit = &word[number..];
        if !unit.is_empty()
            && !matches!(
                unit.to_ascii_lowercase().as_str(),
                "%" | "deg"
                    | "grad"
                    | "rad"
                    | "turn"
                    | "hz"
                    | "khz"
                    | "ch"
                    | "cm"
                    | "em"
                    | "ex"
                    | "fr"
                    | "in"
                    | "mm"
                    | "mozmm"
                    | "pc"
                    | "pt"
                    | "px"
                    | "q"
                    | "rem"
                    | "rch"
                    | "rex"
                    | "rlh"
                    | "ic"
                    | "ric"
                    | "rcap"
                    | "vh"
                    | "vw"
                    | "vb"
                    | "vi"
                    | "svh"
                    | "svw"
                    | "svb"
                    | "svi"
                    | "dvh"
                    | "dvw"
                    | "dvb"
                    | "dvi"
                    | "lvh"
                    | "lvw"
                    | "lvb"
                    | "lvi"
                    | "vmax"
                    | "vmin"
                    | "cqw"
                    | "cqi"
                    | "cqh"
                    | "cqb"
                    | "cqmin"
                    | "cqmax"
                    | "dpi"
                    | "dpcm"
                    | "dppx"
                    | "s"
                    | "ms"
            )
        {
            return false;
        }
        found_unit |= !unit.is_empty();
        runs.push((start, start + number, at));
    }
    if !found_unit {
        return false;
    }
    for (start, number, end) in runs {
        paint.push(offset + start..offset + number, NUMBER);
        paint.push(offset + number..offset + end, ENTITY);
    }
    true
}

fn css_number_end(bytes: &[u8]) -> Option<usize> {
    let mut at = usize::from(matches!(bytes.first(), Some(b'+' | b'-')));
    let integer = at;
    while bytes.get(at).is_some_and(u8::is_ascii_digit) {
        at += 1;
    }
    let integer_digits = at - integer;
    if bytes.get(at) == Some(&b'.') {
        at += 1;
        let fraction = at;
        while bytes.get(at).is_some_and(u8::is_ascii_digit) {
            at += 1;
        }
        if at == fraction {
            return None;
        }
    } else if integer_digits == 0 {
        return None;
    }
    if matches!(bytes.get(at), Some(b'e' | b'E')) {
        let exponent = at + 1;
        let digits = exponent + usize::from(matches!(bytes.get(exponent), Some(b'+' | b'-')));
        let mut end = digits;
        while bytes.get(end).is_some_and(u8::is_ascii_digit) {
            end += 1;
        }
        if end > digits {
            at = end;
        }
    }
    Some(at)
}

fn php_delimiters(paint: &mut Paint, text: &str, offset: usize) -> bool {
    let value = text.trim_ascii_end();
    match value.to_ascii_lowercase().as_str() {
        "<?php" => {
            paint.push(offset..offset + 1, OPERATOR);
            paint.push(offset + 1..offset + 2, KEYWORD);
            paint.push(offset + 2..offset + value.len(), CONSTANT);
        }
        "<?=" => {
            paint.push(offset..offset + 1, OPERATOR);
            paint.push(offset + 1..offset + 2, KEYWORD);
            paint.push(offset + 2..offset + value.len(), OPERATOR);
        }
        "?>" => {
            paint.push(offset..offset + 1, KEYWORD);
            paint.push(offset + 1..offset + 2, OPERATOR);
        }
        _ => return false,
    }
    true
}

fn ruby_symbol(paint: &mut Paint, text: &str, offset: usize) -> bool {
    let value = text.trim_ascii_end();
    if let Some(word) = value.strip_suffix(':')
        && symbol_name(word)
    {
        paint.push(offset..offset + word.len(), NUMBER);
        paint.push(offset + word.len()..offset + value.len(), CONSTANT);
    } else if let Some(word) = value.strip_prefix(':') {
        if symbol_name(word) {
            paint.push(offset..offset + 1, CONSTANT);
            paint.push(offset + 1..offset + value.len(), OPERATOR);
        } else if let Some(quote @ ('"' | '\'')) = word.chars().next()
            && let Some(name) = word
                .strip_prefix(quote)
                .and_then(|word| word.strip_suffix(quote))
            && symbol_name(name)
        {
            paint.push(offset..offset + 2, PUNCTUATION);
            paint.push(offset + 2..offset + value.len() - 1, NUMBER);
            paint.push(offset + value.len() - 1..offset + value.len(), PUNCTUATION);
        } else {
            return false;
        }
    } else {
        return false;
    }
    true
}

fn symbol_name(value: &str) -> bool {
    let mut chars = value.chars();
    chars
        .next()
        .is_some_and(|ch| ch.is_ascii_alphabetic() || ch == '_')
        && chars.all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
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
/// captures are handled separately only when an adjacent escape identifies a lexical boundary.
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
