use rune::{El, col, row, text};

use crate::ui::controls;
use crate::ui::surface::{EDGE, lifted};
use crate::ui::tokens::{self, Theme};

/// A question before something that cannot be taken back. `cancel` and `confirm`: each button
/// and its word; confirm is the filled one.
///
/// Paper fills this and the hover card with the raised colour alone, which is see-through on its
/// own; here they sit on the same blurred fill as a menu so what is behind does not show through.
pub fn confirm_dialog(
    pane: El,
    title: &str,
    body: &str,
    cancel: (El, &str),
    confirm: (El, &str),
    theme: &Theme,
) -> El {
    const W: f32 = 320.0;
    let button = |(button, word): (El, &str), filled: bool| {
        let button = controls::focus(button, theme)
            .h(tokens::ITEM_H)
            .px(tokens::PAD)
            .center_y()
            .radius(tokens::RADIUS_ROW)
            .child(
                text(word.to_owned())
                    .font(tokens::MENU_MEDIUM)
                    .color(if filled {
                        theme.button_text
                    } else {
                        theme.text
                    })
                    .a11y_hidden(),
            );
        if filled {
            button.fill(theme.button)
        } else {
            button.hover_fill(theme.hover)
        }
    };
    lifted(
        pane,
        tokens::RADIUS_PANEL,
        theme.overlay,
        theme.shadow,
        12.0,
        theme,
    )
    .w(W)
    .padding(tokens::INDENT + EDGE)
    .gap(tokens::INDENT)
    .child(
        col()
            .gap(tokens::GAP)
            .child(
                text(title.to_owned())
                    .font(tokens::EFFORT)
                    .color(theme.text)
                    .role("heading")
                    .wrap(),
            )
            .child(
                text(body.to_owned())
                    .font(tokens::MENU)
                    .color(theme.quiet)
                    .wrap(),
            ),
    )
    .child(
        row()
            .justify_end()
            .gap(tokens::GAP)
            .child(button(cancel, false))
            .child(button(confirm, true)),
    )
}
