//! Hooks the projected transcript presentation to the existing Markdown, work rows, and shell.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::time::Duration;

use rune::{El, LiveRegion, LocalTime, Tx, col, row, text};
use serde_json::Value;

use crate::Shell;
use crate::components::small_button;
use crate::engine::{Earlier, Update};
use crate::model::{Author, HostState, Line, Session, Target, Worker, item_key};
use crate::theme::{self, APP_SCROLLBAR_W, Palette};
use crate::transcript_rows::{
    ControlTarget, Kind, Message, Timeline, Width, placement,
    presentation::{self, Press, Prose},
    projected::{CardEffect, Projected},
};

#[derive(Default)]
pub struct Controls {
    generation: u64,
    open: HashSet<String>,
    copied_until: HashMap<String, f64>,
    overflowing: bool,
}

impl Controls {
    pub(crate) fn generation(&self) -> u64 {
        self.generation
    }

    pub fn leave(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        self.open.clear();
        self.copied_until.clear();
        self.overflowing = false;
    }

    pub fn poll(&mut self, now: f64) -> bool {
        let before = self.copied_until.len();
        self.copied_until.retain(|_, until| *until > now);
        self.copied_until.len() != before
    }
}

pub fn scrollbar_gutter(s: &Shell) -> f32 {
    if s.transcript_controls.overflowing {
        APP_SCROLLBAR_W
    } else {
        0.0
    }
}

/// The desktop timeline reserves its classic scrollbar only when content overflows.
/// Rune's bar overlays the viewport, so reserve the same inline space in the live transcript.
pub fn watch_scrollbar(el: El, target: &Target) -> El {
    let target = target.clone();
    el.on_layout_tx(move |_: &mut Shell, _, tx| {
        let target = target.clone();
        tx.read_scroll_offset(target.key("transcript"), move |s: &mut Shell, pos, tx| {
            let overflowing = pos.is_some_and(|at| at.max[1] > 0.5);
            if s.nav.open_target() == Some(&target)
                && s.transcript_controls.overflowing != overflowing
            {
                s.transcript_controls.overflowing = overflowing;
            } else {
                tx.live_only();
            }
        });
    })
}

/// How near the top a scroll back reads the page before (`EARLIER_PX`).
const EARLIER_PT: f32 = 600.0;

fn read_earlier(s: &mut Shell) {
    if let Some(live) = &mut s.live {
        let updates = live.client.read_earlier();
        s.apply(updates);
    }
}

/// Reads the page before as the reader nears the top, and holds what they see when messages
/// above it come or go. A page that failed waits for its button.
pub fn read_back(log: El) -> El {
    log.scroll_anchor()
        .on_near_top_if(EARLIER_PT, |s: &mut Shell, near| {
            let offered = s
                .nav
                .open_target()
                .zip(s.live.as_ref())
                .is_some_and(|(open, live)| live.client.earlier(open) == Some(Earlier::Offered));
            if near && offered {
                read_earlier(s);
            }
            near && offered
        })
}

/// Before a page lands above the open conversation: its first message stays where it shows. The
/// viewport's own anchor holds only once it is scrolled off its top.
pub fn hold_reading(s: &Shell, updates: &[Update], tx: &mut Tx) {
    let Some((open, live)) = s.nav.open_target().zip(s.live.as_ref()) else {
        return;
    };
    let Some(held) = live.transcript_pages.get(open) else {
        return;
    };
    let grew = updates.iter().any(|update| {
        matches!(update, Update::Transcript { target, page, .. }
            if target == open && page.start < held.start)
    });
    let first = held.records.iter().find_map(|record| {
        let prose =
            record["role"] == "assistant" || record["role"] == "user" && record["sender"].is_null();
        record["id"].as_str().filter(|id| prose && !id.is_empty())
    });
    if let Some(id) = first.filter(|_| grew) {
        tx.keep_on_screen(format!("{}:row", item_key("message", open, id)));
    }
}

/// The top of the conversation: a way to the messages before it, or where it starts
/// (`historyMarker`).
pub fn earlier(s: &Shell, target: &Target, worker: &Worker, p: &Palette) -> Option<El> {
    let live = s.live.as_ref()?;
    let line = |what: &'static str| text(what).font(theme::XS).color(p.muted).wrap();
    let top = row()
        .key(target.key("transcript-top"))
        .justify_center()
        .center_y()
        .gap(8.0)
        .pb(16.0)
        .no_scroll_anchor();
    let Some(state) = live.client.earlier(target) else {
        let page = live.transcript_pages.get(target)?;
        let first = page
            .records
            .iter()
            .find(|m| matches!(m["role"].as_str(), Some("user" | "assistant")));
        if !page.whole || page.records.is_empty() {
            return None;
        }
        let what = if first.is_some_and(|m| m["role"] == "user") {
            "Start of the conversation"
        } else {
            "Earlier history isn’t available"
        };
        return Some(top.child(line(what).key(target.key("transcript-start"))));
    };
    let (status, action) = match state {
        Earlier::Offered => (None, Some("Earlier messages")),
        Earlier::Loading => (Some("Loading earlier messages…"), None),
        Earlier::Failed => (
            Some("Earlier messages could not be read."),
            Some("Try again"),
        ),
    };
    let mut top = top.min_h(24.0 + 16.0);
    if let Some(status) = status {
        top = top.child(
            line(status)
                .key(target.key("transcript-earlier-status"))
                .role("status")
                .label(status)
                .live_region(LiveRegion::Polite),
        );
    }
    if let Some(action) = action {
        top = top.child(
            small_button(
                target.key("transcript-earlier"),
                action,
                format!(
                    "Reads the messages before these in the conversation with {}.",
                    worker.name
                ),
                None,
                p,
            )
            .on_press(|s: &mut Shell, _: &mut Tx| read_earlier(s)),
        );
    }
    Some(top)
}

fn records<'a>(s: &'a Shell, target: &Target) -> Option<Cow<'a, [Value]>> {
    let live = s.live.as_ref()?;
    let page = live.transcript_pages.get(target)?;
    let board_target = Target::session(&target.host, &target.session);
    if let Some(board) = live.action_boards.get(&board_target) {
        return Some(
            placement::place(target, &board_target, board, &page.records, page.whole)
                .map_or_else(|| Cow::Borrowed(page.records.as_slice()), Cow::Owned),
        );
    }
    Some(Cow::Borrowed(&page.records))
}

fn layout<'a>(
    target: &'a Target,
    generation: u64,
    records: Option<&'a [Value]>,
    lines: &'a [Line],
    width: Width,
) -> Timeline<'a> {
    if let Some(records) = records {
        let projected: Vec<_> = records
            .iter()
            .filter_map(|row| Projected::read(row, true))
            .collect();
        Timeline::from_projected(target, generation, &projected, width)
    } else {
        let projected: Vec<_> = lines.iter().map(Message::from).collect();
        Timeline::new(target, generation, &projected, width)
    }
}

fn available_targets(s: &Shell) -> HashSet<Target> {
    let mut available = HashSet::new();
    for session in &s.nav.sessions {
        if !s
            .nav
            .hosts
            .iter()
            .any(|(host, state)| host == &session.host && *state == HostState::Available)
        {
            continue;
        }
        available.insert(Target::session(&session.host, &session.id));
        available.extend(
            session
                .workers
                .iter()
                .map(|w| Target::worker(&session.host, &session.id, &w.id)),
        );
    }
    available
}

fn activate(s: &mut Shell, event: ControlTarget, tx: &mut Tx) {
    if s.nav.read_worker(&event.scope).is_none()
        || event.generation != s.transcript_controls.generation
        || s.nav.open_target() == Some(&event.scope) && s.terminal_shown(&event.scope)
        || s.settings.is_some()
    {
        return;
    }
    let Some(worker) = s.nav.read_worker(&event.scope) else {
        return;
    };
    let records = records(s, &event.scope);
    let layout = layout(
        &event.scope,
        event.generation,
        records.as_deref(),
        &worker.output,
        Width::Desktop,
    );
    if !s
        .transcript_controls
        .copied_until
        .contains_key(&event.control_id)
        && let Some(copy) = layout.copy(&event)
    {
        tx.copy_then(copy.text.to_owned(), move |s: &mut Shell, result, tx| {
            if result.is_ok()
                && s.nav.read_worker(&event.scope).is_some()
                && s.transcript_controls.generation == event.generation
            {
                s.transcript_controls
                    .copied_until
                    .insert(event.control_id.clone(), tx.clock() + 1.0);
                tx.wake_after(Duration::from_secs(1));
            }
        });
        return;
    }
    // Reconstruct only the small disclosure state after the snapshot has borrowed the shell.
    let mut open = s.transcript_controls.open.clone();
    if layout.activate_output(&event, &mut open) {
        s.transcript_controls.open = open;
        return;
    }
    match layout.activate_card(&event, &available_targets(s), &mut open) {
        Some(CardEffect::TextChanged) => s.transcript_controls.open = open,
        Some(CardEffect::Open(target)) => s.open(target, tx),
        None => {}
    }
}

fn label(at: &str) -> Option<(String, String)> {
    let time = LocalTime::at(placement::epoch_ms(at)?);
    let months = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let hour = (time.hour + 11) % 12 + 1;
    let period = if time.hour < 12 { "AM" } else { "PM" };
    let short = format!("{hour}:{:02} {period}", time.minute);
    let full = format!(
        "{}, {} at {hour}:{:02}:{:02} {period}",
        format_args!("{} {}", months[(time.month - 1) as usize], time.day),
        time.year,
        time.minute,
        time.second
    );
    Some((short, full))
}

fn body_source<'a>(display: &'a str, source: &'a str) -> &'a str {
    if display != source {
        let original = crate::code_block::parts(source);
        let formatted = crate::code_block::parts(display);
        let is_fence =
            |p: &&crate::code_block::Part<'_>| matches!(p, crate::code_block::Part::Code { .. });
        if !original
            .iter()
            .filter(is_fence)
            .eq(formatted.iter().filter(is_fence))
        {
            return source;
        }
    }
    display
}

pub fn rows(
    s: &Shell,
    target: &Target,
    session: &Session,
    worker: &Worker,
    width: Width,
    p: &Palette,
) -> Vec<El> {
    let records = records(s, target);
    let lines = records.as_deref().map(|values| {
        values
            .iter()
            .filter_map(crate::engine::transcript_message)
            .map(|m| crate::live::line(m, Some(session)))
            .collect::<Vec<_>>()
    });
    let lines = lines.as_deref().unwrap_or(&worker.output);
    let generation = s.transcript_controls.generation;
    let layout = layout(target, generation, records.as_deref(), lines, width);
    let message_keys = target.key("message");
    let context = format!(
        "{} in {} on host {}",
        worker.name, session.name, session.host
    );
    let tool_scope = crate::tool_rows::view::transcript_scope(target, &worker.name);
    let available = available_targets(s);
    let open = &s.transcript_controls.open;
    let press: Press<Shell> = Rc::new({
        let target = target.clone();
        move |s, id, tx| {
            activate(
                s,
                ControlTarget {
                    scope: target.clone(),
                    generation,
                    control_id: id.to_owned(),
                },
                tx,
            )
        }
    });
    let work = crate::tool_rows::timeline(lines.iter().zip(&layout.rows).map(|(line, row)| {
        (row.kind == Kind::Tool && row.stable_identity())
            .then(|| line.id.as_deref().zip(line.tool.as_ref()))
            .flatten()
    }));
    work.into_iter()
        .map(|row| {
            let index = match row {
                crate::tool_rows::Row::Work(group) => {
                    return crate::tool_rows::view::group(s, target, &worker.name, &group, p);
                }
                crate::tool_rows::Row::Message(index) => index,
            };
            let model = &layout.rows[index];
            let line = &lines[index];
            let id = line.id.as_deref().filter(|_| model.stable_identity());
            let markdown = |body: &str, palette: &Palette| {
                crate::code_block::view::message(
                    s,
                    target,
                    id,
                    index,
                    format!("{message_keys}:{index}"),
                    body,
                    &context,
                    matches!(model.kind, Kind::User | Kind::Assistant | Kind::Sent),
                    palette,
                )
            };
            match model.kind {
                Kind::Actions => {
                    let cards = layout.cards(index, &available);
                    let attached = id
                        .zip(line.tool.as_ref())
                        .filter(|_| model.action_work_entry)
                        .map(|(id, tool)| {
                            crate::tool_rows::view::attached(
                                s,
                                target,
                                id,
                                index,
                                tool,
                                &tool_scope,
                                p,
                            )
                        });
                    let endpoint_worker = |sender: &Target| {
                        let worker = s.nav.worker(sender)?;
                        let name = if worker.role.as_deref() == Some("orchestrator") {
                            if s.dashboard
                                .listing(sender)
                                .is_some_and(|listing| listing.project_lead)
                            {
                                "Team Lead"
                            } else {
                                "Orchestrator"
                            }
                        } else {
                            &worker.name
                        };
                        Some(presentation::EndpointWorker {
                            name: name.to_owned(),
                            state: worker.state.clone(),
                        })
                    };
                    let lane = presentation::cards(
                        &cards,
                        &endpoint_worker,
                        attached,
                        &context,
                        open,
                        &press,
                        p,
                    );
                    if let Some(id) = id {
                        lane.key(format!(
                            "{}:row",
                            crate::model::item_key("message", target, id)
                        ))
                    } else {
                        lane
                    }
                }
                Kind::User | Kind::Assistant => {
                    let copy = layout.control(index, &worker.name, &session.name);
                    let time = model.at.and_then(label);
                    let copied = copy
                        .as_ref()
                        .is_some_and(|c| s.transcript_controls.copied_until.contains_key(&c.id));
                    let source = body_source(&model.body, &line.text);
                    let mut body = markdown(source, p);
                    if let Some(id) = id {
                        let links = crate::live_file::links(s, target, id, source, p);
                        if !links.is_empty() {
                            body = col().gap(6.0).child(body).children(links);
                        }
                    }
                    presentation::prose(
                        model,
                        Prose {
                            body,
                            author_key: (model.kind == Kind::User)
                                .then(|| format!("{}:{index}", target.key("message-author"))),
                            copy: copy.as_ref(),
                            copied,
                            time: time.as_ref().map(|(s, f)| (s.as_str(), f.as_str())),
                            coarse_pointer: false,
                        },
                        &press,
                        p,
                    )
                }
                Kind::System | Kind::Output | Kind::Thinking | Kind::Raw => {
                    let muted = (model.kind == Kind::Thinking).then(|| {
                        let mut muted = p.clone();
                        muted.fg = p.muted;
                        muted.info = p.muted;
                        markdown(&model.body, &muted)
                    });
                    let disclosure = layout.output_disclosure(index, &tool_scope, open);
                    presentation::special(model, muted, disclosure.as_ref(), &press, p)
                        .expect("the transcript row has a special renderer")
                }
                Kind::Sent => {
                    let author = match &line.author {
                        Author::Sent(label) => label.as_str(),
                        _ => "Message from Effort",
                    };
                    crate::view::sent_card(
                        format!("{}:{index}", target.key("message-author")),
                        author,
                        markdown(&line.text, p),
                        p,
                    )
                    .pb(16.0)
                }
                Kind::Tool | Kind::Boundary => col()
                    .px(4.0)
                    .pt(2.0)
                    .pb(if index + 1 == lines.len() { 40.0 } else { 6.0 })
                    .child(markdown(&line.text, p)),
            }
        })
        .collect()
}
