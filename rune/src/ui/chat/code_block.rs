use rune::{El, col, row, text};

use crate::ui::controls;
use crate::ui::marks;
use crate::ui::tokens::{self, Theme};

/// Code, or a shell's screen. `header` is the code's language and the button that copies it;
/// a shell's screen has none. A line break in `code` starts a new line. A line is never wrapped:
/// one too long for the block scrolls sideways inside it, under a header that stays put.
pub fn code_block(header: Option<(&str, El)>, code: &str, theme: &Theme) -> El {
    let headed = header.is_some();
    col()
        .min_w(0.0)
        .radius(tokens::RADIUS_LARGE)
        .fill(theme.hover)
        .clip_rounded(tokens::RADIUS_LARGE)
        .children(header.map(|(language, copy)| {
            row()
                .h(tokens::CONTROL)
                .pl(tokens::PAD)
                // The copy button reaches past its icon, which ends where the lines' inset does.
                .pr(tokens::PAD - tokens::ICON_BUTTON_BLEED)
                .center_y()
                .child(
                    text(language.to_owned())
                        .font(tokens::FACT_MENU_MONO)
                        .color(theme.quiet)
                        .grow(1.0)
                        .min_w(0.0)
                        .truncate(),
                )
                .child(controls::icon_button(copy, &marks::COPY, false, theme))
        }))
        .child(
            row().scroll_x().child(
                text(code.to_owned())
                    .font(tokens::FACT_MENU_MONO)
                    .color(theme.body)
                    .nowrap()
                    .px(tokens::PAD)
                    .pt(if headed { 0.0 } else { tokens::GAP })
                    .pb(tokens::GAP),
            ),
        )
}
