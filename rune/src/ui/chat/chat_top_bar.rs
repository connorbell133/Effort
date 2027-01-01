use rune::{El, Icon, el, icon, row, text};

use crate::ui::controls::focus;
use crate::ui::marks;
use crate::ui::tokens::{self, Theme};

/// What the chat's top bar says.
pub struct ChatTopBar<'a> {
    /// The effort the block is in. `""` for the Team lead, which is in none.
    pub effort: &'a str,
    /// The block's name.
    pub name: &'a str,
    /// The machine the block runs on, when it is not this one. `""` for none.
    pub machine: &'a str,
    /// Opens the block's terminal. `None` for a block with none to open.
    pub terminal: Option<El>,
    /// Shows or hides the right panel.
    pub panel: El,
    pub panel_open: bool,
}

/// The bar across the top of the chat: which block this is, and the terminal and panel toggles.
pub fn chat_top_bar(says: ChatTopBar, theme: &Theme) -> El {
    /// The effort's name gives way to the block's, down to this.
    const EFFORT_MIN_W: f32 = 24.0;
    let toggle = |button: El, glyph: &'static Icon, lit: bool| {
        let button = focus(button, theme)
            .size(tokens::CONTROL, tokens::CONTROL)
            .center()
            .radius(tokens::RADIUS_ROW);
        if lit {
            button.fill(theme.active)
        } else {
            button.hover_fill(theme.hover)
        }
        .child(
            icon(glyph, tokens::ICON_LARGE)
                .color(if lit { theme.text } else { theme.mark })
                .a11y_hidden(),
        )
    };
    let effort = (!says.effort.is_empty()).then(|| {
        [
            text(says.effort.to_owned())
                .font(tokens::ROW_MEDIUM)
                .color(theme.quiet)
                .truncate()
                .shrink_by(1000.0)
                .min_w(EFFORT_MIN_W),
            text("/").font(tokens::ROW).color(theme.idle).a11y_hidden(),
        ]
    });
    row()
        .h(tokens::TOP_BAR_H)
        .pl(tokens::INDENT)
        .pr(tokens::PAD)
        .gap(tokens::GAP)
        .center_y()
        .children(effort.into_iter().flatten())
        .child(
            text(says.name.to_owned())
                .font(tokens::ROW_SEMIBOLD)
                .color(theme.text)
                .truncate()
                .min_w(0.0)
                .role("heading"),
        )
        .children((!says.machine.is_empty()).then(|| {
            text(format!("on {}", says.machine))
                .font(tokens::FACT_ROW)
                .color(theme.quiet)
                .nowrap()
        }))
        .child(el().grow(1.0))
        .children(
            says.terminal
                .map(|button| toggle(button, &marks::PROMPT, false)),
        )
        .child(toggle(says.panel, &marks::PANEL_RIGHT, says.panel_open))
}
