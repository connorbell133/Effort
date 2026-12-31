use std::sync::Arc;

use rune::Runtime;
use rune::a11y::Action;
use serde_json::{Value, json};

use super::*;
use crate::tests::{act, has_state, node, press, pump, read, rect, tree, window_sized};

const RELAY: &str = include_str!("../../../../tests/fixtures/rune/assign-project-relay.py");
const BEACON: &str = r#"["local","/fixture/beacon"]"#;
const ATLAS: &str = r#"["local","/fixture/atlas"]"#;

fn loose(host: &str) -> Target {
    Target::session(host, "Loose")
}

fn window(mode: &str, hosts: &[&str]) -> Runtime<Shell> {
    let mut rt = window_sized((1280.0, 900.0));
    let links = hosts
        .iter()
        .map(|host| {
            let command = ["python3", "-c", RELAY, host, mode];
            ((*host).to_owned(), command.map(str::to_owned).to_vec())
        })
        .collect();
    rt.update(|s, _| {
        s.connect(links, Arc::new(|| {}));
        s.sidebar.scope = Some(Scope::Other);
    });
    for host in hosts {
        let target = loose(host);
        pump(&mut rt, "the unassigned effort", |nodes| {
            node(nodes, &target.key("session")).is_some()
        });
        rt.update(|s, tx| s.open(target, tx));
        rt.frame(0.0);
    }
    rt
}

fn clickable(node: &Value) -> bool {
    node["actions"]
        .as_array()
        .is_some_and(|actions| actions.iter().any(|action| action == "click"))
}

fn submissions(rt: &mut Runtime<Shell>) -> Vec<Submission> {
    read(rt, |s| {
        s.live.as_ref().unwrap().client.submissions().to_vec()
    })
}

fn shown(rt: &Runtime<Shell>, key: &str) -> Value {
    node(&tree(rt), key).unwrap_or_else(|| panic!("{key} is not shown"))
}

fn option(project: &str) -> String {
    option_key(&loose("local"), project)
}

/// Opens the dialog and chooses the second of two projects with one name.
fn choose(rt: &mut Runtime<Shell>) -> String {
    act(rt, &loose("local").key("assign-project"), Action::Click);
    let beacon = option(BEACON);
    pump(rt, "the owner's projects", |nodes| {
        node(nodes, &beacon).is_some()
    });
    let confirm = loose("local").key("assign-project-confirm");
    assert!(!clickable(&shown(rt, &confirm)), "nothing is preselected");
    act(rt, &beacon, Action::Click);
    confirm
}

#[test]
fn an_explicit_choice_assigns_once_and_regroups_the_effort() {
    let mut rt = window("complete", &["local"]);
    let target = loose("local");
    let confirm = choose(&mut rt);
    let (atlas, beacon) = (shown(&rt, &option(ATLAS)), shown(&rt, &option(BEACON)));
    assert_eq!(
        atlas["name"], beacon["name"],
        "names repeat, targets do not"
    );
    assert!(has_state(&beacon, "checked") && !has_state(&atlas, "checked"));
    let button = shown(&rt, &confirm);
    assert_eq!(
        button["description"],
        "Assign the Loose effort (session:loose-test) on This Mac to Fixture at /fixture/beacon. Its session, worktrees and history stay as they are."
    );
    let effect = shown(&rt, "assign-project-effect").to_string();
    for line in [
        "Workers started later in Loose use Fixture's profiles and checkout policy.",
        "Changes for Loose: default: backend → ui, profiles.p0.model: not set → opus, profiles.p1.model: not set → opus, profiles.p2.model: not set → opus and 2 more.",
        "No longer used: profiles.orchestrator.model.",
        "Checkout policy: max_checkouts: 0 → 2.",
        "Fixture takes these from Loose, for every effort in it: profiles.api.model.",
    ] {
        assert!(effect.contains(line), "{line} is not in {effect}");
    }
    let popup = rect(&rt, "assign-project");
    let footer = rect(&rt, &confirm);
    assert!((popup[0] + popup[2] / 2.0 - 640.0).abs() < 1.0);
    assert!(footer[1] + footer[3] <= popup[1] + popup[3]);

    assert!(submissions(&mut rt).is_empty(), "choosing sends nothing");
    act(&mut rt, &confirm, Action::Click);
    let session = target.key("session");
    pump(&mut rt, "the effort in its project", |nodes| {
        node(nodes, "assign-project").is_none() && node(nodes, &session).is_some()
    });
    let (scope, project) = read(&mut rt, |s| {
        (
            s.sidebar.scope.clone(),
            s.dashboard.listing(&target).and_then(|r| r.project.clone()),
        )
    });
    assert_eq!(project.as_deref(), Some(BEACON));
    assert!(
        matches!(scope, Some(Scope::Project { host, key }) if host == "local" && key == BEACON)
    );
    assert!(node(&tree(&rt), &target.key("assign-project")).is_none());
    let sent = submissions(&mut rt);
    assert_eq!(sent.len(), 1);
    assert_eq!(
        sent[0].params,
        json!({"effort":"Loose","session":"session:loose-test","project":BEACON})
    );
}

#[test]
fn an_unconfirmed_assignment_is_only_looked_up_even_after_the_window_forgets_it() {
    let mut rt = window("uncertain", &["local"]);
    let target = loose("local");
    let confirm = choose(&mut rt);
    act(&mut rt, &confirm, Action::Click);
    let receipt = target.key("assign-project-receipt");
    pump(&mut rt, "the receipt check", |nodes| {
        node(nodes, &receipt).is_some()
    });
    assert!(!clickable(&shown(&rt, &confirm)));
    rt.update(|s, _| s.confirm_assign(&target, BEACON));
    assert_eq!(submissions(&mut rt).len(), 1, "it is never sent again");

    // As after a restart: only the journal remembers the request.
    rt.update(|s, _| s.provision.assign = Assign::default());
    rt.frame(0.0);
    let row = target.key("assign-project");
    assert_eq!(shown(&rt, &row)["name"], "Assignment unconfirmed…");
    act(&mut rt, &row, Action::Click);
    pump(&mut rt, "the same request", |nodes| {
        node(nodes, &receipt).is_some_and(|n| clickable(&n))
    });
    act(&mut rt, &receipt, Action::Click);
    pump(&mut rt, "the receipt to settle it", |nodes| {
        node(nodes, "assign-project").is_none()
    });
    let project = |s: &Shell| {
        s.dashboard
            .listing(&loose("local"))
            .and_then(|r| r.project.clone())
    };
    let session = target.key("session");
    pump(&mut rt, "the regrouped effort", |nodes| {
        node(nodes, &session).is_some()
    });
    assert_eq!(read(&mut rt, project).as_deref(), Some(BEACON));
    assert_eq!(submissions(&mut rt).len(), 1);
}

#[test]
fn a_request_the_owner_never_recorded_needs_a_deliberate_discard() {
    let mut rt = window("missing", &["local"]);
    let target = loose("local");
    let confirm = choose(&mut rt);
    act(&mut rt, &confirm, Action::Click);
    let receipt = target.key("assign-project-receipt");
    let discard = target.key("assign-project-discard");
    pump(&mut rt, "the receipt check", |nodes| {
        node(nodes, &receipt).is_some()
    });
    assert!(
        node(&tree(&rt), &discard).is_none(),
        "check before discarding"
    );
    act(&mut rt, &receipt, Action::Click);
    pump(&mut rt, "no receipt", |nodes| {
        node(nodes, &discard).is_some()
    });
    act(&mut rt, &discard, Action::Click);
    assert!(submissions(&mut rt).is_empty());
    pump(&mut rt, "a fresh read", |nodes| {
        node(nodes, &confirm).is_some_and(|n| clickable(&n))
    });
    act(&mut rt, &confirm, Action::Click);
    pump(&mut rt, "the second, separate request", |nodes| {
        node(nodes, "assign-project").is_none()
    });
}

#[test]
fn a_conflict_shows_the_owners_reason_and_waits_for_another_decision() {
    let mut rt = window("conflict", &["local"]);
    let confirm = choose(&mut rt);
    act(&mut rt, &confirm, Action::Click);
    pump(&mut rt, "the refusal and a fresh revision", |nodes| {
        node(nodes, "assign-project-error").is_some()
            && node(nodes, &confirm).is_some_and(|n| clickable(&n))
    });
    assert!(
        shown(&rt, "assign-project-error")
            .to_string()
            .contains("changed after it was shown")
    );
    assert_eq!(submissions(&mut rt).len(), 1, "the refusal is not retried");
    act(&mut rt, &confirm, Action::Click);
    pump(&mut rt, "the new decision", |nodes| {
        node(nodes, "assign-project").is_none()
    });
    assert_eq!(submissions(&mut rt).len(), 2);
}

#[test]
fn a_receipt_for_another_project_never_counts_as_this_assignment() {
    let mut rt = window("wrong-project", &["local"]);
    let target = loose("local");
    let confirm = choose(&mut rt);
    act(&mut rt, &confirm, Action::Click);
    let discard = target.key("assign-project-discard");
    pump(&mut rt, "the mismatch", |nodes| {
        node(nodes, &discard).is_some()
    });
    assert_eq!(submissions(&mut rt)[0].state, State::InspectTarget);
}

#[test]
fn a_stale_selection_and_a_lost_session_cannot_be_confirmed() {
    let mut rt = window("complete", &["local"]);
    let target = loose("local");
    choose(&mut rt);
    // A press drawn for one project must not confirm another chosen since.
    rt.update(|s, _| s.confirm_assign(&target, ATLAS));
    assert!(submissions(&mut rt).is_empty());
    // The effort joined a project elsewhere while the dialog was open.
    rt.update(|s, _| {
        for row in &mut s.dashboard.portfolio {
            if row.name == "Loose" {
                row.project = Some(ATLAS.into());
            }
        }
        s.confirm_assign(&target, BEACON);
    });
    assert!(submissions(&mut rt).is_empty());

    let mut rt = window("recreated", &["local"]);
    act(&mut rt, &target.key("assign-project"), Action::Click);
    pump(&mut rt, "the owner's refusal", |nodes| {
        node(nodes, "assign-project-problem").is_some()
    });
    assert!(node(&tree(&rt), &option(BEACON)).is_none());
    assert!(node(&tree(&rt), "assign-project-empty").is_none());
    assert!(!clickable(&shown(
        &rt,
        &target.key("assign-project-confirm")
    )));
}

#[test]
fn older_owners_and_other_hosts_explain_the_unavailable_control() {
    let mut rt = window("old-engine", &["local"]);
    let target = loose("local");
    let row = shown(&rt, &target.key("assign-project"));
    assert!(!clickable(&row));
    assert!(
        row["description"]
            .as_str()
            .unwrap()
            .contains("older than this action")
    );
    rt.update(|s, tx| s.open_assign(target.clone(), tx));
    rt.frame(0.0);
    assert!(node(&tree(&rt), "assign-project").is_none());

    // Two hosts with the same names: each control names its own, and only the local one acts.
    let mut rt = window("complete", &["studio", "local"]);
    let remote = shown(&rt, &loose("studio").key("assign-project"));
    assert!(!clickable(&remote));
    assert!(
        remote["description"]
            .as_str()
            .unwrap()
            .contains("on the host that owns this effort")
    );
    assert!(clickable(&shown(&rt, &target.key("assign-project"))));
    let confirm = choose(&mut rt);
    act(&mut rt, &confirm, Action::Click);
    pump(&mut rt, "the local assignment", |nodes| {
        node(nodes, "assign-project").is_none()
    });
    let session = target.key("session");
    pump(&mut rt, "the regrouped effort", |nodes| {
        node(nodes, &session).is_some()
    });
    assert!(read(&mut rt, |s| s
        .dashboard
        .listing(&loose("studio"))
        .unwrap()
        .project
        .is_none()));
}

#[test]
fn escape_closes_without_sending_and_returns_focus_to_the_row() {
    let mut rt = window("complete", &["local"]);
    choose(&mut rt);
    press(&mut rt, Key::Escape);
    rt.frame(0.0);
    assert!(node(&tree(&rt), "assign-project").is_none());
    assert!(submissions(&mut rt).is_empty());
    let row = loose("local").key("assign-project");
    assert!(has_state(&shown(&rt, &row), "focused"));
}

#[test]
fn a_project_whose_settings_would_conflict_is_disabled_with_the_owners_reason() {
    let mut rt = window("settings-conflict", &["local"]);
    let target = loose("local");
    let confirm = choose(&mut rt);
    let atlas = shown(&rt, &option(ATLAS));
    assert!(!clickable(&atlas));
    let described = atlas["description"].as_str().unwrap();
    assert!(
        described.contains("burst.default (Atlas, Loose)"),
        "{described}"
    );
    let (refused, open) = (rect(&rt, &option(ATLAS)), rect(&rt, &option(BEACON)));
    assert!(
        open[1] - (refused[1] + refused[3]) > 12.0,
        "the reason shows between the options"
    );
    assert!(
        clickable(&shown(&rt, &confirm)),
        "the other project stays available"
    );
    // Even a forced choice of the refused project sends nothing.
    rt.update(|s, _| {
        s.provision.assign.dialog.as_mut().unwrap().chosen = Some(ATLAS.into());
        s.confirm_assign(&target, ATLAS);
    });
    assert!(submissions(&mut rt).is_empty());
}

#[test]
fn an_effort_that_changes_no_setting_is_still_told_what_its_workers_will_use() {
    let mut rt = window("no-effect", &["local"]);
    choose(&mut rt);
    let effect = shown(&rt, "assign-project-effect").to_string();
    assert!(effect.contains("Workers started later in Loose use Fixture's profiles"));
    assert!(effect.contains("Those match what Loose uses now."));
}

#[test]
fn an_unconfirmed_request_stays_recoverable_after_the_portfolio_shows_its_project() {
    let mut rt = window("uncertain-shown", &["local"]);
    let target = loose("local");
    let confirm = choose(&mut rt);
    act(&mut rt, &confirm, Action::Click);
    let receipt = target.key("assign-project-receipt");
    pump(&mut rt, "the receipt check", |nodes| {
        node(nodes, &receipt).is_some()
    });
    press(&mut rt, Key::Escape);
    rt.update(|s, _| {
        s.live.as_mut().unwrap().client.refresh_portfolio("local");
        s.sidebar.scope = Some(Scope::Project {
            host: "local".into(),
            key: BEACON.into(),
        });
    });
    let session = target.key("session");
    pump(&mut rt, "the effort in its project", |nodes| {
        node(nodes, &session).is_some()
    });
    let row = target.key("assign-project");
    assert_eq!(shown(&rt, &row)["name"], "Assignment unconfirmed…");
    act(&mut rt, &row, Action::Click);
    pump(&mut rt, "the receipt check again", |nodes| {
        node(nodes, &receipt).is_some_and(|n| clickable(&n))
    });
    act(&mut rt, &receipt, Action::Click);
    pump(&mut rt, "the settled request", |nodes| {
        node(nodes, "assign-project").is_none() && node(nodes, &row).is_none()
    });
    assert!(submissions(&mut rt)[0].state.finished());
}

#[test]
fn an_unconfirmed_request_outlives_its_efforts_row() {
    let mut rt = window("uncertain-gone", &["local"]);
    let target = loose("local");
    let confirm = choose(&mut rt);
    act(&mut rt, &confirm, Action::Click);
    let receipt = target.key("assign-project-receipt");
    pump(&mut rt, "the receipt check", |nodes| {
        node(nodes, &receipt).is_some()
    });
    press(&mut rt, Key::Escape);
    rt.update(|s, _| {
        let _ = s.live.as_mut().unwrap().client.refresh_portfolio("local");
    });
    let session = target.key("session");
    pump(&mut rt, "the effort to go", |nodes| {
        node(nodes, &session).is_none()
    });
    let row = target.key("assign-project");
    assert_eq!(shown(&rt, &row)["name"], "Loose: assignment unconfirmed…");
    act(&mut rt, &row, Action::Click);
    pump(&mut rt, "the receipt check again", |nodes| {
        node(nodes, &receipt).is_some_and(|n| clickable(&n))
    });
    act(&mut rt, &receipt, Action::Click);
    pump(&mut rt, "the settled request", |nodes| {
        node(nodes, "assign-project").is_none() && node(nodes, &row).is_none()
    });
}

/// The effort's config went while its Rex session kept running, so the portfolio lists a plain
/// session of the same name.
fn unconfirmed_under_a_plain_session(mode: &str) -> Runtime<Shell> {
    let mut rt = window(mode, &["local"]);
    let target = loose("local");
    let confirm = choose(&mut rt);
    act(&mut rt, &confirm, Action::Click);
    let receipt = target.key("assign-project-receipt");
    pump(&mut rt, "the receipt check", |nodes| {
        node(nodes, &receipt).is_some()
    });
    assert!(node(&tree(&rt), &target.key("assign-project-discard")).is_none());
    press(&mut rt, Key::Escape);
    rt.update(|s, _| {
        let updates = s.live.as_mut().unwrap().client.refresh_portfolio("local");
        s.apply(updates);
    });
    let start = std::time::Instant::now();
    while !read(&mut rt, |s| {
        s.nav
            .session("local", "Loose")
            .is_some_and(|session| session.kind == SessionKind::Plain)
    }) {
        assert!(start.elapsed().as_secs() < 20, "never listed as plain");
        pump(&mut rt, "a poll", |_| true);
    }
    rt.frame(0.0);
    let row = target.key("assign-project");
    assert_eq!(shown(&rt, &row)["name"], "Assignment unconfirmed…");
    assert!(node(&tree(&rt), &target.key("make-effort")).is_none());
    act(&mut rt, &row, Action::Click);
    pump(&mut rt, "the receipt check again", |nodes| {
        node(nodes, &receipt).is_some_and(|n| clickable(&n))
    });
    act(&mut rt, &receipt, Action::Click);
    rt
}

#[test]
fn an_unconfirmed_request_stays_recoverable_when_its_effort_becomes_a_plain_session() {
    let mut rt = unconfirmed_under_a_plain_session("uncertain-plain");
    pump(&mut rt, "the settled request", |nodes| {
        node(nodes, "assign-project").is_none()
            && node(nodes, &loose("local").key("assign-project")).is_none()
    });
    assert!(submissions(&mut rt)[0].state.finished());
    assert!(
        read(&mut rt, |s| matches!(s.sidebar.scope, Some(Scope::Other))),
        "the sidebar stays where the plain session is"
    );
    let said = shown(&rt, "provision-error").to_string();
    assert!(said.contains("Loose is no longer an effort"), "{said}");
    shown(&rt, &loose("local").key("make-effort"));

    // Made an effort again, it has no project and no assignment on its way.
    rt.update(|s, _| {
        let updates = s.live.as_mut().unwrap().client.refresh_portfolio("local");
        s.apply(updates);
    });
    let row = loose("local").key("assign-project");
    pump(&mut rt, "the new effort", |nodes| {
        node(nodes, &row).is_some()
    });
    assert_eq!(shown(&rt, &row)["name"], "Assign to project…");
    assert!(clickable(&shown(&rt, &row)));
}

#[test]
fn a_confirmed_assignment_is_forgotten_once_its_session_lists_as_plain() {
    let row = |effort| crate::engine::SessionRow {
        id: "Loose".into(),
        label: None,
        effort,
        live: true,
        project: None,
        project_name: None,
        last_activity: None,
        project_lead: false,
        project_lead_generation: 0,
        signals: Default::default(),
    };
    let mut assign = Assign::default();
    let confirmed = Confirmed {
        refreshes: 0,
        at: None,
    };
    assign.confirmed.insert(loose("local"), confirmed);
    assign.observe_portfolio("local", &[row(true)]);
    assert!(assign.confirmed.contains_key(&loose("local")));
    assign.observe_portfolio("local", &[row(false)]);
    assert!(assign.confirmed.is_empty());
}

#[test]
fn a_receipt_the_owner_will_never_settle_can_be_discarded_once_it_was_looked_up() {
    let mut rt = unconfirmed_under_a_plain_session("never-settled");
    let discard = loose("local").key("assign-project-discard");
    pump(&mut rt, "the discard", |nodes| {
        node(nodes, &discard).is_some()
    });
    let status = shown(&rt, "assign-project-status").to_string();
    assert!(
        status.contains("Synthetic crash. ") && status.contains("discard the request"),
        "{status}"
    );
    act(&mut rt, &discard, Action::Click);
    assert!(submissions(&mut rt).is_empty());
    press(&mut rt, Key::Escape);
    rt.frame(0.0);
    assert!(node(&tree(&rt), &loose("local").key("assign-project")).is_none());
    shown(&rt, &loose("local").key("make-effort"));
}

#[test]
fn a_request_whose_receipt_the_owner_cannot_read_can_be_discarded() {
    let mut rt = window("uncertain-lookup-fails", &["local"]);
    let target = loose("local");
    let confirm = choose(&mut rt);
    act(&mut rt, &confirm, Action::Click);
    let receipt = target.key("assign-project-receipt");
    let discard = target.key("assign-project-discard");
    pump(&mut rt, "the receipt check", |nodes| {
        node(nodes, &receipt).is_some()
    });
    let status = shown(&rt, "assign-project-status").to_string();
    assert!(
        status.contains("Synthetic missing confirmation. ") && !status.contains("iscard"),
        "{status}"
    );
    assert!(node(&tree(&rt), &discard).is_none());
    act(&mut rt, &receipt, Action::Click);
    pump(&mut rt, "the discard", |nodes| {
        node(nodes, &discard).is_some()
    });
    let status = shown(&rt, "assign-project-status").to_string();
    assert!(status.contains("discard the request"), "{status}");
    act(&mut rt, &discard, Action::Click);
    assert!(submissions(&mut rt).is_empty());
    pump(&mut rt, "a fresh read", |nodes| {
        node(nodes, "assign-project-problem").is_some() && node(nodes, &receipt).is_none()
    });
}
