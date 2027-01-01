use rune::{El, row};

use super::icon_button;
use crate::ui::marks;
use crate::ui::surface::EDGE;
use crate::ui::tokens::{self, Theme};

/// The field that filters a list of changed files, and the button that clears it. `field` is
/// the caller's text input, keyed and bound to its text.
pub fn filter_field(field: El, placeholder: &str, clear: El, theme: &Theme) -> El {
    // Paper's border takes up room and Rune's is drawn inside the box.
    row()
        .h(tokens::BAR_H)
        .px(tokens::SNUG + EDGE)
        .gap(tokens::GAP)
        .center_y()
        .radius(tokens::RADIUS_CARD)
        .fill(theme.raised)
        .border(EDGE, theme.idle)
        .focus_within_ring(2.0, 0.0, theme.text)
        .child(
            field
                .single_line()
                .placeholder(placeholder.to_owned(), theme.quiet)
                .font(tokens::ROW)
                .color(theme.text)
                .grow(1.0)
                .min_w(0.0)
                .no_focus_ring(),
        )
        // The button is wider than its icon, which stays where Paper draws it.
        .child(icon_button(clear, &marks::REMOVE, false, theme).mx(-tokens::ICON_BUTTON_BLEED))
}
