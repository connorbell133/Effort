use std::sync::Arc;

use rune::Runtime;
use rune::a11y::Action;
use serde_json::json;

use super::*;
use crate::tests::{act, node, pump, read, rect, tree, window_sized};

const RELAY: &str = include_str!("../../../tests/fixtures/rune/project-launch-relay.py");

fn unscoped_window(mode: &str) -> (Runtime<Shell>, String) {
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
    (rt, root)
}

fn window(mode: &str) -> (Runtime<Shell>, String) {
    let (mut rt, root) = unscoped_window(mode);
    rt.update(|s, _| {
        s.sidebar.scope = Some(crate::sidebar::Scope::Project {
            host: "local".into(),
            key: json!(["local", root]).to_string(),
        });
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
    let name = rect(&rt, "new-effort-name");
    let dir = rect(&rt, "new-effort-dir");
    let model_panel = rect(&rt, "new-effort-model-panel");
    assert_eq!([name[0], name[2], name[3]], [552.0, 448.0, 28.0]);
    assert_eq!([dir[0], dir[2], dir[3]], [552.0, 448.0, 28.0]);
    assert_eq!(
        [model_panel[0], model_panel[2], model_panel[3]],
        [552.0, 448.0, 192.0]
    );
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
    let levels = rect(&rt, "new-effort-level-choices");
    let start = rect(&rt, "new-effort-start");
    assert!(start[1] >= levels[1] + levels[3] + 19.0);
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

#[test]
fn electron_project_links_resolve_owner_members_and_prefill_only_local_paths() {
    let (mut rt, root) = window("complete");
    let canonical = json!(["local", root]).to_string();
    rt.update(|s, tx| s.follow(&format!("/projects/{}", encode(&canonical)), tx));
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert!(node(&nodes, "project-member:local:Atlas").is_some());
    assert!(node(&nodes, "session:local:Scratch").is_none());
    let member = rect(&rt, "project-member:local:Atlas");
    let group = rect(&rt, "project-named-efforts-group");
    assert_eq!(group[0], 296.0);
    assert_eq!(member[3], 44.0);
    assert!(member[0] >= group[0] && member[0] + member[2] <= group[0] + group[2]);

    let picker_key = json!(["local", canonical]).to_string();
    let serialized_query = json!(picker_key).to_string();
    rt.update(|s, tx| s.follow(&format!("/new?project={}", encode(&serialized_query)), tx));
    rt.frame(0.0);
    assert_eq!(node(&tree(&rt), "new-effort-dir").unwrap()["value"], root);
}

#[test]
fn project_picker_keeps_stable_siblings_and_selects_the_remote_namesake() {
    let (mut rt, root) = window("complete");
    rt.update(|s, _| {
        s.nav
            .hosts
            .push(("studio".into(), crate::model::HostState::Available));
        let mut peer = s
            .dashboard
            .portfolio
            .iter()
            .find(|e| e.name == "Atlas")
            .unwrap()
            .clone();
        peer.host = "studio".into();
        s.dashboard.portfolio.push(peer);
    });
    rt.frame(0.0);
    let owner_key = json!(["local", root]).to_string();
    let remote_option = format!("project-open:{}", json!(["studio", owner_key]));
    assert!(node(&tree(&rt), &remote_option).is_none());
    act(&mut rt, "project-scope", Action::Click);
    assert!(node(&tree(&rt), &remote_option).is_some());
    let _ = rect(&rt, "project-scope-stack");
    let _ = rect(&rt, "sidebar-search-actions");
    let _ = rect(&rt, "session-row:local:Atlas");
    act(&mut rt, &remote_option, Action::Click);
    let nodes = tree(&rt);
    assert!(node(&nodes, &remote_option).is_none());
    assert!(node(&nodes, "project-member:studio:Atlas").is_some());
    assert!(node(&nodes, "project-member:local:Atlas").is_none());
    let _ = rect(&rt, "project-scope-stack");
    let _ = rect(&rt, "sidebar-search-actions");

    let route = json!(["studio", root]).to_string();
    rt.update(|s, tx| s.follow(&format!("/projects/{}", encode(&route)), tx));
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert!(node(&nodes, "project-member:studio:Atlas").is_some());
    assert!(node(&nodes, "project-member:local:Atlas").is_none());
}

#[test]
fn unscoped_startup_chooses_an_owner_project_and_prefills_new_effort_from_the_worker() {
    let (mut rt, root) = unscoped_window("choose-project");
    let owner_key = json!(["local", root]).to_string();
    let option = format!("project-open:{}", json!(["local", owner_key]));
    act(&mut rt, "project-scope", Action::Click);
    pump(&mut rt, "the available project", |nodes| {
        node(nodes, &option).is_some()
    });
    let nodes = tree(&rt);
    assert!(node(&nodes, "session:local:Atlas").is_none());
    assert!(
        node(&nodes, "project-scope").unwrap()["description"]
            .as_str()
            .unwrap()
            .contains("Choose project")
    );
    act(&mut rt, &option, Action::Click);
    assert!(node(&tree(&rt), "project-dashboard-page").is_some());
    assert!(node(&tree(&rt), "session:local:Atlas").is_some());
    let worker = Target::worker("local", "Atlas", "block:worker");
    rt.update(|s, _| {
        s.history
            .set_folder(worker.session_target().key("session"), true)
    });
    pump(&mut rt, "the project worker", |nodes| {
        node(nodes, &worker.key("worker")).is_some()
    });
    rt.update(|s, tx| {
        s.open(worker.clone(), tx);
        s.drafts.entry(worker.clone()).or_default().text = "Synthetic draft".into();
    });
    rt.frame(0.0);
    act(&mut rt, "new-effort", Action::Click);
    assert_eq!(node(&tree(&rt), "new-effort-dir").unwrap()["value"], root);
    rt.update(|s, tx| {
        s.back(tx);
    });
    rt.frame(0.0);
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(worker.clone())
    );
    assert_eq!(
        read(&mut rt, |s| s.drafts[&worker].text.clone()),
        "Synthetic draft"
    );
}
