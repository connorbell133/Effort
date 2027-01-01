use rune::{El, col, el, row, text};

use crate::ui::controls::{self, Tone};
use crate::ui::marks::{self, PullRequest};
use crate::ui::tokens::{self, Theme};

/// How a work row's status reads. Plain is for a state that does not wait on you.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkTone {
    Plain,
    Needs,
    Failed,
    Merged,
}

/// A ticket or a pull request of the effort.
#[derive(Clone, Debug)]
pub struct WorkRow<'a> {
    /// A pull request, which draws its mark; otherwise a ticket.
    pub pull_request: bool,
    pub title: &'a str,
    /// The ticket a pull request is linked to, such as "EFT-217": then one row stands for both.
    pub ticket: Option<&'a str>,
    /// The ticket's key or the pull request's number.
    pub reference: &'a str,
    pub status: &'a str,
    pub tone: WorkTone,
}

/// One row of the Work tab: a mark, a title, and under it the reference and the status, then
/// the row's one button, `(button, label)`, tinted only when the row needs you.
pub fn work_row(says: &WorkRow, action: Option<(El, &str)>, theme: &Theme) -> El {
    let (color, state) = match says.tone {
        WorkTone::Plain => (theme.quiet, PullRequest::Open),
        WorkTone::Needs => (theme.needs_you, PullRequest::Ready),
        WorkTone::Failed => (theme.failed, PullRequest::Failed),
        WorkTone::Merged => (theme.merged, PullRequest::Merged),
    };
    let fact = |words: &str, color| text(words.to_owned()).font(tokens::MENU).color(color);
    let mut facts = row().gap(tokens::HALF_PAD);
    if let Some(ticket) = says.ticket {
        facts = facts
            .child(fact(ticket, theme.quiet))
            .child(fact("·", theme.quiet).a11y_hidden());
    }
    facts = facts.child(fact(says.reference, theme.quiet));
    // A ticket with no status ends at its reference, with no dot after it.
    if !says.status.is_empty() {
        facts = facts
            .child(fact("·", theme.quiet).a11y_hidden())
            .child(fact(says.status, color));
    }
    row()
        .px(tokens::PAD)
        .py(tokens::HALF_PAD)
        .gap(tokens::GAP)
        .items_start()
        .child(
            el().size(tokens::SYMBOL, tokens::LINE_H)
                .center()
                .child(if says.pull_request {
                    marks::pull_request_mark(state, theme)
                } else {
                    marks::glyph(&marks::TICKET, theme)
                }),
        )
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .items_start()
                .child(
                    text(says.title.to_owned())
                        .font(tokens::ROW)
                        .color(theme.text)
                        .wrap(),
                )
                .child(facts)
                .children(action.map(|(button, label)| {
                    let tone = if says.tone == WorkTone::Needs {
                        Tone::Needs
                    } else {
                        Tone::Secondary
                    };
                    el().pt(tokens::GAP)
                        .child(controls::ask_button(button, label, tone, theme))
                })),
        )
}
