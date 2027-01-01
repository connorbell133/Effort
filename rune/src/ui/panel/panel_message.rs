use rune::{El, col, text};

use crate::ui::controls::{self, Tone};
use crate::ui::tokens::{self, Theme};

/// What happened in a panel that could not show its content, in one line, then why or what to
/// do (`""` for none), then its one button, `(button, label)`.
pub fn panel_message(title: &str, words: &str, action: Option<(El, &str)>, theme: &Theme) -> El {
    const TOP: f32 = 14.0;
    col()
        .px(tokens::PAD)
        .pt(TOP)
        .pb(tokens::PAD)
        .gap(tokens::HALF_PAD)
        .items_start()
        .child(
            text(title.to_owned())
                .font(tokens::ROW)
                .color(theme.text)
                .wrap(),
        )
        .children((!words.is_empty()).then(|| {
            text(words.to_owned())
                .font(tokens::MENU)
                .color(theme.quiet)
                .wrap()
                .pb(tokens::HALF_PAD)
        }))
        .children(
            action
                .map(|(button, label)| controls::ask_button(button, label, Tone::Secondary, theme)),
        )
}
