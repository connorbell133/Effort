//! Inbox items as macOS notifications, as the renderer's `notifications.ts` shows them through
//! the desktop's `desktop:notify`: which items notify (`inboxNotes`), posting off the UI thread,
//! and a click that brings the window forward and opens the item's own host, effort and worker.

use std::collections::HashSet;
use std::sync::{Arc, Mutex, Once, mpsc};
use std::time::{Duration, Instant};

use rune_notify::{Click, Notification, Permission};
use sha2::{Digest as _, Sha256};

use crate::engine::Update;
use crate::model::{InboxKind, Session, Target};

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
}

impl Notes {
    /// `inboxNotes` for one effort, whose inbox a Board read just reported. An effort's first read
    /// only seeds what is there; after that an item notifies once by host, effort, ID and text,
    /// so a block asking again with another question notifies again. Items whose target the
    /// visible window has open are seen without notifying. Every kind is on, as the renderer's
    /// default settings have them; Rune has no notification settings yet.
    pub fn observe(&mut self, session: &Session, open: Option<&Target>) -> Vec<Note> {
        let effort = (session.host.clone(), session.id.clone());
        let known = self.efforts.contains(&effort);
        let on_screen = open.filter(|_| self.visible);
        let mut show = vec![];
        for item in &session.inbox {
            // shortcut: a merge item's PR head is not in Rune's InboxItem, so a push to a PR that
            // stays ready does not notify again (EFT-42); add `head` to the Board read to match.
            let key = serde_json::json!([session.host, session.id, item.id, item.text]).to_string();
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
                show.push(Note {
                    key,
                    title: format!("{} · {}", item.title, session.name),
                    body: item.text.clone(),
                    target,
                });
            }
        }
        self.efforts.insert(effort);
        show
    }

    /// Hears clicks on this app's notifications for the rest of the run; `wake` runs the poll
    /// that opens them ([`Notes::take_clicked`]).
    pub fn listen(&self, wake: rune::Waker) {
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

/// How long notes are held for the person to allow notifications.
const PERMISSION_WAIT: Duration = Duration::from_secs(5 * 60);

/// Posts `notes` once `status` allows it, asking again after each `wait` until that says time is
/// up: `rune_notify::post` silently drops a note whose authorization request errors, as the
/// first one does when the prompt leaves the screen unanswered. `Denied` is waited out too,
/// since what macOS reports right after that is unverified. Answers the last status read.
// shortcut: a held note still posts if its question was answered meanwhile, and is lost if the
// app quits; recheck the inbox before posting if that bothers anyone.
fn post_when_allowed(
    notes: &[Note],
    mut status: impl FnMut() -> Permission,
    mut wait: impl FnMut() -> bool,
    post: impl FnMut(&Note),
) -> Permission {
    loop {
        let now = status();
        if now.is_allowed() {
            notes.iter().for_each(post);
            return now;
        }
        if now == Permission::Unavailable || !wait() {
            return now;
        }
    }
}

/// The permission macOS holds now; reading it never prompts.
fn permission_now() -> Permission {
    let (tx, rx) = mpsc::channel();
    rune_notify::permission(move |p| {
        let _ = tx.send(p);
    });
    // No answer is read again, like an unanswered prompt.
    rx.recv_timeout(Duration::from_secs(5))
        .unwrap_or(Permission::NotDetermined)
}

/// Posts each note off the UI thread, asking macOS for permission once a run and holding the
/// notes until it is given; a process that is not a bundled `.app` cannot post, and says so as
/// the desktop's `notify` does.
pub fn post(notes: Vec<Note>) {
    if notes.is_empty() {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("notify".into())
        .spawn(move || {
            static ASK: Once = Once::new();
            // Its answer is ignored: it reports an error as `Denied`.
            ASK.call_once(|| rune_notify::request_permission(|_| {}));
            let until = Instant::now() + PERMISSION_WAIT;
            let wait = || {
                std::thread::sleep(Duration::from_secs(1));
                Instant::now() < until
            };
            let last = post_when_allowed(&notes, permission_now, wait, |note| {
                if !rune_notify::post(&notification(note)) {
                    eprintln!("notification not shown: this app cannot post notifications");
                }
            });
            if !last.is_allowed() {
                eprintln!(
                    "{} notification(s) not shown: permission is {last:?}",
                    notes.len()
                );
            }
        });
    if let Err(e) = spawned {
        eprintln!("notification not shown: {e}");
    }
}

#[cfg(test)]
#[path = "notes_permission_tests.rs"]
mod tests;
