//! Notes wait for macOS permission; the reads are scripted, so nothing prompts.

use std::time::{Duration, UNIX_EPOCH};

use rune_notify::Permission::{self, Allowed, Denied, NotDetermined};

use super::{Answer, Notes, PENDING_MAX};
use crate::model::{HostState, InboxItem, InboxKind, Navigator, Session, SessionKind, Target};

fn ask(n: usize, text: &str, generation: &str) -> InboxItem {
    InboxItem {
        id: format!("ask-{n}"),
        kind: InboxKind::Ask,
        block: Some(format!("block:{n}")),
        title: format!("{n}"),
        text: text.into(),
        generation: Some(generation.into()),
        actionable: true,
    }
}

struct Rig {
    notes: Notes,
    nav: Navigator,
    reads: Vec<Answer>,
    posted: Vec<String>,
}

impl Rig {
    /// A seeded effort whose inbox then holds `items`.
    fn new(items: Vec<InboxItem>) -> Self {
        let session = Session {
            host: "local".into(),
            id: "e".into(),
            name: "e".into(),
            kind: SessionKind::Effort,
            workers: vec![],
            inbox: vec![],
        };
        let mut rig = Rig {
            notes: Notes::default(),
            nav: Navigator::new(vec![("local".into(), HostState::Available)], vec![session]),
            reads: vec![],
            posted: vec![],
        };
        rig.board(vec![]);
        rig.board(items);
        rig
    }

    fn board(&mut self, items: Vec<InboxItem>) {
        self.nav.sessions[0].inbox = items;
        self.notes.observe(&self.nav.sessions[0], None);
    }

    fn flush(&mut self, now: f64) -> bool {
        let (reads, posted) = (&mut self.reads, &mut self.posted);
        self.notes.flush(
            now,
            &self.nav,
            |answer| reads.push(answer),
            |note| posted.push(note.body.clone()),
        )
    }

    /// Answers the read in flight and polls again.
    fn answer(&mut self, now: f64, permission: Permission) -> bool {
        self.reads.pop().expect("a read in flight")(permission);
        self.flush(now)
    }
}

#[test]
fn a_note_waits_until_allowed_and_is_posted_once() {
    let mut rig = Rig::new(vec![ask(1, "q", "g1")]);
    assert!(rig.flush(0.0));
    assert!(rig.answer(0.0, NotDetermined));
    assert!(rig.posted.is_empty());
    assert!(rig.flush(1.0));
    assert!(!rig.answer(1.0, Allowed));
    assert!(!rig.flush(2.0));
    assert_eq!(rig.posted, ["q"]);
}

#[test]
fn an_answered_or_superseded_item_leaves_the_queue_with_the_board() {
    let mut rig = Rig::new(vec![ask(1, "answered", "g1"), ask(2, "old", "g1")]);
    rig.flush(0.0);
    rig.board(vec![ask(2, "new", "g2")]);
    assert_eq!(rig.notes.pending.len(), 1);
    rig.answer(0.0, Allowed);
    assert_eq!(rig.posted, ["new"]);
}

#[test]
fn a_note_is_checked_again_just_before_it_is_posted() {
    let items = || vec![ask(1, "q", "g1")];
    let cases: [fn(&mut Rig); 4] = [
        |rig| rig.nav.hosts[0].1 = HostState::Unavailable,
        |rig| rig.nav.sessions[0].inbox.clear(),
        |rig| rig.nav.sessions[0].inbox[0].generation = Some("g2".into()),
        |rig| {
            rig.notes.visible = true;
            rig.nav.selection =
                crate::model::Selection::Open(Target::worker("local", "e", "block:1"));
        },
    ];
    for change in cases {
        let mut rig = Rig::new(items());
        rig.flush(0.0);
        change(&mut rig);
        rig.answer(0.0, Allowed);
        assert!(rig.posted.is_empty());
    }
}

#[test]
fn a_denial_clears_the_queue_at_once() {
    let mut rig = Rig::new(vec![ask(1, "q", "g1")]);
    rig.flush(0.0);
    assert!(!rig.answer(0.0, Denied));
    assert!(!rig.flush(2.0));
    assert!(rig.reads.is_empty() && rig.posted.is_empty());
}

#[test]
fn the_queue_is_bounded_and_its_notes_expire() {
    let mut rig = Rig::new((0..PENDING_MAX + 1).map(|n| ask(n, "q", "g1")).collect());
    rig.flush(0.0);
    rig.answer(0.0, Allowed);
    assert_eq!(rig.posted.len(), PENDING_MAX);

    let mut rig = Rig::new(vec![ask(1, "q", "g1")]);
    assert!(rig.flush(0.0));
    assert!(!rig.answer(300.0, Allowed));
    assert!(rig.posted.is_empty());
}

#[test]
fn one_permission_read_is_in_flight_at_a_time() {
    let mut rig = Rig::new(vec![ask(1, "q", "g1")]);
    rig.flush(0.0);
    rig.flush(5.0);
    assert_eq!(rig.reads.len(), 1);
}

#[test]
fn a_permission_status_is_logged_only_when_it_changes() {
    let mut notes = Notes::default();
    let at = UNIX_EPOCH + Duration::from_millis(1500);
    assert_eq!(
        notes.status_change(NotDetermined, at).as_deref(),
        Some("notification permission: NotDetermined at 1500")
    );
    assert_eq!(notes.status_change(NotDetermined, at), None);
    assert!(notes.status_change(Allowed, at).is_some());
}
