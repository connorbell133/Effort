//! What the operator keeps beside the engine's state: this device's Inbox read and archive
//! marks (the desktop keeps them in its own storage), the Inbox filters, and the text of what
//! this window sent, held in memory only.
//!
//! Read and archive never resolve a question: only the engine's inbox does, so an archived ask
//! still makes its worker Needs you.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};

use crate::engine::TranscriptPage;
use crate::local_snapshot::SnapshotWriter;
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
    /// This window's sends in the order they were sent, never written to disk.
    pub sent: Vec<Sent>,
    /// Why the worker's last send was not dispatched, until the next attempt.
    pub refused: HashMap<Target, String>,
    /// When each worker was last sent something from this window (`markSent`), in memory only.
    pub sent_at: HashMap<Target, SystemTime>,
    /// The submission `sent_at` is about: an older send that failed leaves a newer one's mark alone.
    pub last_send: HashMap<Target, String>,
}

/// `PendingSend`: a message this window sent, until the conversation shows it.
#[derive(Clone, Debug, PartialEq)]
pub struct Sent {
    /// Its submission ID.
    pub id: String,
    pub target: Target,
    pub text: String,
    /// The conversation's message count when it was sent: its own line comes after.
    pub after: usize,
    pub at: SystemTime,
    /// It was refused while the composer held something else, so its text stays here until
    /// dismissed.
    pub kept: bool,
}

/// A message the conversation never records (a picker's command) is not shown for longer.
const UNRECORDED_FOR: Duration = Duration::from_secs(600);

impl Sent {
    pub fn expired(&self) -> bool {
        self.at.elapsed().is_ok_and(|e| e >= UNRECORDED_FOR)
    }
}

/// `chat.logic.ts`'s `same`: the transcript's line for a sent text is the same text, or (attachments,
/// a long paste) one that starts the same.
fn same(sent: &str, line: &str) -> bool {
    let norm = |s: &str| -> Vec<u16> {
        let words: Vec<_> = s.split_whitespace().collect();
        words.join(" ").encode_utf16().collect()
    };
    let (a, b) = (norm(sent), norm(line));
    a == b || (a.len() > 40 && b.starts_with(&a[..40]))
}

/// `SENT_FOR_MS`: how long a send shows Sent when Rex has reported nothing since.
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
    writer: Option<SnapshotWriter>,
    read: HashSet<String>,
    archived: HashSet<String>,
}

fn digest(key: &str) -> String {
    Sha256::digest(key)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

impl Operator {
    /// `unrecorded`, the other way round: where each send's own line is in its conversation. Sends
    /// are matched in order to the first user message after their `after` and after the previous
    /// match, so two equal texts sent in a row take two lines. One that `failed` (by submission
    /// ID) may never have arrived: it takes no line from those after it.
    pub fn recorded(
        &self,
        pages: &HashMap<Target, TranscriptPage>,
        failed: impl Fn(&str) -> bool,
    ) -> Vec<Option<usize>> {
        let mut from = HashMap::<&Target, usize>::new();
        self.sent
            .iter()
            .map(|sent| {
                let page = pages.get(&sent.target).filter(|_| !failed(&sent.id))?;
                let from = from.entry(&sent.target).or_default();
                let first = sent.after.max(*from).max(page.start);
                let hit = page
                    .records
                    .iter()
                    .enumerate()
                    .skip(first - page.start)
                    .find(|(_, record)| {
                        record["role"] == "user"
                            && record["text"]
                                .as_str()
                                .is_some_and(|line| same(&sent.text, line))
                    })?;
                let at = page.start + hit.0;
                *from = at + 1;
                Some(at)
            })
            .collect()
    }

    /// Forgets the sends in `done`. A line one of them took (`recorded`) stays taken, so a later
    /// send of the same text still waits for its own.
    pub fn retire(&mut self, done: &[String], recorded: &[Option<usize>]) {
        for (i, hit) in recorded.iter().enumerate() {
            let Some(hit) = hit.filter(|_| done.contains(&self.sent[i].id)) else {
                continue;
            };
            let (before, later) = self.sent.split_at_mut(i + 1);
            for sent in later.iter_mut().filter(|s| s.target == before[i].target) {
                sent.after = sent.after.max(hit + 1);
            }
        }
        self.sent.retain(|sent| !done.contains(&sent.id));
    }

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
        self.marks.writer = Some(SnapshotWriter::new(path, "Inbox marks"));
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
        let Some(writer) = &self.marks.writer else {
            return;
        };
        fn sorted(s: &HashSet<String>) -> Vec<&String> {
            let mut v: Vec<_> = s.iter().collect();
            v.sort();
            v
        }
        let data =
            json!({"read": sorted(&self.marks.read), "archived": sorted(&self.marks.archived)});
        writer.save(data.to_string());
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
    /// the desktop. Questions stay unread until marked. Returns whether that read anything new.
    pub fn visit(&mut self, session: &Session, worker: &str) -> bool {
        let reports: Vec<_> = session
            .inbox
            .iter()
            .filter(|i| i.kind == InboxKind::Done && i.block.as_deref() == Some(worker))
            .filter_map(|i| i.key(&session.host, &session.id))
            .collect();
        let before = self.marks.read.len();
        self.marks
            .read
            .extend(reports.iter().map(|key| digest(key)));
        let new = self.marks.read.len() > before;
        if new {
            self.save();
        }
        new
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

    fn page(start: usize, lines: &[(&str, &str)]) -> TranscriptPage {
        TranscriptPage {
            records: lines
                .iter()
                .map(|(role, text)| json!({"role": role, "text": text}))
                .collect(),
            start,
            whole: start == 0,
        }
    }

    fn sent(id: &str, text: &str, after: usize) -> Sent {
        Sent {
            kept: false,
            id: id.into(),
            target: Target::worker("local", "Atlas", "block:a"),
            text: text.into(),
            after,
            at: SystemTime::now(),
        }
    }

    /// Mirrors `chat.logic.test.ts`'s `unrecorded`.
    #[test]
    fn a_send_is_matched_to_its_own_line_only() {
        let target = Target::worker("local", "Atlas", "block:a");
        let recorded = |sent: Vec<Sent>, page: TranscriptPage| {
            let op = Operator {
                sent,
                ..Operator::default()
            };
            op.recorded(&HashMap::from([(target.clone(), page)]), |_| false)
        };
        let user = |text: &'static str| ("user", text);
        // An earlier line with the same words is not this one.
        let before = page(0, &[user("continue"), ("assistant", "ok")]);
        assert_eq!(recorded(vec![sent("1", "continue", 2)], before), [None]);
        let after = page(
            0,
            &[user("continue"), ("assistant", "ok"), user("continue")],
        );
        assert_eq!(recorded(vec![sent("1", "continue", 2)], after), [Some(2)]);
        // The recorder may rewrap it, or add to a long paste or attachments.
        let long = "Please look at the failing upload test and say why it fails";
        let wrapped = page(7, &[user("one\n  two")]);
        assert_eq!(
            recorded(vec![sent("1", " one two ", 7)], wrapped),
            [Some(7)]
        );
        let added = page(0, &[("user", &*format!("{long}\n/tmp/shot.png"))]);
        assert_eq!(recorded(vec![sent("1", long, 0)], added), [Some(0)]);
        let short = page(0, &[user("continue please")]);
        assert_eq!(recorded(vec![sent("1", "continue", 0)], short), [None]);
        // What the worker says is never the person's line.
        let quoted = page(0, &[("assistant", "continue")]);
        assert_eq!(recorded(vec![sent("1", "continue", 0)], quoted), [None]);
    }

    #[test]
    fn two_equal_sends_wait_for_two_lines_also_after_the_first_has_left() {
        let target = Target::worker("local", "Atlas", "block:a");
        let mut op = Operator {
            sent: vec![sent("1", "continue", 0), sent("2", "continue", 0)],
            ..Operator::default()
        };
        let one = HashMap::from([(target.clone(), page(0, &[("user", "continue")]))]);
        let hits = op.recorded(&one, |_| false);
        assert_eq!(hits, [Some(0), None]);
        op.retire(&["1".into()], &hits);
        assert_eq!(
            op.recorded(&one, |_| false),
            [None],
            "that line was the first one's"
        );
        let two = page(0, &[("user", "continue"), ("user", "continue")]);
        assert_eq!(
            op.recorded(&HashMap::from([(target, two)]), |_| false),
            [Some(1)]
        );
    }

    #[test]
    fn a_send_that_may_not_have_arrived_takes_no_line_from_a_later_one() {
        let target = Target::worker("local", "Atlas", "block:a");
        let long = "Please look at the failing upload test and say why it fails";
        let op = Operator {
            sent: vec![
                sent("lost", long, 0),
                sent("2", &format!("{long} on CI"), 0),
            ],
            ..Operator::default()
        };
        let text = format!("{long} on CI");
        let one = HashMap::from([(target, page(0, &[("user", text.as_str())]))]);
        assert_eq!(op.recorded(&one, |id| id == "lost"), [None, Some(0)]);
        // One still on its way keeps its place, as `unrecorded` keeps `sending`.
        assert_eq!(op.recorded(&one, |_| false), [Some(0), None]);
    }

    #[test]
    fn a_message_the_conversation_never_records_leaves_after_ten_minutes() {
        let mut command = sent("1", "/model", 0);
        assert!(!command.expired());
        command.at = SystemTime::now() - UNRECORDED_FOR;
        assert!(command.expired());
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
