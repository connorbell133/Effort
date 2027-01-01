use rune::{El, text};

use crate::ui::marks::{self, PixelKind, PixelStatus};
use crate::ui::tokens::{self, Theme};

/// The block working in a checkout: its symbol, and its name where the panel has room for it.
/// `agent` carries the key and the words that name the block and its state, since the symbol
/// alone says nothing to assistive technology.
pub fn lane_agent(agent: El, name: Option<&str>, status: PixelStatus, theme: &Theme) -> El {
    agent
        .gap(tokens::TIGHT)
        .center_y()
        .child(marks::pixel_symbol(PixelKind::Burst, status, theme))
        .children(name.map(|name| {
            text(name.to_owned())
                .font(tokens::FACT_MENU)
                .color(theme.body)
                .a11y_hidden()
        }))
}
