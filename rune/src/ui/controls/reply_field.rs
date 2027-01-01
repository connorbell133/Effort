use rune::{El, row};

use crate::ui::tokens::{self, Theme};

/// The field under a question, for typing or dictating a reply. Return sends it.
pub fn reply_field(field: El, placeholder: &str, theme: &Theme) -> El {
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
                .font(tokens::FACT)
                .color(theme.text)
                .grow(1.0)
                .min_w(0.0)
                .no_focus_ring(),
        )
}
