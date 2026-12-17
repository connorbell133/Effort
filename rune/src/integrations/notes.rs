//! Inbox items as macOS notifications, as the renderer's `notifications.ts` shows them through
//! the desktop's `desktop:notify`: which items notify (`inboxNotes`), posting off the UI thread,
//! and a click that brings the window forward and opens the item's own host, effort and worker.

use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use rune_notify::{Click, Notification, Permission};
use sha2::{Digest as _, Sha256};

use crate::engine::Update;
use crate::model::{HostState, InboxItem, InboxKind, Navigator, Session, Target};

/// The most notes waiting to be posted; the oldest goes first.
const PENDING_MAX: usize = 32;
/// Seconds a note waits for the person to allow notifications.
const PENDING_SECS: f64 = 5.0 * 60.0;
/// Seconds after the permission request answers before a `Denied` read is believed: macOS reads
/// `Denied` while its prompt is still up, and a request that errored after Allow settles late.
const SETTLE_SECS: f64 = 10.0;

/// One notification, and where a click goes: the worker's conversation, or (no worker) the
/// effort itself, which is where a merge decision lives.
#[derive(Clone, Debug, PartialEq)]
pub struct Note {
    pub key: String,
    pub title: String,
    pub body: String,
    pub target: Target,
}

/// What earlier Board reads held, and the targets of clicks not yet opened.
#[derive(Default)]
pub struct Notes {
    /// Every item seen this run, by host, effort, ID and text.
    items: HashSet<String>,
    /// The `(host, effort)` pairs whose inbox has been read once: their first read only seeds.
    efforts: HashSet<(String, String)>,
    /// Whether the window is visible, as the last poll saw it; a hidden window shows nothing.
    pub visible: bool,
    clicked: Arc<Mutex<Vec<Target>>>,
    /// Notes not yet posted: `rune_notify::post` silently drops one whose authorization request
    /// errors, as the first did after the person answered Allow.
    pending: Vec<Pending>,
    /// Whether a permission read is in flight, and when the next may start.
    reading: bool,
    next_read: f64,
    answer: Arc<Mutex<Option<Permission>>>,
    /// Whether permission was requested, what that answered, and when a poll first saw it.
    asked: bool,
    response: Arc<Mutex<Option<Permission>>>,
    responded: Option<f64>,
    wake: Option<rune::Waker>,
    /// The last permission status logged.
    logged: Option<Permission>,
}

struct Pending {
    note: Note,
    generation: Option<String>,
    /// Set by the first [`Notes::flush`], which has the clock.
    until: Option<f64>,
}

/// What a permission read answers with.
type Answer = Box<dyn FnOnce(Permission) + Send>;

/// An item's identity: once per host, effort, ID and text.
fn key(session: &Session, item: &InboxItem) -> String {
    serde_json::json!([session.host, session.id, item.id, item.text]).to_string()
}

impl Pending {
    /// Whether `session`'s inbox still holds the item this note is about.
    fn current(&self, session: &Session) -> bool {
        session
            .inbox
            .iter()
            .any(|i| i.generation == self.generation && key(session, i) == self.note.key)
    }
}

impl Notes {
    /// `inboxNotes` for one effort, whose inbox a Board read just reported. An effort's first read
    /// only seeds what is there; after that an item notifies once by host, effort, ID and text,
    /// so a block asking again with another question notifies again. Items whose target the
    /// visible window has open are seen without notifying. Every kind is on, as the renderer's
    /// default settings have them; Rune has no notification settings yet.
    ///
    /// What it answers is also queued for [`Notes::deliver`]; queued notes whose item this
    /// inbox no longer holds are dropped.
    pub fn observe(&mut self, session: &Session, open: Option<&Target>) -> Vec<Note> {
        self.pending.retain(|p| {
            let t = &p.note.target;
            t.host != session.host || t.session != session.id || p.current(session)
        });
        let effort = (session.host.clone(), session.id.clone());
        let known = self.efforts.contains(&effort);
        let on_screen = open.filter(|_| self.visible);
        let mut show = vec![];
        for item in &session.inbox {
            // shortcut: a merge item's PR head is not in Rune's InboxItem, so a push to a PR that
            // stays ready does not notify again (EFT-42); add `head` to the Board read to match.
            let key = key(session, item);
            if !self.items.insert(key.clone()) {
                continue;
            }
            let target = match (&item.kind, &item.block) {
                (InboxKind::Ask | InboxKind::Done, Some(block)) => {
                    Target::worker(&session.host, &session.id, block)
                }
                _ => Target::session(&session.host, &session.id),
            };
            if known && on_screen != Some(&target) {
                let note = Note {
                    key,
                    title: format!("{} · {}", item.title, session.name),
                    body: item.text.clone(),
                    target,
                };
                self.pending.push(Pending {
                    note: note.clone(),
                    generation: item.generation.clone(),
                    until: None,
                });
                show.push(note);
            }
        }
        self.efforts.insert(effort);
        let over = self.pending.len().saturating_sub(PENDING_MAX);
        if over > 0 {
            self.pending.drain(..over);
            eprintln!("{over} notification(s) not shown: too many waiting");
        }
        show
    }

    /// Posts what waits, if macOS allows it now. True while something still waits, so the
    /// caller polls again.
    pub fn deliver(&mut self, now: f64, nav: &Navigator) -> bool {
        self.flush(
            now,
            nav,
            rune_notify::request_permission,
            rune_notify::permission,
            post,
        )
    }

    /// [`Notes::deliver`] with the permission request, read and post given, so a test needs no
    /// macOS.
    fn flush(
        &mut self,
        now: f64,
        nav: &Navigator,
        request: impl FnOnce(Answer),
        read: impl FnOnce(Answer),
        mut post: impl FnMut(&Note),
    ) -> bool {
        let answer = self.answer.lock().unwrap_or_else(|e| e.into_inner()).take();
        self.reading &= answer.is_none();
        if let Some(line) = answer.and_then(|p| self.status_change(p, SystemTime::now())) {
            eprintln!("{line}");
        }
        self.pending.retain_mut(|p| {
            let live = now < *p.until.get_or_insert(now + PENDING_SECS);
            if !live {
                eprintln!("notification not shown: permission was not given in time");
            }
            live
        });
        let response = *self.response.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(response) = response
            && self.responded.is_none()
        {
            self.responded = Some(now);
            // `Denied` here may be an error: `rune-notify` reports both the same way.
            eprintln!(
                "{}",
                log_line("request answered", response, SystemTime::now())
            );
        }
        if self.pending.is_empty() {
            return false;
        }
        if !self.asked {
            self.asked = true;
            request(self.slot(&self.response));
        }
        let settled = self.responded.is_some_and(|at| now - at >= SETTLE_SECS);
        match answer {
            Some(p) if p.is_allowed() => {
                let on_screen = nav.open_target().filter(|_| self.visible);
                for p in self.pending.drain(..) {
                    let t = &p.note.target;
                    let connected = nav
                        .hosts
                        .iter()
                        .any(|(id, state)| *id == t.host && *state == HostState::Available);
                    let current = nav
                        .session(&t.host, &t.session)
                        .is_some_and(|s| p.current(s));
                    if connected && current && on_screen != Some(t) {
                        post(&p.note);
                    }
                }
                return false;
            }
            Some(why @ (Permission::Denied | Permission::Unavailable))
                if settled || why == Permission::Unavailable =>
            {
                eprintln!(
                    "{} notification(s) not shown: permission is {why:?}",
                    self.pending.len()
                );
                self.pending.clear();
                return false;
            }
            _ => {}
        }
        // shortcut: a read macOS never answers stops later reads; its notes still expire.
        if !self.reading && now >= self.next_read {
            self.reading = true;
            self.next_read = now + 1.0;
            read(self.slot(&self.answer));
        }
        true
    }

    /// A callback that stores what macOS answered in `slot` and wakes the app.
    fn slot(&self, slot: &Arc<Mutex<Option<Permission>>>) -> Answer {
        let (slot, wake) = (Arc::clone(slot), self.wake.clone());
        Box::new(move |p| {
            *slot.lock().unwrap_or_else(|e| e.into_inner()) = Some(p);
            if let Some(wake) = wake {
                wake();
            }
        })
    }

    /// The stderr line for a permission read that differs from the last one, so a run shows
    /// what macOS answered and when. It names no notification.
    fn status_change(&mut self, status: Permission, at: SystemTime) -> Option<String> {
        if self.logged == Some(status) {
            return None;
        }
        self.logged = Some(status);
        Some(log_line("read", status, at))
    }

    /// Hears clicks on this app's notifications for the rest of the run; `wake` runs the poll
    /// that opens them ([`Notes::take_clicked`]).
    pub fn listen(&mut self, wake: rune::Waker) {
        self.wake = Some(Arc::clone(&wake));
        rune_notify::on_click(self.on_click(wake));
    }

    /// The click handler `listen` installs, kept apart so a test can click without macOS.
    pub fn on_click(&self, wake: rune::Waker) -> impl Fn(Click) + Send + Sync + 'static {
        let clicked = Arc::clone(&self.clicked);
        move |click: Click| {
            let (Some(host), Some(session)) = (click.get(HOST), click.get(SESSION)) else {
                return;
            };
            let target = match click.get(WORKER) {
                Some(worker) => Target::worker(host, session, worker),
                None => Target::session(host, session),
            };
            clicked
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push(target);
            wake();
        }
    }

    /// The targets clicked since the last call, oldest first.
    pub fn take_clicked(&self) -> Vec<Target> {
        std::mem::take(&mut *self.clicked.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

/// The `(host, effort)` whose Board `updates` carry, so their inboxes are observed once applied.
pub fn boards(updates: &[Update]) -> Vec<(String, String)> {
    updates
        .iter()
        .filter_map(|u| match u {
            Update::Workers { host, session, .. } => Some((host.clone(), session.clone())),
            _ => None,
        })
        .collect()
}

const HOST: &str = "host";
const SESSION: &str = "session";
const WORKER: &str = "worker";

/// The user info `note` is posted with, which a click carries back: the exact target it opens.
pub fn info(note: &Note) -> Vec<(String, String)> {
    let t = &note.target;
    [
        (HOST, Some(&t.host)),
        (SESSION, Some(&t.session)),
        (WORKER, t.worker.as_ref()),
    ]
    .into_iter()
    .filter_map(|(k, v)| Some((k.to_owned(), v?.clone())))
    .collect()
}

/// A notification's ID: a digest of its key, so no question or report text is an identifier.
pub fn id(note: &Note) -> String {
    Sha256::digest(&note.key)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn notification(note: &Note) -> Notification {
    info(note).into_iter().fold(
        Notification::new(id(note), note.title.clone()).body(note.body.clone()),
        |n, (k, v)| n.info(k, v),
    )
}

/// A permission status on stderr, with epoch milliseconds.
fn log_line(what: &str, status: Permission, at: SystemTime) -> String {
    let ms = at.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
    format!("notification permission {what}: {status:?} at {ms}")
}

/// Posts `note`; a process that is not a bundled `.app` cannot, and says so as the desktop's
/// `notify` does.
fn post(note: &Note) {
    if !rune_notify::post(&notification(note)) {
        eprintln!("notification not shown: this app cannot post notifications");
    }
}

#[cfg(test)]
#[path = "notes_permission_tests.rs"]
mod tests;
