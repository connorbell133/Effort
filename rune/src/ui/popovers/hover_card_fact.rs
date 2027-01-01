use rune::{El, row, text};

use crate::ui::tokens::{self, Theme};

/// One fact on a hover card: its name, then its value.
pub fn hover_card_fact(label: &str, value: &str, theme: &Theme) -> El {
    const H: f32 = 24.0;
    const LABEL_W: f32 = 88.0;
    row()
        .h(H)
        .center_y()
        .child(
            text(label.to_owned())
                .font(tokens::FACT)
                .color(theme.quiet)
                .w(LABEL_W),
        )
        .child(
            text(value.to_owned())
                .font(tokens::FACT)
                .color(theme.text)
                .grow(1.0)
                .min_w(0.0)
                .truncate(),
        )
}
