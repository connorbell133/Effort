use std::sync::Arc;

use rune::Runtime;
use rune::a11y::Action;
use serde_json::json;

use super::*;
use crate::tests::{act, node, pump, read, rect, tree, window_sized};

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
fn project_attention_reads_only_current_owner_portfolio_and_keeps_reports_separate() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/rune/project-attention.json"
    ))
    .unwrap();
    let relay = include_str!("../../../tests/fixtures/rune/project-attention-relay.py");
    let root = fixture["root"].as_str().unwrap();
    let mut rt = window_sized((1280.0, 900.0));
    rt.update(|s, _| {
        let owners = ["local", "studio"].map(|host| {
            (
                host.to_owned(),
                ["python3", "-c", relay, host]
                    .map(str::to_owned)
                    .into_iter()
                    .chain([fixture.to_string()])
                    .collect(),
            )
        });
        s.connect(owners.to_vec(), Arc::new(|| {}));
    });
    pump(&mut rt, "owner portfolios", |nodes| {
        node(nodes, "session:local:atlas").is_some()
            && node(nodes, "session:studio:atlas").is_some()
    });
    rt.update(|s, _| {
        let report = s
            .dashboard
            .portfolio
            .iter()
            .find(|member| member.host == "local" && member.name == "atlas")
            .and_then(|member| member.signals.inbox.as_ref())
            .and_then(|items| items.iter().find(|item| item.id == "read-report"))
            .unwrap();
        let session = s.nav.session("local", "atlas").unwrap();
        s.operator.set_read(session, report, true);
    });
    dashboard(&mut rt, root);
    let nodes = tree(&rt);
    for (control, fixture_key) in [
        ("needs-you", "actionable"),
        ("problems", "problems"),
        ("unread", "unread"),
        ("ready", "ready"),
        ("active", "active"),
    ] {
        let count = node(&nodes, &format!("project-count:{control}")).unwrap();
        assert_eq!(
            count["name"],
            fixture["expected"]["overview"][fixture_key].to_string()
        );
    }
    let exists = |key: &str| node(&nodes, key).is_some();
    let review = "project-review:local:atlas";
    let review_node = node(&nodes, review).unwrap();
    assert_eq!(review_node["role"], "link");
    assert_eq!(
        review_node["description"],
        "Review for Atlas local on This Mac."
    );
    assert!(exists("project-review:local:atlas-lead"));
    assert!(exists("project-review:local:gone"));
    assert!(!exists("project-review:local:archived"));
    let report = "project-read-report:local:atlas:block%3Adone";
    let report_node = node(&nodes, report).unwrap();
    assert_eq!(report_node["role"], "link");
    assert_eq!(
        report_node["description"],
        "Read the completion report from block:done for Atlas local on This Mac."
    );
    assert!(!exists("project-read-report:studio:atlas"));
    let first_total = rect(&rt, "project-total:needs-you");
    let last_total = rect(&rt, "project-total:active");
    assert_eq!(first_total[1], last_total[1]);
    assert!(last_total[0] > first_total[0]);
    assert_eq!(rect(&rt, "project-needs-you"), [302.0, 230.0, 948.0, 260.0]);
    assert_eq!(
        rect(&rt, "project-unread-reports"),
        [302.0, 522.0, 948.0, 126.0]
    );
    assert_eq!(rect(&rt, report)[3], 24.0);

    act(&mut rt, review, Action::Focus);
    crate::tests::press(&mut rt, rune::Key::Enter);
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(Target::session("local", "atlas"))
    );
    rt.update(|s, tx| {
        assert!(s.back(tx));
    });
    rt.frame(0.0);
    act(&mut rt, report, Action::Focus);
    crate::tests::press(&mut rt, rune::Key::Enter);
    pump(&mut rt, "owner's report worker", |nodes| {
        node(nodes, "worker:local:atlas:block%3Adone").is_some()
    });
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(Target::worker("local", "atlas", "block:done"))
    );
    assert!(read(&mut rt, |s| s.provision.submission.is_none()));
}
