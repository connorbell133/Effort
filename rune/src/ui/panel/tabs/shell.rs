use rune::El;

use crate::ui::panel::{setup, shell_details};
use crate::ui::tokens::Theme;

/// What a shell's Details tab shows.
pub struct Shell<'a> {
    pub command: &'a str,
    /// The button that opens what the shell serves, and its words, such as "Open
    /// localhost:5173".
    pub open: Option<(El, &'a str)>,
    /// The button that stops it, and its words.
    pub stop: Option<(El, &'a str)>,
    pub started_by: &'a str,
    pub folder: &'a str,
}

/// A shell's Details tab: its command and buttons, then its setup, which has no fold.
pub fn shell(parts: Shell, theme: &Theme) -> Vec<El> {
    vec![
        shell_details(parts.command, parts.open, parts.stop, theme),
        setup(None, parts.started_by, parts.folder, theme),
    ]
}
