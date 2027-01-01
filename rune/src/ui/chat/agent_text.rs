use rune::{El, row, text};

use crate::ui::tokens::{self, Theme};

/// What the agent wrote: plain text on the pane, with no bubble.
pub fn agent_text(words: &str, theme: &Theme) -> El {
    row()
        .px(tokens::TIGHT)
        .pt(tokens::TIGHT)
        .pb(tokens::GAP)
        .child(
            text(words.to_owned())
                .font(tokens::ROW_TITLE)
                .color(theme.text)
                .wrap()
                .grow(1.0)
                .min_w(0.0),
        )
}
