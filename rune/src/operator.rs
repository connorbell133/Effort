//! What the operator keeps beside the engine's state: this device's Inbox read and archive
//! marks (the desktop keeps them in its own storage), the Inbox filters, and the text of what
//! this window sent, held in memory only.
//!
//! Read and archive never resolve a question: only the engine's inbox does, so an archived ask
//! still makes its worker Needs you.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write as _;
use std::os::unix::fs::OpenOptionsExt as _;
use std::path::PathBuf;
use std::sync::mpsc::{Sender, channel};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};

use crate::model::{InboxItem, InboxKind, Session, Target};

/// One filter: its ID, its label and its `(value, title)` options, the first the default.
pub type Filter = (
    &'static str,
    &'static str,
    &'static [(&'static str, &'static str)],
);

/// `NOTIFICATION_FILTERS`.
pub const FILTERS: [Filter; 3] = [
    (
        "read",
        "Read status",
        &[("all", "All"), ("unread", "Unread"), ("read", "Read")],
    ),
    (
        "archive",
        "Archive status",
        &[
            ("active", "Active"),
            ("archived", "Archived"),
            ("all", "All"),
        ],
    ),
    (
        "kind",
        "Notification type",
        &[
            ("all", "All types"),
            ("done", "Completion"),
            ("ask", "Question"),
            ("merge", "Merge"),
        ],
    ),
];

#[derive(Default)]
pub struct Operator {
    marks: Marks,
    /// The chosen option of each of [`FILTERS`].
    pub filters: [usize; 3],
    /// The filter whose options are open.
    pub filter_menu: Option<usize>,
    /// This window's sends by submission ID: their worker and text, never written to disk.
    pub sent: HashMap<String, (Target, String)>,
    /// Why the worker's last send was not dispatched, until the next attempt.
    pub refused: HashMap<Target, String>,
    /// When each worker was last sent something from this window (`markSent`), in memory only.
    pub sent_at: HashMap<Target, SystemTime>,
}

/// `SENT_FOR_MS`: how long a send shows Working when Rex has reported nothing since.
const SENT_FOR: Duration = Duration::from_secs(60);

/// Milliseconds since the epoch of an RFC 3339 time, `YYYY-MM-DDTHH:MM:SS[.fff]` then `Z` or a
/// `±HH:MM` offset, as `Date.parse` reads it: the engine passes Rex's `updated_at` through as is.
pub(crate) fn iso_ms(iso: &str) -> Option<u64> {
    let b = iso.as_bytes();
    let num = |r: std::ops::Range<usize>| iso.get(r)?.parse::<i64>().ok();
    if b.len() < 20 || b[10] != b'T' {
        return None;
    }
    let (end, offset) = if iso.ends_with('Z') {
        (iso.len() - 1, 0)
    } else {
        let at = iso.len().checked_sub(6).filter(|&at| at >= 19)?;
        let sign = match b[at] {
            b'+' => 1,
            b'-' => -1,
            _ => return None,
        };
        if b[at + 3] != b':' {
            return None;
        }
        (
            at,
            sign * (num(at + 1..at + 3)? * 3600 + num(at + 4..at + 6)? * 60),
        )
    };
    let (y, m, d) = (num(0..4)?, num(5..7)?, num(8..10)?);
    // Days from the civil date (Howard Hinnant's algorithm).
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * ((m + 9) % 12) + 2) / 5 + d - 1;
    let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468;
    let secs = days * 86_400 + num(11..13)? * 3600 + num(14..16)? * 60 + num(17..19)? - offset;
    let frac = iso[19..end].strip_prefix('.').unwrap_or("");
    let ms = format!("{frac:0<3}").get(..3)?.parse::<i64>().unwrap_or(0);
    u64::try_from(secs * 1000 + ms).ok()
}

/// Read and archived notifications as digests of their `notificationKey`, so the file holds no
/// question, report or effort text.
#[derive(Default)]
struct Marks {
    /// The writer thread's queue, so a press never waits on the disk.
    writer: Option<(Sender<String>, thread::JoinHandle<()>)>,
    read: HashSet<String>,
    archived: HashSet<String>,
}

impl Drop for Marks {
    /// Lets the writer finish the last snapshot.
    fn drop(&mut self) {
        if let Some((queue, thread)) = self.writer.take() {
            drop(queue);
            let _ = thread.join();
        }
    }
}

/// Writes each snapshot over the file, skipping to the latest of a backlog.
fn marks_writer(path: PathBuf) -> (Sender<String>, thread::JoinHandle<()>) {
    let (queue, snapshots) = channel::<String>();
    let thread = thread::spawn(move || {
        while let Ok(mut data) = snapshots.recv() {
            while let Ok(newer) = snapshots.try_recv() {
                data = newer;
            }
            let tmp = path.with_extension("tmp");
            let written = fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .mode(0o600)
                .open(&tmp)
                .and_then(|mut f| f.write_all(data.as_bytes()))
                .and_then(|()| fs::rename(&tmp, &path));
            if let Err(e) = written {
                // The mark still holds for this window.
                eprintln!("could not save Inbox marks: {e}");
            }
        }
    });
    (queue, thread)
}

fn digest(key: &str) -> String {
    Sha256::digest(key)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

impl Operator {
    /// Loads the marks kept at `path`. A missing file is empty; an unreadable one is ignored and
    /// not overwritten until the operator marks something.
    pub fn use_marks(&mut self, path: PathBuf) {
        let set = |v: &Value| -> HashSet<String> {
            v.as_array()
                .into_iter()
                .flatten()
                .filter_map(|s| s.as_str().map(str::to_owned))
                .collect()
        };
        if let Some(saved) = fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        {
            self.marks.read = set(&saved["read"]);
            self.marks.archived = set(&saved["archived"]);
        }
        self.marks.writer = Some(marks_writer(path));
    }

    fn mark(key: Option<String>, set: &mut HashSet<String>, on: bool) {
        if let Some(key) = key.as_deref().map(digest) {
            if on {
                set.insert(key);
            } else {
                set.remove(&key);
            }
        }
    }

    fn save(&self) {
        let Some((queue, _)) = &self.marks.writer else {
            return;
        };
        fn sorted(s: &HashSet<String>) -> Vec<&String> {
            let mut v: Vec<_> = s.iter().collect();
            v.sort();
            v
        }
        let data =
            json!({"read": sorted(&self.marks.read), "archived": sorted(&self.marks.archived)});
        let _ = queue.send(data.to_string());
    }

    /// `sentPending`: sent within the last minute and Rex has reported nothing newer.
    /// shortcut: nothing repaints when the minute runs out; the next board update does.
    pub fn sent_pending(&self, target: &Target, since: Option<&str>) -> bool {
        let Some(at) = self.sent_at.get(target) else {
            return false;
        };
        let ms = |t: &SystemTime| {
            t.duration_since(UNIX_EPOCH)
                .map_or(0, |d| d.as_millis() as u64)
        };
        at.elapsed().is_ok_and(|e| e < SENT_FOR) && since.and_then(iso_ms).unwrap_or(0) < ms(at)
    }

    pub fn is_read(&self, session: &Session, item: &InboxItem) -> bool {
        self.item_is_read(&session.host, &session.id, item)
    }

    pub fn item_is_read(&self, host: &str, effort: &str, item: &InboxItem) -> bool {
        item.key(host, effort)
            .is_some_and(|k| self.marks.read.contains(&digest(&k)))
    }

    pub fn is_archived(&self, session: &Session, item: &InboxItem) -> bool {
        item.key(&session.host, &session.id)
            .is_some_and(|k| self.marks.archived.contains(&digest(&k)))
    }

    pub fn set_read(&mut self, session: &Session, item: &InboxItem, on: bool) {
        Self::mark(
            item.key(&session.host, &session.id),
            &mut self.marks.read,
            on,
        );
        self.save();
    }

    pub fn set_archived(&mut self, session: &Session, item: &InboxItem, on: bool) {
        let key = item.key(&session.host, &session.id);
        Self::mark(key, &mut self.marks.archived, on);
        self.save();
    }

    /// Opening a worker's conversation reads its completion reports, as visiting it does in
    /// the desktop. Questions stay unread until marked.
    pub fn visit(&mut self, session: &Session, worker: &str) {
        let reports: Vec<_> = session
            .inbox
            .iter()
            .filter(|i| i.kind == InboxKind::Done && i.block.as_deref() == Some(worker))
            .filter_map(|i| i.key(&session.host, &session.id))
            .collect();
        if reports.is_empty() {
            return;
        }
        for key in reports {
            self.marks.read.insert(digest(&key));
        }
        self.save();
    }

    /// `filterNotifications` with the chosen filters, in the inbox's order.
    pub fn shown<'a>(&self, session: &'a Session) -> Vec<&'a InboxItem> {
        let option = |n: usize| FILTERS[n].2[self.filters[n]].0;
        session
            .inbox
            .iter()
            .filter(|item| match option(1) {
                "active" => !self.is_archived(session, item),
                "archived" => self.is_archived(session, item),
                _ => true,
            })
            .filter(|item| match option(2) {
                "done" => item.kind == InboxKind::Done,
                "ask" => item.kind == InboxKind::Ask,
                "merge" => item.kind == InboxKind::Merge,
                _ => true,
            })
            .filter(|item| match option(0) {
                "read" => self.is_read(session, item),
                "unread" => !self.is_read(session, item),
                _ => true,
            })
            .collect()
    }

    /// The Inbox tab's count: what is not archived.
    pub fn active(&self, session: &Session) -> usize {
        session
            .inbox
            .iter()
            .filter(|i| !self.is_archived(session, i))
            .count()
    }

    /// A completion report for this worker that has not been read: the sidebar's Unread.
    pub fn unread_report(&self, session: &Session, worker: &str) -> bool {
        session.inbox.iter().any(|i| {
            i.kind == InboxKind::Done
                && i.block.as_deref() == Some(worker)
                && !self.is_read(session, i)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::SessionKind;

    fn item(id: &str, kind: InboxKind, block: &str, generation: &str) -> InboxItem {
        InboxItem {
            id: id.into(),
            kind,
            block: Some(block.into()),
            title: format!("{id} title"),
            text: "private question text".into(),
            generation: Some(generation.into()),
            actionable: true,
        }
    }

    fn session(host: &str) -> Session {
        Session {
            host: host.into(),
            id: "Atlas".into(),
            name: "Atlas".into(),
            label: None,
            kind: SessionKind::Effort,
            workers: vec![],
            inbox: vec![
                item("q1", InboxKind::Ask, "block:a", "g1"),
                item("r1", InboxKind::Done, "block:a", "g1"),
            ],
        }
    }

    #[test]
    fn marks_are_independent_scoped_to_host_and_kept_without_text() {
        let dir = std::env::temp_dir().join(format!("rune-marks-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("inbox.json");
        let (local, studio) = (session("local"), session("studio"));
        let ask = &local.inbox[0];
        let mut op = Operator::default();
        op.use_marks(path.clone());

        op.set_archived(&local, ask, true);
        assert!(op.is_archived(&local, ask) && !op.is_read(&local, ask));
        assert!(
            !op.is_archived(&studio, &studio.inbox[0]),
            "a namesake on another host"
        );
        assert_eq!(op.shown(&local).len(), 1);
        assert_eq!(op.active(&local), 1);
        // An archived question still makes its worker need you.
        let worker = crate::model::Worker {
            id: "block:a".into(),
            name: "A".into(),
            state: "blocked".into(),
            accepted: false,
            unfinished: false,
            since: None,
            output: vec![],
            ..Default::default()
        };
        assert_eq!(local.status_of(&worker), crate::model::Status::NeedsYou);

        op.set_read(&local, ask, true);
        op.set_archived(&local, ask, false);
        assert!(op.is_read(&local, ask) && !op.is_archived(&local, ask));
        // A new generation of the same question is a new notification.
        let again = item("q1", InboxKind::Ask, "block:a", "g2");
        assert!(!op.is_read(&local, &again));

        // Visiting reads the reports only.
        op.set_read(&local, ask, false);
        op.visit(&local, "block:a");
        assert!(op.is_read(&local, &local.inbox[1]) && !op.is_read(&local, ask));

        drop(op); // waits for the writer
        let saved = fs::read_to_string(&path).unwrap();
        assert!(
            !saved.contains("private") && !saved.contains("Atlas"),
            "{saved}"
        );
        let mut reloaded = Operator::default();
        reloaded.use_marks(path);
        assert!(reloaded.is_read(&local, &local.inbox[1]));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn filters_combine_as_the_renderers_do() {
        let local = session("local");
        // unread, all, all types
        let mut op = Operator {
            filters: [1, 2, 0],
            ..Operator::default()
        };
        assert_eq!(op.shown(&local).len(), 2);
        op.filters = [0, 0, 2]; // all, active, questions
        assert_eq!(op.shown(&local)[0].id, "q1");
        op.set_archived(&local, &local.inbox[0], true);
        assert!(op.shown(&local).is_empty());
        op.filters[1] = 1;
        assert_eq!(op.shown(&local).len(), 1);
    }

    #[test]
    fn a_send_shows_working_until_rex_reports_something_newer() {
        assert_eq!(super::iso_ms("1970-01-01T00:00:01.5Z"), Some(1500));
        assert_eq!(
            super::iso_ms("2026-12-17T00:23:11.035Z"),
            Some(1_797_466_991_035)
        );
        assert_eq!(super::iso_ms("not a date"), None);
        // The same instant with a zone offset, as Rex may report it and `Date.parse` reads it.
        let utc = super::iso_ms("2026-12-17T04:05:00.434Z");
        assert!(utc.is_some());
        assert_eq!(super::iso_ms("2026-12-16T20:05:00.434-08:00"), utc);
        assert_eq!(super::iso_ms("2026-12-17T09:35:00.434+05:30"), utc);
        assert_eq!(super::iso_ms("2026-12-17T04:05:00.434+00:00"), utc);
        assert_eq!(
            super::iso_ms("2026-12-17T04:05:00-00:00"),
            Some(utc.unwrap() - 434)
        );
        let target = Target::worker("local", "Atlas", "block:a");
        let mut op = Operator::default();
        assert!(!op.sent_pending(&target, None));
        op.sent_at.insert(target.clone(), SystemTime::now());
        assert!(op.sent_pending(&target, None));
        assert!(op.sent_pending(&target, Some("2020-01-01T00:00:00Z")));
        assert!(
            !op.sent_pending(&target, Some("2999-01-01T00:00:00Z")),
            "Rex spoke since"
        );
        // A newer Rex change in local time ends it too, rather than holding Working a minute.
        assert!(
            !op.sent_pending(&target, Some("2998-12-31T16:00:00-08:00")),
            "Rex spoke since, with an offset"
        );
        assert!(op.sent_pending(&target, Some("2020-01-01T09:00:00+09:00")));
        let other = Target::worker("studio", "Atlas", "block:a");
        assert!(!op.sent_pending(&other, None), "host-qualified");
        op.sent_at
            .insert(target.clone(), SystemTime::now() - Duration::from_secs(61));
        assert!(!op.sent_pending(&target, None), "a minute later");
    }
}
