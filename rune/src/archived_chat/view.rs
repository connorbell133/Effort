//! Closed chat: the shared recorded message and Tool Rows timeline without live controls.
use rune::{El, LiveRegion, ScrollSpec, Tx, col, icon, row, text};

use super::{ArchiveView, LoadState, ReadFailure, Unavailable};
use crate::Shell;
use crate::theme::{self, Palette, SM, SM_MEDIUM, XS, XS_MEDIUM};

pub(crate) fn page(s: &Shell, archive: &ArchiveView, inset: f32, p: &Palette) -> El {
    let row_data = &archive.row;
    let target = &row_data.target;
    let context = format!(
        "{} in effort {} on host {}",
        row_data.block_name, target.session, target.host
    );
    let back = row()
        .key(target.key("archived-back"))
        .role("button")
        .label("Back to Archived")
        .description(format!("Returns from {context} to Settings, Archived."))
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, 1.0, p.ring)
        .on_press(|s: &mut Shell, tx: &mut Tx| {
            s.back_from_archive(tx);
        })
        .radius(6.0)
        .px(8.0)
        .h(28.0)
        .center_y()
        .child(text("‹ Archived").font(SM_MEDIUM).color(p.fg).a11y_hidden());
    let header = row()
        .key(target.key("archived-header"))
        .h(theme::TOPBAR_H)
        .pl(inset)
        .pr(16.0)
        .gap(12.0)
        .center_y()
        .child(back)
        .child(
            text(format!(
                "{} / {}",
                row_data.effort_label, row_data.block_name
            ))
            .key(target.key("archived-chat-heading"))
            .role("heading")
            .label(format!("Archived chat with {context}"))
            .font(SM_MEDIUM)
            .color(p.fg)
            .truncate()
            .grow(1.0)
            .min_w(0.0),
        );
    let closed_at = crate::settings::archived::view::when(&row_data.closed_at);
    let closed = format!("Closed {closed_at}. Read-only.");
    let footer = col()
        .w_full()
        .px(theme::CHAT_LANE_INSET)
        .pb(16.0)
        .items_center()
        .child(
            row()
                .key(target.key("archived-read-only-footer"))
                .w_full()
                .max_w(s.appearance.prefs.chat_width.max_w())
                .min_w(0.0)
                .px(12.0)
                .py(8.0)
                .gap(8.0)
                .center()
                .radius(8.0)
                .border(1.0, p.border)
                .border_layout()
                .fill(p.bg)
                .child(icon(&theme::ARCHIVE, 14.0).color(p.muted).a11y_hidden())
                .child(
                    text(closed)
                        .key(target.key("archived-closed"))
                        .description(if row_data.effort_live {
                            "Effort is active."
                        } else {
                            "Effort is closed."
                        })
                        .font(XS)
                        .color(p.muted)
                        .wrap()
                        .min_w(0.0),
                )
                .children(s.archive_report_path(target).map(|path| {
                    let name = path.rsplit('/').next().unwrap_or(path).to_owned();
                    let target = target.clone();
                    row()
                        .gap(4.0)
                        .center_y()
                        .min_w(0.0)
                        .child(text("report").font(XS).color(p.muted).a11y_hidden())
                        .child(
                            row()
                                .key(target.key("archived-report-show"))
                                .role("button")
                                .label("Report")
                                .description(format!("Opens the read-only report for {context}."))
                                .focusable(true)
                                .press_on_return()
                                .focus_ring(2.0, -2.0, p.ring)
                                .hover_fill(p.accent)
                                .radius(4.0)
                                .gap(4.0)
                                .px(4.0)
                                .center_y()
                                .min_w(0.0)
                                .child(icon(&theme::FILE_TEXT, 12.0).color(p.fg).a11y_hidden())
                                .child(
                                    text(name)
                                        .font(XS_MEDIUM)
                                        .color(p.fg)
                                        .truncate()
                                        .min_w(0.0)
                                        .a11y_hidden(),
                                )
                                .on_press(move |s: &mut Shell, tx: &mut Tx| {
                                    s.open_archived_report(&target, tx)
                                }),
                        )
                })),
        );
    let status = match &archive.state {
        LoadState::Loading => Some("Reading archived chat…"),
        LoadState::Ready(lines) if lines.is_empty() => {
            Some("No messages were recorded in this chat.")
        }
        LoadState::Ready(_) => None,
        LoadState::Unavailable(Unavailable::SavedScreenRequiresScopedRead) => {
            Some("Saved terminal screen only. Reading it safely from this effort is unavailable.")
        }
        LoadState::Unavailable(Unavailable::MissingTranscript) => {
            Some("No chat history was recorded for this block.")
        }
        LoadState::Unavailable(Unavailable::UnsupportedScopedTranscript)
        | LoadState::Failed(ReadFailure::Unsupported) => {
            Some("This host does not support reading this effort's archived chat.")
        }
        LoadState::Unavailable(Unavailable::UnknownHost | Unavailable::Disconnected)
        | LoadState::Failed(ReadFailure::Unavailable) => Some("The archive's host is unavailable."),
        LoadState::Failed(ReadFailure::AmbiguousOwner) => {
            Some("The archive’s effort selector is ambiguous on its host.")
        }
        LoadState::Failed(ReadFailure::InvalidResponse | ReadFailure::ReadFailed) => {
            Some("Could not read the archived chat.")
        }
    };
    let mut body = col().grow(1.0).min_h(0.0);
    if let Some(message) = status {
        let mut state = col()
            .center()
            .gap(12.0)
            .grow(1.0)
            .min_h(0.0)
            .px(24.0)
            .child(
                text(message)
                    .key(target.key("archived-chat-status"))
                    .role("status")
                    .label(message)
                    .description(format!("{context}. Read-only archived conversation."))
                    .live_region(LiveRegion::Polite)
                    .font(SM)
                    .color(p.muted)
                    .wrap(),
            );
        if matches!(
            archive.state,
            LoadState::Unavailable(_) | LoadState::Failed(_)
        ) && s.can_retry_archived_chat()
        {
            state = state.child(
                row()
                    .key(target.key("archived-retry"))
                    .role("button")
                    .label("Retry")
                    .description(format!("Reads the archived chat again from {context}."))
                    .focusable(true)
                    .press_on_return()
                    .focus_ring(2.0, 1.0, p.ring)
                    .radius(6.0)
                    .border(1.0, p.input)
                    .border_layout()
                    .px(10.0)
                    .h(28.0)
                    .center_y()
                    .on_press(|s: &mut Shell| s.retry_archived_chat())
                    .child(text("Retry").font(SM_MEDIUM).color(p.fg).a11y_hidden()),
            );
        }
        body = body.child(state);
    } else if let LoadState::Ready(lines) = &archive.state {
        body = body.child(
            col()
                .key(target.key("archived-transcript"))
                .role("log")
                .label(format!("Archived transcript with {context}"))
                .description("Recorded conversation, read-only. This block is closed.")
                .grow(1.0)
                .min_h(0.0)
                .px(theme::CHAT_LANE_INSET)
                .scroll(ScrollSpec { stick_bottom: true })
                .child(row().h(24.0))
                .child(crate::view::transcript_messages(
                    s,
                    target,
                    &row_data.effort_label,
                    &row_data.block_name,
                    lines,
                    p,
                ))
                .child(row().h(16.0)),
        );
    }
    col()
        .key(target.key("archived-chat"))
        .role("main")
        .label(format!("Archived chat with {context}"))
        .grow(1.0)
        .min_w(0.0)
        .min_h(0.0)
        .h_full()
        .fill(p.bg)
        .on_escape(|s: &mut Shell, tx: &mut Tx| {
            s.back_from_archive(tx);
        })
        .child(header)
        .child(body)
        .child(footer)
}
