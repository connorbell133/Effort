use rune::{El, col, el, row, text};

use crate::ui::controls;
use crate::ui::marks::{self, PixelKind, PixelStatus};
use crate::ui::tokens::{self, Theme};

/// A block that asks, in place of its sidebar row: who asks, the question cut to three lines,
/// and the answers.
///
/// `open` is the card's head, which opens the conversation; it carries its own key, name and
/// handler. `owner` is the symbol: a burst's circle, or an effort's lane for its orchestrator.
/// `answers` are already-styled controls in order: answer buttons, "Reply…" and the microphone,
/// the reply field while replying, or only "Open" when the question is too long to answer here.
pub fn ask_card(
    open: El,
    owner: PixelKind,
    name: &str,
    harness: Option<&str>,
    question: &str,
    answers: Vec<El>,
    theme: &Theme,
) -> El {
    let head = controls::focus(open, theme)
        .h(tokens::ROW_LINE_H)
        .gap(tokens::GAP)
        .center_y()
        .radius(tokens::RADIUS_SMALL)
        .child(marks::pixel_symbol(owner, PixelStatus::Asks, theme))
        .child(
            text(name.to_owned())
                .font(tokens::ROW_SEMIBOLD)
                .color(theme.text)
                .grow(1.0)
                .min_w(0.0)
                .truncate()
                .a11y_hidden(),
        )
        .child(match harness {
            Some(harness) => marks::model_mark(harness, theme),
            None => marks::empty_mark(),
        });
    el().py(2.0).pl(tokens::INDENT).child(
        col()
            .grow(1.0)
            .min_w(0.0)
            .gap(tokens::GAP)
            .radius(tokens::RADIUS_CARD)
            .fill(theme.raised)
            .px(tokens::PAD)
            .pb(tokens::PAD)
            .child(head)
            .child(
                col()
                    .pl(tokens::SYMBOL + tokens::GAP)
                    .gap(tokens::SNUG)
                    .child(
                        text(question.to_owned())
                            .font(tokens::MENU)
                            .color(theme.body)
                            .max_lines(3),
                    )
                    .child(row().gap(tokens::HALF_PAD).center_y().children(answers)),
            ),
    )
}
