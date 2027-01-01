use rune::{El, row, text};

use crate::ui::controls;
use crate::ui::marks;
use crate::ui::tokens::{self, Theme};

/// The last line: a link to the project's page at the left, settings at the right.
pub fn footer_bar(project: Option<El>, settings: El, theme: &Theme) -> El {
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
        .child(
            controls::icon_button(settings, &marks::SETTINGS, false, theme)
                .mr(-tokens::ICON_BUTTON_BLEED),
        )
}
