use rune::{El, icon};

use super::icons::{PULL_REQUEST, PULL_REQUEST_MERGED};
use crate::ui::tokens::{self, Theme};

/// Where a pull request stands. Open, failed checks and ready to merge are drawn alike: the row's
/// note and symbol say which. Merged is the quiet purple one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PullRequest {
    Open,
    Failed,
    Ready,
    Merged,
}

impl PullRequest {
    pub fn label(self) -> &'static str {
        match self {
            PullRequest::Open => "Pull request open",
            PullRequest::Failed => "Pull request checks failed",
            PullRequest::Ready => "Pull request ready to merge",
            PullRequest::Merged => "Pull request merged",
        }
    }
}

pub fn pull_request_mark(state: PullRequest, theme: &Theme) -> El {
    match state {
        PullRequest::Merged => {
            icon(&PULL_REQUEST_MERGED, tokens::MARK).color(theme.merged.alpha(0.75))
        }
        _ => icon(&PULL_REQUEST, tokens::MARK).color(theme.mark),
    }
    .a11y_hidden()
}
