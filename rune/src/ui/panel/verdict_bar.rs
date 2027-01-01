use rune::{El, col, el, row, text};

use crate::ui::controls::{self, Tone};
use crate::ui::tokens::{self, Theme};

/// Who judged a burst's work, and how. The orchestrator judges; Accept and Reject are the
/// person's override.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// The orchestrator has not judged yet.
    Waiting,
    Accepted,
    Rejected,
    /// The effort has no orchestrator.
    Unreviewed,
    YouAccepted,
    YouRejected,
}

/// The hairline between a burst's report and what is under it: the verdict, or the form that
/// takes its place.
pub fn verdict_rule(theme: &Theme) -> El {
    el().px(tokens::PAD)
        .child(el().h(1.0).w_full().fill(theme.line).a11y_hidden())
}

/// The verdict on a burst under a hairline, with the buttons that override it: Accept while
/// nobody has judged, Reject… until it is rejected. `reason` shows only when rejected.
pub fn verdict_bar(state: Verdict, reason: &str, accept: El, reject: El, theme: &Theme) -> El {
    let words = match state {
        Verdict::Waiting => "Waiting on the orchestrator".to_owned(),
        Verdict::Accepted => "Accepted by the orchestrator".to_owned(),
        Verdict::Rejected => format!("Rejected: {reason}"),
        Verdict::Unreviewed => "Finished, not reviewed".to_owned(),
        Verdict::YouAccepted => "Accepted by you".to_owned(),
        Verdict::YouRejected => format!("Rejected by you: {reason}"),
    };
    let unjudged = matches!(state, Verdict::Waiting | Verdict::Unreviewed);
    let rejected = matches!(state, Verdict::Rejected | Verdict::YouRejected);
    col().child(verdict_rule(theme)).child(
        row()
            .min_h(tokens::ROW_H)
            .px(tokens::PAD)
            .pt(tokens::PAD)
            .pb(tokens::TIGHT)
            .gap(tokens::TIGHT)
            .center_y()
            .child(
                text(words)
                    .font(tokens::MENU)
                    .color(theme.body)
                    .grow(1.0)
                    .min_w(0.0)
                    .wrap(),
            )
            .children(unjudged.then(|| controls::ask_button(accept, "Accept", Tone::Text, theme)))
            .children(
                (!rejected).then(|| controls::ask_button(reject, "Reject…", Tone::Text, theme)),
            ),
    )
}
