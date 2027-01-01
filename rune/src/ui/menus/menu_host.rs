use rune::{El, el, row, text};

use crate::ui::tokens::{self, Theme};

/// A machine's name over its projects in the project picker, after a dot: green while the
/// machine is reachable, grey while it is not.
pub fn menu_host(label: &str, reachable: bool, theme: &Theme) -> El {
    const H: f32 = 24.0;
    const DOT: f32 = 6.0;
    row()
        .h(H)
        .px(tokens::SNUG)
        .gap(tokens::HALF_PAD)
        .center_y()
        .child(
            el().size(DOT, DOT)
                .radius(DOT / 2.0)
                .fill(if reachable { theme.done } else { theme.idle })
                .a11y_hidden(),
        )
        .child(
            text(label.to_owned())
                .font(tokens::FACT_MEDIUM)
                .color(theme.quiet),
        )
}
