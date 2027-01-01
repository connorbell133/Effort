use rune::{Align, El, row, text};

use super::track;
use crate::ui::tokens::{self, Theme};

/// One limit on one line of a panel: its name, a bar, and how much is left. `low`: amber, for a
/// limit that is running out.
pub fn meter(label: &str, value: &str, share: f32, low: bool, theme: &Theme) -> El {
    const LABEL_W: f32 = 56.0;
    const VALUE_W: f32 = 76.0;
    let tone = if low { theme.needs_you } else { theme.text };
    row()
        .h(tokens::CONTROL)
        .px(tokens::PAD)
        .gap(tokens::PAD)
        .center_y()
        .child(
            text(label.to_owned())
                .font(tokens::ROW)
                .color(theme.body)
                .w(LABEL_W),
        )
        .child(track(share, 4.0, theme.idle, tone).grow(1.0).min_w(0.0))
        .child(
            text(value.to_owned())
                .font(tokens::MENU_ROW)
                .color(tone)
                .w(VALUE_W)
                .align(Align::End),
        )
}
