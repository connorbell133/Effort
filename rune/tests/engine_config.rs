//! Settings and project setup calls with controlled frames: what is sent to which host, what a
//! refusal or a lost relay reports, and that nothing is ever sent again by itself.
//!
//! The modules are included by path because the package is one binary crate.

#![allow(dead_code)]

#[path = "../src/engine/mod.rs"]
mod engine;
#[path = "../src/model.rs"]
mod model;

use engine::config::{Call, Reply};
use engine::{Reads, Update};
use serde_json::{Value, json};

const UP: &str = r#"{"version":1,"engine":"typescript","link":"up"}"#;
const FULL: [&str; 5] = [
    "settings",
    "project.config",
    "settings.set",
    "settings.unset",
    "project.config.update",
];

fn sent(reads: &mut Reads) -> Vec<(String, Value)> {
    reads
        .take_outgoing()
        .into_iter()
        .map(|(host, line)| (host, serde_json::from_str(&line).unwrap()))
        .collect()
}

fn connect(reads: &mut Reads, host: &str, operations: &[&str]) {
    reads.line(host, UP);
    let ping = sent(reads)[0].1["id"].as_u64().unwrap();
    let protocol = json!({"version": 1, "operations": operations});
    reads.line(
        host,
        &json!({"id": ping, "result": {"runtime": "typescript", "protocol": protocol}}).to_string(),
    );
    sent(reads);
}

fn config(updates: Option<Update>) -> (String, u64, Reply) {
    match updates {
        Some(Update::Config {
            host, id, reply, ..
        }) => (host, id, reply),
        other => panic!("not a config reply: {other:?}"),
    }
}

#[test]
fn writes_go_to_the_effort_on_its_own_host_with_the_manifest_params() {
    let mut reads = Reads::new(["local".to_owned(), "studio".to_owned()]);
    connect(&mut reads, "local", &FULL);
    connect(&mut reads, "studio", &FULL);
    let key = "burst.checkout_policy.max_checkouts";
    assert!(
        reads
            .config_set("studio", "Atlas", key, Some("4".into()))
            .is_none()
    );
    assert!(reads.config_set("studio", "Atlas", key, None).is_none());
    // Project setup is offered on this machine's own host only, as in the renderer (EFT-326).
    let (_, id, refused) =
        config(reads.config_setup("studio", "Atlas", json!({"name": "N"}), Some("r1")));
    assert!(
        matches!(refused, Reply::Refused { call: Call::Setup, message }
        if id == 0 && message.starts_with("Project setup for studio changes on studio itself"))
    );
    assert!(!reads.offers("studio", "project.config") && reads.offers("local", "project.config"));
    assert!(
        reads
            .config_setup("local", "Atlas", json!({"name": "N"}), Some("r1"))
            .is_none()
    );
    let frames = sent(&mut reads);
    let hosts: Vec<_> = frames.iter().map(|(host, _)| host.as_str()).collect();
    assert_eq!(hosts, ["studio", "studio", "local"]);
    let params: Vec<_> = frames
        .iter()
        .map(|(_, f)| (f["op"].clone(), f["params"].clone()))
        .collect();
    let scope = json!({"kind": "effort", "effort": "Atlas"});
    assert_eq!(
        params,
        [
            (
                json!("settings.set"),
                json!({"scope": scope, "key": key, "value": "4"})
            ),
            (json!("settings.unset"), json!({"scope": scope, "key": key})),
            (
                json!("project.config.update"),
                json!({"effort": "Atlas", "changes": {"name": "N"}, "setup_revision": "r1"})
            ),
        ]
    );
}

#[test]
fn a_host_that_does_not_offer_a_write_is_sent_nothing() {
    let mut reads = Reads::new(["local".to_owned(), "studio".to_owned()]);
    connect(&mut reads, "local", &FULL);
    connect(&mut reads, "studio", &["settings", "project.config"]);
    assert!(reads.offers("studio", "settings"));
    assert!(!reads.offers("studio", "settings.set"));
    let (host, id, reply) = config(reads.config_set("studio", "Atlas", "k", Some("1".into())));
    assert_eq!((host.as_str(), id), ("studio", 0));
    assert_eq!(
        reply,
        Reply::Refused {
            call: Call::Set { key: "k".into() },
            message: "Host studio does not offer settings.set.".into()
        }
    );
    let (_, _, reply) = config(reads.config_read("nowhere", "Atlas", Call::Settings));
    assert!(matches!(reply, Reply::Refused { message, .. } if message == "No host named nowhere."));
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn a_refusal_carries_the_engines_words_and_answers_are_ordered_by_id() {
    let mut reads = Reads::new(["local".to_owned()]);
    connect(&mut reads, "local", &FULL);
    reads.config_read("local", "Atlas", Call::Settings);
    reads.config_set("local", "Atlas", "k", Some("13".into()));
    let frames = sent(&mut reads);
    let (read, write) = (
        frames[0].1["id"].as_u64().unwrap(),
        frames[1].1["id"].as_u64().unwrap(),
    );
    assert!(write > read, "a later call has a larger id");
    let refused = reads.line(
        "local",
        &json!({"version": 1, "id": write, "code": "operation_failed", "error": "k: 13 is refused"})
            .to_string(),
    );
    assert!(matches!(
        &refused[..],
        [Update::Config { id, reply: Reply::Refused { message, .. }, .. }]
            if *id == write && message == "k: 13 is refused"
    ));
    let rows = reads.line(
        "local",
        &json!({"version": 1, "id": read, "result": [{"key": "k", "value": 2, "source": "effort", "problem": ""}]})
            .to_string(),
    );
    assert!(
        matches!(&rows[..], [Update::Config { id, reply: Reply::Settings(r), .. }] if *id == read && r[0].value == 2)
    );
    // An answer is taken once.
    assert!(
        reads
            .line(
                "local",
                &json!({"version": 1, "id": read, "result": []}).to_string()
            )
            .is_empty()
    );
}

#[test]
fn a_lost_host_reports_its_calls_lost_and_sends_nothing_again() {
    let mut reads = Reads::new(["local".to_owned()]);
    connect(&mut reads, "local", &FULL);
    reads.config_set("local", "Atlas", "k", Some("5".into()));
    reads.config_setup("local", "Atlas", json!({"name": "N"}), Some("r1"));
    assert_eq!(sent(&mut reads).len(), 2);
    let lost: Vec<_> = reads
        .closed("local")
        .into_iter()
        .filter_map(|u| match u {
            Update::Config { reply, .. } => Some(reply),
            _ => None,
        })
        .collect();
    assert_eq!(
        lost,
        [
            Reply::Lost {
                call: Call::Set { key: "k".into() }
            },
            Reply::Lost { call: Call::Setup },
        ]
    );
    // Reconnecting reads afresh; the lost writes are not among what is sent.
    connect(&mut reads, "local", &FULL);
    assert!(
        sent(&mut reads)
            .iter()
            .all(|(_, f)| f["op"] != "settings.set" && f["op"] != "project.config.update")
    );
}

#[test]
fn a_save_another_host_did_not_confirm_is_lost_and_not_refused() {
    let mut reads = Reads::new(["local".to_owned(), "studio".to_owned()]);
    connect(&mut reads, "studio", &FULL);
    reads.config_set("studio", "Atlas", "k", Some("5".into()));
    let (host, frame) = sent(&mut reads).pop().unwrap();
    assert_eq!(host, "studio");
    let line = json!({"version": 1, "id": frame["id"], "code": "unconfirmed", "error": "studio did not confirm settings.set."});
    let (host, _, reply) = config(reads.line("studio", &line.to_string()).pop());
    let call = Call::Set { key: "k".into() };
    assert_eq!((host.as_str(), reply), ("studio", Reply::Lost { call }));
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn another_clients_save_is_announced_for_its_host() {
    let mut reads = Reads::new(["local".to_owned()]);
    connect(&mut reads, "local", &FULL);
    let changed = reads.line(
        "local",
        r#"{"version":1,"event":{"event":"effort.config_changed"}}"#,
    );
    assert_eq!(
        changed,
        [Update::ConfigChanged {
            host: "local".into()
        }]
    );
}

#[test]
fn final_handoff_snapshot_uses_exact_owner_contract_with_rex_down() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../engine/protocol/reads-handoff-snapshot-v1.fixtures.json"
    ))
    .unwrap();
    let mut reads = Reads::new(["local".to_owned(), "studio".to_owned()]);
    connect(&mut reads, "local", &["handoff"]); // A legacy generator is never a snapshot.
    connect(&mut reads, "studio", &["handoff.snapshot"]);
    reads.line(
        "studio",
        r#"{"version":1,"engine":"typescript","link":"down"}"#,
    );
    sent(&mut reads);
    assert!(reads.offers("studio", "handoff.snapshot"));
    let (_, _, reply) = config(reads.closed_handoff_snapshot("local", "Exact Effort", 1));
    assert!(matches!(
        reply,
        Reply::Refused {
            call: Call::ClosedHandoffSnapshot { request: 1 },
            ..
        }
    ));
    assert!(sent(&mut reads).is_empty());
    for (index, example) in fixture["accepted"].as_array().unwrap().iter().enumerate() {
        let generation = index as u64 + 2;
        let name = example["request"]["params"]["effort"].as_str().unwrap();
        assert!(
            reads
                .closed_handoff_snapshot("studio", name, generation)
                .is_none()
        );
        let frames = sent(&mut reads);
        assert_eq!(frames.len(), 1);
        let (host, frame) = &frames[0];
        assert_eq!(host, "studio");
        assert_eq!(frame["version"], 1);
        assert_eq!(frame["op"], "handoff.snapshot");
        assert_eq!(frame["params"], example["request"]["params"]);
        let updates = reads.line(
            "studio",
            &json!({"version":1, "id":frame["id"], "result":example["reply"]["result"]})
                .to_string(),
        );
        assert!(
            matches!(&updates[..], [Update::Config {host, session, reply: Reply::ClosedHandoffSnapshot {request, snapshot}, ..}]
            if host == "studio" && session == name && *request == generation && snapshot.text == "# Saved handoff\n")
        );
    }
    for (index, invalid) in fixture["invalidResults"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
    {
        let generation = index as u64 + 10;
        assert!(
            reads
                .closed_handoff_snapshot("studio", "Exact Effort", generation)
                .is_none()
        );
        let frame = sent(&mut reads).pop().unwrap().1;
        let updates = reads.line(
            "studio",
            &json!({"version":1,"id":frame["id"],"result":invalid}).to_string(),
        );
        assert!(
            matches!(&updates[..], [Update::Config { reply: Reply::Refused { call: Call::ClosedHandoffSnapshot { request }, .. }, .. }] if *request == generation)
        );
    }
    assert!(
        reads
            .closed_handoff_snapshot("studio", "Night Shift: Ops@studio", 20)
            .is_none()
    );
    let frame = sent(&mut reads).pop().unwrap().1;
    assert_eq!(frame["params"], json!({"effort":"Night Shift: Ops@studio"}));
    let updates = reads.line("studio", &json!({"version":1,"id":frame["id"],"code":"operation_failed","error":"No saved final handoff for that exact closed effort."}).to_string());
    assert!(matches!(
        &updates[..],
        [Update::Config {
            reply: Reply::Refused {
                call: Call::ClosedHandoffSnapshot { request: 20 },
                ..
            },
            ..
        }]
    ));
    assert!(
        sent(&mut reads).is_empty(),
        "refusal never sends a fallback"
    );
}
