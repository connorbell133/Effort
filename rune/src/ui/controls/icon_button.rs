use rune::{El, Icon, icon};

use super::focus;
use crate::ui::tokens::{self, Theme};

/// A button that is only an icon. `lit`: drawn in the text colour at rest, for one whose setting
/// is on. It is wider than its icon by `ICON_BUTTON_BLEED` on each side, which its neighbours
/// allow for.
pub fn icon_button(button: El, glyph: &'static Icon, lit: bool, theme: &Theme) -> El {
    focus(button, theme)
        .size(tokens::ICON_BUTTON, tokens::ICON_BUTTON)
        .center()
        .radius(tokens::RADIUS_SMALL)
        .hover_group()
        .child(
            icon(glyph, tokens::MARK)
                .color(if lit { theme.text } else { theme.mark })
                .group_color(theme.text)
                .a11y_hidden(),
        )
}
