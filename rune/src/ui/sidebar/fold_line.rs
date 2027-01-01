use rune::{El, row, text};

use super::sidebar_row::TEXT_INSET;
use crate::ui::controls;
use crate::ui::tokens::{self, Theme};

/// Which of an effort's two folds is open. Opening one closes the other.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Fold {
    #[default]
    None,
    Finished,
    Shells,
}

/// The line under an effort's bursts with its two toggles, such as "1 finished · 2 shells".
/// Each is `(words, button)`; the line is left out when both are.
pub fn fold_line(
    finished: Option<(String, El)>,
    shells: Option<(String, El)>,
    open: Fold,
    theme: &Theme,
) -> Option<El> {
    if finished.is_none() && shells.is_none() {
        return None;
    }
    let both = finished.is_some() && shells.is_some();
    let toggle = |part: Option<(String, El)>, which: Fold| {
        part.map(|(words, button)| {
            controls::focus(button, theme)
                .expanded(open == which)
                .radius(tokens::RADIUS_SMALL)
                .hover_group()
                .child(
                    text(words)
                        .font(tokens::ROW)
                        .color(if open == which {
                            theme.text
                        } else {
                            theme.quiet
                        })
                        .group_color(theme.text)
                        .a11y_hidden(),
                )
        })
    };
    Some(
        row()
            .gap(tokens::GAP)
            .center_y()
            .py(tokens::ROW_INSET)
            .pl(TEXT_INSET)
            .pr(tokens::PAD)
            .children(toggle(finished, Fold::Finished))
            .children(both.then(|| text("·").font(tokens::ROW).color(theme.quiet).a11y_hidden()))
            .children(toggle(shells, Fold::Shells)),
    )
}
