use rune::{El, col, row, text};

use crate::ui::controls;
use crate::ui::tokens::{self, Theme};

/// A burst's subagents: a row for each one still working, then the words that show or hide the
/// finished ones, such as "3 finished", with their button. The words start under the rows'
/// names.
pub fn subagent_list(rows: Vec<El>, finished: Option<(El, &str)>, theme: &Theme) -> El {
    let fold = finished.map(|(button, words)| {
        row()
            .py(tokens::ROW_INSET)
            .pl(tokens::PAD + tokens::SYMBOL + tokens::GAP)
            .pr(tokens::PAD)
            .child(
                controls::focus(button, theme)
                    .radius(tokens::RADIUS_SMALL)
                    .hover_group()
                    .child(
                        text(words.to_owned())
                            .font(tokens::ROW)
                            .color(theme.quiet)
                            .group_color(theme.text)
                            .a11y_hidden(),
                    ),
            )
    });
    col().pt(tokens::TIGHT).children(rows).children(fold)
}
