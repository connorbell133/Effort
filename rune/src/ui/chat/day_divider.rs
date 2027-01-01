use rune::{El, el, row, text};

use crate::ui::tokens::{self, Theme};

/// A day and time between two rules, where a conversation crosses into another day.
pub fn day_divider(label: &str, theme: &Theme) -> El {
    let rule = || {
        el().h(1.0)
            .grow(1.0)
            .min_w(0.0)
            .fill(theme.line)
            .a11y_hidden()
    };
    row()
        .px(tokens::TIGHT)
        .py(tokens::PAD)
        .gap(tokens::PAD)
        .center_y()
        .child(rule())
        .child(text(label.to_owned()).font(tokens::FACT).color(theme.quiet))
        .child(rule())
}
