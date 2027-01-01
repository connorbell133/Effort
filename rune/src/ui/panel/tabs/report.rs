use rune::{El, col};

use crate::ui::panel::{ReportLine, Verdict, reject_form, report_body, verdict_bar, verdict_rule};
use crate::ui::tokens::Theme;

/// The reject reason form's parts, while it is open.
pub struct Rejecting<'a> {
    /// Who the reason is sent to.
    pub recipient: &'a str,
    /// The reason's text input, keyed and bound to its text.
    pub field: El,
    pub cancel: El,
    pub send: El,
}

/// What a burst's Report tab shows.
pub struct Report<'a> {
    pub title: &'a str,
    pub lines: Vec<ReportLine<'a>>,
    /// Who judged the work and how, and why it was rejected.
    pub verdict: Verdict,
    pub reason: &'a str,
    /// The verdict's Accept and Reject… buttons.
    pub accept: El,
    pub reject: El,
    /// After "Reject…" is pressed: the form, which takes the verdict's place until it is sent
    /// or cancelled.
    pub rejecting: Option<Rejecting<'a>>,
}

/// A burst's Report tab: what it reported, then the verdict on it, or the form that says why
/// it is rejected in the verdict's place, under the same hairline.
pub fn report(parts: Report, theme: &Theme) -> Vec<El> {
    let foot = match parts.rejecting {
        Some(form) => col().child(verdict_rule(theme)).child(reject_form(
            form.recipient,
            form.field,
            form.cancel,
            form.send,
            theme,
        )),
        None => verdict_bar(
            parts.verdict,
            parts.reason,
            parts.accept,
            parts.reject,
            theme,
        ),
    };
    vec![report_body(parts.title, &parts.lines, theme), foot]
}
