use rune::{El, row};

use crate::ui::tokens::{self, Theme};

/// The field that adds a note to an effort.
pub fn note_field(field: El, theme: &Theme) -> El {
    row()
        .h(tokens::BAR_H)
        .px(tokens::PAD)
        .center_y()
        .radius(tokens::RADIUS_LARGE)
        .fill(theme.raised)
        .border(1.0, theme.line)
        .focus_within_ring(1.0, 0.0, theme.field_line)
        .child(
            field
                .single_line()
                .placeholder("Add a note…".to_owned(), theme.quiet)
                .font(tokens::MENU)
                .color(theme.text)
                .grow(1.0)
                .min_w(0.0)
                .no_focus_ring(),
        )
}
