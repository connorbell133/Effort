use rune::{El, el};

use crate::ui::tokens::{self, Theme};

/// A hairline between groups of menu items.
pub fn menu_divider(theme: &Theme) -> El {
    el().py(tokens::HALF_PAD)
        .child(el().h(1.0).grow(1.0).fill(theme.line))
        .a11y_hidden()
}
