//! Mirrors `notifications.logic.test.ts` and `uploads.test.ts`, on Rune's types.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use rune_notify::Click;

use super::attachments::{self, Attachment};
use super::notes::{self, Note, Notes};
use crate::model::{InboxItem, InboxKind, Session, SessionKind, Target};

fn item(kind: InboxKind, id: &str, block: Option<&str>, text: &str) -> InboxItem {
    InboxItem {
        id: id.into(),
        kind,
        block: block.map(str::to_owned),
        title: format!("{kind:?} {id}"),
        text: text.into(),
        generation: Some("g1".into()),
        actionable: kind != InboxKind::Done,
    }
}

fn ask(block: &str, text: &str) -> InboxItem {
    item(InboxKind::Ask, &format!("ask-{block}"), Some(block), text)
}

fn effort(host: &str, name: &str, inbox: Vec<InboxItem>) -> Session {
    Session {
        host: host.into(),
        id: name.into(),
        name: name.into(),
        kind: SessionKind::Effort,
        workers: vec![],
        inbox,
    }
}

fn titles(notes: &[Note]) -> Vec<&str> {
    notes.iter().map(|n| n.title.as_str()).collect()
}

#[test]
fn an_effort_s_first_read_only_seeds_and_a_new_item_notifies_once() {
    let mut n = Notes::default();
    assert!(
        n.observe(&effort("local", "e", vec![ask("a", "Which port?")]), None)
            .is_empty()
    );
    let next = effort(
        "local",
        "e",
        vec![ask("a", "Which port?"), ask("b", "Ship it?")],
    );
    assert_eq!(titles(&n.observe(&next, None)), ["Ask ask-b · e"]);
    assert!(n.observe(&next, None).is_empty());
}

#[test]
fn asking_again_with_another_question_notifies_and_the_same_one_after_an_answer_does_not() {
    let mut n = Notes::default();
    n.observe(&effort("local", "e", vec![]), None);
    assert_eq!(
        n.observe(&effort("local", "e", vec![ask("a", "one?")]), None)
            .len(),
        1
    );
    assert!(n.observe(&effort("local", "e", vec![]), None).is_empty());
    assert!(
        n.observe(&effort("local", "e", vec![ask("a", "one?")]), None)
            .is_empty()
    );
    assert_eq!(
        n.observe(&effort("local", "e", vec![ask("a", "two?")]), None)
            .len(),
        1
    );
}

#[test]
fn the_same_effort_name_on_another_host_is_its_own_effort() {
    let mut n = Notes::default();
    n.observe(&effort("local", "e", vec![]), None);
    // The other host's first read seeds, even with an item the local one never had.
    assert!(
        n.observe(&effort("studio", "e", vec![ask("a", "q")]), None)
            .is_empty()
    );
    let shown = n.observe(&effort("local", "e", vec![ask("a", "q")]), None);
    assert_eq!(shown[0].target, Target::worker("local", "e", "a"));
}

#[test]
fn nothing_for_what_the_visible_window_has_open() {
    let start = effort("local", "e", vec![]);
    let next = effort(
        "local",
        "e",
        vec![
            ask("a", "q"),
            item(InboxKind::Done, "done-b", Some("b"), "Done"),
            item(InboxKind::Merge, "merge-7", Some("a"), "PR 7"),
        ],
    );
    let run = |visible: bool, open: Option<Target>| {
        let mut n = Notes::default();
        n.visible = visible;
        n.observe(&start, None);
        n.observe(&next, open.as_ref())
            .into_iter()
            .map(|n| n.title)
            .collect::<Vec<_>>()
    };
    assert_eq!(
        run(true, Some(Target::worker("local", "e", "a"))),
        ["Done done-b · e", "Merge merge-7 · e"]
    );
    assert_eq!(
        run(true, Some(Target::session("local", "e"))),
        ["Ask ask-a · e", "Done done-b · e"]
    );
    assert_eq!(run(true, Some(Target::worker("studio", "e", "a"))).len(), 3);
    // A hidden window has nothing on screen.
    assert_eq!(run(false, Some(Target::worker("local", "e", "a"))).len(), 3);
}

#[test]
fn a_click_opens_the_exact_host_effort_and_worker_it_was_posted_for() {
    let mut n = Notes::default();
    n.observe(&effort("studio", "e", vec![]), None);
    let shown = n.observe(
        &effort(
            "studio",
            "e",
            vec![
                ask("block:2", "Which port?"),
                item(InboxKind::Merge, "m", None, "PR 3"),
            ],
        ),
        None,
    );
    // The ID is a digest: no question text in an identifier.
    assert!(
        shown.iter().all(
            |n| notes::id(n).len() == 64 && notes::id(n).chars().all(|c| c.is_ascii_hexdigit())
        )
    );
    let woke = Arc::new(AtomicUsize::new(0));
    let wake = {
        let woke = Arc::clone(&woke);
        Arc::new(move || {
            woke.fetch_add(1, Ordering::Relaxed);
        }) as rune::Waker
    };
    let click = n.on_click(wake);
    for note in &shown {
        click(Click {
            id: notes::id(note),
            info: notes::info(note),
        });
    }
    // A click from something else that is not ours names no target and opens nothing.
    click(Click::default());
    assert_eq!(woke.load(Ordering::Relaxed), 2);
    assert_eq!(
        n.take_clicked(),
        [
            Target::worker("studio", "e", "block:2"),
            Target::session("studio", "e"),
        ]
    );
    assert!(n.take_clicked().is_empty());
}

fn temp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("rune-attach-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn safe_name_and_upload_dir_match_the_desktop() {
    assert_eq!(attachments::safe_name("../../etc/pass wd"), "pass-wd");
    assert_eq!(attachments::safe_name(".env"), "env");
    assert_eq!(attachments::safe_name("a- b"), "a--b");
    assert_eq!(attachments::safe_name("???"), "file");
    let long = format!("{}.png", "x".repeat(150));
    assert_eq!(
        attachments::safe_name(&long),
        format!("{}.png", "x".repeat(96))
    );
    assert_eq!(
        attachments::upload_dir("/s".as_ref(), "my effort", "block:00000004-aaaa"),
        PathBuf::from("/s/my-effort/uploads/00000004")
    );
    assert_eq!(attachments::format_size(0), "0 bytes");
    assert_eq!(attachments::format_size(1), "1 KB");
    assert_eq!(attachments::format_size(25 * 1024 * 1024), "25.0 MB");
}

#[test]
fn a_send_copies_each_file_once_and_never_overwrites() {
    let dir = temp("save");
    let source = dir.join("notes one.txt");
    std::fs::write(&source, "hello").unwrap();
    let mut a = Attachment::pick(0, source).unwrap();
    let mut b = a.clone();
    let root = dir.join("state");
    let first = attachments::save(&root, "e", "block:1", &mut a, "100").unwrap();
    assert_eq!(first, root.join("e/uploads/1/100-notes-one.txt"));
    // A retried send reuses the copy.
    assert_eq!(
        attachments::save(&root, "e", "block:1", &mut a, "200").unwrap(),
        first
    );
    // The same name in the same second gets its own file.
    let second = attachments::save(&root, "e", "block:1", &mut b, "100").unwrap();
    assert_eq!(second, root.join("e/uploads/1/100-2-notes-one.txt"));
    assert_eq!(std::fs::read_to_string(second).unwrap(), "hello");
    assert_eq!(
        attachments::compose_message("  look  ", std::slice::from_ref(&first)),
        format!("look\n{}", first.display())
    );
    assert_eq!(
        attachments::compose_message("", std::slice::from_ref(&first)),
        first.display().to_string()
    );
}

#[test]
fn a_file_gone_before_the_send_is_refused_by_name() {
    let dir = temp("gone");
    let source = dir.join("gone.txt");
    std::fs::write(&source, "x").unwrap();
    let mut a = Attachment::pick(0, source.clone()).unwrap();
    std::fs::remove_file(&source).unwrap();
    let err = attachments::save(&dir, "e", "block:1", &mut a, "1").unwrap_err();
    assert!(err.starts_with("gone.txt is no longer available"), "{err}");
    assert_eq!(a.saved, None);
    assert!(Attachment::pick(0, dir.join("missing")).is_err());
    assert!(
        Attachment::pick(0, dir.clone())
            .unwrap_err()
            .ends_with("is not a file.")
    );
}
