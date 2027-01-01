//! The gallery's chat page (`--scene glass-chat`): every part of the conversation in `ui/chat`
//! in every state, laid out as the Paper file's "Components · chat" sheet is, group for group,
//! so each group can be put beside its drawing. This file is scaffolding and goes when the
//! redesign lands.

use rune::{El, col, row, text};

use crate::glass_gallery::{Gallery, button};
use crate::ui::marks::{PixelKind, PixelStatus};
use crate::ui::tokens::{self, Theme};
use crate::ui::{chat, surface};

/// The sheet is this wide in Paper; its two columns share it.
pub const SHEET_W: f32 = 1320.0;

/// A group of the sheet: its name and what it is for on one line, then its samples. Keyed by
/// its name, so its box can be cut out of a picture.
fn group(name: &str, note: &str, samples: Vec<El>, theme: &Theme) -> El {
    col()
        .key(format!("g-chat-{name}"))
        .py(tokens::PAD)
        .gap(tokens::GAP)
        .child(
            row()
                .gap(tokens::GAP)
                .items_baseline()
                .child(
                    text(name.to_owned())
                        .font(tokens::MENU_SEMIBOLD)
                        .color(theme.text),
                )
                .child(
                    text(note.to_owned())
                        .font(tokens::FACT_MENU)
                        .color(theme.quiet),
                ),
        )
        .children(samples)
}

fn state_lines(theme: &Theme) -> El {
    let line = |status, word: &str, detail: &str, action: &'static str, second: &'static str| {
        let act = |label: &'static str| {
            (!label.is_empty()).then(|| (button(&format!("g-state-{word}-{label}"), label), label))
        };
        chat::state_line(
            PixelKind::Burst,
            status,
            word,
            detail,
            act(action),
            act(second),
            theme,
        )
    };
    group(
        "State line",
        "The block's state in one line, with the one thing to do next.",
        vec![
            line(
                PixelStatus::Running,
                "Working",
                "1m 05s, reading PaymentForm.tsx",
                "",
                "",
            ),
            line(
                PixelStatus::Asks,
                "Asked you",
                "2:14 PM, waiting 6m",
                "",
                "",
            ),
            line(
                PixelStatus::Failed,
                "Exited",
                "code 1 at 3:02 PM",
                "Restart",
                "Terminal",
            ),
            line(
                PixelStatus::Unseen,
                "Finished",
                "3:20 PM, accepted",
                "Report",
                "",
            ),
            line(
                PixelStatus::Idle,
                "Closed",
                "Dec 28. Read-only.",
                "Report",
                "",
            ),
        ],
        theme,
    )
}

fn event_rows(theme: &Theme) -> El {
    let line = |at: u8, status, name: &str, event: &str, note: &str, link: &'static str, time| {
        chat::event_row(
            &chat::EventRow {
                kind: PixelKind::Burst,
                status,
                name,
                event,
                note,
                time,
            },
            (!link.is_empty()).then(|| (button(&format!("g-event-{at}"), link), link)),
            theme,
        )
    };
    group(
        "Event row",
        "What a burst did, in the orchestrator chat. Only a block's latest row shows its live state.",
        vec![
            line(
                0,
                PixelStatus::Running,
                "cart-summary",
                "started",
                "",
                "Brief",
                "1:52 PM",
            ),
            line(
                1,
                PixelStatus::Asks,
                "gift-cards",
                "asked you",
                "Refund to store credit now, or wait for the payments API?",
                "",
                "2:14 PM",
            ),
            line(
                2,
                PixelStatus::Unseen,
                "payment-form",
                "reported done",
                "Form rebuilt on the new fields, 22 tests pass",
                "Report",
                "2:31 PM",
            ),
            line(
                3,
                PixelStatus::Failed,
                "promo-codes",
                "failed",
                "Exited with code 1",
                "",
                "2:40 PM",
            ),
            line(
                4,
                PixelStatus::Idle,
                "payment-form",
                "started",
                "",
                "Brief",
                "1:52 PM",
            ),
        ],
        theme,
    )
}

/// The sheet: a title, then the timeline's parts on the left and the composer's on the right.
pub fn page(_g: &Gallery, theme: &Theme) -> Vec<El> {
    let column = |groups: Vec<El>| {
        col()
            .grow(1.0)
            .min_w(0.0)
            .px(tokens::INDENT)
            .pt(tokens::GAP)
            .pb(tokens::INDENT)
            .children(groups)
    };
    let title = col()
        .px(tokens::INDENT)
        .pt(tokens::INDENT)
        .gap(tokens::TIGHT)
        .child(
            text("Chat components")
                .font(tokens::TITLE)
                .color(theme.text),
        )
        .child(
            text("Everything in the chat column is built from these.")
                .font(tokens::MENU)
                .color(theme.quiet),
        );
    vec![
        surface::glass(col(), theme)
            .w(SHEET_W)
            .self_start()
            .padding(surface::EDGE)
            .child(title)
            .child(
                row()
                    .items_start()
                    .child(column(vec![event_rows(theme)]))
                    .child(column(vec![state_lines(theme)])),
            ),
    ]
}
