//! Native counterpart to TimelineWorkGroupRows and TimelineWorkEntryRow.

use rune::{Cursor, El, Icon, ScrollSpec, col, icon, row, text, tok::Family, tok::TextStyle};

use super::{Group, Kind, icons, input_summary};
use crate::Shell;
use crate::model::transcript_tool::ResultState;
use crate::model::{Target, Tool, item_key};
use crate::theme::{self, Palette};

const SUMMARY_FONT: TextStyle = theme::XS.family(Family::Mono);
const ROW_HEIGHT: f32 = 24.0;
const DETAIL_LIMIT: f32 = 256.0;

/// Transcript help uses the owner identity, since display names can collide.
pub(crate) fn transcript_scope(target: &Target, worker: &str) -> String {
    let scope = format!(
        "{} in {} on host {}",
        worker.escape_debug(),
        target.session.escape_debug(),
        target.host.escape_debug(),
    );
    if let Some(id) = target.worker.as_deref() {
        return format!("{scope} (worker ID {})", id.escape_debug());
    }
    scope
}

/// A real tool call attached to recorded action cards, outside the adjacent work group.
pub fn attached(
    s: &Shell,
    target: &Target,
    message: &str,
    index: usize,
    tool: &Tool,
    to: &str,
    p: &Palette,
) -> El {
    entry(
        s,
        item_key("work-entry", target, message),
        tool,
        index,
        to,
        p,
    )
}

pub fn group(s: &Shell, target: &Target, worker: &str, group: &Group<'_>, p: &Palette) -> El {
    let key = group.key(target);
    let to = transcript_scope(target, worker);
    let first = group.first_message + 1;
    let span = if group.entries.len() == 1 {
        format!("message {first}")
    } else {
        let last = group.first_message + group.entries.len();
        format!("messages {first} through {last}")
    };
    let location = format!("{to}, {span} in the displayed transcript");
    let mut section = col()
        .key(key.clone())
        .role("group")
        .label("Activity")
        .description(format!("Recorded tool calls from {location}."))
        .pb(8.0);
    if group.collapsible {
        let expanded = s.tool_rows.expanded(&format!("{key}:toggle"));
        let label = group.summary();
        let first = group.entries[0].1;
        let mut heading = header(Kind::of(&first.name), p).child(
            text(label.clone())
                .font(theme::MESSAGE)
                .color(p.muted)
                .min_w(0.0)
                .truncate(),
        );
        if let Some(at) = &first.at {
            heading = heading.help(at.clone());
        }
        let children = group
            .entries
            .iter()
            .map(|(id, _)| format!("{}:toggle", item_key("work-entry", target, id)))
            .collect();
        section = section.child(disclosure(
            heading.py(2.0),
            format!("{key}:toggle"),
            label,
            format!("Shows the recorded tool calls from {location}."),
            expanded,
            children,
            p,
        ));
        if !expanded {
            return section;
        }
    }

    let mut list = col().pb(if group.collapsible { 4.0 } else { 0.0 });
    for (offset, (id, tool)) in group.entries.iter().enumerate() {
        list = list.child(entry(
            s,
            item_key("work-entry", target, id),
            tool,
            group.first_message + offset,
            &to,
            p,
        ));
    }
    section.child(list)
}

fn entry(s: &Shell, key: String, tool: &Tool, index: usize, to: &str, p: &Palette) -> El {
    let location = format!("{to}, message {} in the displayed transcript", index + 1);
    let summary = input_summary(&tool.input);
    let label = if summary.is_empty() {
        tool.name.clone()
    } else {
        format!("{} {summary}", tool.name)
    };
    let toggle = format!("{key}:toggle");
    let expanded = s.tool_rows.expanded(&toggle);
    let status = match tool.result {
        ResultState::Pending => " Waiting for a result.",
        ResultState::Finished => " The call returned.",
        ResultState::Unknown => "",
    };
    let heading = header(Kind::of(&tool.name), p)
        .child(
            text(tool.name.clone())
                .font(theme::MESSAGE)
                .color(p.muted)
                .shrink_by(0.0),
        )
        .child(
            text(summary)
                .font(SUMMARY_FONT)
                .color(p.muted)
                .grow(1.0)
                .min_w(0.0)
                .truncate(),
        );
    let heading = if tool.can_expand() {
        disclosure(
            heading,
            toggle,
            label,
            format!("Shows the recorded tool input and output from {location}.{status}"),
            expanded,
            Vec::new(),
            p,
        )
    } else {
        heading
            .key(format!("{key}:label"))
            .label(label)
            .description(format!("Recorded tool call from {location}.{status}"))
    };
    let mut entry = col().key(key.clone()).role("group").child(heading);
    if expanded && tool.can_expand() {
        let prefs = &s.appearance.prefs;
        // CSS applies the saved code size in pixels, even when the interface text scales.
        let size = f32::from(prefs.size_code) / prefs.text_scale();
        entry = entry.child(
            col().pl(30.0).pr(4.0).py(4.0).child(
                col()
                    .key(format!("{key}:detail-scroll"))
                    .role("region")
                    .label("Tool input and output")
                    .description(format!("Recorded tool call from {location}.{status}"))
                    .min_h(0.0)
                    .max_h(DETAIL_LIMIT)
                    .scroll(ScrollSpec {
                        stick_bottom: false,
                    })
                    .child(
                        text(tool.detail())
                            .key(format!("{key}:detail"))
                            .font(
                                TextStyle::new(size, 400.0)
                                    .lh(size * 1.625)
                                    .family(Family::Mono),
                            )
                            .color(p.muted)
                            .wrap()
                            .wrap_anywhere()
                            .selectable(true),
                    ),
            ),
        );
    }
    entry
}

fn header(kind: Kind, p: &Palette) -> El {
    let glyph: &Icon = match kind {
        Kind::Command => &theme::TERMINAL,
        Kind::Read => &icons::EYE,
        Kind::Edit => &icons::SQUARE_PEN,
        Kind::Search => &theme::SEARCH,
        Kind::Web => &icons::GLOBE,
        Kind::Agent => &theme::BOT,
        Kind::Skill => &theme::ZAP,
        Kind::Todo => &theme::LIST_TODO,
        Kind::Other => &icons::WRENCH,
    };
    row()
        .w_full()
        .min_w(0.0)
        .radius(6.0)
        .px(2.0)
        .gap(6.0)
        .center_y()
        .child(
            row()
                .size(24.0, ROW_HEIGHT)
                .shrink_by(0.0)
                .center()
                .child(icon(glyph, 16.0).color(p.muted).a11y_hidden()),
        )
}

fn disclosure(
    line: El,
    key: String,
    label: String,
    description: String,
    expanded: bool,
    children: Vec<String>,
    p: &Palette,
) -> El {
    line.key(key.clone())
        .role("button")
        .label(label)
        .description(description)
        .expanded(expanded)
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring.alpha(p.ring.a * 0.7))
        .cursor(Cursor::Pointer)
        .on_press(move |s: &mut Shell| s.tool_rows.toggle(&key, &children))
}
