//! What a person presses or types in, and the small labels around them. The caller hands each
//! control an element that already has its key, accessible name, description and handler; the
//! control adds the look and the keyboard focus.

use rune::{El, Icon, col, el, icon, row, text};

use super::marks;
use super::tokens::{self, Theme};

/// Makes `control` reachable by keyboard: Tab focuses it, Return presses it, and the focus ring
/// is the field line, as everywhere in the design.
pub fn focus(control: El, theme: &Theme) -> El {
    control
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, 0.0, theme.field_line)
}

/// A button that is only an icon. `lit`: drawn in the text colour at rest, for one whose setting
/// is on. It is wider than its icon by `ICON_BUTTON_BLEED` on each side, which its neighbours
/// allow for.
pub fn icon_button(button: El, glyph: &'static Icon, lit: bool, theme: &Theme) -> El {
    focus(button, theme)
        .size(tokens::ICON_BUTTON, tokens::ICON_BUTTON)
        .center()
        .radius(tokens::RADIUS_SMALL)
        .hover_group()
        .child(
            icon(glyph, tokens::MARK)
                .color(if lit { theme.text } else { theme.mark })
                .group_color(theme.text)
                .a11y_hidden(),
        )
}

/// How much a text button asks for attention.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Weight {
    /// Quiet until hovered: Open, Send.
    Quiet,
    /// The one thing to do about a problem: Start it.
    Strong,
}

/// A button that is only a word.
pub fn text_button(button: El, word: &str, weight: Weight, theme: &Theme) -> El {
    let (font, color) = match weight {
        Weight::Quiet => (tokens::FACT, theme.quiet),
        Weight::Strong => (tokens::MENU_MEDIUM, theme.text),
    };
    focus(button, theme)
        .h(tokens::ROW_H)
        .px(tokens::TIGHT)
        .center_y()
        .radius(tokens::RADIUS_SMALL)
        .hover_group()
        .child(
            text(word.to_owned())
                .font(font)
                .color(color)
                .group_color(theme.text)
                .a11y_hidden(),
        )
}

/// The sidebar's search field. `field` is the caller's text input, keyed and bound to its text.
/// The border is the stronger field line, and thickens in the text colour while typing.
pub fn search_field(field: El, placeholder: &str, theme: &Theme) -> El {
    row()
        .h(tokens::CONTROL_H)
        .px(tokens::SNUG)
        .gap(tokens::GAP)
        .center_y()
        .radius(tokens::RADIUS_CARD)
        .fill(theme.raised)
        .border(1.0, theme.field_line)
        .focus_within_ring(2.0, 0.0, theme.text)
        .child(marks::glyph(&marks::SEARCH, theme))
        .child(
            field
                .single_line()
                .placeholder(placeholder.to_owned(), theme.quiet)
                .font(tokens::MENU)
                .color(theme.text)
                .grow(1.0)
                .min_w(0.0)
                .no_focus_ring(),
        )
}

/// A small field inside a card: the reply under a question.
pub fn inline_field(field: El, placeholder: &str, theme: &Theme) -> El {
    row()
        .h(tokens::ROW_H)
        .px(tokens::GAP)
        .center_y()
        .radius(tokens::RADIUS_ROW)
        .fill(theme.field)
        .focus_within_ring(1.0, 0.0, theme.field_line)
        .grow(1.0)
        .min_w(0.0)
        .child(
            field
                .single_line()
                .placeholder(placeholder.to_owned(), theme.quiet)
                .font(tokens::MENU)
                .color(theme.text)
                .grow(1.0)
                .min_w(0.0)
                .no_focus_ring(),
        )
}

/// A hairline, then a quiet label with its icon buttons at the right: the start of a zone.
pub fn zone_label(label: &str, actions: Vec<El>, theme: &Theme) -> El {
    col()
        .px(tokens::PAD)
        .pt(tokens::SNUG)
        .gap(tokens::SNUG)
        .child(el().h(1.0).w_full().fill(theme.line).a11y_hidden())
        .child(
            row()
                .h(tokens::SYMBOL)
                .center_y()
                .child(
                    text(label.to_owned())
                        .font(tokens::FACT_MEDIUM)
                        .color(theme.quiet)
                        .role("heading")
                        .grow(1.0)
                        .min_w(0.0)
                        .truncate(),
                )
                // Icon buttons bleed past their icons, so their icons end up a gap apart and the
                // last one lines up with the hairline's end.
                .child(
                    row()
                        .gap(tokens::GAP - 2.0 * tokens::ICON_BUTTON_BLEED)
                        .mr(-tokens::ICON_BUTTON_BLEED)
                        .center_y()
                        .children(actions),
                ),
        )
}

/// A thin bar filled to `share` (0 to 1) of its width.
pub fn progress(share: f32, theme: &Theme) -> El {
    const H: f32 = 2.0;
    el().h(H)
        .w_full()
        .radius(tokens::RADIUS_SMALL)
        .fill(theme.line)
        .child(
            el().h(H)
                .w_frac(share.clamp(0.0, 1.0))
                .radius(tokens::RADIUS_SMALL)
                .fill(theme.text),
        )
        .a11y_hidden()
}
