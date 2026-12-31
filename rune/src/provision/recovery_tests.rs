//! A project whose Team Lead is being created, before any portfolio lists it (EFT-398).

use std::path::{Path, PathBuf};
use std::sync::Arc;

use rune::a11y::Action;
use rune::{Key, Runtime};
use serde_json::{Value, json};

use crate::Shell;
use crate::engine::config::Reply;
use crate::engine::connections::{Inventory, Row, Snapshot};
use crate::engine::recovery::State;
use crate::engine::{HostStatus, Rows, SessionRow, Update, WorkerRow};
use crate::model::{ProjectRef, Selection, Target};
use crate::sidebar::Scope;
use crate::tests::{act, has_state, node, press, pump, read, tree, window_sized};

const RELAY: &str = include_str!("../../../tests/fixtures/rune/lead-recovery-relay.py");
const ROOT: &str = "/fixture/one/Project";

/// One synthetic owner's log and this window's state folder, removed when the test ends.
struct Fixture(PathBuf);

impl Fixture {
    fn new(name: &str) -> Self {
        let dir =
            std::env::temp_dir().join(format!("rune-lead-recovery-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn state(&self, launch: &str) -> PathBuf {
        self.0.join(launch)
    }

    /// Starts a window on `state` whose owners answer by `plan`.
    fn launch(&self, state: &Path, hosts: &[&str], plan: &Value) -> Runtime<Shell> {
        let hosts = hosts
            .iter()
            .map(|host| {
                let log = self.0.join("requests");
                let args = ["python3", "-c", RELAY, host, log.to_str().unwrap()];
                let mut argv: Vec<String> = args.iter().map(|arg| arg.to_string()).collect();
                argv.push(plan.to_string());
                (host.to_string(), argv)
            })
            .collect();
        let mut rt = window_sized((1280., 900.));
        let state = state.to_owned();
        rt.update(|s, _| s.connect_in(hosts, Arc::new(|| {}), state));
        rt
    }

    /// What a new process finds: the journal exactly as it was on disk.
    fn relaunch(&self, hosts: &[&str], plan: &Value) -> Runtime<Shell> {
        let next = self.state("second");
        std::fs::create_dir_all(&next).unwrap();
        std::fs::copy(
            self.state("first").join("requests.json"),
            next.join("requests.json"),
        )
        .unwrap();
        self.launch(&next, hosts, plan)
    }

    fn count(&self, op: &str) -> usize {
        std::fs::read_to_string(self.0.join("requests"))
            .unwrap_or_default()
            .lines()
            .filter(|line| serde_json::from_str::<Value>(line).unwrap()[1] == op)
            .count()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn plan(launch: &str, lookup: &str) -> Value {
    json!({"launch": launch, "lookup": lookup, "owner": "8".repeat(64), "rows": [
        // A namesake elsewhere on this Mac, which must never stand in for the pending one.
        {"name": "Atlas", "session": "Atlas", "effort": true, "live": true,
         "projectKey": key("local", "/fixture/two/Project"), "projectName": "Project"},
    ]})
}

fn key(host: &str, root: &str) -> String {
    json!([host, root]).to_string()
}

fn project(host: &str, root: &str) -> ProjectRef {
    ProjectRef::from_key(host, &key(host, root)).unwrap()
}

fn option(host: &str, root: &str) -> String {
    format!("project-open:{}", project(host, root).key())
}

fn open_page(rt: &mut Runtime<Shell>, project: &ProjectRef, lead: bool) {
    let page = Selection::Project(project.clone(), lead);
    rt.update(|s, tx| s.open_provision_page(page, tx));
    rt.frame(0.0);
}

fn selection(rt: &mut Runtime<Shell>) -> Selection {
    read(rt, |s| s.nav.selection.clone())
}

fn pressable(rt: &Runtime<Shell>, key: &str) -> bool {
    node(&tree(rt), key).is_some_and(|n| {
        n["actions"]
            .as_array()
            .is_some_and(|actions| actions.iter().any(|a| a == "click"))
    })
}

fn submissions(rt: &mut Runtime<Shell>) -> Vec<crate::engine::recovery::Submission> {
    read(rt, |s| {
        s.live.as_ref().unwrap().client.submissions().to_vec()
    })
}

fn list(rt: &mut Runtime<Shell>, sessions: Vec<SessionRow>) {
    rt.update(|s, _| {
        s.apply(vec![Update::Sessions {
            host: "local".into(),
            sessions,
        }])
    });
    rt.frame(0.0);
}

fn ready(rt: &mut Runtime<Shell>) {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    while read(rt, |s| s.dashboard.portfolio.is_empty()) {
        rt.update(|s, tx| {
            s.poll(0.0, tx);
        });
        assert!(std::time::Instant::now() < deadline, "no portfolio");
        std::thread::yield_now();
    }
    rt.frame(0.0);
}

/// Starts a Team Lead for the empty project at `ROOT` from its own page.
fn start(rt: &mut Runtime<Shell>, done: &str) {
    ready(rt);
    open_page(rt, &project("local", ROOT), true);
    act(rt, "project-lead-start", Action::Click);
    pump(rt, done, |nodes| node(nodes, done).is_some());
}

/// The saved connections the owner lists; a removed one keeps its revision but no address.
fn inventory(rows: &[(&str, bool)]) -> Inventory {
    let rows = rows.iter().map(|(name, saved)| {
        let url = saved.then(|| "https://studio.test".to_owned());
        let row = Row {
            url,
            revision: 1,
            password_present: false,
        };
        (name.to_string(), row)
    });
    Inventory::Ready(Snapshot {
        owner_id: "00000000-0000-4000-8000-000000000001".into(),
        rows: rows.collect(),
    })
}

fn row(project: &str) -> SessionRow {
    SessionRow {
        id: "Fixture lead".into(),
        label: Some("Fixture lead".into()),
        effort: true,
        live: true,
        project: Some(project.into()),
        project_name: Some("Project".into()),
        last_activity: None,
        project_lead: true,
        project_lead_generation: 1,
        signals: Default::default(),
    }
}

#[test]
fn a_pending_team_lead_keeps_its_exact_project_across_navigation_and_relaunch() {
    let fixture = Fixture::new("pending");
    let mut plan = plan("uncertain", "complete");
    let mut rt = fixture.launch(&fixture.state("first"), &["local"], &plan);
    ready(&mut rt);
    let worker = Target::worker("local", "Atlas", "block:worker");
    rt.update(|s, tx| s.open(worker.clone(), tx));
    pump(&mut rt, "the prior worker", |nodes| {
        node(nodes, &worker.key("composer")).is_some()
    });
    rt.update(|s, _| {
        let draft = s.drafts.entry(worker.clone()).or_default();
        draft.replace_text("Keep my draft");
    });
    start(&mut rt, "provision-receipt");

    assert_eq!(
        node(&tree(&rt), "provision-reason").unwrap()["name"],
        "Synthetic launch outcome"
    );

    // Leaving the page returns to the worker as it was, with the pending project still listed.
    rt.update(|s, tx| s.open(worker.clone(), tx));
    rt.frame(0.0);
    assert_eq!(
        read(&mut rt, |s| s.drafts[&worker].text.clone()),
        "Keep my draft"
    );
    act(&mut rt, "project-scope", Action::Click);
    let nodes = tree(&rt);
    let pending = node(&nodes, &option("local", ROOT)).expect("the pending project is listed");
    assert_eq!(pending["name"], "Project · This Mac");
    assert_eq!(
        pending["description"],
        format!(
            "Open the unfinished Team Lead for Project at {ROOT} on host local. Opening it sends nothing."
        )
    );
    let namesake = node(&nodes, &option("local", "/fixture/two/Project")).unwrap();
    assert_eq!(
        namesake["description"],
        "Open the dashboard for Project at /fixture/two/Project on host local."
    );
    act(&mut rt, &option("local", ROOT), Action::Focus);
    press(&mut rt, Key::Enter);
    assert_eq!(
        selection(&mut rt),
        Selection::Project(project("local", ROOT), true)
    );
    assert!(node(&tree(&rt), "provision-receipt").is_some());
    drop(rt);

    // A new process has only the journal.
    plan["launch"] = "failed".into();
    let mut rt = fixture.relaunch(&["local"], &plan);
    ready(&mut rt);
    act(&mut rt, "project-scope", Action::Click);
    act(&mut rt, &option("local", ROOT), Action::Click);
    let nodes = tree(&rt);
    assert!(has_state(
        &node(&nodes, "project-lead-start").unwrap(),
        "disabled"
    ));
    let shortcut = Target::session("local", &key("local", ROOT)).key("project-team-lead");
    assert!(node(&nodes, &shortcut).is_some(), "sidebar shortcut");
    rt.update(|s, _| s.start_project_lead(project("local", ROOT)));
    assert!(read(&mut rt, |s| !s.provision_busy()));
    pump(&mut rt, "the owner's lookup is offered", |nodes| {
        node(nodes, "provision-receipt").is_some_and(|n| !has_state(&n, "disabled"))
    });
    act(&mut rt, "provision-receipt", Action::Click);
    let lead = Target::worker("local", "Fixture lead", "block:lead");
    pump(&mut rt, "the original Team Lead", |nodes| {
        node(nodes, &lead.key("composer")).is_some()
    });
    assert_eq!(fixture.count("project.lead.open"), 1);
    assert_eq!(fixture.count("provisioning.lookup"), 1);
    let own = Scope::Project {
        host: "local".into(),
        key: key("local", ROOT),
    };
    assert_eq!(
        read(&mut rt, |s| s
            .sidebar_projects()
            .iter()
            .filter(|(scope, _)| scope.matches(&own))
            .count()),
        1
    );
}

#[test]
fn a_missing_acknowledgement_only_ever_leads_to_a_lookup_until_it_is_dismissed() {
    let fixture = Fixture::new("missing");
    let plan = plan("exit", "missing");
    let mut rt = fixture.launch(&fixture.state("first"), &["local"], &plan);
    start(&mut rt, "provision-receipt");
    assert!(node(&tree(&rt), "provision-dismiss").is_none());
    pump(&mut rt, "the owner is back", |nodes| {
        node(nodes, "provision-receipt").is_some_and(|n| !has_state(&n, "disabled"))
    });
    // The receipt is not there. That does not prove the launch never ran, so nothing restarts.
    act(&mut rt, "provision-receipt", Action::Click);
    pump(&mut rt, "an explicit way out", |nodes| {
        node(nodes, "provision-dismiss").is_some()
    });
    assert!(has_state(
        &node(&tree(&rt), "project-lead-start").unwrap(),
        "disabled"
    ));
    assert_eq!(fixture.count("project.lead.open"), 1);

    act(&mut rt, "provision-dismiss", Action::Click);
    let nodes = tree(&rt);
    assert!(node(&nodes, "provision-status").is_none());
    assert!(!has_state(
        &node(&nodes, "project-lead-start").unwrap(),
        "disabled"
    ));
    assert!(read(&mut rt, |s| s.provisional_projects().is_empty()));
    assert_eq!(fixture.count("project.lead.open"), 1);
}

#[test]
fn a_failed_creation_keeps_its_project_until_the_portfolio_has_spoken_for_it() {
    let fixture = Fixture::new("failed");
    let plan = plan("failed", "missing");
    let mut rt = fixture.launch(&fixture.state("first"), &["local"], &plan);
    start(&mut rt, "provision-error");
    let own = project("local", ROOT);
    let namesake = project("local", "/fixture/two/Project");
    open_page(&mut rt, &namesake, true);
    assert!(node(&tree(&rt), "provision-error").is_none());
    act(&mut rt, "project-scope", Action::Click);
    act(&mut rt, &option("local", ROOT), Action::Click);
    assert_eq!(selection(&mut rt), Selection::Project(own.clone(), true));
    assert_eq!(
        node(&tree(&rt), "provision-error").unwrap()["name"],
        "Synthetic launch outcome"
    );
    // It never started, so an explicit retry is a new request.
    act(&mut rt, "project-lead-start", Action::Click);
    pump(&mut rt, "the retry's own outcome", |nodes| {
        node(nodes, "provision-error").is_some()
    });
    assert_eq!(fixture.count("project.lead.open"), 2);

    // Once listed, the owner's portfolio is the only authority: deletion is final.
    // An archived member is no project row, so the failure is still the only trace of it.
    let mut archived = row(&own.key);
    archived.signals.archived = true;
    list(&mut rt, vec![archived]);
    assert_eq!(read(&mut rt, |s| s.provisional_projects().len()), 1);
    list(&mut rt, vec![row(&own.key)]);
    assert_eq!(read(&mut rt, |s| s.sidebar_projects().len()), 1);
    list(&mut rt, vec![]);
    assert!(read(&mut rt, |s| s.sidebar_projects().is_empty()));
    let scope = node(&tree(&rt), "project-scope").unwrap();
    assert!(
        scope["description"]
            .as_str()
            .unwrap()
            .contains("Current: Choose a project"),
        "a deleted project is not Other sessions: {scope}"
    );
}

/// Journals an unconfirmed creation on a peer, as an earlier process left it.
fn journaled(fixture: &Fixture, owner: &str) {
    let state = fixture.state("first");
    std::fs::create_dir_all(&state).unwrap();
    let entry = json!([{"id": "rune-fixture", "host": "studio", "op": "project.lead.open",
        "digest": "d", "params": {"projectOwner": owner, "expectedProject": key("studio", ROOT)}}]);
    std::fs::write(state.join("requests.json"), entry.to_string()).unwrap();
}

#[test]
fn a_peers_pending_project_belongs_to_its_host_and_its_original_owner() {
    let fixture = Fixture::new("peer");
    journaled(&fixture, &"7".repeat(64));
    let plan = plan("failed", "complete");
    let mut rt = fixture.launch(&fixture.state("first"), &["local", "studio"], &plan);
    ready(&mut rt);
    let pending = project("studio", ROOT);
    // The same path on this Mac is another project.
    open_page(&mut rt, &project("local", ROOT), true);
    assert!(node(&tree(&rt), "provision-receipt").is_none());
    act(&mut rt, "project-scope", Action::Click);
    assert!(node(&tree(&rt), &option("local", ROOT)).is_none());
    act(&mut rt, &option("studio", ROOT), Action::Click);
    assert_eq!(
        selection(&mut rt),
        Selection::Project(pending.clone(), true)
    );
    // The connected owner is a different one: it is never asked about this request.
    pump(&mut rt, "a changed owner can only be dismissed", |nodes| {
        node(nodes, "provision-dismiss").is_some()
    });
    assert!(!pressable(&rt, "provision-receipt"));
    rt.update(|s, _| s.check_shown_receipt("rune-fixture", "studio"));
    assert_eq!(fixture.count("provisioning.lookup"), 0);

    // Removing the connection leaves the record reachable, so it can be let go.
    rt.update(|s, _| {
        s.apply(vec![Update::PeerTopology {
            host: "studio".into(),
            status: None,
        }]);
        s.apply(vec![Update::ConnectionInventory(inventory(&[]))]);
    });
    open_page(&mut rt, &project("local", ROOT), true);
    act(&mut rt, "project-scope", Action::Click);
    act(&mut rt, &option("studio", ROOT), Action::Click);
    assert_eq!(selection(&mut rt), Selection::Project(pending, true));
    assert_eq!(
        node(&tree(&rt), "provision-status").unwrap()["name"],
        "studio is no longer a configured connection, so its owner cannot confirm the outcome."
    );
    act(&mut rt, "provision-dismiss", Action::Click);
    assert!(read(&mut rt, |s| s.provisional_projects().is_empty()));
    assert!(submissions(&mut rt).is_empty());
}

#[test]
fn a_peers_original_owner_confirms_its_team_lead_after_a_relaunch() {
    let fixture = Fixture::new("peer-owner");
    let owner = "8".repeat(64);
    journaled(&fixture, &owner);
    let launch = json!(["studio", "project.lead.open",
        {"requestId": "rune-fixture", "expectedProject": key("studio", ROOT)}]);
    std::fs::write(fixture.0.join("requests"), format!("{launch}\n")).unwrap();
    let plan = plan("failed", "complete");
    let mut rt = fixture.launch(&fixture.state("first"), &["local", "studio"], &plan);
    ready(&mut rt);
    open_page(&mut rt, &project("studio", ROOT), true);
    pump(&mut rt, "the original owner is connected", |nodes| {
        node(nodes, "provision-receipt").is_some_and(|n| !has_state(&n, "disabled"))
    });
    act(&mut rt, "provision-receipt", Action::Click);
    // Moving on before the answer keeps the new page; the answer still lands on its project.
    let elsewhere = project("local", "/fixture/two/Project");
    open_page(&mut rt, &elsewhere, false);
    let settled = |s: &Shell| {
        matches!(
            s.live.as_ref().unwrap().client.submissions()[0].state,
            State::Settled(_)
        ) && s
            .dashboard
            .portfolio
            .iter()
            .any(|row| row.host == "studio" && row.project_lead)
    };
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    while !read(&mut rt, settled) {
        rt.update(|s, tx| {
            s.poll(0.0, tx);
        });
        assert!(std::time::Instant::now() < deadline, "never settled");
        std::thread::yield_now();
    }
    rt.frame(0.0);
    assert_eq!(
        selection(&mut rt),
        Selection::Project(elsewhere.clone(), false)
    );
    assert!(read(&mut rt, |s| s.provisional_projects().is_empty()));
    assert!(read(&mut rt, |s| s.sidebar_projects().iter().any(
        |(scope, _)| scope.project().is_some_and(|p| p.host == "studio")
    )));
}

#[test]
fn new_effort_asks_for_harnesses_again_when_the_owner_left_before_answering() {
    let fixture = Fixture::new("agents");
    let mut plan = plan("failed", "missing");
    plan["catalog_exit"] = true.into();
    let mut rt = fixture.launch(&fixture.state("first"), &["local"], &plan);
    ready(&mut rt);
    let page = Selection::NewEffort(Some(project("local", ROOT)));
    rt.update(|s, tx| s.open_provision_page(page, tx));
    pump(&mut rt, "the harness the returned owner offers", |nodes| {
        node(nodes, "new-effort-harness:fixture-codex").is_some()
    });
    assert_eq!(fixture.count("harness.catalog"), 1);
}

#[test]
fn an_inspection_from_an_earlier_visit_never_launches() {
    let fixture = Fixture::new("rapid");
    let mut rt = fixture.launch(
        &fixture.state("first"),
        &["local"],
        &plan("uncertain", "missing"),
    );
    ready(&mut rt);
    let own = project("local", ROOT);
    open_page(&mut rt, &own, true);
    rt.update(|s, tx| {
        s.start_project_lead(own.clone());
        let request = s.provision.inspection.as_ref().unwrap().0;
        // Away and back before the owner answers.
        s.open_provision_page(Selection::Project(own.clone(), false), tx);
        s.open_provision_page(Selection::Project(own.clone(), true), tx);
        s.provision.read_reply(&Reply::Inspected {
            request,
            key: own.key.clone(),
            root: Some(own.root.clone()),
            selected: Some(own.root.clone()),
        });
        s.poll_provision(tx);
        assert!(!s.provision_busy());
    });
    assert!(read(&mut rt, |s| s
        .live
        .as_ref()
        .unwrap()
        .client
        .submissions()
        .is_empty()));
}

#[test]
fn a_retired_worker_and_an_absent_owner_keep_the_draft_without_choosing_a_sibling() {
    let fixture = Fixture::new("retired");
    let mut rt = fixture.launch(
        &fixture.state("first"),
        &["local"],
        &plan("failed", "missing"),
    );
    ready(&mut rt);
    let worker = Target::worker("local", "Atlas", "block:worker");
    rt.update(|s, tx| s.open(worker.clone(), tx));
    pump(&mut rt, "the worker", |nodes| {
        node(nodes, &worker.key("composer")).is_some()
    });
    let board = |rt: &mut Runtime<Shell>, ids: &[&str]| {
        let workers = ids.iter().map(|id| WorkerRow {
            id: id.to_string(),
            name: "Worker".into(),
            state: "idle".into(),
            accepted: false,
            unfinished: false,
            reported_done: None,
            since: None,
            role: Some("agent".into()),
            harness: None,
            transcript: true,
            cwd: None,
        });
        let rows = Rows {
            workers: workers.collect(),
            inbox: vec![],
            board: Value::Null,
        };
        rt.update(|s, _| {
            s.apply(vec![Update::Workers {
                host: "local".into(),
                session: "Atlas".into(),
                rows,
            }])
        });
        rt.frame(0.0);
    };
    let host = |rt: &mut Runtime<Shell>, status: HostStatus| {
        rt.update(|s, _| {
            s.apply(vec![Update::Host {
                host: "local".into(),
                status,
            }])
        });
        rt.frame(0.0);
    };
    board(&mut rt, &["block:worker", "block:sibling"]);
    act(&mut rt, &worker.key("composer"), Action::Focus);
    rt.paste("Keep my draft");
    rt.frame(0.0);
    let sibling = Target::worker("local", "Atlas", "block:sibling");
    let status =
        |rt: &Runtime<Shell>| node(&tree(rt), "conversation-status").unwrap()["name"].clone();

    board(&mut rt, &["block:sibling"]);
    assert_eq!(status(&rt), "worker-not-found");
    assert!(node(&tree(&rt), &sibling.key("composer")).is_none());
    host(&mut rt, HostStatus::Disconnected);
    assert_eq!(status(&rt), "host-unavailable");
    host(&mut rt, HostStatus::Ready);
    board(&mut rt, &["block:sibling", "block:worker"]);
    assert_eq!(
        node(&tree(&rt), &worker.key("composer")).unwrap()["value"],
        "Keep my draft"
    );
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(worker)
    );
}

#[test]
fn a_request_the_owner_last_called_running_cannot_be_dismissed_after_a_lost_lookup() {
    let fixture = Fixture::new("running");
    let mut plan = plan("exit", "");
    plan["lookup"] = json!(["in_progress", "exit"]);
    let mut rt = fixture.launch(&fixture.state("first"), &["local"], &plan);
    start(&mut rt, "provision-receipt");
    for state in [State::Pending, State::CheckReceipt] {
        pump(&mut rt, "the owner can be asked", |nodes| {
            node(nodes, "provision-receipt").is_some_and(|n| !has_state(&n, "disabled"))
        });
        act(&mut rt, "provision-receipt", Action::Click);
        pump(&mut rt, "the owner's answer, or its loss", |nodes| {
            node(nodes, "provision-receipt").is_some()
        });
        assert_eq!(submissions(&mut rt)[0].state, state);
        assert!(node(&tree(&rt), "provision-dismiss").is_none(), "{state:?}");
    }
}

#[test]
fn an_unresolved_request_holds_back_only_its_own_target() {
    let fixture = Fixture::new("unrelated");
    let mut rt = fixture.launch(
        &fixture.state("first"),
        &["local"],
        &plan("uncertain", "missing"),
    );
    start(&mut rt, "provision-receipt");
    let other = project("local", "/fixture/two/Project");
    open_page(&mut rt, &other, true);
    let nodes = tree(&rt);
    // The other project says nothing about it, and can still get its Team Lead.
    for key in ["provision-status", "provision-receipt", "provision-dismiss"] {
        assert!(node(&nodes, key).is_none(), "{key}");
    }
    act(&mut rt, "project-lead-start", Action::Click);
    pump(&mut rt, "its own request", |nodes| {
        node(nodes, "provision-receipt").is_some()
    });
    assert_eq!(fixture.count("project.lead.open"), 2);
    assert_eq!(
        node(&tree(&rt), "provision-subject").unwrap()["name"],
        "Team Lead for /fixture/two/Project on This Mac"
    );

    // So can an effort. Its own unresolved request then stays on its page.
    let page = Selection::NewEffort(Some(other.clone()));
    rt.update(|s, tx| s.open_provision_page(page.clone(), tx));
    rt.frame(0.0);
    assert!(node(&tree(&rt), "provision-receipt").is_none());
    act(&mut rt, "new-effort-name", Action::Focus);
    rt.paste("Payments v2");
    rt.frame(0.0);
    act(&mut rt, "new-effort-start", Action::Click);
    pump(&mut rt, "the effort's request", |nodes| {
        node(nodes, "provision-receipt").is_some()
    });
    open_page(&mut rt, &project("local", ROOT), true);
    act(&mut rt, "provision-dismiss", Action::Click);
    act(&mut rt, "project-lead-start", Action::Click);
    pump(&mut rt, "a third project launch", |nodes| {
        node(nodes, "provision-receipt").is_some()
    });
    rt.update(|s, tx| s.open_provision_page(page, tx));
    rt.frame(0.0);
    assert_eq!(
        node(&tree(&rt), "provision-subject").unwrap()["name"],
        "New effort Payments v2 on This Mac"
    );
    // The same name again, however it is typed, only returns to that request.
    rt.update(|s, _| s.provision.form.name = rune::TextEdit::new("payments-v2"));
    rt.frame(0.0);
    act(&mut rt, "new-effort-start", Action::Click);
    pump(&mut rt, "the original request", |nodes| {
        node(nodes, "provision-receipt").is_some()
    });
    assert_eq!(fixture.count("effort.create"), 1);
}

#[test]
fn a_receipt_checked_from_another_page_opens_the_team_lead_there() {
    let fixture = Fixture::new("elsewhere");
    let mut rt = fixture.launch(
        &fixture.state("first"),
        &["local"],
        &plan("uncertain", "complete"),
    );
    start(&mut rt, "provision-receipt");
    rt.update(|s, tx| s.open(Target::worker("local", "Atlas", "block:worker"), tx));
    rt.frame(0.0);
    act(&mut rt, "provision-receipt", Action::Click);
    let lead = Target::worker("local", "Fixture lead", "block:lead");
    pump(&mut rt, "the confirmed Team Lead", |nodes| {
        node(nodes, &lead.key("composer")).is_some()
    });
}

#[test]
fn an_uncertain_add_project_is_recovered_from_its_projects_page() {
    let fixture = Fixture::new("add");
    let mut rt = fixture.launch(
        &fixture.state("first"),
        &["local"],
        &plan("uncertain", "complete"),
    );
    ready(&mut rt);
    let path = format!("{ROOT}/nested");
    let folder = |purpose: &str| crate::model::encode_key(purpose, ["local", path.as_str()]);
    act(&mut rt, "project-scope", Action::Click);
    act(&mut rt, "sidebar-scope-add-project", Action::Click);
    pump(&mut rt, "the folder picker", |nodes| {
        node(nodes, "add-project-native-choose").is_some()
    });
    act(&mut rt, "add-project-native-choose", Action::Click);
    rt.resolve_file_dialog(Some(path.clone().into())).unwrap();
    rt.frame(0.0);
    act(&mut rt, &folder("add-project-confirm"), Action::Click);
    pump(&mut rt, "the owning project's review", |nodes| {
        node(nodes, &folder("add-project-confirm-owner")).is_some()
    });
    act(&mut rt, &folder("add-project-confirm-owner"), Action::Click);
    pump(&mut rt, "an uncertain outcome", |nodes| {
        node(nodes, "provision-receipt").is_some()
    });

    rt.update(|s, tx| s.open(Target::worker("local", "Atlas", "block:worker"), tx));
    rt.frame(0.0);
    act(&mut rt, "project-scope", Action::Click);
    act(&mut rt, &option("local", ROOT), Action::Click);
    act(&mut rt, "provision-receipt", Action::Click);
    let lead = Target::worker("local", "Fixture lead", "block:lead");
    pump(&mut rt, "the added project's Team Lead", |nodes| {
        node(nodes, &lead.key("composer")).is_some()
    });
    assert_eq!(fixture.count("project.lead.open"), 1);
    assert!(read(&mut rt, |s| s.provision.add_outcome.is_none()));
}

#[test]
fn a_dismissed_failure_takes_its_earlier_attempts_with_it() {
    let fixture = Fixture::new("attempts");
    let plan = plan("failed", "missing");
    let mut rt = fixture.launch(&fixture.state("first"), &["local"], &plan);
    start(&mut rt, "provision-error");
    act(&mut rt, "project-lead-start", Action::Click);
    pump(&mut rt, "the second failure", |nodes| {
        node(nodes, "provision-error").is_some()
    });
    assert_eq!(submissions(&mut rt).len(), 2);
    act(&mut rt, "provision-dismiss", Action::Click);
    assert!(node(&tree(&rt), "provision-error").is_none());
    assert!(read(&mut rt, |s| s.provisional_projects().is_empty()));

    // `useLeadRecovery` holds a failure in memory, so neither client has one after a relaunch.
    act(&mut rt, "project-lead-start", Action::Click);
    pump(&mut rt, "a third failure", |nodes| {
        node(nodes, "provision-error").is_some()
    });
    // A finished request leaves the journal on its writer thread, after the window shows it.
    let journal = fixture.state("first").join("requests.json");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while std::fs::read_to_string(&journal)
        .unwrap()
        .contains("project.lead.open")
    {
        assert!(std::time::Instant::now() < deadline, "still journaled");
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    drop(rt);
    let mut rt = fixture.relaunch(&["local"], &plan);
    assert!(read(&mut rt, |s| s.provisional_projects().is_empty()));
}

#[test]
fn a_failure_in_a_listed_project_does_not_outlive_the_project() {
    let fixture = Fixture::new("listed");
    let mut plan = plan("failed", "missing");
    plan["rows"][0]["projectKey"] = key("local", ROOT).into();
    let mut rt = fixture.launch(&fixture.state("first"), &["local"], &plan);
    start(&mut rt, "provision-error");
    list(&mut rt, vec![]);
    assert!(read(&mut rt, |s| s.sidebar_projects().is_empty()));
}

#[test]
fn a_removed_peers_request_can_be_dismissed_once_the_saved_connections_are_known() {
    let dismissible = |rt: &mut Runtime<Shell>| {
        rt.frame(0.0);
        let nodes = tree(rt);
        assert!(node(&nodes, "provision-receipt").is_some());
        node(&nodes, "provision-dismiss").is_some()
    };
    // The app starts with an empty status list, or with none when it could not be read.
    for listed in [None, Some(Default::default())] {
        for answer in ["hold", "ready"] {
            let fixture = Fixture::new(&format!("removed-{answer}-{}", listed.is_some()));
            journaled(&fixture, &"8".repeat(64));
            let mut plan = plan("failed", "missing");
            plan["connections"] = answer.into();
            // Its only peer was removed before this launch.
            let mut rt = fixture.launch(&fixture.state("first"), &["local"], &plan);
            rt.update(|s, _| {
                let live = s.live.as_mut().unwrap();
                live.connections = listed.clone();
                live.client.enable_fixture_editor();
            });
            ready(&mut rt);
            open_page(&mut rt, &project("studio", ROOT), true);
            if answer == "hold" {
                assert!(!dismissible(&mut rt), "still loading");
                for (inventory, removed) in [
                    (Inventory::Unavailable, false),
                    (inventory(&[("studio", true)]), false),
                    (inventory(&[("studio", false)]), true),
                    (Inventory::Unavailable, false),
                ] {
                    rt.update(|s, _| s.apply(vec![Update::ConnectionInventory(inventory.clone())]));
                    assert_eq!(dismissible(&mut rt), removed, "{inventory:?}");
                }
                continue;
            }
            pump(&mut rt, "the empty list", |nodes| {
                node(nodes, "provision-dismiss").is_some()
            });
            act(&mut rt, "provision-dismiss", Action::Click);
            assert!(submissions(&mut rt).is_empty());
            assert_eq!(fixture.count("provisioning.lookup"), 0);
        }
    }
}

#[test]
fn only_an_owners_answer_that_settles_nothing_offers_dismiss() {
    // Each lookup in turn, and whether the request can be let go after it.
    for (name, steps) in [
        ("no-effort", vec![("no_effort", true)]),
        (
            "error",
            vec![
                ("error:unavailable", false),
                ("error:host_failed", true),
                ("error:busy", false),
                ("error:operation_failed", true),
                ("exit", false),
            ],
        ),
        (
            "running",
            vec![("in_progress", false), ("error:host_failed", false)],
        ),
    ] {
        let fixture = Fixture::new(&format!("answers-{name}"));
        let mut plan = plan("exit", "");
        plan["lookup"] = steps.iter().map(|(lookup, _)| *lookup).collect();
        let mut rt = fixture.launch(&fixture.state("first"), &["local"], &plan);
        start(&mut rt, "provision-receipt");
        for (lookup, dismiss) in steps {
            pump(&mut rt, "the owner can be asked", |nodes| {
                node(nodes, "provision-receipt").is_some_and(|n| !has_state(&n, "disabled"))
            });
            act(&mut rt, "provision-receipt", Action::Click);
            pump(&mut rt, "the owner's answer, or its loss", |nodes| {
                node(nodes, "provision-receipt").is_some()
            });
            let offered = node(&tree(&rt), "provision-dismiss").is_some();
            assert_eq!(offered, dismiss, "{name}: {lookup}");
        }
        assert_eq!(fixture.count("project.lead.open"), 1);
    }
}
