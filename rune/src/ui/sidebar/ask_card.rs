use rune::{El, col, el, row, text};

use crate::ui::controls::{self, Tone};
use crate::ui::marks::{self, PixelKind, PixelStatus};
use crate::ui::tokens::{self, Theme};

/// The parts of an ask card that can be pressed or typed in.
pub struct AskParts {
    /// Opens the burst's conversation.
    pub open: El,
    /// The reply: a text input, a dictation button and Send. Left out where the question has
    /// choices to pick from, which the conversation shows.
    pub reply: Option<(El, El, El)>,
}

/// A burst that asks, in place of its sidebar row: its question cut to three lines, and a reply.
pub fn ask_card(
    name: &str,
    harness: Option<&str>,
    question: &str,
    parts: AskParts,
    theme: &Theme,
) -> El {
    let head = row()
        .h(tokens::ROW_LINE_H)
        .gap(tokens::GAP)
        .center_y()
        .child(marks::pixel_symbol(
            PixelKind::Burst,
            PixelStatus::Asks,
            theme,
        ))
        .child(
            text(name.to_owned())
                .font(tokens::ROW_SEMIBOLD)
                .color(theme.text)
                .grow(1.0)
                .min_w(0.0)
                .truncate(),
        )
        .child(match harness {
            Some(harness) => marks::model_mark(harness, theme),
            None => marks::empty_mark(),
        });
    let mut actions = row().gap(tokens::TIGHT + 2.0).center_y();
    if let Some((field, mic, send)) = parts.reply {
        actions = actions
            .child(controls::reply_field(field, "Reply", theme))
            .child(controls::voice_button(mic, false, theme))
            .child(controls::ask_button(send, "Send", Tone::Text, theme));
    }
    actions = actions.child(controls::ask_button(parts.open, "Open", Tone::Text, theme));
    el().py(2.0).pl(tokens::INDENT).child(
        col()
            .grow(1.0)
            .min_w(0.0)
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
                    .child(actions),
            ),
    )
}
