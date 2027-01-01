use rune::{El, el, row};

use crate::ui::marks;
use crate::ui::tokens::{self, Theme};

/// The sidebar's search field, with the space it keeps around itself. `field` is the caller's
/// text input, keyed and bound to its text. The border is the stronger field line, and thickens
/// in the text colour while typing.
pub fn search_field(field: El, placeholder: &str, theme: &Theme) -> El {
    el().px(tokens::TIGHT).pb(tokens::GAP).child(
        row()
            .grow(1.0)
            .min_w(0.0)
            .h(tokens::BAR_H)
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
            ),
    )
}
