use serde_json::json;

use crate::model::{Author, Tool};

use super::*;

const FIXTURE: &str = include_str!("../../../tests/fixtures/rune/archived-chat/namesakes.json");

struct Fixture {
    archive: Vec<ArchiveRow>,
    messages: Vec<Vec<Line>>,
    hosts: Vec<HostAccess>,
}

fn fixture() -> Fixture {
    let fixture: Value = serde_json::from_str(FIXTURE).unwrap();
    let rows = fixture["archives"].as_array().unwrap();
    let mut archive = Vec::new();
    let mut messages = Vec::new();
    for row in rows {
        let text = |key: &str| row[key].as_str().unwrap();
        archive.push(ArchiveRow {
            target: Target::worker(text("host"), text("effort"), text("block")),
            effort_label: text("effortLabel").into(),
            block_name: text("blockName").into(),
            closed_at: text("closedAt").into(),
            effort_live: row["effortLive"].as_bool().unwrap(),
            content: match text("content") {
                "transcript" => ArchivedContent::Transcript,
                "savedScreenOnly" => ArchivedContent::SavedScreenOnly,
                "missingTranscript" => ArchivedContent::MissingTranscript,
                other => panic!("unknown fixture content {other}"),
            },
        });
        messages.push(
            row["messages"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|message| {
                    let role = message["role"].as_str().unwrap();
                    let text = message["text"].as_str().unwrap();
                    Line {
                        text: text.into(),
                        author: match role {
                            "user" => Author::You,
                            "assistant" => Author::Assistant,
                            "tool" => Author::Worker,
                            other => panic!("unknown fixture role {other}"),
                        },
                        id: Some(message["id"].as_str().unwrap().into()),
                        tool: Tool::from_message(role, text, &message["tool"], &message["at"]),
                    }
                })
                .collect(),
        );
    }
    Fixture {
        archive,
        messages,
        hosts: vec![
            HostAccess {
                host: "local".into(),
                transcript: TranscriptAccess::Ready,
            },
            HostAccess {
                host: "studio".into(),
                transcript: TranscriptAccess::RexDown,
            },
        ],
    }
}

fn open(chat: &mut ArchivedChat, f: &Fixture, index: usize) -> TranscriptRequest {
    chat.open(&f.archive[index].target, &f.archive, &f.hosts)
        .unwrap()
        .expect("a scoped transcript read")
}

fn ready(chat: &ArchivedChat, f: &Fixture, index: usize) {
    let view = chat.current().unwrap();
    assert_eq!(view.row, f.archive[index]);
    assert_eq!(view.state, LoadState::Ready(f.messages[index].clone()));
}

#[test]
fn namesakes_and_reselection_are_isolated_by_exact_target_and_generation() {
    let f = fixture();
    let mut chat = ArchivedChat::default();

    let first_local = open(&mut chat, &f, 0);
    let studio = open(&mut chat, &f, 1);
    let beacon = open(&mut chat, &f, 2);
    let second_local = open(&mut chat, &f, 0);
    assert_eq!(first_local.target(), second_local.target());
    assert_ne!(first_local.generation(), second_local.generation());
    assert_ne!(studio.target(), second_local.target());
    assert_ne!(beacon.target(), second_local.target());

    // Host-qualified routing and effort scope are distinct even for the same block ID.
    assert_eq!(studio.params(), second_local.params());
    assert_ne!(beacon.params(), second_local.params());
    assert_eq!(second_local.op(), "transcript.slice");
    assert_eq!(
        second_local.params(),
        json!({"effort": "Atlas", "block": "block:helper", "query": {"limit": 100}})
    );
    assert_eq!(
        studio.bridge_args(),
        [
            json!({"effort": "Atlas", "block": "block:helper"}),
            json!({"limit": 100})
        ]
    );

    assert!(!chat.finish(&first_local, "local", Ok(f.messages[0].clone())));
    assert!(!chat.finish(&studio, "studio", Ok(f.messages[1].clone())));
    assert!(!chat.finish(&beacon, "local", Ok(f.messages[2].clone())));
    // A reply on the wrong link is ignored even if its pending token and generation match.
    assert!(!chat.finish(&second_local, "studio", Ok(f.messages[1].clone())));
    // Even an incorrectly correlated token with the current generation must match all three
    // identity parts, not merely the generation or source host.
    for index in [1, 2, 3] {
        let mismatched = TranscriptRequest {
            target: f.archive[index].target.clone(),
            generation: second_local.generation(),
        };
        assert!(!chat.finish(&mismatched, &mismatched.target.host, Ok(vec![])));
    }
    assert_eq!(chat.current().unwrap().state, LoadState::Loading);
    assert!(chat.finish(&second_local, "local", Ok(f.messages[0].clone())));
    ready(&chat, &f, 0);
    assert!(!chat.finish(&second_local, "local", Err(ReadFailure::ReadFailed)));
    ready(&chat, &f, 0);
}

#[test]
fn a_closed_effort_reads_recorded_history_even_when_rex_is_down() {
    let f = fixture();
    let mut chat = ArchivedChat::default();
    // The archive metadata alone resolves the exact record; no live session lookup.
    let studio = open(&mut chat, &f, 1);
    let view = chat.current().unwrap();
    assert!(!view.row.effort_live);
    assert_eq!(view.row.effort_label, "Atlas lead");
    assert_eq!(view.row.block_name, "helper");
    assert_eq!(view.row.closed_at, "2026-12-13T10:00:00.000Z");
    assert_eq!(studio.target().host, "studio");
    assert!(chat.finish(&studio, "studio", Ok(f.messages[1].clone())));
    ready(&chat, &f, 1);
    assert!(
        f.messages[1][2].tool.is_some(),
        "reuse the projected Tool metadata"
    );
    // A settled archive remains readable on its own exact scope if the link goes away.
    chat.host_lost("studio");
    ready(&chat, &f, 1);
}

#[test]
fn archive_ids_are_preserved_as_owner_ids_not_split_on_display_or_at_signs() {
    let f = fixture();
    let mut chat = ArchivedChat::default();
    let req = open(&mut chat, &f, 5);
    assert_eq!(req.target().host, "studio");
    assert_eq!(req.target().session, "named@effort %2F");
    assert_eq!(req.params()["effort"], "named@effort %2F");
    assert_eq!(
        req.bridge_args()[0],
        json!({"effort": "named@effort %2F", "block": "block:opaque"})
    );
    assert!(chat.finish(&req, "studio", Ok(vec![])));
    ready(&chat, &f, 5);
}

#[test]
fn unavailable_or_ambiguous_archives_never_resolve_a_namesake() {
    let mut f = fixture();
    let mut chat = ArchivedChat::default();
    let pending = open(&mut chat, &f, 0);
    let unknown = Target::worker("attic", "Atlas", "block:helper");
    assert_eq!(
        chat.open(&unknown, &f.archive, &f.hosts),
        Err(OpenError::NotArchived)
    );
    assert!(chat.current().is_none());
    assert!(!chat.finish(&pending, "local", Ok(f.messages[0].clone())));

    let display_names = Target::worker("local", "Atlas lead", "helper");
    assert_eq!(
        chat.open(&display_names, &f.archive, &f.hosts),
        Err(OpenError::InvalidTarget)
    );
    assert!(chat.current().is_none());
    assert_eq!(
        chat.open(&Target::session("local", "Atlas"), &f.archive, &f.hosts),
        Err(OpenError::InvalidTarget)
    );

    // A malformed inventory record must not turn a path or a block name into an effort.
    for effort in ["../Atlas", "-Atlas", "block:helper"] {
        let mut malformed = f.archive[0].clone();
        malformed.target.session = effort.into();
        assert_eq!(
            chat.open(&malformed.target, &[malformed.clone()], &f.hosts),
            Err(OpenError::InvalidTarget)
        );
    }

    f.archive.push(f.archive[0].clone());
    assert_eq!(
        chat.open(&f.archive[0].target, &f.archive, &f.hosts),
        Err(OpenError::AmbiguousArchive)
    );
    assert!(chat.current().is_none());
}

#[test]
fn a_host_without_the_scoped_read_or_connection_is_not_asked() {
    let mut f = fixture();
    let mut chat = ArchivedChat::default();
    let target = &f.archive[1].target;
    f.hosts[1].transcript = TranscriptAccess::Unsupported;
    assert_eq!(chat.open(target, &f.archive, &f.hosts), Ok(None));
    assert_eq!(
        chat.current().unwrap().state,
        LoadState::Unavailable(Unavailable::UnsupportedScopedTranscript)
    );

    f.hosts[1].transcript = TranscriptAccess::Unavailable;
    assert_eq!(chat.retry(&f.archive, &f.hosts), Ok(None));
    assert_eq!(
        chat.current().unwrap().state,
        LoadState::Unavailable(Unavailable::Disconnected)
    );
    f.hosts.pop();
    assert_eq!(chat.retry(&f.archive, &f.hosts), Ok(None));
    assert_eq!(
        chat.current().unwrap().state,
        LoadState::Unavailable(Unavailable::UnknownHost)
    );
}

#[test]
fn shell_only_missing_or_empty_history_never_falls_back_to_a_screen() {
    let f = fixture();
    let mut chat = ArchivedChat::default();
    for (index, why) in [
        (3, Unavailable::SavedScreenRequiresScopedRead),
        (4, Unavailable::MissingTranscript),
    ] {
        assert_eq!(
            chat.open(&f.archive[index].target, &f.archive, &f.hosts),
            Ok(None)
        );
        assert_eq!(chat.current().unwrap().state, LoadState::Unavailable(why));
        assert_eq!(chat.retry(&f.archive, &f.hosts), Ok(None));
    }
    let req = open(&mut chat, &f, 0);
    assert!(chat.finish(&req, "local", Ok(vec![])));
    assert_eq!(chat.current().unwrap().state, LoadState::Ready(vec![]));
    let retry = chat.retry(&f.archive, &f.hosts).unwrap().unwrap();
    assert_eq!(retry.op(), "transcript.slice");
    assert!(chat.finish(&retry, "local", Err(ReadFailure::Unsupported)));
    assert_eq!(
        chat.current().unwrap().state,
        LoadState::Failed(ReadFailure::Unsupported)
    );
}

#[test]
fn disconnect_close_and_same_target_retry_drop_obsolete_replies_and_failures() {
    let f = fixture();
    let mut chat = ArchivedChat::default();
    let first = open(&mut chat, &f, 1);
    chat.host_lost("local");
    assert_eq!(chat.current().unwrap().state, LoadState::Loading);
    chat.host_lost("studio");
    assert_eq!(
        chat.current().unwrap().state,
        LoadState::Unavailable(Unavailable::Disconnected)
    );
    assert!(!chat.finish(&first, "studio", Ok(f.messages[1].clone())));

    let retry = chat.retry(&f.archive, &f.hosts).unwrap().unwrap();
    assert_ne!(retry.generation(), first.generation());
    assert!(!chat.finish(&first, "studio", Err(ReadFailure::ReadFailed)));
    chat.close();
    assert!(!chat.finish(&retry, "studio", Ok(f.messages[1].clone())));
    assert!(chat.current().is_none());
    assert_eq!(
        chat.retry(&f.archive, &f.hosts),
        Err(OpenError::NoSelection)
    );

    let reopened = open(&mut chat, &f, 1);
    assert!(!chat.finish(&retry, "studio", Ok(f.messages[1].clone())));
    assert!(chat.finish(&reopened, "studio", Ok(f.messages[1].clone())));
    ready(&chat, &f, 1);
    // An archive removed between reads is no longer eligible, independent of live navigation.
    let remaining: Vec<_> = f
        .archive
        .iter()
        .filter(|row| row.target != f.archive[1].target)
        .cloned()
        .collect();
    assert_eq!(
        chat.retry(&remaining, &f.hosts),
        Err(OpenError::NotArchived)
    );
    assert!(chat.current().is_none());
}

#[test]
fn owner_ambiguity_retires_pending_and_cached_archive_on_exact_scope() {
    let f = fixture();
    let mut chat = ArchivedChat::default();
    let local = open(&mut chat, &f, 0);
    let target = local.target().clone();
    chat.owner_ambiguous("studio", &target.session);
    chat.owner_ambiguous(&target.host, "Other");
    assert!(matches!(chat.current().unwrap().state, LoadState::Loading));
    chat.owner_ambiguous(&target.host, &target.session);
    assert_eq!(
        chat.current().unwrap().state,
        LoadState::Failed(ReadFailure::AmbiguousOwner)
    );
    assert!(!chat.finish(&local, &target.host, Ok(f.messages[0].clone())));
    let retry = open(&mut chat, &f, 0);
    assert!(chat.finish(&retry, &target.host, Ok(f.messages[0].clone())));
    ready(&chat, &f, 0);
    chat.owner_ambiguous(&target.host, &target.session);
    assert_eq!(
        chat.current().unwrap().state,
        LoadState::Failed(ReadFailure::AmbiguousOwner)
    );
    let studio = open(&mut chat, &f, 1);
    assert!(chat.finish(&studio, &studio.target().host, Ok(f.messages[1].clone())));
    chat.owner_ambiguous(&target.host, &target.session);
    ready(&chat, &f, 1);
}
