use rune::{El, icon, row, text};

use crate::ui::controls::focus;
use crate::ui::marks::{self, PixelKind, PixelStatus};
use crate::ui::tokens::{self, Theme};

/// What a block did, as the orchestrator's chat logs it.
#[derive(Clone, Copy, Debug)]
pub struct EventRow<'a> {
    pub kind: PixelKind,
    /// The block's state now, which its symbol draws.
    pub status: PixelStatus,
    pub name: &'a str,
    /// What happened, in two or three words: started, reported done, failed.
    pub event: &'a str,
    /// One detail, cut off when long. `""` for none.
    pub note: &'a str,
    pub time: &'a str,
}

/// The time's column: every row's time ends at the same place.
const TIME_W: f32 = 52.0;

/// One line of the log: the block's symbol and name, what happened, a detail, and the time.
/// `link` is what the row opens in the right panel, `(button, word)`: "Brief" or "Report". The
/// event word takes the state's colour only when the block asks, failed or finished unseen.
pub fn event_row(says: &EventRow, link: Option<(El, &str)>, theme: &Theme) -> El {
    let tone = match says.status {
        PixelStatus::Asks => theme.needs_you,
        PixelStatus::Failed => theme.failed,
        PixelStatus::Unseen => theme.done,
        _ => theme.body,
    };
    let link = link.map(|(button, word)| {
        focus(button, theme)
            .gap(tokens::GAP)
            .center_y()
            .radius(tokens::RADIUS_SMALL)
            .hover_group()
            .child(
                text(word.to_owned())
                    .font(tokens::FACT_ROW)
                    .color(theme.body)
                    .group_color(theme.text)
                    .a11y_hidden(),
            )
            .child(
                icon(&marks::SMALL_CHEVRON_RIGHT, tokens::ICON_SMALL)
                    .color(theme.idle)
                    .a11y_hidden(),
            )
    });
    row()
        .h(tokens::ITEM_H)
        .px(tokens::TIGHT)
        .gap(tokens::GAP)
        .center_y()
        .child(marks::pixel_symbol(says.kind, says.status, theme))
        .child(
            text(says.name.to_owned())
                .font(tokens::ROW_SEMIBOLD)
                .color(theme.text),
        )
        .child(text(says.event.to_owned()).font(tokens::ROW).color(tone))
        .child(
            text(says.note.to_owned())
                .font(tokens::MENU_ROW)
                .color(theme.quiet)
                .grow(1.0)
                .min_w(0.0)
                .truncate(),
        )
        .children(link)
        .child(
            row().min_w(TIME_W).justify_end().child(
                text(says.time.to_owned())
                    .font(tokens::FACT_ROW)
                    .color(theme.idle),
            ),
        )
}
