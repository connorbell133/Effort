//! Notes wait for macOS permission; the reads are scripted, so nothing prompts.

use std::time::{Duration, UNIX_EPOCH};

use rune_notify::Permission::{self, Allowed, Denied, NotDetermined};

use super::{Answer, Notes, PENDING_MAX, SETTLE_SECS};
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
    requests: Vec<Answer>,
    posted: Vec<String>,
}

impl Rig {
    /// A seeded effort whose inbox then holds `items`.
    fn new(items: Vec<InboxItem>) -> Self {
        let session = Session {
            host: "local".into(),
            id: "e".into(),
            name: "e".into(),
            label: None,
            kind: SessionKind::Effort,
            workers: vec![],
            inbox: vec![],
        };
        let mut rig = Rig {
            notes: Notes::default(),
            nav: Navigator::new(vec![("local".into(), HostState::Available)], vec![session]),
            reads: vec![],
            requests: vec![],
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
        let (requests, reads) = (&mut self.requests, &mut self.reads);
        let posted = &mut self.posted;
        self.notes.flush(
            now,
            &self.nav,
            |answer| requests.push(answer),
            |answer| reads.push(answer),
            |note| {
                posted.push(note.body.clone());
                true
            },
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

/// The live run of 9bd3d24f: `Denied` was read before the prompt was even on screen.
#[test]
fn denied_before_the_prompt_is_answered_keeps_the_note() {
    let mut rig = Rig::new(vec![ask(1, "q", "g1")]);
    rig.flush(0.0);
    assert!(rig.answer(0.0, Denied));
    rig.flush(38.0);
    assert!(rig.answer(38.0, Denied));
    rig.requests.pop().expect("one request")(Allowed);
    rig.flush(39.0);
    assert!(!rig.answer(39.0, Allowed));
    assert_eq!(rig.posted, ["q"]);
    assert!(rig.requests.is_empty());
}

/// The first live run: Allow was answered, the request errored (`Denied`), then settings said
/// `Allowed`.
#[test]
fn an_errored_request_still_posts_when_settings_settle_allowed() {
    let mut rig = Rig::new(vec![ask(1, "q", "g1")]);
    rig.flush(0.0);
    rig.requests.pop().expect("one request")(Denied);
    assert!(rig.answer(5.0, Denied));
    rig.flush(7.0);
    assert!(!rig.answer(7.0, Allowed));
    assert_eq!(rig.posted, ["q"]);
}

#[test]
fn a_settled_denial_clears_the_queue() {
    let mut rig = Rig::new(vec![ask(1, "q", "g1")]);
    rig.flush(0.0);
    rig.requests.pop().expect("one request")(Denied);
    assert!(rig.answer(1.0, Denied));
    rig.flush(1.0 + SETTLE_SECS);
    assert!(!rig.answer(1.0 + SETTLE_SECS, Denied));
    assert!(!rig.flush(20.0));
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
        Some("notification permission read: NotDetermined at 1500")
    );
    assert_eq!(notes.status_change(NotDetermined, at), None);
    assert!(notes.status_change(Allowed, at).is_some());
}

/// A note waiting for permission obeys a later change in Settings: one of a kind turned off, or
/// any with System notifications off, is dropped, and turning it on again does not bring it back.
#[test]
fn a_waiting_note_obeys_a_later_opt_out() {
    use crate::settings::notifications::Prefs;
    let done = InboxItem {
        id: "done-2".into(),
        kind: InboxKind::Done,
        ..ask(2, "finished", "g1")
    };
    for off in [
        Prefs {
            on: false,
            ..Prefs::default()
        },
        Prefs {
            ask: false,
            ..Prefs::default()
        },
    ] {
        let mut rig = Rig::new(vec![ask(1, "q", "g1"), done.clone()]);
        rig.flush(0.0);
        rig.notes.set_prefs(off);
        rig.notes.set_prefs(Prefs::default());
        rig.answer(0.0, Allowed);
        let want: &[&str] = if off.on { &["finished"] } else { &[] };
        assert_eq!(rig.posted, want);
    }
}

/// Settings' test is posted with System notifications off and its target-less note passes the
/// checks a real one is held to; it asks for permission as the first real note would.
#[test]
fn the_test_posts_with_notifications_off_once_allowed() {
    use crate::settings::notifications::Prefs;
    let mut rig = Rig::new(vec![]);
    rig.notes.set_prefs(Prefs {
        on: false,
        ..Prefs::default()
    });
    rig.notes.visible = true;
    assert!(!rig.flush(0.0), "nothing waits, nothing is asked");
    assert!(rig.requests.is_empty());
    rig.notes.test();
    assert!(rig.flush(0.0));
    assert_eq!(rig.requests.len(), 1);
    rig.notes.set_prefs(Prefs::default());
    assert!(!rig.answer(0.0, Allowed));
    assert_eq!(rig.posted, ["This is how a block's question shows up."]);
    assert_eq!(rig.notes.test_failed, None);
}

/// A test macOS refuses says why on the page, in the renderer's words; a real note does not.
#[test]
fn a_refused_test_says_why() {
    let mut rig = Rig::new(vec![ask(1, "q", "g1")]);
    rig.flush(0.0);
    assert!(!rig.answer(0.0, Permission::Unavailable));
    assert_eq!(rig.notes.test_failed, None);

    rig.notes.test();
    rig.flush(1.0);
    rig.answer(1.0, Permission::Unavailable);
    assert_eq!(
        rig.notes.test_failed.as_deref(),
        Some(
            "macOS did not show it (permission is Unavailable). Allow notifications for the app in System Settings > Notifications."
        )
    );
}
