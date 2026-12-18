use std::sync::Arc;

use rune::Runtime;
use rune::a11y::Action;
use serde_json::json;

use super::*;
use crate::tests::{act, node, pump, read, tree, window_sized};

const RELAY: &str = include_str!("../../../tests/fixtures/rune/project-launch-relay.py");

fn window(mode: &str) -> (Runtime<Shell>, String) {
    let root = format!("/private/tmp/eft389-fixture-{}-{mode}", std::process::id());
    let mut rt = window_sized((1280.0, 900.0));
    rt.update(|s, _| {
        s.connect(
            vec![(
                "local".into(),
                ["python3", "-c", RELAY, &root, mode]
                    .map(str::to_owned)
                    .to_vec(),
            )],
            Arc::new(|| {}),
        );
    });
    pump(&mut rt, "synthetic project", |nodes| {
        node(nodes, "session:local:Atlas").is_some()
    });
    (rt, root)
}

fn encode(path: &str) -> String {
    path.as_bytes()
        .iter()
        .map(|byte| format!("%{byte:02X}"))
        .collect()
}

fn dashboard(rt: &mut Runtime<Shell>, root: &str) -> String {
    let key = json!(["local", json!(["local", root]).to_string()]).to_string();
    let path = format!("/projects/{}", encode(&key));
    rt.update(|s, tx| s.follow(&path, tx));
    rt.frame(0.0);
    assert!(node(&tree(rt), "project-dashboard-page").is_some());
    path
}

#[test]
fn project_navigation_and_new_effort_use_owner_inspection_and_recovery() {
    let (mut rt, root) = window("uncertain");
    dashboard(&mut rt, &root);
    assert!(node(&tree(&rt), "session:local:Scratch").is_none());
    act(&mut rt, "project-new-effort", Action::Click);
    let field = node(&tree(&rt), "new-effort-dir").unwrap();
    assert_eq!(field["value"], root);
    rt.update(|s, tx| {
        s.back(tx);
    });
    rt.frame(0.0);
    assert!(node(&tree(&rt), "project-dashboard-page").is_some());
    rt.update(|s, tx| {
        s.forward(tx);
    });
    rt.frame(0.0);
    assert!(node(&tree(&rt), "new-effort-page").is_some());
    pump(
        &mut rt,
        "the owner advertises a configured model",
        |nodes| node(nodes, "new-effort-harness:fixture-codex").is_some(),
    );
    act(&mut rt, "new-effort-harness:fixture-codex", Action::Click);
    act(
        &mut rt,
        "new-effort-model:fixture-codex:fixture-model",
        Action::Click,
    );
    act(&mut rt, "new-effort-level:high", Action::Click);
    act(&mut rt, "new-effort-name", Action::Focus);
    rt.paste("Synthetic launch");
    rt.frame(0.0);
    act(&mut rt, "new-effort-start", Action::Click);
    pump(&mut rt, "uncertain result can be looked up", |nodes| {
        node(nodes, "provision-receipt").is_some()
    });
    act(&mut rt, "provision-receipt", Action::Click);
    let launched = Target::session("local", "Synthetic launch");
    pump(&mut rt, "receipt opens the confirmed effort", |nodes| {
        node(nodes, &launched.key("session")).is_some()
    });
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(launched)
    );
}

#[test]
fn adoption_and_team_lead_use_exact_owner_identities() {
    let (mut rt, root) = window("complete");
    rt.update(|s, tx| s.open(Target::session("local", "Scratch"), tx));
    rt.frame(0.0);
    assert!(node(&tree(&rt), "make-effort:local:Scratch").is_some());
    act(
        &mut rt,
        "dashboard-make-effort:local:Scratch",
        Action::Click,
    );
    let until = std::time::Instant::now() + std::time::Duration::from_secs(8);
    while read(&mut rt, |s| {
        s.nav
            .session("local", "Scratch")
            .map(|session| session.kind)
    }) != Some(SessionKind::Effort)
    {
        rt.update(|s, tx| {
            s.poll(0.0, tx);
        });
        rt.frame(0.0);
        assert!(
            std::time::Instant::now() < until,
            "adoption did not resolve"
        );
        std::thread::yield_now();
    }
    let path = dashboard(&mut rt, &root);
    rt.update(|s, tx| s.follow(&format!("{path}?lead=true"), tx));
    rt.frame(0.0);
    act(&mut rt, "project-lead-start", Action::Click);
    let lead = Target::session("local", "Atlas lead");
    pump(&mut rt, "project lead opened by owner receipt", |nodes| {
        node(nodes, &lead.key("session")).is_some()
    });
    assert_eq!(read(&mut rt, |s| s.nav.open_target().cloned()), Some(lead));
}

#[test]
fn remote_project_never_prefills_a_remote_filesystem_path() {
    let mut rt = window_sized((1280.0, 900.0));
    let key = json!(["studio", json!(["local", "/remote/project"]).to_string()]).to_string();
    rt.update(|s, tx| s.follow(&format!("/new?project={}", encode(&key)), tx));
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert!(node(&nodes, "new-effort-page").is_some());
    assert!(
        node(&nodes, "new-effort-dir").unwrap()["value"]
            .as_str()
            .unwrap_or_default()
            .is_empty()
    );
    assert!(
        !node(&nodes, "new-effort-start").unwrap()["actions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|act| act == "click")
    );
}
