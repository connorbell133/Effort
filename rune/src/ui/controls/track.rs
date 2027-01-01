use rune::{Color, El, el};

/// A thin bar `height` points tall, filled to `share` (0 to 1) of its width. The caller gives it
/// its width.
pub fn track(share: f32, height: f32, rail: Color, fill: Color) -> El {
    el().h(height)
        .radius(height / 2.0)
        .fill(rail)
        .child(
            el().h(height)
                .w_frac(share.clamp(0.0, 1.0))
                .radius(height / 2.0)
                .fill(fill),
        )
        .a11y_hidden()
}
