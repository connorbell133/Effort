//! Settings → Effort (`EffortSettingsPanel.tsx`): the shown effort's own settings as its host
//! resolves them (`rex-effort settings`), grouped by area, read-only. The page reads with the
//! Settings read the Agents page uses, from the effort's own host, and never writes: its only
//! control is the effort picker, whose options name each effort by host and ID.

pub mod view;

use rune::Tx;

use super::Page as SettingsPage;
use crate::Shell;
use crate::engine::config::SettingRow;
use crate::model::Target;

/// What the page keeps while it shows.
#[derive(Debug, Default)]
pub struct Page {
    /// The picker's options are open.
    pub menu: bool,
    /// The effort shown before it stopped being a live effort, said to be missing while the
    /// default effort shows in its place (`settingsEffortFor`, EFT-347).
    pub missing: Option<Target>,
}

/// `effortSetting` (`projectDashboard.logic.ts`): the keys the project dashboard and Agents own
/// are not shown here.
pub fn shown(key: &str) -> bool {
    ![
        "project",
        "project_lead",
        "checkout",
        "repos",
        "tickets_dir",
        "linear_projects",
        "burst",
    ]
    .iter()
    .any(|k| {
        key == *k
            || key
                .strip_prefix(k)
                .is_some_and(|rest| rest.starts_with('.'))
    })
}

/// `groupByArea`: the shown rows by area, areas and rows in the order the engine sent them.
pub fn areas(rows: &[SettingRow]) -> Vec<(&str, Vec<&SettingRow>)> {
    let mut areas: Vec<(&str, Vec<&SettingRow>)> = vec![];
    for row in rows.iter().filter(|r| shown(&r.key)) {
        match areas.iter_mut().find(|(area, _)| *area == row.area) {
            Some((_, list)) => list.push(row),
            None => areas.push((&row.area, vec![row])),
        }
    }
    areas
}

/// `effortSettingText`: a key's label and one-line description. A key this build has no copy
/// for (a newer host's) reads as words, never as a raw key.
pub fn copy(key: &str) -> (String, &'static str) {
    let known = |label: &str, description| (label.to_owned(), description);
    match key {
        "orchestrator" => known(
            "Orchestrator block",
            "The effort's one orchestrator. It stays placed and receives kickoffs and DONE / NEEDS YOU notices.",
        ),
        "kickoff" => known(
            "Kickoff message",
            "What the orchestrator is sent to start a ticket. {ticket} is replaced by the ticket id.",
        ),
        "agent_cmd" => known(
            "Agent command",
            "The command that starts an agent when a burst's profile names none, such as claude --model opus.",
        ),
        "ticket" => known(
            "Ticket pattern",
            "A regular expression that finds ticket ids in PR titles and branches.",
        ),
        "tickets" => known(
            "Extra tickets",
            "Tickets this effort owns besides its bursts' own. A PR naming one belongs to the effort.",
        ),
        "since_days" => known(
            "PR lookback (days)",
            "How far back to look for your PRs in the effort's repos.",
        ),
        "pr_poll_seconds" => known(
            "PR refresh (seconds)",
            "How often open PRs are fetched from GitHub. 0 always asks.",
        ),
        "merge_ready" => known(
            "Merge-ready checks",
            "What an open PR needs before it counts as ready to merge: not a draft, checks green, review approved, proof current, or a named check command.",
        ),
        "proof_marker" => known(
            "Proof marker",
            "A PR comment counts as proof when it contains this text and its first line names a commit.",
        ),
        "ask_marker" => known(
            "Question marker",
            "Text printed on an agent's screen that means it needs you, when it can't signal directly.",
        ),
        "done_marker" => known(
            "Done marker",
            "Text printed on an agent's screen that means it finished, when it can't signal directly.",
        ),
        "typing_marker" => known(
            "Prompt pattern",
            "How an agent's prompt line starts. Text typed after it is never overwritten by a nudge or send.",
        ),
        "screen_chrome" => known(
            "Terminal overlay text",
            "Text a terminal draws over its own screen, such as its hint while scrolled up. A block's status line skips screen lines that contain it.",
        ),
        "notify_orchestrator" => known(
            "Tell the orchestrator about signals",
            "Types each new DONE or NEEDS YOU from an agent into the orchestrator once.",
        ),
        "nudge_after" => known(
            "Nudge after (seconds)",
            "How long a burst can sit idle and unfinished before it is reminded what is left.",
        ),
        "nudge_max" => known(
            "Nudges per burst",
            "How many reminders an idle burst gets at most.",
        ),
        "auto_detach" => known(
            "Detach new blocks",
            "Moves a block Effort started in its own window into its folder once its agent has started.",
        ),
        "folders" => known(
            "Folder rules",
            "Name patterns that put blocks in a folder other than the default.",
        ),
        "roles" => known(
            "Role rules",
            "Name patterns that set a block's role before it is guessed from its process.",
        ),
        "role_folders" => known(
            "Folders by role",
            "The folder for blocks that are not agents: recorders, services and shells.",
        ),
        "recorder" => known("Proof recorder", "The plugin that records proof for PRs."),
        "interval" => known(
            "Refresh (seconds)",
            "How often the effort's state is recomputed.",
        ),
        "board_window" => known(
            "Open a Board window",
            "Also opens a terminal Board window when the effort is created.",
        ),
        "theme" => known("Board theme", "The colour theme of the terminal Board."),
        "port_range" => known(
            "Port range",
            "The ports services and rex-effort port lease from.",
        ),
        "dictation_vocabulary" => known(
            "Dictation words",
            "Words dictation should spell exactly as written here, added to the effort's own glossary.",
        ),
        _ => {
            let last = key
                .rsplit('.')
                .next()
                .filter(|l| !l.is_empty())
                .unwrap_or(key);
            let words = last
                .split(['_', '-'])
                .filter(|w| !w.is_empty())
                .collect::<Vec<_>>()
                .join(" ");
            let mut chars = words.chars();
            let label = match chars.next() {
                Some(first) => first.to_uppercase().chain(chars).collect(),
                None => key.to_owned(),
            };
            (label, "")
        }
    }
}

/// `SettingInheritance`: the layer a row's value comes from, and what its marker says. `None`
/// when the engine names no source.
pub fn source(source: &str) -> Option<(&'static str, &'static str)> {
    Some(match source {
        "" => return None,
        "project" => ("This project", "Shared by this project's efforts"),
        "effort" => ("This effort", "Overridden for this effort"),
        "global" => (
            "Global (burst.json)",
            "Inherited from the global burst.json",
        ),
        _ => ("Built-in", "Built-in default"),
    })
}

/// `EffortPicker`'s option text: the effort, and its host when it is not this Mac.
pub fn label(target: &Target) -> String {
    if target.host == "local" {
        target.session.clone()
    } else {
        format!("{} · {}", target.session, target.host)
    }
}

/// `missingEffortText`, naming each effort as the picker does.
pub fn missing_text(missing: &Target, shown: Option<&Target>) -> String {
    let instead = shown
        .map(|s| format!(" Showing {} instead.", label(s)))
        .unwrap_or_default();
    format!("No effort named “{}”.{instead}", label(missing))
}

/// `rex-effort -e NAME config set KEY VALUE`, the name quoted when it holds a space.
pub fn set_command(effort: &str) -> String {
    let name = if effort.chars().any(char::is_whitespace) {
        format!("\"{effort}\"")
    } else {
        effort.to_owned()
    };
    format!("rex-effort -e {name} config set KEY VALUE")
}

/// The picker's trigger; its options are keyed by effort ([`Target::key`]).
pub const PICKER: &str = "settings-effort-picker";

impl Shell {
    fn effort_page(&mut self) -> Option<&mut Page> {
        match &mut self.settings.as_mut()?.page {
            SettingsPage::Effort(page) => Some(page),
            _ => None,
        }
    }

    pub fn toggle_effort_picker(&mut self) {
        if let Some(page) = self.effort_page() {
            page.menu = !page.menu;
        }
    }

    /// Closes the picker's options and gives its trigger focus.
    pub fn close_effort_picker(&mut self, tx: &mut Tx) {
        if let Some(page) = self.effort_page() {
            page.menu = false;
            tx.focus(PICKER, false);
        }
    }

    /// An option picked: that effort shows, read from its own host, and nothing is missing.
    pub fn pick_effort(&mut self, target: Target, tx: &mut Tx) {
        self.close_effort_picker(tx);
        if let Some(page) = self.effort_page() {
            page.missing = None;
        }
        self.choose_settings(target, tx);
    }

    /// The live efforts changed. On this page, a shown effort that is no longer one is said to
    /// be missing and the first effort shows in its place; with none shown, the first to appear
    /// shows. The Agents page keeps its effort, as it always has.
    pub fn settings_follow_efforts(&mut self) {
        let Some(state) = &self.settings else {
            return;
        };
        if !matches!(state.page, SettingsPage::Effort(_)) {
            return;
        }
        let shown = state.target.clone();
        if shown.as_ref().is_some_and(|t| self.is_effort(t)) {
            return;
        }
        let first = self.efforts().into_iter().next();
        match (shown, first) {
            (None, None) => {}
            (None, Some(first)) => self.pick_settings(first),
            (Some(gone), first) => {
                match first {
                    Some(first) => self.pick_settings(first),
                    None => self.show_no_effort(),
                }
                if let Some(page) = self.effort_page() {
                    page.missing = Some(gone);
                    page.menu = false;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests;
