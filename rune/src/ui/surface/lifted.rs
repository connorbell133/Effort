use rune::{BackdropBlur, El, Shadow};

use crate::ui::tokens::Theme;

/// A lifted pane's hairline edge. Paper's border takes up room and Rune's is drawn inside the
/// box, so each pane adds it to its padding.
pub const EDGE: f32 = 1.0;

/// A pane lifted off the window: it blurs what is behind it under `fill`, with a hairline edge
/// and a shadow `drop` points down.
pub fn lifted(
    pane: El,
    radius: f32,
    fill: rune::Color,
    shadow: rune::Color,
    drop: f32,
    theme: &Theme,
) -> El {
    pane.radius(radius)
        .backdrop_blur(BackdropBlur::new(theme.glass_blur))
        .fill(fill)
        .border(EDGE, theme.line)
        .box_shadow(Shadow {
            x: 0.0,
            y: drop,
            blur: drop * 8.0 / 3.0,
            spread: 0.0,
            color: shadow,
            inset: false,
        })
}
