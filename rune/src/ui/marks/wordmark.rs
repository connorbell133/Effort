use rune::{El, Icon, el, icon};

use crate::ui::tokens::Theme;

static WORDMARK: Icon = Icon::svg(
    "ui-effort-wordmark",
    include_str!("../../../assets/effort-wordmark.svg"),
);

/// The Effort wordmark, at the sidebar header's height.
pub fn wordmark(theme: &Theme) -> El {
    const H: f32 = 17.0;
    const W: f32 = H * 5089.0 / 1495.0;
    // An icon draws in a square as wide as its size, so the wide mark is lifted into its box.
    el().size(W, H).role("img").label("Effort").child(
        icon(&WORDMARK, W)
            .color(theme.text)
            .absolute(0.0, -(W - H) / 2.0)
            .a11y_hidden(),
    )
}
