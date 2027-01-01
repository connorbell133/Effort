use rune::{Align, El, row, text};

use crate::ui::tokens::{self, Theme};

/// What a line of a diff did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Change {
    Same,
    Added,
    Removed,
}

/// One line of a diff: its number, a plus or minus beside the tint, and the code. `number` is
/// `None` for the calm form the chat uses: no number and no colour, an added line on a faint
/// fill and a removed one struck through.
pub fn diff_line(number: Option<&str>, change: Change, code: &str, theme: &Theme) -> El {
    const NUMBER_W: f32 = 34.0;
    const SIGN_W: f32 = 22.0;
    let plain = number.is_none();
    let cell = |words: &str| text(words.to_owned()).font(tokens::FACT_MENU_MONO);
    let sign = match change {
        Change::Same => " ",
        Change::Added => "+",
        Change::Removed => "−",
    };
    let sign_color = match (plain, change) {
        (true, _) => theme.quiet,
        (false, Change::Removed) => theme.failed,
        (false, _) => theme.done,
    };
    let code_color = match (plain, change) {
        (true, Change::Removed) => theme.quiet,
        (true, _) | (false, Change::Same) => theme.body,
        (false, _) => theme.text,
    };
    let words = cell(code).color(code_color).nowrap();
    let line = row()
        .h(tokens::DIFF_LINE_H)
        .children(number.map(|number| {
            cell(number)
                .color(theme.quiet)
                .w(NUMBER_W)
                .align(Align::End)
        }))
        .child(
            cell(sign)
                .color(sign_color)
                .w(SIGN_W)
                .align(Align::Center)
                .a11y_hidden(),
        )
        .child(if plain && change == Change::Removed {
            words.strike(0, code.len(), None)
        } else {
            words
        });
    match (plain, change) {
        (_, Change::Same) | (true, Change::Removed) => line,
        (true, Change::Added) => line.fill(theme.hover),
        (false, Change::Added) => line.fill(theme.done.alpha(tokens::DIFF_TINT)),
        (false, Change::Removed) => line.fill(theme.failed.alpha(tokens::DIFF_TINT)),
    }
}
