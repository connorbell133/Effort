use rune::{El, row, text};

use crate::ui::controls;
use crate::ui::surface::{EDGE, lifted};
use crate::ui::tokens::{self, Theme};

/// The usage popover the footer's ring opens: a heading, a link that chooses what it shows, then
/// one `usage_provider` per subscription or gateway.
pub fn usage_popover(pane: El, choose: El, providers: Vec<El>, theme: &Theme) -> El {
    const W: f32 = 400.0;
    const WORDS: &str = "Choose what shows here";
    lifted(
        pane,
        tokens::RADIUS_XL,
        theme.overlay,
        theme.shadow,
        12.0,
        theme,
    )
    .w(W)
    .px(tokens::SYMBOL + EDGE)
    .py(tokens::MARK + EDGE)
    .gap(tokens::HALF_PAD)
    .child(
        row()
            .center_y()
            .child(
                text("Usage")
                    .font(tokens::FACT_MEDIUM)
                    .color(theme.quiet)
                    .role("heading")
                    .grow(1.0),
            )
            .child(
                controls::focus(choose, theme)
                    .radius(tokens::RADIUS_SMALL)
                    .hover_group()
                    .child(
                        text(WORDS)
                            .font(tokens::FACT)
                            .color(theme.quiet)
                            .group_color(theme.text)
                            .text_decoration(rune::TextDecoration::underline(0..WORDS.len()))
                            .a11y_hidden(),
                    ),
            ),
    )
    .children(providers)
}
