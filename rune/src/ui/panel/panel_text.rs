use rune::{El, col, row, text};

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

/// An effort's handoff, a paragraph at a time, under the Notes tab's "Handoff" head.
pub fn handoff_text(paragraphs: &[&str], theme: &Theme) -> El {
    // Paper's paragraphs start 64.5 apart where three lines and their padding make 64.
    const BETWEEN: f32 = 0.5;
    col()
        .gap(BETWEEN)
        .children(paragraphs.iter().map(|words| paragraph(words, 2.0, theme)))
}
