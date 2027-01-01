use rune::El;

use crate::ui::panel::{ReportLine, Verdict, report_body, verdict_bar};
use crate::ui::tokens::Theme;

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
}

/// A burst's Report tab: what it reported, then the verdict on it.
pub fn report(parts: Report, theme: &Theme) -> Vec<El> {
    vec![
        report_body(parts.title, &parts.lines, theme),
        verdict_bar(
            parts.verdict,
            parts.reason,
            parts.accept,
            parts.reject,
            theme,
        ),
    ]
}
