use rune::{El, icon, text};

use crate::ui::marks;
use crate::ui::tokens::{self, Theme};

/// What a menu item says beside its label.
#[derive(Clone, Copy, Debug, Default)]
pub struct Item<'a> {
    pub label: &'a str,
    /// Quiet words after the label: what a slash command does, or how many need you.
    pub note: &'a str,
    /// At the right in quiet text: a keyboard shortcut, or the setting's value.
    pub shortcut: &'a str,
    pub checked: bool,
    /// The label is a command or a path, in the monospace font.
    pub code: bool,
    /// The label is red: the item deletes or archives something.
    pub danger: bool,
    /// Amber words at the right: how many in a project need you.
    pub alert: &'a str,
    /// Filled as under the pointer: the item the arrow keys are on.
    pub lit: bool,
}

/// One thing to pick in a menu. It fills under the pointer and while it has keyboard focus.
pub fn menu_item(item: El, says: Item, theme: &Theme) -> El {
    let noted = !says.note.is_empty();
    let mut label = text(says.label.to_owned())
        .font(if says.code {
            tokens::FACT_MENU_MONO
        } else {
            tokens::MENU
        })
        .color(if says.danger {
            theme.failed
        } else {
            theme.text
        })
        .truncate()
        .a11y_hidden();
    if !noted {
        label = label.grow(1.0).min_w(0.0);
    }
    let mut line = item
        .focusable(true)
        .press_on_return()
        .no_focus_ring()
        .h(tokens::ITEM_H)
        .px(tokens::SNUG)
        .gap(if noted {
            tokens::GAP
        } else if says.alert.is_empty() {
            tokens::PAD
        } else {
            // Paper draws a name and its amber count this close, so a long name shows whole.
            tokens::TIGHT
        })
        .center_y()
        .radius(tokens::RADIUS_ITEM)
        .hover_fill(theme.active)
        .focus_fill(theme.active)
        .child(label);
    if noted {
        line = line.child(
            text(says.note.to_owned())
                .font(tokens::FACT_MENU)
                .color(theme.quiet)
                .grow(1.0)
                .min_w(0.0)
                .truncate()
                .a11y_hidden(),
        );
    }
    if !says.shortcut.is_empty() {
        line = line.child(
            text(says.shortcut.to_owned())
                .font(tokens::FACT)
                .color(theme.quiet)
                .a11y_hidden(),
        );
    }
    if !says.alert.is_empty() {
        line = line.child(
            text(says.alert.to_owned())
                .font(tokens::FACT_MEDIUM)
                .color(theme.needs_you)
                .a11y_hidden(),
        );
    }
    if says.lit {
        line = line.fill(theme.active);
    }
    if says.checked {
        line = line.child(
            icon(&marks::CHECK, tokens::MARK)
                .color(theme.text)
                .a11y_hidden(),
        );
    }
    line
}
