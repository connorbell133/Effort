use rune::{El, row, text};

use crate::ui::tokens::{self, Theme};

/// A note on an effort: when it was written, then what it says.
pub fn note_row(time: &str, words: &str, theme: &Theme) -> El {
    const TIME_MIN_W: f32 = 56.0;
    row()
        .px(tokens::PAD)
        .py(tokens::TIGHT)
        .gap(tokens::GAP)
        .items_start()
        .child(
            text(time.to_owned())
                .font(tokens::FACT_ROW)
                .color(theme.quiet)
                .min_w(TIME_MIN_W),
        )
        .child(
            text(words.to_owned())
                .font(tokens::MENU_ROW)
                .color(theme.body)
                .wrap()
                .grow(1.0)
                .min_w(0.0),
        )
}
