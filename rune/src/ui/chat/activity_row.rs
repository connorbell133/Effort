use rune::{El, Icon, icon, text};

use crate::ui::controls::focus;
use crate::ui::marks;
use crate::ui::tokens::{self, Theme};

/// What an activity row is about, which picks its icon.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Activity {
    Command,
    Read,
    /// The agent looked at a picture. The row opens to show it.
    Image,
    Edit,
    Search,
    /// A finished turn, or a decision the user made.
    Summary,
    /// The kickoff message Effort sent.
    Brief,
    /// The agent's thinking, folded to its first line.
    Thinking,
}

impl Activity {
    fn icon(self) -> &'static Icon {
        match self {
            Activity::Command => &marks::PROMPT,
            Activity::Read => &marks::READ,
            Activity::Image => &marks::IMAGE,
            Activity::Edit => &marks::EDIT,
            Activity::Search => &marks::FIND,
            Activity::Summary => &marks::DONE,
            Activity::Brief => &marks::BRIEF,
            Activity::Thinking => &marks::THINKING,
        }
    }

    /// Its detail is a sentence, not a tool's input, so it is set in the interface's font.
    fn says_words(self) -> bool {
        matches!(
            self,
            Activity::Summary | Activity::Brief | Activity::Thinking
        )
    }
}

/// One line of what the agent did.
#[derive(Clone, Copy, Debug)]
pub struct ActivityRow<'a> {
    pub activity: Activity,
    /// The tool's name, a turn's summary ("Worked for 4m") or "Kickoff from Effort".
    pub label: &'a str,
    /// The tool's input, the summary's counts, or how the brief starts.
    pub detail: &'a str,
    /// Lines an edit added and removed, such as "+12" and "−3". `""` hides one.
    pub added: &'a str,
    pub removed: &'a str,
    /// A row that opens: `Some(true)` while it is open. A summary opens to its tool rows, an
    /// image row to its picture, an edit to its diff.
    pub fold: Option<bool>,
    /// The one row of a turn still running: it names the current step, in brighter text.
    pub live: bool,
}

/// An activity row. `line` is the row itself: the button that opens it when it folds, a plain
/// row when it does not.
pub fn activity_row(line: El, says: &ActivityRow, theme: &Theme) -> El {
    let words = says.live || says.activity.says_words();
    let fact = |words: &str| {
        (!words.is_empty()).then(|| {
            text(words.to_owned())
                .font(tokens::FACT_MENU)
                .color(theme.quiet)
                .a11y_hidden()
        })
    };
    let line = match says.fold {
        Some(open) => focus(line, theme)
            .expanded(open)
            .radius(tokens::RADIUS_SMALL),
        None => line,
    };
    line.h(tokens::ROW_H)
        .px(tokens::TIGHT)
        .gap(tokens::GAP)
        .center_y()
        .child(
            icon(says.activity.icon(), tokens::MARK)
                .color(if says.live { theme.mark } else { theme.idle })
                .a11y_hidden(),
        )
        .child(
            text(says.label.to_owned())
                .font(tokens::MENU)
                .color(if says.live { theme.text } else { theme.quiet })
                .a11y_hidden(),
        )
        .child(
            text(says.detail.to_owned())
                .font(if words {
                    tokens::MENU
                } else {
                    tokens::FACT_MENU_MONO
                })
                .color(theme.quiet)
                .min_w(0.0)
                .truncate()
                .a11y_hidden(),
        )
        .children(fact(says.added))
        .children(fact(says.removed))
        .children(says.fold.map(|open| {
            icon(
                if open {
                    &marks::SMALL_CHEVRON_DOWN
                } else {
                    &marks::SMALL_CHEVRON_RIGHT
                },
                tokens::ICON_SMALL,
            )
            .color(theme.idle)
            .a11y_hidden()
        }))
}
