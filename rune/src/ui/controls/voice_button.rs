use rune::{El, icon};

use super::focus;
use crate::ui::marks;
use crate::ui::tokens::{self, Theme};

/// The microphone that dictates a reply: a bare icon, bright with its capsule filled while it
/// records.
pub fn voice_button(button: El, listening: bool, theme: &Theme) -> El {
    let (glyph, color) = if listening {
        (&marks::MIC_ON, theme.text)
    } else {
        (&marks::MIC, theme.quiet)
    };
    focus(button, theme)
        .size(tokens::ICON_BUTTON, tokens::ROW_H)
        .center()
        .radius(tokens::RADIUS_SMALL)
        .hover_group()
        .child(
            icon(glyph, tokens::MARK)
                .color(color)
                .group_color(theme.text)
                .a11y_hidden(),
        )
}
