use rune::{El, col, text};

use crate::ui::tokens::{self, Theme};

/// What a block was asked to do: a small label ("Task", "Command"), the words, and when it
/// counts as done (`""` for no such line). `code`: the words are a shell's command, set in the
/// monospace font.
pub fn task_block(label: &str, words: &str, finish: &str, code: bool, theme: &Theme) -> El {
    let task = if code {
        text(words.to_owned())
            .font(tokens::MENU_ROW_MONO)
            .color(theme.text)
            .wrap_anywhere()
    } else {
        text(words.to_owned())
            .font(tokens::ROW)
            .color(theme.body)
            .wrap()
    };
    col()
        .px(tokens::PAD)
        .pt(tokens::SNUG)
        .pb(tokens::PAD)
        .gap(tokens::HALF_PAD)
        .child(
            text(label.to_owned())
                .font(tokens::FACT_MEDIUM)
                .color(theme.quiet),
        )
        .child(task)
        .children((!finish.is_empty()).then(|| {
            text(finish.to_owned())
                .font(tokens::MENU)
                .color(theme.quiet)
                .wrap()
        }))
}
