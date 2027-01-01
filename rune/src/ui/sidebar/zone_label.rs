use rune::{El, col, el, row, text};

use crate::ui::tokens::{self, Theme};

/// A hairline, then a quiet label with its icon buttons at the right: the start of a zone.
pub fn zone_label(label: &str, actions: Vec<El>, theme: &Theme) -> El {
    col()
        .px(tokens::PAD)
        .pt(tokens::SNUG)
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
