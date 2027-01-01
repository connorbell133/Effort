use rune::{El, row, text};

use crate::ui::controls::focus;
use crate::ui::tokens::{self, Theme};

/// One answer to a pinned question: the key that picks it, the answer, and in a few words what
/// picking it does (`""` for none). `picked`: the row the keyboard is on, which Return picks.
pub fn answer_row(
    button: El,
    shortcut: &str,
    label: &str,
    note: &str,
    picked: bool,
    theme: &Theme,
) -> El {
    const KEY_MIN_W: f32 = 20.0;
    let key = row()
        .min_w(KEY_MIN_W)
        .px(tokens::TIGHT)
        .justify_center()
        .radius(tokens::RADIUS_SMALL)
        .border(1.0, theme.line)
        .child(
            text(shortcut.to_owned())
                .font(tokens::FACT_MENU)
                .color(if picked { theme.text } else { theme.quiet }),
        )
        .a11y_hidden();
    let line = focus(button, theme)
        .h(tokens::ITEM_H)
        .px(tokens::GAP)
        .gap(tokens::GAP)
        .center_y()
        .radius(tokens::RADIUS_ROW)
        .child(key)
        .child(
            text(label.to_owned())
                .font(if picked {
                    tokens::MENU_SEMIBOLD
                } else {
                    tokens::MENU_MEDIUM
                })
                .color(if picked { theme.text } else { theme.body })
                .a11y_hidden(),
        )
        .child(
            text(note.to_owned())
                .font(tokens::FACT_MENU)
                .color(theme.quiet)
                .grow(1.0)
                .min_w(0.0)
                .truncate()
                .a11y_hidden(),
        );
    if picked {
        line.fill(theme.active)
    } else {
        line.hover_fill(theme.hover)
    }
}
