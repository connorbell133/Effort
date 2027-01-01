use rune::{El, col, el, text};

use crate::ui::surface::{EDGE, lifted};
use crate::ui::tokens::{self, Theme};

/// What shows beside a row the pointer rests on: its name, what happened last, what is left to
/// do (empty hides it), then `hover_card_fact`s under a hairline.
pub fn hover_card(
    pane: El,
    name: &str,
    summary: &str,
    note: &str,
    facts: Vec<El>,
    theme: &Theme,
) -> El {
    const W: f32 = 300.0;
    lifted(
        pane,
        tokens::RADIUS_CARD,
        theme.overlay,
        theme.shadow,
        12.0,
        theme,
    )
    .w(W)
    .padding(tokens::SYMBOL + EDGE)
    .gap(tokens::PAD)
    .child(
        col()
            .gap(2.0)
            .child(
                text(name.to_owned())
                    .font(tokens::ROW_SEMIBOLD)
                    .color(theme.text),
            )
            .child(
                text(summary.to_owned())
                    .font(tokens::FACT)
                    .color(theme.quiet),
            ),
    )
    .children((!note.is_empty()).then(|| {
        text(note.to_owned())
            .font(tokens::MENU)
            .color(theme.text)
            .wrap()
    }))
    .child(el().h(1.0).fill(theme.line).a11y_hidden())
    .child(col().mt(tokens::GAP - tokens::PAD).children(facts))
}
