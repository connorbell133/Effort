use rune::{Align, El, col, row, text};

use crate::ui::controls::{self, Tone};
use crate::ui::marks::{self, PixelKind, PixelStatus};
use crate::ui::tokens::{self, Theme};

/// What is true of a conversation that has nothing to show or cannot go on, centred in the
/// room it is given: a sentence, what it means for the user, and the way out, `(button,
/// label)`, with a second beside it. `symbol` puts a pixel symbol above the title, for an
/// empty conversation.
pub fn notice(
    symbol: Option<PixelKind>,
    title: &str,
    words: &str,
    action: Option<(El, &str)>,
    second: Option<(El, &str)>,
    theme: &Theme,
) -> El {
    let actions =
        action.map(|(button, label)| {
            row()
                .pt(tokens::GAP)
                .gap(tokens::GAP)
                .child(controls::ask_button(button, label, Tone::Primary, theme))
                .children(second.map(|(button, label)| {
                    controls::ask_button(button, label, Tone::Secondary, theme)
                }))
        });
    col()
        .grow(1.0)
        .min_h(0.0)
        .px(tokens::INDENT)
        .gap(tokens::GAP)
        .center()
        .children(symbol.map(|kind| marks::pixel_symbol(kind, PixelStatus::Waiting, theme)))
        .child(
            text(title.to_owned())
                .font(tokens::EFFORT_TITLE)
                .color(theme.text)
                .wrap()
                .align(Align::Center)
                .role("heading"),
        )
        .child(
            text(words.to_owned())
                .font(tokens::MENU_LOOSE)
                .color(theme.quiet)
                .wrap()
                .align(Align::Center),
        )
        .children(actions)
}
