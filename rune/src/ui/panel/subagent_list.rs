use rune::{El, col};

use crate::ui::tokens;

/// A burst's subagents: a row for each one still working, then the summary row that shows or
/// hides the finished ones, such as "3 finished". The rows are SidebarRows, which the caller
/// builds.
pub fn subagent_list(rows: Vec<El>) -> El {
    col().pt(tokens::TIGHT).children(rows)
}
