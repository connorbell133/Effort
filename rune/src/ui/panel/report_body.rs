use rune::{El, col, el, row, text};

use crate::ui::tokens::{self, Theme};

/// One line of a burst's report under its title.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReportLine<'a> {
    Paragraph(&'a str),
    /// The name of a part, such as "What changed".
    Heading(&'a str),
    /// One point of a list, drawn after a dash.
    Point(&'a str),
}

/// What a burst reported when it finished: its title, then its paragraphs, headings and points.
pub fn report_body(title: &str, lines: &[ReportLine], theme: &Theme) -> El {
    let words = |words: &str| {
        text(words.to_owned())
            .font(tokens::ROW_TITLE)
            .color(theme.body)
            .wrap()
    };
    let line = |line: &ReportLine| match *line {
        ReportLine::Paragraph(said) => words(said),
        // Paper sets the heading inside a line of the default text size, which stands half a
        // point taller than the heading's own line and pushes it down by as much.
        ReportLine::Heading(name) => el().pt(tokens::GAP + 0.5).child(
            text(name.to_owned())
                .font(tokens::ROW_SEMIBOLD)
                .color(theme.text)
                .role("heading"),
        ),
        ReportLine::Point(said) => row()
            .gap(tokens::GAP)
            .child(
                text("–")
                    .font(tokens::ROW_TITLE)
                    .color(theme.quiet)
                    .a11y_hidden(),
            )
            .child(words(said).grow(1.0).min_w(0.0)),
    };
    col()
        .px(tokens::PAD)
        .pt(tokens::SNUG)
        .pb(tokens::PAD)
        .gap(tokens::HALF_PAD)
        .child(
            text(title.to_owned())
                .font(tokens::TITLE)
                .color(theme.text)
                .role("heading")
                .wrap(),
        )
        .children(lines.iter().map(line))
}
