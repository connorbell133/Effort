//! A worker that closes, or finishes, while it is read.

use rune::a11y::Action;
use rune::{Key, KeyEvent, Mods, Runtime};
use serde_json::{Value, json};

use super::start::{Dir, has, launch, says};
use super::{act, node, read, tree};
use crate::Shell;
use crate::engine::{HostStatus, Rows, SessionRow, Update, WorkerRow};
use crate::model::Target;
use crate::sidebar::Scope;

fn worker(id: &str, state: &str) -> WorkerRow {
    WorkerRow {
        id: id.into(),
        name: format!("Worker {id}"),
        state: state.into(),
        accepted: false,
        unfinished: false,
        since: None,
        reported_done: None,
        role: Some("agent".into()),
        harness: None,
        transcript: true,
        cwd: None,
    }
}

/// The local host's board for Atlas becomes exactly `workers`.
fn board(rt: &mut Runtime<Shell>, workers: Vec<WorkerRow>) {
    rt.update(|s, _| {
        s.apply(vec![Update::Workers {
            host: "local".into(),
            session: "Atlas".into(),
            rows: Rows {
                workers,
                inbox: vec![],
                board: Value::Null,
            },
        }]);
    });
    rt.frame(0.0);
}

fn sessions(rt: &mut Runtime<Shell>, names: &[&str]) {
    let sessions = names
        .iter()
        .map(|name| SessionRow {
            id: (*name).into(),
            effort: true,
            live: true,
            label: None,
            project: None,
            project_name: None,
            last_activity: None,
            project_lead: false,
            project_lead_generation: 0,
            signals: Default::default(),
        })
        .collect();
    rt.update(|s, _| {
        s.apply(vec![Update::Sessions {
            host: "local".into(),
            sessions,
        }]);
    });
    rt.frame(0.0);
}

fn transcript(rt: &mut Runtime<Shell>, target: &Target, lines: &[&str]) {
    let records: Vec<Value> = lines
        .iter()
        .enumerate()
        .map(|(i, text)| json!({"id": format!("m{i}"), "role": "assistant", "text": text}))
        .collect();
    let messages = records
        .iter()
        .filter_map(crate::engine::transcript_message)
        .collect();
    let target = target.clone();
    rt.update(|s, _| {
        s.apply(vec![Update::Transcript {
            target,
            messages,
            page: crate::engine::TranscriptPage {
                records,
                start: 0,
                whole: true,
            },
        }]);
    });
    rt.frame(0.0);
}

/// Atlas on a host that answers nothing by itself, so only what a test applies arrives.
fn quiet(dir: &Dir) -> Runtime<Shell> {
    let mut rt = launch(vec!["cat".into()], &dir.state());
    rt.update(|s, _| {
        s.apply(vec![Update::Host {
            host: "local".into(),
            status: HostStatus::Ready,
        }]);
        s.sidebar.scope = Some(Scope::Other);
    });
    sessions(&mut rt, &["Atlas"]);
    board(
        &mut rt,
        vec![worker("block:a", "working"), worker("block:b", "working")],
    );
    rt
}

fn says_anywhere(rt: &Runtime<Shell>, text: &str) -> bool {
    Value::from(tree(rt)).to_string().contains(text)
}

#[test]
fn a_worker_that_closes_while_read_keeps_its_conversation_and_draft() {
    let dir = Dir::new("closed");
    let mut rt = quiet(&dir);
    let a = Target::worker("local", "Atlas", "block:a");
    rt.update(|s, tx| s.open(a.clone(), tx));
    transcript(&mut rt, &a, &["Kept line"]);
    act(&mut rt, &a.key("composer"), Action::Focus);
    rt.paste("half a thought");
    rt.frame(0.0);

    board(&mut rt, vec![worker("block:b", "working")]);
    assert_eq!(says(&rt, "conversation-status"), "closed — ");
    assert!(!has(&rt, "link-error") && !has(&rt, &a.key("composer")));
    assert!(says_anywhere(&rt, "Kept line"));
    assert!(says(&rt, &a.key("closed-badge")).contains("Closed"));
    assert!(says(&rt, &a.key("closed-draft")).contains("half a thought"));
    let clipboard = rune::clipboard::memory();
    rt.use_clipboard(&clipboard);
    let copied = || clipboard.text().map(|text| text.to_string());
    act(&mut rt, &a.key("closed-draft-copy"), Action::Click);
    assert_eq!(copied().as_deref(), Some("half a thought"));
    // Its conversation's own Copy still works.
    let copy = tree(&rt)
        .iter()
        .find(|n| n["name"] == "Copy message")
        .map(|n| n["key"].as_str().unwrap().to_owned())
        .expect("Copy message");
    act(&mut rt, &copy, Action::Click);
    assert_eq!(copied().as_deref(), Some("Kept line"));

    // An owner with nothing recorded for it answers late: what was read stays.
    transcript(&mut rt, &a, &[]);
    assert!(says_anywhere(&rt, "Kept line"));
    // Its last words, read after it closed, do show.
    transcript(&mut rt, &a, &["Kept line", "Last words"]);
    assert!(says_anywhere(&rt, "Last words"));

    // The effort is one press away, and Back returns to what was read.
    act(&mut rt, &a.key("closed-open-effort"), Action::Click);
    assert!(read(&mut rt, |s| s.nav.open_target()
        == Some(&Target::session("local", "Atlas"))));
    rt.update(|s, tx| assert!(s.back(tx)));
    rt.frame(0.0);
    assert!(says_anywhere(&rt, "Last words") && has(&rt, &a.key("closed-draft")));

    // A worker that was never open here, and the same ID in another effort, are bad links.
    for bad in [
        Target::worker("local", "Atlas", "block:z"),
        Target::worker("local", "Borealis", "block:a"),
    ] {
        rt.update(|s, tx| s.open(bad, tx));
        rt.frame(0.0);
        assert!(has(&rt, "link-error"));
        assert!(!says_anywhere(&rt, "Last words"));
    }
    rt.update(|s, tx| s.open(a.clone(), tx));
    rt.frame(0.0);

    // The same ID again: it resumes, draft and all.
    board(
        &mut rt,
        vec![worker("block:b", "working"), worker("block:a", "idle")],
    );
    assert!(read(&mut rt, |s| s.nav.open_target() == Some(&a)));
    assert_eq!(
        node(&tree(&rt), &a.key("composer")).unwrap()["value"],
        "half a thought"
    );
    assert!(read(&mut rt, |s| s.nav.closed.is_empty()));

    // The whole session ending keeps it too, without an effort to open.
    sessions(&mut rt, &[]);
    assert_eq!(says(&rt, "conversation-status"), "closed — ");
    assert!(says_anywhere(&rt, "Last words"));
    assert!(!has(&rt, &a.key("closed-open-effort")));

    // A late Board that still names the worker does not bring back a session that is not listed.
    board(&mut rt, vec![worker("block:a", "idle")]);
    assert_eq!(says(&rt, "conversation-status"), "closed — ");
    assert!(says_anywhere(&rt, "Last words"));
    assert!(says(&rt, &a.key("closed-draft")).contains("half a thought"));
    // Once the session is listed again, its Board does.
    sessions(&mut rt, &["Atlas"]);
    board(&mut rt, vec![worker("block:a", "idle")]);
    assert!(read(&mut rt, |s| s.nav.open_target() == Some(&a)));
    assert!(read(&mut rt, |s| s.nav.closed.is_empty()));
}

#[test]
fn an_ambiguous_session_is_not_kept_as_a_closed_worker() {
    let dir = Dir::new("ambiguous");
    let mut rt = quiet(&dir);
    let a = Target::worker("local", "Atlas", "block:a");
    rt.update(|s, tx| s.open(a.clone(), tx));
    transcript(&mut rt, &a, &["Whose line"]);
    rt.update(|s, _| {
        s.apply(vec![
            Update::Sessions {
                host: "local".into(),
                sessions: vec![],
            },
            Update::Failed {
                host: "local".into(),
                read: crate::engine::Read::Board {
                    session: "Atlas".into(),
                },
                code: "ambiguous_session".into(),
            },
        ]);
    });
    rt.frame(0.0);
    assert!(!says_anywhere(&rt, "Whose line"));
}

#[test]
fn back_from_a_worker_that_finished_focuses_the_fold_it_moved_to() {
    let dir = Dir::new("back");
    let mut rt = quiet(&dir);
    let (a, own) = (
        Target::worker("local", "Atlas", "block:a"),
        Target::session("local", "Atlas"),
    );
    let focused = |rt: &Runtime<Shell>| {
        let elements = rt.elements().into_iter();
        elements.filter(|e| e.focused).find_map(|e| e.key)
    };
    let visit = |rt: &mut Runtime<Shell>| {
        rt.update(|s, tx| s.open(own.clone(), tx));
        rt.frame(0.0);
        act(rt, &a.key("worker"), Action::Focus);
        super::press(rt, Key::Enter);
        assert!(read(rt, |s| s.nav.open_target() == Some(&a)));
        act(rt, &a.key("composer"), Action::Focus);
    };
    let back = |rt: &mut Runtime<Shell>| {
        rt.key(KeyEvent {
            key: Key::Command('['),
            mods: Mods::CMD,
        });
        rt.frame(0.0);
        rt.frame(0.1);
    };
    visit(&mut rt);
    board(
        &mut rt,
        vec![worker("block:a", "done"), worker("block:b", "working")],
    );
    back(&mut rt);
    assert_eq!(focused(&rt), Some(own.key("bursts-rest")));

    // With no fold to hold it, its effort's row has the focus.
    act(&mut rt, &own.key("bursts-rest"), Action::Click);
    visit(&mut rt);
    board(&mut rt, vec![worker("block:b", "working")]);
    back(&mut rt);
    assert_eq!(focused(&rt), Some(own.key("session")));
}
