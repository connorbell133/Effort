//! What an effort's sidebar row says is waiting (`effortAttentionSummary`, `attentionStatus`).

use super::*;

const PROJECT: &str = r#"["local","/fixture/app"]"#;

fn item(id: &str, kind: InboxKind, actionable: bool) -> InboxItem {
    InboxItem {
        id: id.into(),
        kind,
        block: Some("a".into()),
        generation: Some("1".into()),
        title: id.into(),
        text: id.into(),
        actionable,
    }
}

fn effort(rt: &mut Runtime<Shell>, inbox: Vec<InboxItem>, problems: &[&str], lead: bool) {
    rt.update(|s, _| {
        let session = s
            .nav
            .sessions
            .iter_mut()
            .find(|session| session.host == "local" && session.id == "atlas")
            .unwrap();
        session.inbox = inbox;
        let home = s
            .dashboard
            .homes
            .get_mut(&("local".into(), "atlas".into()))
            .unwrap();
        home.orchestrator = lead.then(|| "a".into());
        s.dashboard.listed(
            "local",
            &[engine::SessionRow {
                id: "atlas".into(),
                label: Some("Atlas".into()),
                effort: true,
                live: true,
                project: Some(PROJECT.into()),
                project_name: Some("App".into()),
                last_activity: None,
                project_lead: lead,
                project_lead_generation: 1,
                signals: engine::ProjectSignals {
                    problems: problems.iter().map(|p| (*p).to_owned()).collect(),
                    ..Default::default()
                },
            }],
        );
        s.sidebar.scope = Some(crate::sidebar::Scope::Project {
            host: "local".into(),
            key: PROJECT.into(),
        });
    });
    rt.frame(0.0);
}

fn named(nodes: &[Value], key: String) -> Option<String> {
    node(nodes, &key).map(|n| n["name"].as_str().unwrap_or_default().to_owned())
}

#[test]
fn a_folded_effort_counts_questions_merges_and_unread_reports_apart() {
    let mut rt = observed((1100.0, 700.0));
    let atlas = Target::session("local", "atlas");
    let inbox = vec![
        item("ask", InboxKind::Ask, true),
        item("merge", InboxKind::Merge, true),
        item("stale", InboxKind::Merge, false),
        item("done", InboxKind::Done, true),
    ];
    effort(&mut rt, inbox.clone(), &["Rex lost a block"], false);
    rt.update(|s, _| s.history.set_folder(atlas.key("session"), false));
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert_eq!(
        named(&nodes, atlas.key("needs-you")).as_deref(),
        Some("2 needs you")
    );
    assert_eq!(
        named(&nodes, atlas.key("unread-completions")).as_deref(),
        Some("1 unread completions")
    );
    assert!(node(&nodes, &atlas.key("folder-status")).is_none());
    let said = node(&nodes, &atlas.key("session")).unwrap()["description"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(
        said.contains("2 needs you. 1 unread completions. Has problems: Rex lost a block"),
        "{said}"
    );

    // Archiving a question here does not answer it; reading a report does clear it.
    rt.update(|s, _| {
        let session = s.nav.session("local", "atlas").unwrap().clone();
        s.operator.set_archived(&session, &inbox[0], true);
        s.operator.set_read(&session, &inbox[3], true);
    });
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert_eq!(
        named(&nodes, atlas.key("needs-you")).as_deref(),
        Some("2 needs you")
    );
    assert!(node(&nodes, &atlas.key("unread-completions")).is_none());

    // Open, the rows say it themselves and the folder keeps only its dot.
    rt.update(|s, _| s.history.set_folder(atlas.key("session"), true));
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert!(node(&nodes, &atlas.key("needs-you")).is_none());
    assert_eq!(
        named(&nodes, atlas.key("folder-status")).as_deref(),
        Some("Needs you")
    );
}

#[test]
fn a_failed_effort_shows_its_dot_and_a_quiet_one_its_count() {
    let mut rt = observed((1100.0, 700.0));
    let atlas = Target::session("local", "atlas");
    effort(
        &mut rt,
        vec![item("done", InboxKind::Done, true)],
        &["Rex lost a block"],
        false,
    );
    rt.update(|s, _| s.history.set_folder(atlas.key("session"), false));
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert_eq!(
        named(&nodes, atlas.key("folder-status")).as_deref(),
        Some("Has problems")
    );
    assert!(node(&nodes, &atlas.key("unread-completions")).is_some());

    effort(&mut rt, vec![], &[], false);
    let nodes = tree(&rt);
    for purpose in ["folder-status", "unread-completions", "needs-you"] {
        assert!(node(&nodes, &atlas.key(purpose)).is_none(), "{purpose}");
    }
}

#[test]
fn the_team_lead_row_shows_what_its_effort_waits_for() {
    let mut rt = observed((1100.0, 700.0));
    let atlas = Target::session("local", "atlas");
    effort(
        &mut rt,
        vec![
            item("ask", InboxKind::Ask, true),
            item("done", InboxKind::Done, true),
        ],
        &[],
        true,
    );
    rt.update(|s, _| s.history.set_folder(atlas.key("session"), false));
    rt.frame(0.0);
    let nodes = tree(&rt);
    let lead = Target::worker("local", "atlas", "a");
    let row = element(&rt, &lead.key("worker")).rect;
    let badge = element(&rt, &lead.key("needs-you")).rect;
    assert!(
        badge[0] > row[0] && badge[0] + badge[2] <= row[0] + row[2],
        "{badge:?} in {row:?}"
    );
    assert_eq!(
        named(&nodes, lead.key("unread-completions")).as_deref(),
        Some("1 unread completions")
    );
    // The dashboard row beside it says it no second time.
    assert!(node(&nodes, &atlas.key("needs-you")).is_none());
}
