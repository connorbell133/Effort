use rune::{El, row, text};

use crate::ui::tokens::{self, Theme};

/// A fact in a panel: its name, then its value. `code`: the value is a path, a branch or a
/// command, and is set in the monospace font.
pub fn detail_row(label: &str, value: &str, code: bool, theme: &Theme) -> El {
    const LABEL_W: f32 = 72.0;
    row()
        .px(tokens::PAD)
        .py(tokens::TIGHT)
        .gap(tokens::PAD)
        .child(
            text(label.to_owned())
                .font(tokens::MENU)
                .color(theme.quiet)
                .w(LABEL_W),
        )
        .child(
            text(value.to_owned())
                .font(if code {
                    tokens::FACT_MENU_MONO
                } else {
                    tokens::MENU
                })
                .color(theme.body)
                // A path too long for the line breaks inside itself, as Paper's does.
                .wrap_anywhere()
                .grow(1.0)
                .min_w(0.0),
        )
}
