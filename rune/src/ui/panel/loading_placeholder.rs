use rune::{El, col, el};

use crate::ui::tokens::{self, Theme};

/// A tab whose content has not arrived: three sections of bars where its words will be, each a
/// short bar for its label over longer ones for its lines. It says nothing itself: the caller
/// names it for a screen reader.
pub fn loading_placeholder(theme: &Theme) -> El {
    /// The width of each section's lines, as Paper draws them.
    const SECTIONS: [&[f32]; 3] = [&[300.0, 250.0, 180.0], &[270.0, 160.0], &[300.0, 220.0]];
    const LABEL: [f32; 2] = [56.0, 10.0];
    const LINE_H: f32 = 12.0;
    const INSET: f32 = 14.0;
    let bar = |width: f32, height: f32| {
        el().size(width, height)
            .radius(tokens::RADIUS_SMALL)
            .fill(theme.raised)
            .a11y_hidden()
    };
    col().children(SECTIONS.iter().map(|lines| {
        col()
            .px(tokens::PAD)
            .py(INSET)
            .gap(tokens::SNUG)
            .items_start()
            .child(bar(LABEL[0], LABEL[1]))
            .children(lines.iter().map(|&width| bar(width, LINE_H)))
    }))
}
