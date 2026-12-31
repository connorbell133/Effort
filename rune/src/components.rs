//! Shared, state-free presentation builders for native views. Callers supply accessible
//! identities, labels, descriptions and action handlers.

use rune::{El, Icon, col, icon, row, text};

use crate::theme::{self, Palette, SM_MEDIUM, XS_MEDIUM};

/// A square icon button (`size="icon*"`): `size` points with an `glyph`-point icon centred.
pub(crate) fn icon_button(
    el: El,
    glyph: &'static Icon,
    size: f32,
    icon_size: f32,
    color: rune::Color,
) -> El {
    el.size(size, size)
        .center()
        .radius(8.0)
        .child(icon(glyph, icon_size).color(color))
}

/// `HarnessIcon`'s name for a harness kind (`harnessName`).
pub(crate) fn harness_name(harness: &str) -> &str {
    match harness {
        "claude" => "Claude Code",
        "codex" => "Codex",
        "gemini" => "Gemini CLI",
        other => other,
    }
}

/// A harness's mark: Claude Code's own, or `BotIcon` for one with no mark here.
pub(crate) fn harness_mark(harness: &str, size: f32, p: &Palette) -> El {
    match harness {
        "claude" => icon(&theme::CLAUDE, size).color(theme::claude_color()),
        _ => icon(&theme::BOT, size).color(p.muted),
    }
}

/// `LoadError`: what could not be read and why, over what was last read, with the caller's Retry.
/// `role="alert"`, named by its title and described by its reason.
pub(crate) fn load_error(
    key: String,
    title: String,
    why: String,
    retry: Option<El>,
    p: &Palette,
) -> El {
    col()
        .key(key)
        .role("alert")
        .label(title.clone())
        .description(why.clone())
        .px(14.0)
        .py(12.0)
        .gap(2.0)
        .radius(10.0)
        .border(1.0, p.warning.alpha(0.32))
        .fill(p.warning.alpha(0.04))
        .child(text(title).font(SM_MEDIUM).color(p.fg).wrap().a11y_hidden())
        .child(
            text(why)
                .font(theme::XS)
                .color(p.muted)
                .wrap()
                .a11y_hidden(),
        )
        .children(retry.map(|retry| row().pt(6.0).child(retry)))
}

/// `Button size="xs" variant="outline"` (`h-6 gap-1.5 px-[7px] text-xs`, icon `size-3.5`).
pub(crate) fn small_button(
    key: String,
    label: &str,
    description: String,
    glyph: Option<&'static Icon>,
    p: &Palette,
) -> El {
    let mut el = row()
        .key(key)
        .role("button")
        .label(label.to_owned())
        .description(description)
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .h(24.0)
        .px(7.0)
        .gap(6.0)
        .center_y()
        .radius(8.0)
        .border(1.0, p.input)
        .border_layout()
        // `dark:bg-input/32`: 32 % of the input colour's own alpha, not 32 % white.
        .fill(if p.dark {
            p.input.alpha(p.input.a * 0.32)
        } else {
            p.bg
        })
        .hover_fill(p.accent);
    if let Some(glyph) = glyph {
        el = el.child(icon(glyph, 14.0).color(p.muted).a11y_hidden());
    }
    el.child(text(label.to_owned()).font(XS_MEDIUM).color(p.fg))
}
