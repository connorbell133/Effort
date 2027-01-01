use rune::{El, col, row, text};

use crate::ui::controls::focus;
use crate::ui::tokens::{self, Theme};

/// A message that was not sent: why, and the buttons that send it again or drop it.
pub struct NotSent<'a> {
    pub reason: &'a str,
    pub retry: El,
    pub discard: El,
}

/// A message the user sent, at the right: the picture they attached (a tile-size ChatImage)
/// above it, and under it why it was not sent.
pub fn user_bubble(words: &str, image: Option<El>, not_sent: Option<NotSent>, theme: &Theme) -> El {
    /// The widest a bubble gets, as a share of the timeline.
    const MAX_SHARE: f32 = 0.8;
    let act = |button: El, word: &str, font, color| {
        focus(button, theme)
            .radius(tokens::RADIUS_SMALL)
            .hover_group()
            .child(
                text(word.to_owned())
                    .font(font)
                    .color(color)
                    .group_color(theme.text)
                    .a11y_hidden(),
            )
    };
    col()
        .pt(tokens::GAP)
        .pb(tokens::PAD)
        .gap(tokens::TIGHT)
        .items_end()
        .children(image)
        .child(
            row()
                .max_w_frac(MAX_SHARE)
                .px(tokens::PAD)
                .py(tokens::GAP)
                .radius(tokens::RADIUS_XL)
                .fill(theme.active)
                .child(
                    text(words.to_owned())
                        .font(tokens::ROW_TITLE)
                        .color(theme.text)
                        .wrap(),
                ),
        )
        .children(not_sent.map(|not_sent| {
            row()
                .px(tokens::TIGHT)
                .gap(tokens::GAP)
                .center_y()
                .child(
                    text(format!("Not sent: {}", not_sent.reason))
                        .font(tokens::FACT_MENU)
                        .color(theme.failed),
                )
                .child(act(
                    not_sent.retry,
                    "Retry",
                    tokens::FACT_MENU_MEDIUM,
                    theme.text,
                ))
                .child(act(
                    not_sent.discard,
                    "Discard",
                    tokens::FACT_MENU,
                    theme.quiet,
                ))
        }))
}
