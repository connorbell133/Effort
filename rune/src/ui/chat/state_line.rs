use rune::{El, row, text};

use crate::ui::controls::focus;
use crate::ui::marks::{self, PixelKind, PixelStatus};
use crate::ui::tokens::{self, Theme};

/// A block's state in one line: its symbol, the state in a word, since when or what it is
/// doing, then the one thing to do next and a quieter second, each `(button, word)`. The word
/// takes the state's colour only when the block asks, failed or finished unseen.
pub fn state_line(
    kind: PixelKind,
    status: PixelStatus,
    word: &str,
    detail: &str,
    action: Option<(El, &str)>,
    second: Option<(El, &str)>,
    theme: &Theme,
) -> El {
    let tone = match status {
        PixelStatus::Asks => theme.needs_you,
        PixelStatus::Failed => theme.failed,
        PixelStatus::Unseen => theme.done,
        _ => theme.text,
    };
    let act = |(button, word): (El, &str), font, color| {
        focus(button, theme)
            .radius(tokens::RADIUS_SMALL)
            .hover_group()
            .child(
                text(word.to_owned())
                    .font(font)
                    .color(color)
                    .group_color(theme.text)
                    .a11y_hidden(),
            )
    };
    row()
        .min_h(tokens::ROW_H)
        .padding(tokens::TIGHT)
        .gap(tokens::GAP)
        .center_y()
        .child(marks::pixel_symbol(kind, status, theme))
        .child(text(word.to_owned()).font(tokens::MENU_MEDIUM).color(tone))
        .child(
            text(detail.to_owned())
                .font(tokens::MENU)
                .color(theme.quiet)
                .grow(1.0)
                .min_w(0.0)
                .truncate(),
        )
        .children(action.map(|action| act(action, tokens::MENU_MEDIUM, theme.text)))
        .children(second.map(|second| act(second, tokens::MENU, theme.body)))
}
