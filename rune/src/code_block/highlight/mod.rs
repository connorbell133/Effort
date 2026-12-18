//! Settled code fence ink, independent of the code-block frame and its state.
//!
//! The caller keeps the original source, key, font, wrapping, and Copy payload, and passes the
//! returned spans to `El::color_spans_shared`. No lexer is invoked for an unfinished fence.
//! Native only: the browser variant of the pinned lexer can fetch its Wasm module.

#![cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]

use std::collections::VecDeque;
use std::ops::Range;
use std::rc::Rc;

use rune::{Color, ColorSpan};
use rune_highlights::{Highlighter, Lang, Token};

mod boundaries;
mod contexts;
mod declarations;
mod references;
mod relex;
#[cfg(test)]
mod tests;

/// The synchronous bounds used by the pinned Rune Kit widget highlighter. Oversized sources
/// draw only a complete-line prefix in color; all other bytes remain the caller's original text.
const MAX_SOURCE: usize = 128 * 1024;
const MAX_SPANS: usize = 32 * 1024;
// A transcript can lay out multiple fences in one frame. Bound the cache independently of
// the number of messages and workers while retaining the most recently painted sources.
const MAX_CACHED: usize = 8;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Theme {
    Light,
    Dark,
}

/// Reuses the native lexer's memory and a bounded set of settled sources' two paint palettes.
/// No block identity or asynchronous request state is needed: a call only paints its own bytes.
#[derive(Default)]
pub struct Painter {
    lexer: Highlighter,
    recent: VecDeque<Cached>,
}

struct Cached {
    language: Lang,
    source: Box<str>,
    colors: Colors,
}

struct Colors {
    light: Rc<[ColorSpan]>,
    dark: Rc<[ColorSpan]>,
}

/// A bounded pair of paint buffers. Boundary refinements can split one native range into
/// several runs, so cap the *output* as well as the original token count.
#[derive(Default)]
struct Paint {
    light: Vec<ColorSpan>,
    dark: Vec<ColorSpan>,
}

impl Paint {
    fn push(&mut self, range: Range<usize>, pair: (u32, u32)) {
        if range.is_empty() || self.full() {
            return;
        }
        self.light.push(ColorSpan::new(
            range.start as u32,
            range.end as u32,
            Color::srgb(pair.0),
        ));
        self.dark.push(ColorSpan::new(
            range.start as u32,
            range.end as u32,
            Color::srgb(pair.1),
        ));
    }

    fn full(&self) -> bool {
        self.light.len() >= MAX_SPANS
    }
}

impl Colors {
    fn get(&self, theme: Theme) -> Rc<[ColorSpan]> {
        Rc::clone(match theme {
            Theme::Light => &self.light,
            Theme::Dark => &self.dark,
        })
    }
}

impl Painter {
    /// Byte ranges of the original source, with color as their only style. Keep the text plain
    /// until the parser has a complete fence, or whenever the lexer cannot produce a valid result.
    pub fn spans(
        &mut self,
        tag: &str,
        source: &str,
        settled: bool,
        theme: Theme,
    ) -> Rc<[ColorSpan]> {
        if !settled {
            return Rc::from([]);
        }
        let Some(language) = supported_language(tag) else {
            return Rc::from([]);
        };
        if let Some(index) = self
            .recent
            .iter()
            .position(|cached| cached.language == language && cached.source.as_ref() == source)
        {
            let cached = self.recent.remove(index).expect("matching cache entry");
            let spans = cached.colors.get(theme);
            self.recent.push_back(cached);
            return spans;
        }
        let prefix = colored_prefix(source);
        if prefix.is_empty() {
            return Rc::from([]);
        }
        let (tokens, provisional) = self.lexer.highlight_checked(language, prefix);
        // A native lexer trap is provisional. Do not retain it as the settled result.
        if provisional {
            return Rc::from([]);
        }
        let Some(colors) = paint_colors(language, prefix, tokens, &mut self.lexer) else {
            return Rc::from([]);
        };
        let spans = colors.get(theme);
        // Avoid retaining an unbounded source for a cache hit on a partly colored fence.
        if source.len() <= MAX_SOURCE {
            if self.recent.len() == MAX_CACHED {
                self.recent.pop_front();
            }
            self.recent.push_back(Cached {
                language,
                source: source.into(),
                colors,
            });
        }
        spans
    }
}

/// Selected native grammars and their shared Shiki aliases. Keep aliases grouped by native
/// grammar (including JSONC, whose Shiki grammar is distinct from JSON). The offline registry
/// test verifies every selected tag and requires a fixture for every enabled Shiki grammar.
const LANGUAGES: &[&[&str]] = &[
    &["rust", "rs"],
    &["typescript", "ts", "cts", "mts"],
    &["bash", "sh", "shell", "shellscript", "zsh"],
    &["json", "jsonc"],
    &["html"],
    &["diff"],
    &["python", "py"],
    &["javascript", "js", "cjs", "mjs"],
    &["jsx"],
    &["tsx"],
    &["css"],
    &["go"],
    &["c"],
    &["cpp", "c++"],
    &["sql"],
    &["yaml", "yml"],
    &["markdown", "md"],
    &["toml"],
    &["xml"],
    &["docker", "dockerfile"],
    &["lua"],
    &["ruby", "rb"],
    &["java"],
    &["kotlin", "kt", "kts"],
    &["swift"],
    &["csharp", "cs", "c#"],
    &["powershell", "ps", "ps1", "pwsh"],
    &["graphql", "gql"],
    &["php"],
    &["json5"],
    &["jsonl"],
    &["terraform", "tf", "tfvars"],
    &["cmake"],
    &["proto", "protobuf"],
    &["nix"],
    &["zig"],
    &["r"],
    &["vue"],
    &["svelte"],
    &["wgsl"],
];

/// Strict, case-insensitive tag selection. Other languages remain plain, including native-only
/// aliases and shared tags that refer to different grammars. Never request auto detection.
pub(super) fn supported_language(tag: &str) -> Option<Lang> {
    LANGUAGES
        .iter()
        .copied()
        .flatten()
        .any(|alias| tag.eq_ignore_ascii_case(alias))
        .then(|| Lang::from_name(tag))
        .flatten()
}

fn colored_prefix(source: &str) -> &str {
    if source.len() <= MAX_SOURCE {
        return source;
    }
    // A newline is always a UTF-8 boundary, including in CRLF input. Keep any discarded tail
    // in the original text element; this is a paint limit only.
    let end = source.as_bytes()[..MAX_SOURCE]
        .iter()
        .rposition(|&byte| byte == b'\n')
        .map_or(0, |end| end + 1);
    &source[..end]
}

fn paint_colors(
    language: Lang,
    source: &str,
    tokens: Vec<(std::ops::Range<usize>, Token)>,
    lexer: &mut Highlighter,
) -> Option<Colors> {
    let mut paint = Paint::default();
    let mut previous_end = 0;
    let tokens = &tokens[..tokens.len().min(MAX_SPANS)];
    for (range, _) in tokens {
        if range.start < previous_end
            || range.start >= range.end
            || !source.is_char_boundary(range.start)
            || !source.is_char_boundary(range.end)
        {
            return None;
        }
        previous_end = range.end;
    }
    let declaration_colors = declarations::colors(language.name(), source, tokens);
    let context_colors = contexts::colors(language.name(), source, tokens);
    let reference_colors = references::colors(language.name(), source, tokens);
    let mut relexer = relex::Relexer::new(lexer);
    let mut toml_table_end = 0;
    for (index, (range, token)) in tokens.iter().enumerate() {
        let name = token.name();
        let value = &source[range.clone()];
        if language.name() == "toml" && index >= toml_table_end {
            toml_table_end = boundaries::toml_table_end(source, tokens, index).unwrap_or(index);
        }
        let before = index.checked_sub(1).map(|i| {
            let (other, token) = &tokens[i];
            boundaries::Neighbor {
                name: token.name(),
                text: &source[other.clone()],
                gap: &source[other.end..range.start],
            }
        });
        let after = tokens
            .get(index + 1)
            .map(|(other, token)| boundaries::Neighbor {
                name: token.name(),
                text: &source[other.clone()],
                gap: &source[range.end..other.start],
            });
        if let Some(ink) = context_colors.get(index).and_then(Option::as_ref) {
            ink.paint(&mut paint, range);
            if paint.full() {
                break;
            }
            continue;
        }
        if let Some(ink) = declaration_colors.get(index).copied().flatten() {
            if let Some(pair) = ink.color() {
                paint.push(range.clone(), pair);
            }
            if paint.full() {
                break;
            }
            continue;
        }
        if let Some(ink) = reference_colors.get(index).and_then(Option::as_ref) {
            ink.paint(&mut paint, range);
            if paint.full() {
                break;
            }
            continue;
        }
        let pair = pierre_color(language, name);
        let neighbors = boundaries::Neighbors {
            before,
            after,
            toml_table: index < toml_table_end,
            const_before_comment: name == "variable"
                && matches!(language.name(), "typescript" | "javascript" | "tsx" | "jsx")
                && boundaries::const_before_comment(source, tokens, index),
        };
        if !relexer.refine(&mut paint, language, name, value, range.start, &neighbors)?
            && !boundaries::refine(
                &mut paint,
                language.name(),
                name,
                value,
                range.start,
                neighbors,
                pair,
            )
            && let Some(pair) = pair
        {
            paint.push(range.clone(), pair);
        }
        if paint.full() {
            break;
        }
    }
    Some(Colors {
        light: paint.light.into(),
        dark: paint.dark.into(),
    })
}

/// The renderer's Pierre Light/Dark token colors (theme 2.1.0). Native Highlights returns Zed
/// captures, which do not have TextMate's full context. Map their semantic categories to Pierre's
/// corresponding colors; unclassified text retains the caller's foreground.
fn pierre_color(language: Lang, token: &str) -> Option<(u32, u32)> {
    let language = language.name();
    let pair = match token {
        // Some shared capture names correspond to different TextMate scopes in these grammars.
        // These category-level choices are exercised by the offline grammar fixtures.
        "variable" | "type" if language == "python" => return None,
        "type.builtin" if language == "python" => (0x08c0ef, 0x08c0ef),
        "variable.special" if language == "python" => (0xd5901c, 0xffab16),
        "variable.parameter" | "punctuation.special" if language == "python" => {
            (0xd5a910, 0xffd452)
        }
        "constant.builtin" if language == "python" => (0x1ca1c7, 0x68cdf2),
        "keyword.operator" if matches!(language, "python" | "sql") => (0xd32a61, 0xff678d),
        "variable" | "boolean" | "punctuation.bracket" | "punctuation.delimiter"
            if language == "sql" =>
        {
            return None;
        }
        "variable" if language == "c" => return None,
        "type" | "namespace" if language == "cpp" => (0xd47628, 0xffa359),
        "keyword.declaration"
            if matches!(language, "go" | "c" | "lua" | "ruby" | "java" | "kotlin") =>
        {
            (0xd32a61, 0xff678d)
        }
        "namespace" if language == "go" => (0xa631be, 0xd568ea),
        "operator" if matches!(language, "go" | "c" | "cpp") => (0xd32a61, 0xff678d),
        "property" if language == "css" => (0x08c0ef, 0x08c0ef),
        "string.special" if language == "css" => (0xd5a910, 0xffd452),
        "property" if language == "yaml" => (0xd5512f, 0xff855e),
        "keyword" if language == "dockerfile" => (0x693acf, 0x9d6afb),
        // The locked Docker TextMate grammar has instruction names, comments, quoted strings,
        // and escapes. Shell functions, argument values, and JSON delimiters have base ink.
        "operator"
        | "variable"
        | "function"
        | "number"
        | "punctuation.bracket"
        | "punctuation.delimiter"
            if language == "dockerfile" =>
        {
            return None;
        }
        "constant" if language == "ruby" => (0xd5901c, 0xffab16),
        "operator" if matches!(language, "toml" | "lua" | "swift" | "graphql") => {
            (0x636363, 0x636363)
        }
        "constant" if language == "toml" => (0x1ca1c7, 0x68cdf2),
        "type.builtin" if matches!(language, "swift" | "php") => (0xd5901c, 0xffab16),
        "type.builtin" if language == "csharp" => (0xd32a61, 0xff678d),
        "punctuation.special" if matches!(language, "ruby" | "swift") => (0xd32a61, 0xff678d),
        "function" if language == "graphql" => (0xd47628, 0xffa359),
        "punctuation.bracket" if language == "kotlin" => return None,
        "punctuation.delimiter" if matches!(language, "kotlin" | "swift") => return None,
        "property.json_key" if language == "json5" => (0x199f43, 0x5ecc71),
        "number" if language == "json5" => (0xd5a910, 0xffd452),
        "constant.builtin" if matches!(language, "powershell" | "json5" | "jsonl") => {
            (0x1ca1c7, 0x68cdf2)
        }
        "string.special" if language == "toml" => (0xd5a910, 0xffd452),
        "function" if language == "cmake" => (0xd32a61, 0xff678d),
        "constant" | "number" | "punctuation.bracket" if language == "cmake" => return None,
        "boolean" if matches!(language, "cmake" | "zig") => (0xd32a61, 0xff678d),
        "keyword.declaration" if matches!(language, "proto" | "r" | "zig") => (0xd32a61, 0xff678d),
        "punctuation.bracket" if matches!(language, "proto" | "r" | "zig") => return None,
        "namespace" if language == "proto" => (0x199f43, 0x5ecc71),
        "property" if language == "nix" => (0x18a46c, 0x60d199),
        "function" | "variable" if language == "nix" => (0x636363, 0xa3a3a3),
        "operator" if language == "nix" => (0x636363, 0x636363),
        "operator" if matches!(language, "r" | "wgsl") => (0x636363, 0x636363),
        "function.definition" if language == "r" => (0xd47628, 0xffa359),
        "type.builtin" if language == "zig" => (0xd32a61, 0xff678d),
        "type" | "variable.parameter" if language == "zig" => (0xd47628, 0xffa359),
        "keyword.import" if language == "zig" => (0x693acf, 0x9d6afb),
        "punctuation.special" if language == "vue" => return None,
        "property" if matches!(language, "vue" | "svelte") => (0x08c0ef, 0x08c0ef),
        "comment" | "comment.doc" | "hint" => (0x737373, 0x737373),
        "keyword" | "keyword.control" | "keyword.import" | "preproc" | "emphasis" | "link_uri" => {
            (0xd32a61, 0xff678d)
        }
        "keyword.declaration"
        | "type"
        | "type.builtin"
        | "type.class"
        | "constructor"
        | "enum"
        | "tag.component.jsx" => (0xa631be, 0xd568ea),
        "function" | "function.definition" | "function.method" | "selector.id" | "link_text" => {
            (0x693acf, 0x9d6afb)
        }
        "variable" | "property" => (0xd47628, 0xffa359),
        "namespace" | "label" => (0xd5901c, 0xffab16),
        "variable.special"
        | "property.json_key"
        | "tag"
        | "tag.doctype"
        | "tag.jsx"
        | "title"
        | "punctuation.list_marker"
        | "diff.minus" => (0xd5512f, 0xff855e),
        // The diff lexer emits a whole hunk header as `attribute`, rather than an HTML
        // attribute. Pierre draws its delimiters gray and coordinates in the base foreground.
        "attribute" if language == "diff" => (0x636363, 0x636363),
        "attribute" | "attribute.jsx" | "selector.class" => (0x18a46c, 0x60d199),
        "string" | "string.special" | "string.special.symbol" | "text.literal" | "diff.plus" => {
            (0x199f43, 0x5ecc71)
        }
        "string.escape" => (0x16a994, 0x61d5c0),
        "constant" | "constant.builtin" | "emphasis.strong" => (0xd5a910, 0xffd452),
        "string.regex" => (0x17a5af, 0x64d1db),
        "boolean" | "number" => (0x1ca1c7, 0x68cdf2),
        "operator" | "keyword.operator" | "selector.pseudo" | "punctuation.delimiter.jsx" => {
            (0x08c0ef, 0x08c0ef)
        }
        "variable.parameter" => (0x636363, 0xa3a3a3),
        "punctuation" | "text.jsx" => (0x636363, 0x636363),
        name if name.starts_with("punctuation.") => (0x636363, 0x636363),
        _ => return None,
    };
    Some(pair)
}
