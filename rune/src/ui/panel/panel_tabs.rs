use rune::{El, el, icon, row, text};

use crate::ui::controls::focus;
use crate::ui::marks;
use crate::ui::tokens::{self, Theme};

/// One tab of the panel: its button, its name, and a count beside it ("" for none).
pub struct Tab<'a> {
    pub button: El,
    pub label: &'a str,
    pub count: &'a str,
    pub open: bool,
}

/// The panel's tab row. A burst has Details, Changes with its count of files, and Report once
/// there is one, then the button that closes the panel at the right; an orchestrator has
/// Details, Checkouts, Work and Notes and no button.
pub fn panel_tabs(tabs: Vec<Tab>, collapse: Option<El>, theme: &Theme) -> El {
    const TAB_GAP: f32 = 16.0;
    row()
        .h(tokens::BAR_H)
        .px(tokens::PAD)
        .gap(TAB_GAP)
        .center_y()
        .children(tabs.into_iter().map(|tab| {
            let name = text(tab.label.to_owned()).a11y_hidden();
            let name = if tab.open {
                name.font(tokens::ROW_SEMIBOLD).color(theme.text)
            } else {
                name.font(tokens::ROW)
                    .color(theme.quiet)
                    .group_color(theme.text)
            };
            let count = (!tab.count.is_empty()).then(|| {
                text(tab.count.to_owned())
                    .font(tokens::FACT_ROW)
                    .color(theme.quiet)
                    .a11y_hidden()
            });
            focus(tab.button, theme)
                .gap(tokens::HALF_PAD)
                .items_baseline()
                .radius(tokens::RADIUS_SMALL)
                .hover_group()
                .child(name)
                .children(count)
        }))
        .child(el().grow(1.0))
        // The icon is 16 in a 22 button, which bleeds past it on each side.
        .children(collapse.map(|button| {
            focus(button, theme)
                .size(tokens::ICON_BUTTON, tokens::ICON_BUTTON)
                .center()
                .radius(tokens::RADIUS_SMALL)
                .hover_group()
                .mx(-(tokens::ICON_BUTTON - tokens::ICON_LARGE) / 2.0)
                .child(
                    icon(&marks::COLLAPSE_PANEL, tokens::ICON_LARGE)
                        .color(theme.mark)
                        .group_color(theme.text)
                        .a11y_hidden(),
                )
        }))
}
