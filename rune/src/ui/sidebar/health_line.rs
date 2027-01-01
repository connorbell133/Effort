use rune::{El, row, text};

use crate::ui::controls;
use crate::ui::tokens::{self, Theme};

/// The engine needs attention: what is wrong in the failed colour, and the one thing to do.
pub fn health_line(words: &str, action: Option<(El, &str)>, theme: &Theme) -> El {
    row()
        .role("alert")
        .label(words.to_owned())
        .min_h(tokens::HEALTH_H)
        .px(tokens::PAD)
        .gap(tokens::GAP)
        .center_y()
        .radius(tokens::RADIUS_CARD)
        .fill(theme.raised)
        .child(
            text(words.to_owned())
                .font(tokens::MENU_MEDIUM)
                .color(theme.failed)
                .grow(1.0)
                .min_w(0.0)
                .a11y_hidden(),
        )
        .children(action.map(|(button, word)| {
            controls::focus(button, theme)
                .radius(tokens::RADIUS_SMALL)
                .child(
                    text(word.to_owned())
                        .font(tokens::MENU_MEDIUM)
                        .color(theme.text)
                        .a11y_hidden(),
                )
        }))
}
