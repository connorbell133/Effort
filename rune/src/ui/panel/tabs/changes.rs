use rune::{El, col};

use crate::ui::controls;
use crate::ui::panel::{Change, ChangesSummary, FileRow, changes_summary, diff_line, file_row};
use crate::ui::tokens::{self, Theme};

/// One changed file of the Changes tab.
pub struct ChangedFile<'a> {
    pub row: FileRow<'a>,
    /// The whole row's button, which shows or hides the file's diff.
    pub button: El,
    /// The file's diff, drawn while the row is open: each line's number, what it did and its
    /// code.
    pub lines: Vec<(&'a str, Change, &'a str)>,
}

/// What a burst's Changes tab shows.
pub struct Changes<'a> {
    pub summary: ChangesSummary<'a>,
    /// The summary's filter button.
    pub filter: El,
    /// The summary's more button, and whether its menu is open.
    pub more: Option<(El, bool)>,
    /// The filter field, while it is open: its text input, its placeholder and the button
    /// that clears it.
    pub field: Option<(El, &'a str, El)>,
    pub files: Vec<ChangedFile<'a>>,
    /// A panel message after the files, for a filter that matches none of them. The field
    /// stays above it, so the filter can be changed where it was typed.
    pub message: Option<El>,
}

/// A burst's Changes tab: the totals, then each changed file with its diff under it while it is
/// open.
pub fn changes(parts: Changes, theme: &Theme) -> Vec<El> {
    let mut lines = vec![changes_summary(
        &parts.summary,
        parts.filter,
        parts.more,
        theme,
    )];
    let filtering = parts.field.is_some();
    if let Some((field, placeholder, clear)) = parts.field {
        lines.push(controls::filter_field(field, placeholder, clear, theme));
    }
    let mut files = vec![];
    for file in parts.files {
        files.push(file_row(&file.row, file.button, theme));
        if file.row.open {
            let diff = file
                .lines
                .into_iter()
                .map(|(number, change, code)| diff_line(Some(number), change, code, theme));
            files.push(col().pt(tokens::HALF_PAD).pb(tokens::SNUG).children(diff));
        }
    }
    if filtering && !files.is_empty() {
        // The matches sit 6 under the field.
        lines.push(col().pt(tokens::HALF_PAD).children(files));
    } else {
        lines.extend(files);
    }
    lines.extend(parts.message);
    lines
}
