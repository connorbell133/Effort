use rune::{El, row, text};

use crate::ui::controls;
use crate::ui::tokens::{self, Theme};

/// The setup guide, while it has steps left: how many are done, over a thin bar.
pub fn setup_guide(button: El, done: usize, total: usize, theme: &Theme) -> El {
    let share = if total == 0 {
        0.0
    } else {
        done as f32 / total as f32
    };
    controls::focus(button, theme)
        .w_full()
        .px(tokens::PAD)
        .py(tokens::SNUG)
        .gap(tokens::GAP)
        .radius(tokens::RADIUS_CARD)
        .fill(theme.raised)
        .hover_fill(theme.active)
        .child(
            row()
                .gap(tokens::GAP)
                .center_y()
                .child(
                    text("Setup guide")
                        .font(tokens::MENU_MEDIUM)
                        .color(theme.text)
                        .grow(1.0)
                        .a11y_hidden(),
                )
                .child(
                    text(format!("{done} of {total}"))
                        .font(tokens::FACT)
                        .color(theme.quiet)
                        .a11y_hidden(),
                ),
        )
        .child(controls::track(share, 2.0, theme.line, theme.text).w_full())
}
