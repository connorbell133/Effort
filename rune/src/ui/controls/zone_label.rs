use rune::{El, col, el, row, text};

use crate::ui::tokens::{self, Theme};

/// A hairline, then a quiet label with its icon buttons at the right: the start of a zone of the
/// sidebar or of a section of the right panel.
/// `actions` are icon buttons in order: filter, add, then the fold chevron of a zone that folds.
/// `closed`: the zone is folded shut, so the label keeps a gap below it.
pub fn zone_label(label: &str, actions: Vec<El>, closed: bool, theme: &Theme) -> El {
    col()
        .px(tokens::PAD)
        .pt(tokens::SNUG)
        .pb(if closed { tokens::GAP } else { 0.0 })
        .gap(tokens::SNUG)
        .child(el().h(1.0).w_full().fill(theme.line).a11y_hidden())
        .child(
            row()
                .h(tokens::SYMBOL)
                .center_y()
                .child(
                    text(label.to_owned())
                        .font(tokens::FACT_MEDIUM)
                        .color(theme.quiet)
                        .role("heading")
                        .grow(1.0)
                        .min_w(0.0)
                        .truncate(),
                )
                // Icon buttons bleed past their icons, so their icons end up a gap apart and the
                // last one lines up with the hairline's end.
                .child(
                    row()
                        .gap(tokens::GAP - 2.0 * tokens::ICON_BUTTON_BLEED)
                        .mr(-tokens::ICON_BUTTON_BLEED)
                        .center_y()
                        .children(actions),
                ),
        )
}
