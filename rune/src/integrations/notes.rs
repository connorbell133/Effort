//! Inbox items as macOS notifications, as the renderer's `notifications.ts` shows them through
//! the desktop's `desktop:notify`: which items notify (`inboxNotes`), posting off the UI thread,
//! and a click that brings the window forward and opens the item's own host, effort and worker.
//! Which kinds notify is this device's Settings → Notifications ([`Prefs`]).

use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use rune_notify::{Click, Notification, Permission};
use sha2::{Digest as _, Sha256};

use crate::engine::Update;
use crate::model::{HostState, InboxItem, InboxKind, Navigator, Session, Target};
use crate::settings::notifications::Prefs;

/// The most notes waiting to be posted; the oldest goes first.
const PENDING_MAX: usize = 32;
/// Seconds a note waits for the person to allow notifications.
const PENDING_SECS: f64 = 5.0 * 60.0;
/// Seconds after the permission request answers before a `Denied` read is believed: macOS reads
/// `Denied` while its prompt is still up, and a request that errored after Allow settles late.
const SETTLE_SECS: f64 = 10.0;

/// One notification, and where a click goes: the worker's conversation, or (no worker) the
/// effort itself, which is where a merge decision lives. Settings' test has neither a kind nor
/// a target: a click on it only brings the window forward.
#[derive(Clone, Debug, PartialEq)]
pub struct Note {
    pub key: String,
    pub kind: Option<InboxKind>,
    pub title: String,
    pub body: String,
    pub target: Option<Target>,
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
    /// Which kinds notify; change it with [`Notes::set_prefs`].
    prefs: Prefs,
    /// The Dock badge's count as last set ([`crate::Shell::update_badge`]).
    pub badge: Option<u32>,
    /// Why the last test from Settings was not shown, until the page clears it.
    pub test_failed: Option<String>,
    tests: u64,
    clicked: Arc<Mutex<Vec<Option<Target>>>>,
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
    /// Where each note queued so far leads: posting needs a Mac's permission.
    #[cfg(test)]
    pub raised: Vec<Target>,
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

    /// Settings' test, which no Board read or setting withdraws.
    fn test(&self) -> bool {
        self.note.target.is_none()
    }
}

/// `macOS did not show it (…)`: what Settings says about a test that was not shown.
fn test_failure(why: &str) -> String {
    format!(
        "macOS did not show it ({why}). Allow notifications for the app in System Settings > Notifications."
    )
}

impl Notes {
    /// `inboxNotes` for one effort, whose inbox a Board read just reported. An effort's first read
    /// only seeds what is there; after that an item notifies once by host, effort, ID and text,
    /// so a block asking again with another question notifies again. Items whose target the
    /// visible window has open, and items of a kind [`Prefs`] turns off, are seen without
    /// notifying: turning a kind on later never shows what came while it was off.
    ///
    /// What it answers is also queued for [`Notes::deliver`]; queued notes whose item this
    /// inbox no longer holds are dropped.
    pub fn observe(&mut self, session: &Session, open: Option<&Target>) -> Vec<Note> {
        self.pending.retain(|p| {
            p.note
                .target
                .as_ref()
                .is_none_or(|t| t.host != session.host || t.session != session.id)
                || p.current(session)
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
            if known && self.prefs.allows(item.kind) && on_screen != Some(&target) {
                let note = Note {
                    key,
                    kind: Some(item.kind),
                    title: format!("{} · {}", item.title, session.name),
                    body: item.text.clone(),
                    target: Some(target),
                };
                #[cfg(test)]
                self.raised.extend(note.target.clone());
                self.pending.push(Pending {
                    note: note.clone(),
                    generation: item.generation.clone(),
                    until: None,
                });
                show.push(note);
            }
        }
        self.efforts.insert(effort);
        self.bound();
        show
    }

    /// Keeps the newest [`PENDING_MAX`] notes.
    fn bound(&mut self) {
        let over = self.pending.len().saturating_sub(PENDING_MAX);
        if over > 0 {
            self.pending.drain(..over);
            eprintln!("{over} notification(s) not shown: too many waiting");
        }
    }

    pub fn prefs(&self) -> Prefs {
        self.prefs
    }

    /// Settings changed which kinds notify: a note still waiting for permission obeys it at once,
    /// so one of a kind turned off is never shown, not even after it is turned on again.
    pub fn set_prefs(&mut self, prefs: Prefs) {
        self.prefs = prefs;
        self.pending
            .retain(|p| p.note.kind.is_none_or(|k| prefs.allows(k)));
    }

    /// Settings' `Send a test`: a sample question, shown even with notifications turned off and
    /// whatever the window shows, once macOS allows it. Its click opens nothing.
    pub fn test(&mut self) {
        self.test_failed = None;
        self.tests += 1;
        self.pending.push(Pending {
            note: Note {
                key: format!("test {}", self.tests),
                kind: None,
                title: "ASK example · Effort".into(),
                body: "This is how a block's question shows up.".into(),
                target: None,
            },
            generation: None,
            until: None,
        });
        self.bound();
    }

    /// Notes about to be dropped for `why`: a test among them says so on its page.
    fn dropped(&mut self, why: &str, notes: impl IntoIterator<Item = bool>) {
        if notes.into_iter().any(|test| test) {
            self.test_failed = Some(test_failure(why));
        }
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
    /// macOS. `post` answers whether the note could be posted.
    fn flush(
        &mut self,
        now: f64,
        nav: &Navigator,
        request: impl FnOnce(Answer),
        read: impl FnOnce(Answer),
        mut post: impl FnMut(&Note) -> bool,
    ) -> bool {
        let answer = self.answer.lock().unwrap_or_else(|e| e.into_inner()).take();
        self.reading &= answer.is_none();
        if let Some(line) = answer.and_then(|p| self.status_change(p, SystemTime::now())) {
            eprintln!("{line}");
        }
        let mut expired = vec![];
        self.pending.retain_mut(|p| {
            let live = now < *p.until.get_or_insert(now + PENDING_SECS);
            if !live {
                eprintln!("notification not shown: permission was not given in time");
                expired.push(p.test());
            }
            live
        });
        self.dropped("permission was not given in time", expired);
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
                let mut unposted = vec![];
                for p in std::mem::take(&mut self.pending) {
                    let wanted = p.note.target.as_ref().is_none_or(|t| {
                        let connected = nav
                            .hosts
                            .iter()
                            .any(|(id, state)| *id == t.host && *state == HostState::Available);
                        let current = nav
                            .session(&t.host, &t.session)
                            .is_some_and(|s| p.current(s));
                        connected && current && on_screen != Some(t)
                    });
                    if wanted && !post(&p.note) {
                        unposted.push(p.test());
                    }
                }
                self.dropped("this app cannot post notifications", unposted);
                return false;
            }
            Some(why @ (Permission::Denied | Permission::Unavailable))
                if settled || why == Permission::Unavailable =>
            {
                eprintln!(
                    "{} notification(s) not shown: permission is {why:?}",
                    self.pending.len()
                );
                let tests: Vec<bool> = self.pending.drain(..).map(|p| p.test()).collect();
                self.dropped(&format!("permission is {why:?}"), tests);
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
            let target = match (click.get(HOST), click.get(SESSION), click.get(WORKER)) {
                (Some(host), Some(session), Some(worker)) => {
                    Some(Target::worker(host, session, worker))
                }
                (Some(host), Some(session), None) => Some(Target::session(host, session)),
                _ if click.get(TEST).is_some() => None,
                _ => return,
            };
            clicked
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push(target);
            wake();
        }
    }

    /// What was clicked since the last call, oldest first: a target, or `None` for a test.
    pub fn take_clicked(&self) -> Vec<Option<Target>> {
        std::mem::take(&mut *self.clicked.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

/// The `(host, effort)` whose inbox `updates` carry, in a Board or in the host's list, so each is
/// observed once applied. A listed effort whose summary names no inbox is not known yet.
pub fn inboxes(updates: &[Update]) -> Vec<(String, String)> {
    updates
        .iter()
        .flat_map(|u| match u {
            Update::Workers { host, session, .. } => vec![(host.clone(), session.clone())],
            Update::Sessions { host, sessions } => sessions
                .iter()
                .filter(|row| row.live && row.signals.inbox.is_some())
                .map(|row| (host.clone(), row.id.clone()))
                .collect(),
            _ => vec![],
        })
        .collect()
}

const HOST: &str = "host";
const SESSION: &str = "session";
const WORKER: &str = "worker";
const TEST: &str = "test";

/// The user info `note` is posted with, which a click carries back: the exact target it opens,
/// or that it is a test.
pub fn info(note: &Note) -> Vec<(String, String)> {
    let Some(t) = &note.target else {
        return vec![(TEST.into(), "1".into())];
    };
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
fn post(note: &Note) -> bool {
    let posted = rune_notify::post(&notification(note));
    if !posted {
        eprintln!("notification not shown: this app cannot post notifications");
    }
    posted
}

#[cfg(test)]
#[path = "notes_permission_tests.rs"]
mod tests;
