use rune::El;

use crate::ui::panel::{WorkRow, work_row};
use crate::ui::tokens::Theme;

/// An effort's Work tab: its ticket, then each burst's pull request. Each row comes with its
/// button and the button's label, for a row that needs the person to act.
pub fn work(rows: Vec<(WorkRow, Option<(El, &str)>)>, theme: &Theme) -> Vec<El> {
    rows.into_iter()
        .map(|(row, action)| work_row(&row, action, theme))
        .collect()
}
