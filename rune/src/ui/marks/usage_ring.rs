use rune::{El, el, icon};

use super::icons::{USAGE_ARC, USAGE_ARC_LOW, USAGE_TRACK};
use crate::ui::tokens::{self, Theme};

/// The footer's usage ring: how much of the tightest limit is used, amber when it is low.
pub fn usage_ring(low: bool, theme: &Theme) -> El {
    let (arc, color) = if low {
        (&USAGE_ARC_LOW, theme.needs_you)
    } else {
        (&USAGE_ARC, theme.text)
    };
    el().size(tokens::ICON_LARGE, tokens::ICON_LARGE)
        .child(icon(&USAGE_TRACK, tokens::ICON_LARGE).color(theme.idle))
        .child(
            icon(arc, tokens::ICON_LARGE)
                .color(color)
                .absolute(0.0, 0.0),
        )
        .a11y_hidden()
}
