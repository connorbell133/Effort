use rune::{El, col, el, row, text};

use crate::ui::controls;
use crate::ui::marks;
use crate::ui::tokens::{self, Theme};

/// The totals over a list of changed files.
#[derive(Clone, Debug)]
pub struct ChangesSummary<'a> {
    /// The count of files, such as "4 files" or "0 of 4 files".
    pub files: &'a str,
    /// Lines added and removed with their signs, such as "+182". `None` hides one.
    pub added: Option<&'a str>,
    pub removed: Option<&'a str>,
    /// What the changes are compared with, on a second line.
    pub compared: Option<&'a str>,
    /// A filter is set, or its field is open: the filter button is lit.
    pub filtered: bool,
    /// A hairline under the summary, before the list of files.
    pub divider: bool,
}

/// The head of the Changes tab: the totals, with the filter button and the more button (`more`:
/// its button, and whether its menu is open) at the right, then what the changes are compared
/// with.
pub fn changes_summary(
    says: &ChangesSummary,
    filter: El,
    more: Option<(El, bool)>,
    theme: &Theme,
) -> El {
    const TOTALS_H: f32 = 22.0;
    const LINE_GAP: f32 = 2.0;
    let count = |words: &str, color| {
        text(words.to_owned())
            .font(tokens::FACT_ROW_MONO)
            .color(color)
    };
    // Icon buttons bleed past their icons, so the icons end up a gap apart and the last one
    // ends where the row's padding starts.
    let buttons = row()
        .gap(tokens::GAP - 2.0 * tokens::ICON_BUTTON_BLEED)
        .mx(-tokens::ICON_BUTTON_BLEED)
        .center_y()
        .child(controls::icon_button(
            filter,
            &marks::FILTER,
            says.filtered,
            theme,
        ))
        .children(more.map(|(button, open)| {
            controls::icon_button(button.expanded(open), &marks::MORE, open, theme)
        }));
    col()
        .child(
            col()
                .px(tokens::PAD)
                .pt(tokens::SNUG)
                .pb(tokens::PAD)
                .gap(LINE_GAP)
                .child(
                    row()
                        .h(TOTALS_H)
                        .gap(tokens::GAP)
                        .center_y()
                        .child(
                            text(says.files.to_owned())
                                .font(tokens::ROW)
                                .color(theme.text),
                        )
                        .children(says.added.map(|added| count(added, theme.done)))
                        .children(says.removed.map(|removed| count(removed, theme.failed)))
                        .child(el().grow(1.0))
                        .child(buttons),
                )
                .children(says.compared.map(|compared| {
                    text(compared.to_owned())
                        .font(tokens::MENU)
                        .color(theme.quiet)
                        .wrap()
                })),
        )
        .children(says.divider.then(|| {
            el().px(tokens::PAD)
                .pb(tokens::HALF_PAD)
                .child(el().h(1.0).w_full().fill(theme.line).a11y_hidden())
        }))
}
