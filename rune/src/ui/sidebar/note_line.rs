use rune::{El, el, text};

use super::sidebar_row::TEXT_INSET;
use crate::ui::tokens::{self, Theme};

/// A quiet line where an effort's bursts would be: "No bursts yet".
pub fn note_line(words: &str, theme: &Theme) -> El {
    el().py(tokens::ROW_INSET)
        .pl(TEXT_INSET)
        .pr(tokens::PAD)
        .child(
            text(words.to_owned())
                .font(tokens::MENU_ROW)
                .color(theme.quiet),
        )
}
