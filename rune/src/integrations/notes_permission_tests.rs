//! The first notification waits for macOS permission; scripted, so nothing prompts.

use rune_notify::Permission;

use super::{Note, post_when_allowed};
use crate::model::Target;

/// Holds one note while the permission reads `script` (its last entry repeating), for at most
/// `waits` waits. Answers the last status and how often the note was posted, by which read.
fn run(script: &[Permission], waits: usize) -> (Permission, Vec<usize>) {
    let note = Note {
        key: "k".into(),
        title: "t".into(),
        body: "b".into(),
        target: Target::session("local", "e"),
    };
    let reads = std::cell::Cell::new(0);
    let mut waited = 0;
    let mut posted = vec![];
    let last = post_when_allowed(
        &[note],
        || {
            reads.set(reads.get() + 1);
            script[(reads.get() - 1).min(script.len() - 1)]
        },
        || {
            waited += 1;
            waited <= waits
        },
        |_| posted.push(reads.get()),
    );
    (last, posted)
}

#[test]
fn a_note_is_held_until_allowed_then_posted_once() {
    use Permission::{Allowed, Denied, NotDetermined};
    assert_eq!(
        run(&[NotDetermined, Denied, Allowed], 10),
        (Allowed, vec![3])
    );
}

#[test]
fn a_denial_that_lasts_posts_nothing_and_ends_at_the_bound() {
    assert_eq!(run(&[Permission::Denied], 3), (Permission::Denied, vec![]));
}

#[test]
fn a_process_that_cannot_post_does_not_wait() {
    assert_eq!(
        run(&[Permission::Unavailable, Permission::Allowed], 3),
        (Permission::Unavailable, vec![])
    );
}
