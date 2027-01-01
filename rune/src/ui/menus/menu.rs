use rune::El;

use crate::ui::surface::{EDGE, lifted};
use crate::ui::tokens::{self, Theme};

/// A menu `width` points wide: items, captions and dividers, top to bottom.
pub fn menu(pane: El, width: f32, items: Vec<El>, theme: &Theme) -> El {
    lifted(
        pane,
        tokens::RADIUS_CARD,
        theme.overlay,
        theme.shadow,
        12.0,
        theme,
    )
    .w(width)
    .padding(tokens::HALF_PAD + EDGE)
    .children(items)
}
