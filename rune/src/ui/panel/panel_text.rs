use rune::{El, row, text};

use crate::ui::tokens::{self, Theme};

/// A paragraph of a panel's own words, `below` points of room under it.
fn paragraph(words: &str, below: f32, theme: &Theme) -> El {
    const ABOVE: f32 = 2.0;
    row().px(tokens::PAD).pt(ABOVE).pb(below).child(
        text(words.to_owned())
            .font(tokens::MENU_ROW)
            .color(theme.body)
            .wrap()
            .grow(1.0)
            .min_w(0.0),
    )
}

/// What an effort is for, under the Details tab's "Orchestrator" head.
pub fn task_text(words: &str, theme: &Theme) -> El {
    paragraph(words, tokens::GAP, theme)
}

/// One paragraph of an effort's handoff, under the Notes tab's "Handoff" head.
pub fn handoff_text(words: &str, theme: &Theme) -> El {
    paragraph(words, 2.0, theme)
}
