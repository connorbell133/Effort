use rune::El;

use crate::ui::controls;
use crate::ui::panel::{detail_row, section_head, task_text};
use crate::ui::tokens::Theme;

/// What an effort's Details tab shows: the orchestrator's own block.
pub struct EffortDetails<'a> {
    /// What the orchestrator is doing, beside the head, such as "Waiting for your answer".
    pub state: &'a str,
    /// What the effort is for.
    pub task: &'a str,
    /// Each fact's name and value, and whether the value is set in the monospace font.
    pub facts: Vec<(&'a str, &'a str, bool)>,
    /// How much context is left, such as "64% left", and that share from 0 to 1.
    pub context: Option<(&'a str, f32)>,
}

/// An effort's Details tab: the "Orchestrator" head, the task, a row for each fact, then the
/// context meter.
pub fn effort_details(parts: EffortDetails, theme: &Theme) -> Vec<El> {
    let mut lines = vec![
        section_head("Orchestrator", parts.state, vec![], theme),
        task_text(parts.task, theme),
    ];
    let facts = parts.facts.into_iter();
    lines.extend(facts.map(|(label, value, code)| detail_row(label, value, code, theme)));
    lines.extend(
        parts
            .context
            .map(|(value, share)| controls::meter("Context", value, share, false, theme)),
    );
    lines
}
