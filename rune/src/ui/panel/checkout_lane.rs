use rune::{El, el, row, text};

use crate::ui::marks::{self, PullRequest};
use crate::ui::tokens::{self, Theme};

/// One checkout of the effort. Plain values: the caller decides them from the app's state.
#[derive(Clone, Debug)]
pub struct CheckoutLane<'a> {
    pub branch: &'a str,
    /// It hangs under the checkout it came from. Off for a repository's main checkout.
    pub fork: bool,
    /// A quiet fact at the right: uncommitted work, or what a queued burst waits for.
    pub changes: Option<&'a str>,
    pub pull_request: Option<PullRequest>,
    /// The pull request's number, such as "#131".
    pub number: Option<&'a str>,
    /// What is wrong, in amber: "Two writers", "Missing", "Orphan".
    pub trouble: Option<&'a str>,
    /// A finished lane goes dim.
    pub finished: bool,
}

/// A checkout's lane: its place in the tree, its branch, the agents working in it (one
/// `lane_agent` each), then its uncommitted work and pull request at the right.
pub fn checkout_lane(says: &CheckoutLane, agents: Vec<El>, theme: &Theme) -> El {
    let fact = |words: &str, color| text(words.to_owned()).font(tokens::FACT_MENU).color(color);
    let number_color = match says.pull_request {
        Some(PullRequest::Merged) => theme.merged,
        Some(PullRequest::Ready) => theme.needs_you,
        _ => theme.quiet,
    };
    row()
        .min_h(tokens::BAR_H)
        .px(tokens::PAD)
        .gap(tokens::GAP)
        .center_y()
        .child(marks::lane_mark(says.fork, theme))
        .child(
            text(says.branch.to_owned())
                .font(tokens::FACT_MENU_MONO)
                .color(if says.finished {
                    theme.quiet
                } else {
                    theme.text
                })
                .shrink()
                .truncate(),
        )
        .children((!agents.is_empty()).then(|| row().gap(tokens::GAP).center_y().children(agents)))
        .children(says.trouble.map(|trouble| {
            text(trouble.to_owned())
                .font(tokens::FACT_MENU_MEDIUM)
                .color(theme.needs_you)
        }))
        .child(el().grow(1.0).min_w(0.0))
        .children(says.changes.map(|changes| fact(changes, theme.quiet)))
        .children(
            says.pull_request
                .map(|state| marks::pull_request_mark(state, theme)),
        )
        .children(says.number.map(|number| fact(number, number_color)))
}
