use rune::{El, icon, row, text};

use crate::ui::controls;
use crate::ui::marks;
use crate::ui::tokens::{self, Theme};

/// The footer's usage ring: the button that opens the usage popover.
pub struct Usage {
    pub button: El,
    /// The limit closest to running out is low: the ring turns amber.
    pub low: bool,
    /// The popover is open: the button takes the raised fill.
    pub open: bool,
}

/// The last line: a link to the project's page at the left, the usage ring and settings at the
/// right.
pub fn footer_bar(project: Option<El>, usage: Option<Usage>, settings: El, theme: &Theme) -> El {
    row()
        .h(tokens::BAR_H)
        .px(tokens::PAD)
        .gap(tokens::GAP)
        .center_y()
        .child(row().grow(1.0).min_w(0.0).children(project.map(|button| {
            controls::focus(button, theme)
                .gap(tokens::GAP)
                .center_y()
                .radius(tokens::RADIUS_SMALL)
                .hover_group()
                .child(marks::glyph(&marks::PROJECT, theme))
                .child(
                    text("Project")
                        .font(tokens::MENU)
                        .color(theme.quiet)
                        .group_color(theme.text)
                        .a11y_hidden(),
                )
        })))
        .children(usage.map(|usage| {
            let button = controls::focus(usage.button, theme)
                .size(tokens::ROW_H, tokens::ROW_H)
                .center()
                .radius(tokens::RADIUS_ROW)
                .expanded(usage.open)
                .child(marks::usage_ring(usage.low, theme));
            if usage.open {
                button.fill(theme.active)
            } else {
                button.hover_fill(theme.hover)
            }
        }))
        // The gear is 16 in a 22 button, which bleeds past it on each side.
        .child(
            controls::focus(settings, theme)
                .size(tokens::ICON_BUTTON, tokens::ICON_BUTTON)
                .center()
                .radius(tokens::RADIUS_SMALL)
                .hover_group()
                .mx(-(tokens::ICON_BUTTON - tokens::ICON_LARGE) / 2.0)
                .child(
                    icon(&marks::SETTINGS, tokens::ICON_LARGE)
                        .color(theme.mark)
                        .group_color(theme.text)
                        .a11y_hidden(),
                ),
        )
}
