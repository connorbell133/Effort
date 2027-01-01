use rune::{El, icon, row, text};

use super::focus;
use crate::ui::marks;
use crate::ui::tokens::{self, Theme};

/// The pill over a conversation the reader has scrolled up in: it names what arrived since and
/// jumps to it.
pub fn jump_to_latest(button: El, label: &str, theme: &Theme) -> El {
    row().justify_center().child(
        focus(button, theme)
            .h(tokens::CONTROL)
            .px(tokens::PAD)
            .center_y()
            .radius(tokens::CONTROL / 2.0)
            .fill(theme.active)
            .border(1.0, theme.line)
            .child(
                row()
                    .gap(tokens::GAP)
                    .center_y()
                    .child(
                        icon(&marks::ARROW_DOWN, tokens::ICON_SMALL)
                            .color(theme.text)
                            .a11y_hidden(),
                    )
                    .child(
                        text(label.to_owned())
                            .font(tokens::FACT_MEDIUM)
                            .color(theme.text)
                            .a11y_hidden(),
                    ),
            ),
    )
}
