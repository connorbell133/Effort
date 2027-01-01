use rune::{El, Icon, el, icon};

use crate::ui::tokens::{self, Theme};

/// A checkout that forks from the one above: the line down the lane and a branch off it.
static FORK_LINE: Icon = Icon {
    name: "ui-fork-line",
    view: 32.0,
    body: r#"<g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4 0v32"/><path d="M4 16h10"/></g>"#,
};

/// A repository's main checkout: a dot, and the line down to its forks.
static MAIN_MARK: Icon = Icon {
    name: "ui-main-mark",
    view: 32.0,
    body: r#"<circle cx="4" cy="16" r="3" fill="currentColor"/><path d="M4 20v12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>"#,
};

/// The mark at the start of a checkout lane, as tall as the lane so the lines of stacked lanes
/// join: a fork off the line, or the dot of the main checkout.
pub fn lane_mark(fork: bool, theme: &Theme) -> El {
    // An icon draws in a square as wide as its size; the mark is the left half of it.
    el().size(tokens::SYMBOL, tokens::BAR_H)
        .child(
            icon(if fork { &FORK_LINE } else { &MAIN_MARK }, tokens::BAR_H)
                .color(theme.mark)
                .absolute(0.0, 0.0),
        )
        .a11y_hidden()
}
