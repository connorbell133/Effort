//! `MarkdownCodeBlock` and its frame, measured from the renderer (`chat/MarkdownCodeBlock.tsx`
//! and `.chat-markdown-codeblock` in `index.css`). Settled fences use native syntax ink.
//! Run and HTML preview are not drawn.

use rune::tok::{Family, TextStyle};
use rune::{El, Tx, col, icon, row, text};

use super::{Part, parts};
use crate::Shell;
use crate::model::{Target, encode_key};
use crate::theme::{self, Palette};

/// The header's `font-mono text-2xs`.
const TITLE: TextStyle = TextStyle::new(11.0, 400.0).lh(16.0).family(Family::Mono);
/// `.chat-markdown pre`'s `margin: 0.65rem 0`, between blocks and the text around them.
const BLOCK_GAP: f32 = 0.65 * 16.0;

/// A message's text: one wrapping text keyed `key`, as before, when it has no fenced block;
/// else its stretches of text (`key:n`, by place) and code blocks. Each block is keyed on this
/// worker's target by the engine's message `id` and the block's ordinal among the message's
/// fences (`code-block:…:message:<id>:<k>`), so state stays with it when rows before it come or
/// go; a fixture line without an ID uses its row `index` (`code-block:…:row:<index>:<k>`).
/// `to` names the worker for the blocks' descriptions.
#[allow(clippy::too_many_arguments)]
pub fn message(
    s: &Shell,
    target: &Target,
    id: Option<&str>,
    index: usize,
    key: String,
    body: &str,
    to: &str,
    p: &Palette,
) -> El {
    let parts = parts(body);
    let base = match id {
        Some(id) => encode_key(
            &format!("{}:message", target.key("code-block")),
            [&id.to_owned()],
        ),
        None => format!("{}:row:{index}", target.key("code-block")),
    };
    // The original splitter owns fence identity and copy text. A CommonMark container can
    // disagree with the old splitter (e.g. an indented fence inside a list), so only adopt
    // the formatted view if its callbacks agree with every original fence, in order.
    let original: Vec<_> = parts
        .iter()
        .filter(|part| matches!(part, Part::Code { .. }))
        .collect();
    let mut matched = 0;
    let mut compatible = true;
    let formatted = crate::transcript_markdown::view::render::<Shell>(
        body,
        target,
        id,
        to,
        p,
        |ordinal, source| {
            let split = super::parts(source);
            if let [
                part @ Part::Code {
                    language,
                    code,
                    settled,
                },
            ] = split.as_slice()
                && original
                    .get(ordinal)
                    .is_some_and(|expected| *expected == part)
            {
                matched += 1;
                block(
                    s,
                    format!("{base}:{ordinal}"),
                    None,
                    ordinal,
                    language,
                    code,
                    *settled,
                    to,
                    "transcript",
                    p,
                )
            } else {
                compatible = false;
                rune::el()
            }
        },
    );
    if compatible
        && matched == original.len()
        && let Some(formatted) = formatted
    {
        return formatted;
    }
    if original.is_empty() {
        return prose(body, key, p);
    }
    let mut out = col().gap(BLOCK_GAP);
    let mut fences = 0;
    for (n, part) in parts.into_iter().enumerate() {
        out = out.child(match part {
            Part::Prose(t) => prose(t, format!("{key}:{n}"), p),
            Part::Code {
                language,
                code,
                settled,
            } => {
                fences += 1;
                block(
                    s,
                    format!("{base}:{}", fences - 1),
                    None,
                    fences - 1,
                    language,
                    &code,
                    settled,
                    to,
                    "transcript",
                    p,
                )
            }
        });
    }
    out
}

/// `font-mono` at `--font-size-code`, Settings → Appearance's code size, in the frame's `leading-snug`
/// (1.375). The renderer sets it in pixels, so the interface size, which Rune applies as a zoom of
/// the whole window, does not grow it: it is drawn at that size over the interface scale.
fn code_font(s: &Shell) -> TextStyle {
    let prefs = &s.appearance.prefs;
    let size = f32::from(prefs.size_code) / prefs.text_scale();
    TextStyle::new(size, 400.0)
        .lh(size * 1.375)
        .family(Family::Mono)
}

fn prose(body: &str, key: String, p: &Palette) -> El {
    text(body.to_owned())
        .key(key)
        .wrap()
        .selectable(true)
        .font(theme::MESSAGE)
        .color(p.fg)
}

/// `.chat-markdown-codeblock`: `rounded-lg border border-border/70 bg-secondary`, dark
/// `border-transparent bg-input/32`; its header (`pt-1.5 pr-1.5 pl-3`, the language in
/// `--contrast-foreground` at 72 %), then the code with `pre`'s `0.8rem 0.9rem` padding,
/// wrapped (`pre-wrap`, `overflow-wrap: anywhere`) or scrolling sideways.
#[allow(clippy::too_many_arguments)]
pub(crate) fn block(
    s: &Shell,
    key: String,
    source_key: Option<String>,
    ordinal: usize,
    language: &str,
    code: &str,
    settled: bool,
    to: &str,
    surface: &str,
    p: &Palette,
) -> El {
    let wrapped = s.code.wrapped(&key);
    let copied = s.code.copied(&key);
    // An entire File source keeps its established exact text identity, distinct from the
    // frame and per-file wrap/copy controls. Its text still wraps at arbitrary long tokens.
    let file_source = source_key.is_some();
    // A fence's info string is untrusted message text. Include only known language labels
    // in help; even an unknown label is distinguished by its one-based fence number.
    let language_label = language.to_ascii_lowercase();
    let known = matches!(
        language_label.as_str(),
        "sh" | "bash"
            | "shell"
            | "zsh"
            | "fish"
            | "powershell"
            | "ps1"
            | "rust"
            | "rs"
            | "python"
            | "py"
            | "javascript"
            | "js"
            | "typescript"
            | "ts"
            | "tsx"
            | "jsx"
            | "json"
            | "jsonc"
            | "yaml"
            | "yml"
            | "toml"
            | "xml"
            | "html"
            | "css"
            | "sql"
            | "go"
            | "c"
            | "cpp"
            | "c++"
            | "csharp"
            | "cs"
            | "java"
            | "kotlin"
            | "swift"
            | "ruby"
            | "rb"
            | "php"
            | "lua"
            | "markdown"
            | "md"
            | "diff"
            | "text"
            | "plaintext"
    );
    #[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
    let known = known || super::highlight::supported_language(&language_label).is_some();
    let name = if known {
        format!("code block {} ({language_label})", ordinal + 1)
    } else {
        format!("code block {}", ordinal + 1)
    };
    let wrap = icon_button(
        format!("{key}:wrap"),
        if wrapped { "Disable line wrap" } else { "Wrap lines" },
        format!(
            "Wraps the long lines of {name} from {to} to the {surface}'s width; off, the block scrolls sideways. Changes only this window's view."
        ),
        &theme::TEXT_WRAP,
        wrapped,
        p,
    )
    .checked(wrapped)
    .on_press({
        let key = key.clone();
        move |s: &mut Shell, _: &mut Tx| s.toggle_code_wrap(&key)
    });
    let copy = icon_button(
        format!("{key}:copy"),
        if copied { "Copied" } else { "Copy code" },
        format!("Copies {name} from {to} to the clipboard. Runs nothing."),
        if copied { &theme::CHECK } else { &theme::COPY },
        false,
        p,
    )
    .on_press({
        let copied_text = if file_source {
            code.strip_suffix('\n').unwrap_or(code)
        } else {
            code
        };
        let (key, code) = (key.clone(), copied_text.to_owned());
        move |s: &mut Shell, tx: &mut Tx| s.copy_code(key.clone(), code.clone(), tx)
    });
    let header = row()
        .pt(6.0)
        .pr(6.0)
        .pl(12.0)
        .gap(8.0)
        .center_y()
        .justify_between()
        .child(
            text(language.to_owned())
                .font(TITLE)
                .color(p.fg.alpha(p.fg.a * 0.72))
                .min_w(0.0)
                .truncate(),
        )
        .child(
            row()
                .key(format!("{key}:actions"))
                .role("toolbar")
                .label("Code block actions")
                .gap(2.0)
                .child(wrap)
                .child(copy),
        );
    let ink = source_text(
        s,
        source_key.unwrap_or_else(|| format!("{key}:code")),
        language,
        code,
        settled,
        p,
    );
    let code = if wrapped {
        let ink = if file_source {
            ink.wrap_anywhere()
        } else {
            ink.wrap()
        };
        col().px(14.4).py(12.8).child(ink)
    } else {
        col()
            .key(format!("{key}:scroll"))
            .scroll_x()
            .child(col().px(14.4).py(12.8).child(ink.nowrap()))
    };
    let frame = col()
        .key(key)
        .role("group")
        .label("Code block")
        .radius(8.0)
        .child(header)
        .child(code);
    // `dark:border-transparent` keeps the 1 pt border's room: the header sits inside it either way.
    if p.dark {
        frame
            .fill(p.input.alpha(p.input.a * 0.32))
            .border(1.0, rune::Color::TRANSPARENT)
    } else {
        frame.fill(p.secondary).border(1.0, p.border.alpha(0.7))
    }
    .border_layout()
}

/// Selectable, syntax-colored text shared by all read-only code frames. Large or unsupported
/// sources retain the exact text and fall back to plain ink.
fn source_text(
    s: &Shell,
    key: String,
    language: &str,
    source: &str,
    settled: bool,
    p: &Palette,
) -> El {
    let ink = text(source.to_owned())
        .key(key)
        .font(code_font(s))
        .selectable(true)
        .color(p.fg);
    #[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
    let ink = ink.color_spans_shared(s.code.painter.borrow_mut().spans(
        language,
        source,
        settled,
        if p.dark {
            super::highlight::Theme::Dark
        } else {
            super::highlight::Theme::Light
        },
    ));
    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
    let _ = (language, settled);
    ink
}

/// `Button size="icon-xs"` (24 at `sm`, its icon `size-3`): `secondary` while `pressed`, else
/// `ghost-muted` (`bg-accent` on hover).
fn icon_button(
    key: String,
    label: &str,
    description: String,
    glyph: &'static rune::Icon,
    pressed: bool,
    p: &Palette,
) -> El {
    let el = row()
        .key(key)
        .role("button")
        .label(label.to_owned())
        .description(description)
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .size(24.0, 24.0)
        .center()
        .radius(8.0);
    if pressed {
        el.fill(p.secondary)
            .hover_fill(p.secondary.alpha(p.secondary.a * 0.9))
            .child(icon(glyph, 12.0).color(p.fg).a11y_hidden())
    } else {
        el.hover_fill(p.accent)
            .child(icon(glyph, 12.0).color(p.muted).a11y_hidden())
    }
}
