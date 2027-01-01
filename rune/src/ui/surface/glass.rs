use rune::{BackdropBlur, El, Shadow};

use crate::ui::tokens::{self, Theme};

/// Makes `pane` a glass pane: it blurs the backdrop behind it under the surface tint, with a
/// hairline edge and a deep shadow. With Reduce Transparency on, Rune draws the tint alone.
pub fn glass(pane: El, theme: &Theme) -> El {
    pane.radius(tokens::RADIUS_PANEL)
        .backdrop_blur(BackdropBlur::new(theme.glass_blur))
        .fill(theme.surface)
        .border(1.0, theme.line)
        .box_shadow(Shadow {
            x: 0.0,
            y: 30.0,
            blur: 80.0,
            spread: 0.0,
            color: theme.shadow,
            inset: false,
        })
}
