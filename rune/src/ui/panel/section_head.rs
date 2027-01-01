use rune::{El, row, text};

use crate::ui::controls::focus;
use crate::ui::tokens::{self, Theme};

/// The title over a section of a panel, a quiet fact beside it, and at the right the words that
/// act on the section, a dot between them: each one's button and its word.
pub fn section_head(title: &str, note: &str, actions: Vec<(El, &str)>, theme: &Theme) -> El {
    let mut words = row().gap(tokens::TIGHT).items_baseline();
    for (at, (button, word)) in actions.into_iter().enumerate() {
        if at > 0 {
            words = words.child(
                text("·")
                    .font(tokens::FACT_MENU_MEDIUM)
                    .color(theme.body)
                    .a11y_hidden(),
            );
        }
        words = words.child(
            focus(button, theme)
                .radius(tokens::RADIUS_SMALL)
                .hover_group()
                .child(
                    text(word.to_owned())
                        .font(tokens::FACT_MENU_MEDIUM)
                        .color(theme.body)
                        .group_color(theme.text)
                        .a11y_hidden(),
                ),
        );
    }
    row()
        .px(tokens::PAD)
        .pt(tokens::PAD)
        .pb(tokens::TIGHT)
        .gap(tokens::GAP)
        .items_baseline()
        .child(
            text(title.to_owned())
                .font(tokens::MENU_SEMIBOLD)
                .color(theme.text)
                .role("heading"),
        )
        .child(
            text(note.to_owned())
                .font(tokens::FACT_MENU)
                .color(theme.quiet)
                .grow(1.0)
                .min_w(0.0)
                .truncate(),
        )
        .child(words)
}
