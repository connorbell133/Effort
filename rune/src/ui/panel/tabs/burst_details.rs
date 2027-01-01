use rune::{El, col};

use crate::ui::controls;
use crate::ui::panel::{WorkRow, setup, subagent_list, task_block, work_row};
use crate::ui::tokens::{self, Theme};

/// What a burst's Details tab shows. A section with nothing in it is left out.
pub struct BurstDetails<'a> {
    /// What the burst was asked to do, and when it counts as done.
    pub task: &'a str,
    pub finish: &'a str,
    /// Its ticket and pull request, each with its button and the button's label.
    pub work: Vec<(WorkRow<'a>, Option<(El, &'a str)>)>,
    /// How much context it has used, such as "62%", that share from 0 to 1, and whether it is
    /// running out.
    pub context: Option<(&'a str, f32, bool)>,
    /// A sidebar row for each subagent still working.
    pub subagents: Vec<El>,
    /// The words that show or hide the finished subagents, such as "3 finished", and their
    /// button.
    pub finished: Option<(El, &'a str)>,
    /// The Setup section's chevron, and whether its facts show.
    pub setup: (El, bool),
    pub started_by: &'a str,
    pub folder: &'a str,
}

/// A burst's Details tab: the task, then Work, Context, Subagents and Setup, each under its
/// label.
pub fn burst_details(parts: BurstDetails, theme: &Theme) -> Vec<El> {
    // The room around the Work rows, which bring most of their own.
    const WORK_ABOVE: f32 = 3.0;
    const WORK_BELOW: f32 = 1.0;
    let label = |name: &str| controls::zone_label(name, vec![], false, theme);
    let mut lines = vec![task_block("Task", parts.task, parts.finish, false, theme)];
    if !parts.work.is_empty() {
        let rows = parts.work.into_iter();
        lines.push(label("Work"));
        lines.push(
            col()
                .pt(WORK_ABOVE)
                .pb(WORK_BELOW)
                .children(rows.map(|(row, action)| work_row(&row, action, theme))),
        );
    }
    if let Some((value, share, low)) = parts.context {
        lines.push(label("Context"));
        lines.push(
            col()
                .pt(tokens::HALF_PAD)
                .pb(tokens::TIGHT)
                .child(controls::meter("Used", value, share, low, theme)),
        );
    }
    if !parts.subagents.is_empty() || parts.finished.is_some() {
        lines.push(label("Subagents"));
        lines.push(subagent_list(parts.subagents, parts.finished, theme));
    }
    lines.push(setup(
        Some(parts.setup),
        parts.started_by,
        parts.folder,
        theme,
    ));
    lines
}
