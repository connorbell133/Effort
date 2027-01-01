//! What everything sits on: the window's backdrop, and the glass pane that blurs it.

use rune::{BackdropBlur, El, Shadow, el};

use super::tokens::{self, Theme};

/// One soft light: a circle centred at `at` (fractions of the window) that fades out at `reach`
/// of the way to the window's farthest corner, as CSS's `circle farthest-corner`.
fn light(color: rune::Color, at: [f32; 2], reach: f32, [w, h]: [f32; 2]) -> El {
    let far = |edge: f32, size: f32| (edge * size).max((1.0 - edge) * size);
    let radius = far(at[0], w).hypot(far(at[1], h)) * reach;
    el().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .radial_gradient(at, radius, [(0.0, color), (1.0, color.alpha(0.0))])
        .a11y_hidden()
}

/// The window's backdrop: the page colour under a warm light top right, a cool one at the left
/// and a deep one at the bottom. `window` is its size in points. It fills its parent and sits
/// under every pane, so it goes first among the window's children.
pub fn backdrop(theme: &Theme, window: [f32; 2]) -> El {
    el().key("backdrop")
        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .fill(theme.page)
        .child(light(theme.backdrop_warm, [0.9, 0.0], 0.45, window))
        .child(light(theme.backdrop_cool, [0.0, 0.45], 0.5, window))
        .child(light(theme.backdrop_deep, [0.6, 1.0], 0.5, window))
        .a11y_hidden()
}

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
