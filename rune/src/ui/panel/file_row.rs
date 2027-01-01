use rune::{El, row, text};

use crate::ui::controls::focus;
use crate::ui::marks;
use crate::ui::tokens::{self, Theme};

/// What happened to a changed file. New and deleted are said in words before the folder, so
/// colour is never the only signal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FileChange {
    Edited,
    New,
    Deleted,
}

/// A changed file in the Changes tab.
#[derive(Clone, Debug)]
pub struct FileRow<'a> {
    pub name: &'a str,
    pub folder: &'a str,
    /// Lines added and removed, such as "96". `None` hides the count.
    pub added: Option<&'a str>,
    pub removed: Option<&'a str>,
    /// Its diff shows under it.
    pub open: bool,
    pub change: FileChange,
}

/// One changed file: a fold chevron, its name and folder, and its line counts. `button` is the
/// whole row, which shows or hides the file's diff.
pub fn file_row(says: &FileRow, button: El, theme: &Theme) -> El {
    let gone = says.change == FileChange::Deleted;
    let name = text(says.name.to_owned()).font(tokens::ROW).a11y_hidden();
    let name = if gone {
        name.color(theme.quiet).strike(0, says.name.len(), None)
    } else {
        name.color(theme.text)
    };
    let folder = match says.change {
        FileChange::Edited => says.folder.to_owned(),
        FileChange::New => format!("new · {}", says.folder),
        FileChange::Deleted => format!("deleted · {}", says.folder),
    };
    let count = |sign: &str, lines: Option<&str>, color| {
        lines.map(|lines| {
            text(format!("{sign}{lines}"))
                .font(tokens::FACT_ROW_MONO)
                .color(color)
                .a11y_hidden()
        })
    };
    let line = focus(button, theme)
        .expanded(says.open)
        .px(tokens::PAD)
        .py(tokens::ROW_INSET)
        .gap(tokens::GAP)
        .center_y()
        .radius(tokens::RADIUS_CARD)
        .child(marks::glyph(
            if says.open {
                &marks::CHEVRON_DOWN
            } else {
                &marks::CHEVRON_RIGHT
            },
            theme,
        ))
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .gap(tokens::GAP)
                .items_baseline()
                .child(name)
                .child(
                    text(folder)
                        .font(tokens::FACT_ROW)
                        .color(theme.quiet)
                        .grow(1.0)
                        .min_w(0.0)
                        .truncate()
                        .a11y_hidden(),
                ),
        )
        .child(
            row()
                .gap(tokens::HALF_PAD)
                .children(count("+", says.added, theme.done))
                .children(count("−", says.removed, theme.failed)),
        );
    if says.open {
        line.fill(theme.hover)
    } else {
        line.hover_fill(theme.hover)
    }
}
