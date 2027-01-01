use rune::{El, text};

use super::focus;
use crate::ui::tokens::{self, Theme};

/// What an answer or action button is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tone {
    /// The suggested answer: the one filled button.
    Primary,
    /// Any other answer.
    Secondary,
    /// Only a word: Reply…, Open.
    Text,
    /// The one coloured action in a panel, in the colour of the row's state.
    Needs,
    Finished,
    Failed,
}

/// A small button that answers a question or acts on a row.
pub fn ask_button(button: El, label: &str, tone: Tone, theme: &Theme) -> El {
    let tint = match tone {
        Tone::Needs => Some(theme.needs_you),
        Tone::Finished => Some(theme.done),
        Tone::Failed => Some(theme.failed),
        Tone::Primary | Tone::Secondary | Tone::Text => None,
    };
    let (font, color) = match tone {
        Tone::Primary => (tokens::FACT_SEMIBOLD, theme.button_text),
        Tone::Text => (tokens::FACT, theme.quiet),
        _ => (tokens::FACT_MEDIUM, theme.text),
    };
    let mut word = text(label.to_owned()).font(font).color(color).a11y_hidden();
    if tone == Tone::Text {
        word = word.group_color(theme.text);
    }
    let button = focus(button, theme)
        .h(tokens::ROW_H)
        .px(if tone == Tone::Text {
            tokens::TIGHT
        } else {
            tokens::GAP
        })
        .center_y()
        .radius(tokens::RADIUS_ROW)
        .hover_group()
        .child(word);
    match (tint, tone) {
        (Some(tint), _) => button
            .fill(tint.alpha(tokens::TINT_FILL))
            .border(1.0, tint.alpha(tokens::TINT_EDGE)),
        (None, Tone::Primary) => button.fill(theme.button),
        (None, Tone::Secondary) => button.fill(theme.active),
        (None, _) => button,
    }
}
