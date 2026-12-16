//! The sidebar and conversation: a pure function of [`Shell`] with the Effort palette.
//!
//! Every control and region is keyed by [`Target::key`], so agents and assistive technology
//! find the same element on the same host after reordering, and namesakes never share a key.
//! This build has no engine: mutating controls are present for inspection but unavailable.

use rune::tok::{self, type_};
use rune::{
    Color, Cx, El, LiveRegion, ScrollSpec, TextEdit, Tx, col, hex, oklch, row, text, text_input,
};

use crate::Shell;
use crate::model::{Selection, Session, SessionKind, Target, Worker};

const UNAVAILABLE: &str =
    "Unavailable in this fixture build: no engine is connected, so nothing is sent.";

/// Effort's renderer tokens (`packages/ui/src/index.css`), light and dark.
struct Palette {
    bg: Color,
    fg: Color,
    muted: Color,
    card: Color,
    sidebar: Color,
    selected: Color,
    ring: Color,
}

impl Palette {
    fn new(dark: bool) -> Self {
        let c = |s| hex(s).expect("palette colour");
        if dark {
            Self {
                bg: c("#171717"),
                fg: c("#f5f5f5"),
                muted: c("#a3a3a3"),
                card: c("#212121"),
                sidebar: c("#1c1c1c"),
                selected: c("#f5f5f5").alpha(0.07),
                ring: oklch(0.571, 0.21, 264.0),
            }
        } else {
            Self {
                bg: c("#ffffff"),
                fg: c("#171717"),
                muted: c("#707070"),
                card: c("#fafafa"),
                sidebar: c("#f5f5f5"),
                selected: c("#ffffff"),
                ring: oklch(0.488, 0.217, 264.0),
            }
        }
    }
}

pub fn view(s: &Shell, cx: &mut Cx<Shell>) -> El {
    let p = Palette::new(cx.system_dark());
    row()
        .key("effort-shell")
        .w_full()
        .h_full()
        .fill(p.bg)
        .child(sidebar(s, &p))
        .child(conversation(s, &p))
}

fn sidebar(s: &Shell, p: &Palette) -> El {
    let open = s.nav.open_target();
    let mut list = col()
        .key("sidebar-list")
        .role("listbox")
        .label("Sessions and workers")
        .description_static("Up and Down move between sessions and workers on every host; Return opens the focused one.")
        .focus_group()
        .gap(2.0)
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec::default());
    for session in &s.nav.sessions {
        let target = Target::session(&session.host, &session.id);
        let what = match session.kind {
            SessionKind::Effort => "effort",
            SessionKind::Plain => "plain Rex session",
        };
        let description = format!(
            "Open the {} {what} (session {}) on host {}.",
            session.name, session.id, session.host
        );
        list = list.child(nav_row(
            target,
            &session.name,
            &session.host,
            description,
            0.0,
            open,
            p,
        ));
        for worker in &session.workers {
            let target = Target::worker(&session.host, &session.id, &worker.id);
            let description = format!(
                "Open the conversation with {} (worker {}) in {} on host {}. Status: {}.",
                worker.name, worker.id, session.name, session.host, worker.state
            );
            list = list.child(nav_row(
                target,
                &worker.name,
                &worker.state,
                description,
                16.0,
                open,
                p,
            ));
        }
    }
    col()
        .key("sidebar")
        .role("navigation")
        .label("Sidebar")
        .w(280.0)
        .h_full()
        .min_h(0.0)
        .padding(8.0)
        .gap(8.0)
        .fill(p.sidebar)
        .child(
            text("Effort")
                .key("shell-title")
                .font(tok::TextStyle::new(17.0, 600.0))
                .color(p.fg)
                .px(8.0)
                .pt(4.0),
        )
        .child(list)
}

fn nav_row(
    target: Target,
    name: &str,
    detail: &str,
    description: String,
    indent: f32,
    open: Option<&Target>,
    p: &Palette,
) -> El {
    let selected = open == Some(&target);
    let purpose = if target.worker.is_some() {
        "worker"
    } else {
        "session"
    };
    row()
        .key(target.key(purpose))
        .role("option")
        .label(name)
        .description(description)
        .checked(selected)
        .focus_selected(selected)
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .h(30.0)
        .pl(8.0 + indent)
        .pr(8.0)
        .gap(8.0)
        .center_y()
        .radius(6.0)
        .fill(if selected { p.selected } else { p.sidebar })
        .on_press(move |s: &mut Shell, tx: &mut Tx| s.open(target.clone(), tx))
        .child(
            text(name)
                .font(type_::BODY)
                .color(p.fg)
                .grow(1.0)
                .truncate(),
        )
        .child(text(detail).font(type_::SECTION).color(p.muted))
}

fn conversation(s: &Shell, p: &Palette) -> El {
    let pane = col()
        .key("conversation")
        .role("main")
        .label("Conversation")
        .grow(1.0)
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .padding(16.0)
        .gap(12.0);
    match &s.nav.selection {
        Selection::None => pane.child(
            text("Select a session or worker in the sidebar.")
                .key("conversation-empty")
                .font(type_::BODY)
                .color(p.muted),
        ),
        Selection::Unresolved(target, error) => pane
            .child(heading("Can't open this link", target_path(target), p))
            .child(status(s, p))
            .child(
                text(error.to_string())
                    .key("link-error")
                    .font(type_::BODY)
                    .color(p.fg),
            ),
        Selection::Open(target) => {
            let session = s.nav.open_session().expect("an open target resolves");
            match s.nav.worker(target) {
                Some(worker) => pane
                    .child(heading(
                        &worker.name,
                        format!("{} · {}", session.name, session.host),
                        p,
                    ))
                    .child(status(s, p))
                    .child(session_actions(target, session, p))
                    .child(transcript(s, target, session, worker, p))
                    .child(composer(s, target, session, worker, p)),
                None => pane
                    .child(heading(
                        &session.name,
                        format!("Session {} · {}", session.id, session.host),
                        p,
                    ))
                    .child(session_actions(target, session, p)),
            }
        }
    }
}

fn target_path(target: &Target) -> String {
    let worker = target
        .worker
        .as_deref()
        .map(|w| format!(" / {w}"))
        .unwrap_or_default();
    format!("{} / {}{worker}", target.host, target.session)
}

fn heading(title: &str, subtitle: String, p: &Palette) -> El {
    col()
        .gap(2.0)
        .child(
            text(title)
                .key("conversation-title")
                .role("heading")
                .font(tok::TextStyle::new(17.0, 600.0))
                .color(p.fg),
        )
        .child(
            text(subtitle)
                .key("conversation-subtitle")
                .font(type_::SECTION)
                .color(p.muted),
        )
}

fn status(s: &Shell, p: &Palette) -> El {
    text(s.nav.status().unwrap_or_default())
        .key("conversation-status")
        .role("status")
        .live_region(LiveRegion::Polite)
        .font(type_::LABEL)
        .color(p.muted)
}

/// Effort upkeep for an effort, or promotion for a plain session. Never both.
fn session_actions(target: &Target, session: &Session, p: &Palette) -> El {
    let target = target.session_target();
    let on = format!("{} on host {}", session.name, session.host);
    let bar = row()
        .key(target.key("session-actions"))
        .role("toolbar")
        .label(format!("Actions for {on}"))
        .gap(8.0);
    match session.kind {
        SessionKind::Effort => bar
            .child(action(
                target.key("sweep"),
                "Sweep finished work…",
                format!("Preview cleaning up merged work in the {on} effort before anything changes. {UNAVAILABLE}"),
                p,
            ))
            .child(action(
                target.key("archive-effort"),
                "Archive effort…",
                format!("Preview archiving the {on} effort and what it leaves on disk. {UNAVAILABLE}"),
                p,
            )),
        SessionKind::Plain => bar.child(action(
            target.key("make-effort"),
            "Make this an effort",
            format!("Turn the plain Rex session {on} into an effort with a lead. {UNAVAILABLE}"),
            p,
        )),
    }
}

/// A mutating control. It stays focusable so its target can be read, but cannot be activated.
fn action(key: String, label: &'static str, description: String, p: &Palette) -> El {
    row()
        .key(key)
        .role("button")
        .label(label)
        .description(description)
        .focusable(true)
        .aria_disabled(true)
        .focus_ring(2.0, 2.0, p.ring)
        .px(10.0)
        .py(6.0)
        .radius(6.0)
        .fill(p.card)
        .child(text(label).font(type_::LABEL).color(p.muted))
}

fn transcript(s: &Shell, target: &Target, session: &Session, worker: &Worker, p: &Palette) -> El {
    let messages = target.key("message");
    let mut log = col()
        .key(target.key("transcript"))
        .role("log")
        .label(format!(
            "Transcript with {} in {} on host {}",
            worker.name, session.name, session.host
        ))
        .gap(8.0)
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec {
            stick_bottom: !s.scroll.contains_key(target),
        });
    if let Some(&y) = s.scroll.get(target) {
        let key = target.key("transcript");
        log = log
            .on_mount(move |_: &mut Shell, tx: &mut Tx| tx.scroll_to_instant(key.clone(), 0.0, y));
    }
    for (i, line) in worker.output.iter().enumerate() {
        log = log.child(
            text(line.as_str())
                .key(format!("{messages}:{i}"))
                .wrap()
                .font(type_::BODY)
                .color(p.fg)
                .padding(10.0)
                .radius(8.0)
                .fill(p.card),
        );
    }
    log
}

fn composer(s: &Shell, target: &Target, session: &Session, worker: &Worker, p: &Palette) -> El {
    let empty = TextEdit::default();
    let draft = s.drafts.get(target).unwrap_or(&empty);
    let to = format!(
        "{} in {} on host {}",
        worker.name, session.name, session.host
    );
    let edits = target.clone();
    let field = text_input(draft, type_::BODY)
        .key(target.key("composer"))
        .label(format!("Message {}", worker.name))
        .description(format!(
            "Draft a message to {to}. The draft stays with this worker on this host."
        ))
        .placeholder(format!("Message {}", worker.name), p.muted)
        .on_edit(move |s: &mut Shell| s.drafts.entry(edits.clone()).or_default())
        .focus_ring(2.0, 2.0, p.ring)
        .grow(1.0)
        .padding(10.0)
        .radius(8.0)
        .fill(p.card)
        .color(p.fg);
    row()
        .key(target.key("composer-row"))
        .gap(8.0)
        .center_y()
        .child(field)
        .child(action(
            target.key("send"),
            "Send",
            format!("Send the draft to {to}. {UNAVAILABLE}"),
            p,
        ))
}
