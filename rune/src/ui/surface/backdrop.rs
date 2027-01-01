use rune::{El, el};

use crate::ui::tokens::Theme;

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
