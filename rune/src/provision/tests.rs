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
    pump(
        &mut rt,
        "the owner advertises a configured model",
        |nodes| node(nodes, "new-effort-harness:fixture-codex").is_some(),
    );
    let model_panel = rect(&rt, "new-effort-model-panel");
    assert_eq!(name, [553.0, 147.0, 446.0, 26.0]);
    assert_eq!(dir, [553.0, 251.0, 446.0, 26.0]);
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
fn recent_directories_follow_live_local_boards_and_can_be_picked_without_launching() {
    let mut rt = window_sized((1280.0, 900.0));
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/rune/project-recent-directories.json"
    ))
    .unwrap();
    let root = fixture["root"].as_str().unwrap();
    let key = json!(["local", root]).to_string();
    let path = format!(
        "/new?project={}",
        encode(&json!(["local", key]).to_string())
    );
    rt.update(|s, tx| {
        for board in fixture["boards"].as_array().unwrap() {
            let home = crate::dashboard::home::Home::parse(board).unwrap();
            let host = home.host.clone();
            let name = home.name.clone();
            s.dashboard.portfolio.push(crate::dashboard::Listing {
                host: host.clone(),
                name: name.clone(),
                label: name.clone(),
                signals: Default::default(),
                effort: true,
                project: (name != "Other").then(|| key.clone()),
                project_name: None,
                last_activity: None,
                project_lead: false,
                live: name != "Parked",
            });
            s.dashboard.homes.insert((host, name), home);
        }
        s.follow(&path, tx);
    });
    rt.frame(0.0);
    let expected: Vec<String> = serde_json::from_value(fixture["expected"].clone()).unwrap();
    assert_eq!(
        read(&mut rt, |s| {
            s.recent_folders()
                .into_iter()
                .map(str::to_owned)
                .collect::<Vec<_>>()
        }),
        expected
    );
    // The renderer anchors the popup to the input inside its one-point frame.
    assert_eq!(rect(&rt, "new-effort-dir"), [553.0, 251.0, 446.0, 26.0]);
    assert!(node(&tree(&rt), "new-effort-model-panel").is_none());
    assert!(node(&tree(&rt), "new-effort-harness-default").is_none());
    assert!(node(&tree(&rt), "new-effort-blocker").is_some());
    assert_eq!(rect(&rt, "new-effort-start")[1], 374.0);
    // A late catalog can place an interactive model row underneath the open popup.
    rt.update(|s, _| {
        s.provision.agents.push(("claude".into(), "claude".into()));
        s.provision.catalogs.insert(
            "claude".into(),
            Catalog {
                models: vec![("fixture".into(), "Fixture".into())],
                efforts: vec![],
            },
        );
    });
    rt.frame(0.0);
    act(&mut rt, "new-effort-dir", Action::Focus);
    crate::tests::press(&mut rt, rune::Key::Down);
    let list = node(&tree(&rt), "new-effort-recent-options").unwrap();
    assert_eq!(list["role"], "list-box");
    let pane = rect(&rt, "new-effort-dir");
    let options = rect(&rt, "new-effort-recent-options");
    assert_eq!(options, [553.0, 281.0, 446.0, 178.0]);
    assert_eq!(options[2], pane[2]);
    assert_eq!(options[1], pane[1] + pane[3] + 4.0);
    let option = "new-effort-recent:local:%2Ffixture%2Fatlas%2Ftools";
    let [x, y, width, height] = rect(&rt, option);
    let model = rect(&rt, "new-effort-model-panel");
    assert!(y >= model[1] && y + height <= model[1] + model[3]);
    let x = x + width - 8.0;
    let y = y + height / 2.0;
    rt.pointer_down(x, y);
    rt.frame(0.0);
    rt.pointer_up(x, y);
    rt.frame(0.0);
    let clicked = node(&tree(&rt), "new-effort-dir").unwrap();
    assert_eq!(clicked["value"], "/fixture/atlas/tools");
    assert!(node(&tree(&rt), "new-effort-recent-options").is_none());

    act(&mut rt, "new-effort-dir", Action::Focus);
    crate::tests::press(&mut rt, rune::Key::Down);
    crate::tests::press(&mut rt, rune::Key::Down);
    crate::tests::press(&mut rt, rune::Key::Enter);
    let picked = node(&tree(&rt), "new-effort-dir").unwrap();
    assert_eq!(picked["value"], "/fixture/atlas/primary");
    assert!(node(&tree(&rt), "new-effort-recent-options").is_none());

    act(&mut rt, "new-effort-dir", Action::Click);
    assert!(node(&tree(&rt), "new-effort-recent-options").is_some());
    crate::tests::press(&mut rt, rune::Key::Escape);
    assert!(node(&tree(&rt), "new-effort-recent-options").is_none());
    assert_eq!(
        node(&tree(&rt), "new-effort-dir").unwrap()["value"],
        "/fixture/atlas/primary"
    );
    rt.update(|s, _| {
        s.dashboard.portfolio.retain(|row| row.name != "Other");
        s.provision.form.folder = TextEdit::new("tools");
        s.provision.recent_menu = true;
    });
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert!(node(&nodes, "new-effort-recent:local:%2Ffixture%2Fatlas%2Ftools").is_some());
    assert!(
        node(
            &nodes,
            "new-effort-recent:local:%2Ffixture%2Fatlas%2Fprimary"
        )
        .is_none()
    );
    assert_eq!(
        node(
            &nodes,
            "new-effort-recent:local:%2Ffixture%2Fatlas%2Ftools%3A100%25"
        )
        .unwrap()["description"],
        "Use /fixture/atlas/tools:100% on This Mac as the working directory."
    );
    assert!(read(&mut rt, |s| s
        .recent_folders()
        .iter()
        .all(|path| !path.starts_with("/fixture/other"))));
    assert!(read(&mut rt, |s| s.provision.submission.is_none()));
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
    let key = json!(["local", fixture["root"]]).to_string();
    let local_project = format!("project-open:{}", json!(["local", key]));
    let studio_project = format!("project-open:{}", json!(["studio", key]));
    act(&mut rt, "project-scope", Action::Click);
    pump(
        &mut rt,
        "both owner portfolios in the project scope picker",
        |nodes| node(nodes, &local_project).is_some() && node(nodes, &studio_project).is_some(),
    );
    crate::tests::press(&mut rt, rune::Key::Escape);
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
    let owner_key = r#"["local","%2Ffixture%2Fatlas"]"#;
    let verify_totals = |nodes: &[Value], host: &str, other_host: &str, expected: &Value| {
        let scope = format!("{host}:{owner_key}");
        let description = format!("Project Atlas on host {host}.");
        let totals = node(nodes, &format!("project-attention-totals:{scope}")).unwrap();
        assert_eq!(totals["role"], "group");
        assert_eq!(totals["name"], "Project attention totals");
        assert_eq!(totals["description"], description);
        assert!(
            node(
                nodes,
                &format!("project-attention-totals:{other_host}:{owner_key}")
            )
            .is_none()
        );
        for (control, label, fixture_key) in [
            ("needs-you", "Needs you", "actionable"),
            ("problems", "Problems", "problems"),
            ("unread", "Unread reports", "unread"),
            ("ready", "Ready to merge", "ready"),
            ("active", "Active efforts", "active"),
        ] {
            let total = node(nodes, &format!("project-total:{scope}:{control}")).unwrap();
            assert_eq!(total["name"], format!("{label}: {}", expected[fixture_key]));
            assert_eq!(total["description"], description);
            assert!(total["children"].as_array().is_none_or(Vec::is_empty));
        }
    };
    let verify_link = |nodes: &[Value], key: &str, help: &str| {
        let link = node(nodes, key).unwrap();
        assert_eq!(link["role"], "link");
        assert_eq!(link["description"], help);
        let actions = link["actions"].as_array().unwrap();
        assert!(actions.iter().any(|action| action == "focus"));
        assert!(actions.iter().any(|action| action == "click"));
    };

    dashboard(&mut rt, root);
    let nodes = tree(&rt);
    verify_totals(&nodes, "local", "studio", &fixture["expected"]["overview"]);
    let exists = |key: &str| node(&nodes, key).is_some();
    let review = "project-review:local:atlas";
    verify_link(&nodes, review, "Review for effort atlas on host local.");
    assert!(exists("project-review:local:atlas-lead"));
    assert!(exists("project-review:local:gone"));
    assert!(!exists("project-review:local:archived"));
    let report = "project-read-report:local:atlas:block%3Adone";
    verify_link(
        &nodes,
        report,
        "Read the completion report from block:done for effort atlas on host local.",
    );
    assert!(!exists("project-review:studio:atlas"));
    assert!(!exists("project-read-report:studio:atlas:block%3Adone"));
    let first_total = rect(&rt, &format!("project-total:local:{owner_key}:needs-you"));
    let last_total = rect(&rt, &format!("project-total:local:{owner_key}:active"));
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

    // The shorter route spelling resolves to the same owner-advertised project key.
    let route = format!("/projects/{}", encode(&json!(["studio", root]).to_string()));
    rt.update(|s, tx| s.follow(&route, tx));
    rt.frame(0.0);
    let nodes = tree(&rt);
    verify_totals(
        &nodes,
        "studio",
        "local",
        &fixture["expected"]["remote_overview"],
    );
    assert!(node(&nodes, review).is_none());
    assert!(node(&nodes, report).is_none());
    let remote_review = "project-review:studio:atlas";
    let remote_report = "project-read-report:studio:atlas:block%3Adone";
    verify_link(
        &nodes,
        remote_review,
        "Review for effort atlas on host studio.",
    );
    verify_link(
        &nodes,
        remote_report,
        "Read the completion report from block:done for effort atlas on host studio.",
    );
    for (control, target) in [
        (remote_review, Target::session("studio", "atlas")),
        (
            remote_report,
            Target::worker("studio", "atlas", "block:done"),
        ),
    ] {
        act(&mut rt, control, Action::Focus);
        crate::tests::press(&mut rt, rune::Key::Enter);
        if target.worker.is_some() {
            pump(&mut rt, "Studio report worker", |nodes| {
                node(nodes, "worker:studio:atlas:block%3Adone").is_some()
            });
        }
        assert_eq!(
            read(&mut rt, |s| s.nav.open_target().cloned()),
            Some(target)
        );
        rt.update(|s, tx| {
            assert!(s.back(tx));
        });
        rt.frame(0.0);
    }
    assert!(read(&mut rt, |s| s.provision.submission.is_none()));
}
