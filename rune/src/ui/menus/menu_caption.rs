use rune::{El, row, text};

use crate::ui::tokens::{self, Theme};

/// A quiet heading over a group of menu items.
pub fn menu_caption(label: &str, theme: &Theme) -> El {
    row()
        .h(tokens::ROW_H)
        .px(tokens::SNUG)
        .center_y()
        .child(text(label.to_owned()).font(tokens::FACT).color(theme.quiet))
}
