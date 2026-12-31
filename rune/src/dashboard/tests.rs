//! The checkout map's cases from `shared/checkoutMap.test.ts`, then the dashboard fixture's
//! ownership, plain session and archive preview rules (EFT-362).

use std::collections::HashSet;

use serde_json::{Value, json};

use super::archive::Refusal;
use super::home::Home;
use super::map::{self, AgentState, Origin, RowKind, Trouble};
use super::*;
use crate::model::Worker;

fn co(path: &str, over: Value) -> Value {
    let mut c = json!({
        "path": path, "main": "/r/app", "kind": if path == "/r/app" { "main" } else { "worktree" },
        "branch": null, "head": null, "base": null, "parent": null, "made_by": null, "writer": null,
        "helpers": [], "writers": 0, "blocks": [], "changes": 0, "pr": null, "orphan": false, "missing": false,
    });
    for (k, v) in over.as_object().unwrap() {
        c[k] = v.clone();
    }
    c
}

fn block(id: &str, name: &str, role: &str, state: &str) -> Value {
    json!({ "id": id, "name": name, "role": role, "state": state })
}

fn home(
    effort: &str,
    checkouts: Vec<Value>,
    blocks: Vec<Value>,
    prs: Value,
    asks: &[&str],
) -> Home {
    let inbox: Vec<Value> = asks
        .iter()
        .map(|b| json!({ "id": format!("ask:{b}"), "kind": "ask", "block": b, "title": "ASK", "text": "" }))
        .collect();
    Home::parse(&json!({
        "host": "local", "name": effort, "blocks": blocks, "prs": prs, "inbox": inbox, "checkouts": checkouts,
    }))
    .unwrap()
}

fn alpha() -> Home {
    home(
        "alpha",
        vec![
            co(
                "/r/app",
                json!({ "branch": "main", "writer": "Orchestrator", "writers": 1, "blocks": ["b:o"] }),
            ),
            co(
                "/w/login",
                json!({ "branch": "login", "base": "main", "parent": "/r/app", "made_by": "login", "writer": "login",
                "helpers": ["review"], "writers": 1, "blocks": ["b:l", "b:r"], "changes": 3,
                "pr": { "repo": "o/app", "n": 7, "state": "open", "url": "u7" } }),
            ),
            co(
                "/w/login-alt",
                json!({ "branch": "login-alt", "base": "login", "parent": "/w/login", "made_by": "alt", "writer": "alt", "writers": 1, "blocks": ["b:a"] }),
            ),
            co(
                "/w/old",
                json!({ "branch": "old", "made_by": "old", "pr": { "repo": "o/app", "n": 3, "state": "merged", "url": "u3" } }),
            ),
            co("/w/stray", json!({ "branch": "stray", "orphan": true })),
        ],
        vec![
            block("b:o", "Orchestrator", "orchestrator", "idle"),
            block("b:l", "login", "agent", "working"),
            block("b:r", "review", "agent", "idle"),
            block("b:a", "alt", "agent", "idle"),
        ],
        json!([{ "url": "u7", "state": "open", "ci": "pass", "merge_ready": false }]),
        &["b:a"],
    )
}

fn names(rows: &[map::Row]) -> Vec<String> {
    rows.iter()
        .map(|r| match &r.kind {
            RowKind::Fold { count, open, .. } => {
                format!("fold {count}{}", if *open { " open" } else { "" })
            }
            RowKind::Lane(l) => l.name.clone(),
        })
        .collect()
}

fn lane<'a>(lanes: &'a [map::Lane], path: &str) -> &'a map::Lane {
    lanes.iter().find(|l| l.checkout.path == path).unwrap()
}

#[test]
fn a_fork_hangs_under_its_parent_any_other_checkout_under_the_main_checkout() {
    let lanes = map::lanes(&[&alpha()]);
    assert_eq!(lane(&lanes, "/r/app").origin, Origin::Root);
    assert_eq!(
        lane(&lanes, "/w/login").parent_key.as_deref(),
        Some("local:/r/app")
    );
    assert_eq!(lane(&lanes, "/w/login").origin, Origin::Base);
    assert_eq!(lane(&lanes, "/w/login-alt").origin, Origin::Fork);
    assert_eq!(
        map::origin_text(lane(&lanes, "/w/login-alt"), &lanes),
        "forked from login"
    );
    assert_eq!(
        map::origin_text(lane(&lanes, "/w/login"), &lanes),
        "off main"
    );
}

#[test]
fn agents_carry_their_state_and_part_and_the_pr_its_checks() {
    let lanes = map::lanes(&[&alpha()]);
    let login = lane(&lanes, "/w/login");
    let agents: Vec<_> = login
        .agents
        .iter()
        .map(|a| (a.name.as_str(), a.state, a.writer))
        .collect();
    assert_eq!(
        agents,
        [
            ("login", AgentState::Working, true),
            ("review", AgentState::Idle, false)
        ]
    );
    assert_eq!(
        map::tip(login),
        ["login", "3 uncommitted", "#7 open · checks pass"]
    );
    assert_eq!(
        lane(&lanes, "/w/login-alt").agents[0].state,
        AgentState::NeedsYou
    );
}

#[test]
fn agent_state_is_the_blocks_one_status() {
    let state = |state: &str, f: fn(&mut Worker), asks: bool, reported: bool| {
        let mut w = Worker {
            state: state.into(),
            ..Worker::default()
        };
        f(&mut w);
        AgentState::of(crate::model::Status::of(&w, asks, reported))
    };
    assert_eq!(state("working", |_| {}, true, false), AgentState::NeedsYou);
    // Rex's blocked state alone is not Needs you.
    assert_eq!(state("blocked", |_| {}, false, false), AgentState::Idle);
    assert_eq!(state("exited", |_| {}, false, false), AgentState::Done);
    assert_eq!(
        state("done", |w| w.unfinished = true, false, false),
        AgentState::Unfinished
    );
    assert_eq!(state("idle", |_| {}, false, true), AgentState::Done);
    assert_eq!(
        state("", |w| w.reported_done = Some(true), false, false),
        AgentState::Done
    );
    assert_eq!(
        state("", |w| w.reported_done = Some(false), false, true),
        AgentState::Idle
    );
    assert_eq!(
        state(
            "done",
            |w| {
                w.unfinished = true;
                w.accepted = true
            },
            false,
            false
        ),
        AgentState::Done
    );
}

#[test]
fn dashboard_counts_the_current_report_even_without_an_inbox_item() {
    let board = home(
        "fixture",
        vec![],
        vec![
            json!({"id":"worker", "name":"Worker", "role":"agent", "state":"", "reported_done": true}),
            json!({"id":"new", "name":"New work", "role":"agent", "state":"", "reported_done": false}),
        ],
        json!([]),
        &[],
    );
    assert_eq!(board.blocks[0].reported_done, Some(true));
    let counts = kpis(&board);
    assert_eq!(counts.done, 1);
    assert_eq!(counts.live_bursts, 1);
    assert_eq!(counts.working, 0);
}

#[test]
fn trouble_missing_two_writers_orphan() {
    let h = home(
        "alpha",
        vec![
            co("/r/app", json!({})),
            co("/w/x", json!({ "missing": true, "writers": 2 })),
            co("/w/y", json!({ "orphan": true })),
        ],
        vec![],
        json!([]),
        &[],
    );
    let lanes = map::lanes(&[&h]);
    assert_eq!(
        lane(&lanes, "/w/x").trouble,
        [Trouble::Missing, Trouble::TwoWriters]
    );
    assert_eq!(lane(&lanes, "/w/y").trouble, [Trouble::Orphan]);
}

#[test]
fn the_same_checkout_in_two_efforts_is_one_lane() {
    let beta = home(
        "beta",
        vec![
            co(
                "/r/app",
                json!({ "branch": "main", "writer": "Lead", "writers": 1, "blocks": ["b:x"] }),
            ),
            co(
                "/w/stray",
                json!({ "branch": "stray", "blocks": ["b:y"], "writers": 1, "writer": "y" }),
            ),
        ],
        vec![
            block("b:x", "Lead", "orchestrator", "working"),
            block("b:y", "y", "agent", "idle"),
        ],
        json!([]),
        &[],
    );
    let a = alpha();
    let lanes = map::lanes(&[&a, &beta]);
    let main = lane(&lanes, "/r/app");
    assert_eq!(main.efforts, ["alpha", "beta"]);
    let who: Vec<_> = main
        .agents
        .iter()
        .map(|a| format!("{}/{}", a.effort, a.name))
        .collect();
    assert_eq!(who, ["alpha/Orchestrator", "beta/Lead"]);
    assert!(
        main.trouble.is_empty(),
        "each effort's orchestrator is not two writers"
    );
    assert!(
        lane(&lanes, "/w/stray").trouble.is_empty(),
        "another effort works in it"
    );
    let agent = home(
        "beta",
        vec![co(
            "/r/app",
            json!({ "writer": "y", "writers": 1, "blocks": ["b:y"] }),
        )],
        vec![block("b:y", "y", "agent", "idle")],
        json!([]),
        &[],
    );
    assert_eq!(
        lane(&map::lanes(&[&a, &agent]), "/r/app").trouble,
        [Trouble::TwoWriters]
    );
}

#[test]
fn a_checkouts_maker_commands_run_in_the_effort_whose_burst_made_it() {
    let beta = home(
        "beta",
        vec![co(
            "/w/login",
            json!({ "branch": "login", "helpers": ["help"], "blocks": ["b:h"] }),
        )],
        vec![block("b:h", "help", "agent", "idle")],
        json!([]),
        &[],
    );
    let a = alpha();
    let lanes = map::lanes(&[&beta, &a]);
    let login = lane(&lanes, "/w/login");
    assert_eq!(
        (login.checkout.made_by.as_deref(), login.made_in.as_deref()),
        (Some("login"), Some("alpha"))
    );
    assert_eq!(map::lane_effort(login, "beta", true), "alpha");
    assert_eq!(map::lane_effort(login, "beta", false), "beta");
    assert_eq!(map::lane_effort(login, "gamma", false), "beta");
    assert_eq!(lane(&map::lanes(&[&a]), "/r/app").made_in, None);
}

#[test]
fn finished_lanes_fold_under_their_parent_until_it_is_expanded() {
    let lanes = map::lanes(&[&alpha()]);
    assert_eq!(
        names(&map::rows(&lanes, None, &HashSet::new())),
        ["app", "login", "login-alt", "stray", "fold 1"]
    );
    let open = HashSet::from(["local:/r/app".to_owned()]);
    assert_eq!(
        names(&map::rows(&lanes, None, &open)),
        ["app", "login", "login-alt", "stray", "old", "fold 1 open"]
    );
}

#[test]
fn a_cycle_of_parents_is_cut_never_looped() {
    let h = home(
        "alpha",
        vec![
            co("/w/a", json!({ "parent": "/w/b", "main": "/x" })),
            co("/w/b", json!({ "parent": "/w/a", "main": "/x" })),
        ],
        vec![],
        json!([]),
        &[],
    );
    let lanes = map::lanes(&[&h]);
    assert_eq!(lanes.iter().filter(|l| l.parent_key.is_none()).count(), 1);
    assert_eq!(map::rows(&lanes, None, &HashSet::new()).len(), 2);
}

#[test]
fn the_text_map_matches_rex_effort_board() {
    let lines = map::lines(&map::lanes(&[&alpha()]), None, &HashSet::new());
    assert_eq!(
        lines[0],
        "app  main checkout  main, clean  ○ Orchestrator idle"
    );
    assert_eq!(
        lines[1],
        "├─ login  off main  login, 3 uncommitted, #7 open · checks pass  ● login working  ○ (review) idle"
    );
    assert_eq!(
        lines[2],
        "│  └─ login-alt  forked from login  login-alt, clean  ▲ alt needs you"
    );
    assert_eq!(lines[3], "├─ stray  worktree  stray, clean  ORPHAN");
    assert_eq!(lines[4], "└─ … 1 finished");
}

#[test]
fn writers_sharing_a_checkout_by_area_are_not_two_writers() {
    let shared = |over: Value| {
        let mut c = json!({ "branch": "x", "parent": "/r/app", "base": "main", "made_by": "api", "writer": "api", "helpers": ["review"],
            "writers": 2, "blocks": ["b:s", "b:d", "b:h"], "areas": { "api": ["src"], "docs": ["docs"] }, "overlap": false });
        for (k, v) in over.as_object().unwrap() {
            c[k] = v.clone();
        }
        let h = home(
            "alpha",
            vec![co("/r/app", json!({})), co("/w/x", c)],
            vec![
                block("b:s", "api", "agent", "working"),
                block("b:d", "docs", "agent", "idle"),
                block("b:h", "review", "agent", "idle"),
            ],
            json!([]),
            &[],
        );
        map::lanes(&[&h])
    };
    let lanes = shared(json!({}));
    assert!(lane(&lanes, "/w/x").trouble.is_empty());
    assert_eq!(
        map::lines(&lanes, None, &HashSet::new()).last().unwrap(),
        "└─ x  off main  x, clean  ● api working  ○ docs idle  ○ (review) idle"
    );
    assert_eq!(
        lane(&shared(json!({ "overlap": true })), "/w/x").trouble,
        [Trouble::TwoWriters]
    );
    assert_eq!(
        lane(&shared(json!({ "areas": { "api": [] } })), "/w/x").trouble,
        [Trouble::TwoWriters]
    );
    assert_eq!(
        lane(&shared(json!({ "areas": null })), "/w/x").trouble,
        [Trouble::TwoWriters]
    );
}

#[test]
fn one_efforts_map_folds_what_only_another_effort_holds_open() {
    let a = home(
        "alpha",
        vec![
            co("/r/app", json!({ "branch": "main", "blocks": ["b:o"] })),
            co(
                "/w/a",
                json!({ "branch": "a", "made_by": "a", "pr": { "repo": "o/app", "n": 3, "state": "merged", "url": "u3" } }),
            ),
        ],
        vec![block("b:o", "Orchestrator", "orchestrator", "idle")],
        json!([]),
        &[],
    );
    let b = home(
        "beta",
        vec![
            co("/r/app", json!({})),
            co(
                "/w/b",
                json!({ "branch": "b", "parent": "/w/a", "made_by": "b", "writer": "b", "writers": 1, "blocks": ["b:b"] }),
            ),
        ],
        vec![block("b:b", "b", "agent", "working")],
        json!([]),
        &[],
    );
    let lanes = map::lanes(&[&a, &b]);
    let none = HashSet::new();
    assert_eq!(names(&map::rows(&lanes, None, &none)), ["app", "a", "b"]);
    assert_eq!(
        names(&map::rows(&lanes, Some("alpha"), &none)),
        ["app", "fold 1"]
    );
    assert_eq!(
        names(&map::rows(&lanes, Some("beta"), &none)),
        ["app", "a", "b"]
    );
}

#[test]
fn another_efforts_checkout_is_its_own_lane_eft_337() {
    let theirs = co(
        "/w/two",
        json!({ "branch": "two", "elsewhere": { "effort": "beta", "what": "its burst two" } }),
    );
    let mut cs: Vec<Value> = vec![co("/r/app", json!({}))];
    cs.push(theirs);
    let a = home("alpha", cs, vec![], json!([]), &[]);
    assert!(
        map::lanes(&[&a])
            .iter()
            .all(|l| l.checkout.path != "/w/two")
    );
    let beta = home(
        "beta",
        vec![co("/w/two", json!({ "branch": "two", "made_by": "two" }))],
        vec![],
        json!([]),
        &[],
    );
    let both = map::lanes(&[&a, &beta]);
    assert_eq!(
        (
            both_efforts(&both, "/w/two"),
            lane(&both, "/w/two").made_in.as_deref()
        ),
        (vec!["beta"], Some("beta"))
    );
}

fn both_efforts<'a>(lanes: &'a [map::Lane], path: &str) -> Vec<&'a str> {
    lane(lanes, path)
        .efforts
        .iter()
        .map(String::as_str)
        .collect()
}

// ---- The dashboard fixture (EFT-362) --------------------------------------------------------

fn fixture() -> Dashboard {
    Dashboard::from_fixture()
}

/// Two efforts share /r/app. Each lane names the efforts that know it and the one that made
/// it; a closed burst's merged worktree stays its maker's and folds; the worktree an Atlas
/// burst made before it closed belongs to Beacon, whose live burst works there now.
#[test]
fn two_efforts_sharing_a_repository_show_their_own_owners() {
    let d = fixture();
    let atlas = Target::session("local", "atlas");
    let homes = d.map_efforts(&atlas);
    assert_eq!(
        homes.iter().map(|h| h.name.as_str()).collect::<Vec<_>>(),
        ["atlas", "beacon"]
    );
    let lanes = map::lanes(&homes);
    let owner = |path: &str| {
        let l = lane(&lanes, path);
        (
            l.efforts.iter().map(String::as_str).collect::<Vec<_>>(),
            l.made_in.as_deref(),
        )
    };
    assert_eq!(owner("/r/app"), (vec!["atlas", "beacon"], None));
    assert_eq!(owner("/w/login"), (vec!["atlas"], Some("atlas")));
    assert_eq!(
        owner("/w/old-fix"),
        (vec!["atlas"], Some("atlas")),
        "a closed burst's worktree stays its effort's"
    );
    assert_eq!(owner("/w/api"), (vec!["beacon"], Some("beacon")));
    assert_eq!(
        owner("/w/handover"),
        (vec!["beacon"], None),
        "Beacon's live records beat Atlas's closed history"
    );
    let handover = lane(&lanes, "/w/handover");
    assert_eq!(
        map::lane_effort(handover, "atlas", true),
        "beacon",
        "nothing on it runs in Atlas"
    );
    let agents: Vec<_> = lanes
        .iter()
        .flat_map(|l| &l.agents)
        .map(|a| (a.name.as_str(), a.effort.as_str(), a.state))
        .collect();
    assert!(agents.contains(&("api", "beacon", AgentState::NeedsYou)));
    assert!(agents.contains(&("handover-2", "beacon", AgentState::Working)));
    assert!(lane(&lanes, "/w/old-fix").finished);
    assert!(
        lane(&lanes, "/r/app").trouble.is_empty(),
        "two leads in the main checkout are not two writers"
    );

    let none = HashSet::new();
    assert_eq!(
        names(&map::rows(&lanes, None, &none)),
        ["app", "api", "handover", "login", "search", "fold 1"]
    );
    assert_eq!(
        names(&map::rows(&lanes, Some("atlas"), &none)),
        ["app", "login", "search", "fold 1"]
    );
    // Studio's namesake reads only studio's Boards: one host's lanes never join another's.
    let studio = map::lanes(&d.map_efforts(&Target::session("studio", "atlas")));
    assert!(
        studio
            .iter()
            .all(|l| l.host == "studio" && l.key.starts_with("studio:"))
    );
}

/// A plain session offers no effort upkeep and says what it is; an effort offers all three.
#[test]
fn plain_sessions_offer_no_effort_actions() {
    assert!(upkeeps(SessionKind::Plain).is_empty());
    assert_eq!(
        upkeeps(SessionKind::Effort),
        [Upkeep::Sweep, Upkeep::Retire, Upkeep::Archive]
    );
    let d = fixture();
    let scratch = d.home(&Target::session("local", "scratch")).unwrap();
    assert_eq!(
        engine_metric(scratch, SessionKind::Plain),
        Some(("Watching", false))
    );
    assert_eq!(
        engine_metric(scratch, SessionKind::Effort),
        Some(("Stopped", true))
    );
}

#[test]
fn kpis_count_from_each_blocks_one_status() {
    let d = fixture();
    let k = kpis(d.home(&Target::session("local", "beacon")).unwrap());
    assert_eq!(
        k,
        Kpis {
            working: 2,
            needs_you: 1,
            done: 0,
            merge_ready: 0,
            live_bursts: 2
        }
    );
    let k = kpis(d.home(&Target::session("local", "atlas")).unwrap());
    assert_eq!(
        k,
        Kpis {
            working: 1,
            needs_you: 1,
            done: 0,
            merge_ready: 1,
            live_bursts: 2
        }
    );
}

/// Archive confirms exactly what its preview listed, for the effort it was read for. After the
/// effort changes the preview confirms nothing until it is read again, and it never names
/// another effort's worktree.
#[test]
fn archive_confirms_only_its_own_preview() {
    let mut d = fixture();
    let atlas = Target::session("local", "atlas");
    d.open_archive(&atlas);
    let (_, Some(preview)) = d.archive.clone().unwrap() else {
        panic!("a preview")
    };
    let (steps, kept) = preview.sentences();
    assert_eq!(steps[0], "Close Atlas lead (orchestrator)");
    assert!(kept.contains(&"Worktree old-fix (/w/old-fix)".to_owned()));
    assert!(
        preview
            .lines
            .iter()
            .all(|l| !l.contains("/w/handover") && !l.contains("/w/api")),
        "no foreign worktree"
    );
    assert_eq!(
        d.archive_request(&atlas),
        Some(Ok(
            json!({ "effort": "atlas", "action": "close", "expected": [{
            "id": "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1",
            "fingerprint": "f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1" }] })
        ))
    );
    // Another effort on the page (the studio namesake): the preview confirms nothing there.
    assert_eq!(
        d.archive_request(&Target::session("studio", "atlas")),
        Some(Err(Refusal::OtherEffort))
    );
    // The effort changes after the preview: a burst starts writing in a new worktree.
    let home = d.homes.get_mut(&("local".into(), "atlas".into())).unwrap();
    home.blocks.push(Worker {
        id: "c".into(),
        name: "Worker C".into(),
        state: "working".into(),
        role: Some("agent".into()),
        ..Worker::default()
    });
    assert_eq!(d.archive_request(&atlas), Some(Err(Refusal::Changed)));
    // Reading it again binds it to the Board now shown.
    d.open_archive(&atlas);
    assert!(matches!(d.archive_request(&atlas), Some(Ok(_))));
    // A status change alone is not a change to what Archive acts on.
    let home = d.homes.get_mut(&("local".into(), "atlas".into())).unwrap();
    home.blocks[1].state = "idle".into();
    assert!(matches!(d.archive_request(&atlas), Some(Ok(_))));
}

#[test]
fn a_board_without_its_identity_is_not_read() {
    assert!(Home::parse(&json!({ "name": "x", "blocks": [] })).is_none());
    let h = Home::parse(&json!({ "host": "local", "name": "x", "blocks": [] })).unwrap();
    assert!(h.checkouts.is_none(), "an older owner: no map");
}

/// Connected to engines: the portfolio's `projectKey` brings a sibling effort's lanes onto the
/// map; Archive reads its preview, shows it stale when the Board changes and asks once more.
#[test]
fn a_live_dashboard_reads_its_project_and_follows_its_preview() {
    let fixture = fixture();
    let mut d = Dashboard {
        homes: fixture.homes.clone(),
        live: true,
        ..Dashboard::default()
    };
    let atlas = Target::session("local", "atlas");
    let row = |id: &str, project: &str| crate::engine::SessionRow {
        id: id.into(),
        label: None,
        effort: true,
        live: true,
        project: Some(project.into()),
        project_name: None,
        last_activity: None,
        project_lead: false,
        project_lead_generation: 0,
        signals: Default::default(),
    };
    d.listed("local", &[row("atlas", "app"), row("beacon", "app")]);
    let names: Vec<&str> = d
        .map_efforts(&atlas)
        .iter()
        .map(|h| h.name.as_str())
        .collect();
    assert_eq!(names, ["atlas", "beacon"]);
    d.listed("local", &[row("atlas", "app"), row("beacon", "other")]);
    assert_eq!(
        d.map_efforts(&atlas).len(),
        1,
        "another project's effort is not on the map"
    );

    assert!(d.previewable(&atlas));
    assert!(
        !d.previewable(&Target::session("nowhere", "atlas")),
        "no Board, no preview"
    );
    assert!(d.open_archive(&atlas), "a live dialog reads its preview");
    assert!(d.reading && d.archive_request(&atlas) == Some(None).flatten());
    // A reply for the namesake on another host lands nowhere.
    let dry = || {
        (
            vec!["would close Worker A (agent)".to_owned()],
            vec![("a".repeat(64), "f".repeat(64))],
        )
    };
    d.previewed("studio", "atlas", dry().0, dry().1);
    assert!(d.reading);
    d.previewed("local", "atlas", dry().0, dry().1);
    assert!(!d.reading && matches!(d.archive_request(&atlas), Some(Ok(_))));
    assert_eq!(d.stale_preview(), None);
    d.homes
        .get_mut(&("local".into(), "atlas".into()))
        .unwrap()
        .checkouts
        .as_mut()
        .unwrap()
        .pop();
    assert_eq!(d.archive_request(&atlas), Some(Err(Refusal::Changed)));
    assert_eq!(
        d.stale_preview(),
        Some(atlas.clone()),
        "a changed Board is read again"
    );
    d.reading = true;
    assert_eq!(d.stale_preview(), None, "one read at a time");
    d.previewed("local", "atlas", dry().0, dry().1);
    assert!(matches!(d.archive_request(&atlas), Some(Ok(_))));
    d.open_archive(&atlas);
    d.preview_failed("local", "atlas", "unavailable");
    assert_eq!(d.archive_error.as_deref(), Some("unavailable"));
    assert!(!d.reading && d.stale_preview().is_none());
}

#[test]
fn blocks_nest_bursts_under_their_parent_after_the_orchestrator() {
    let board = json!({
        "host": "local", "name": "e", "orchestrator": "lead",
        "blocks": [
            {"id": "lead", "name": "Lead", "role": "orchestrator", "state": "idle"},
            {"id": "c", "name": "C", "role": "agent", "state": "idle", "parent": "a"},
            {"id": "a", "name": "A", "role": "agent", "state": "idle", "parent": "lead"},
            {"id": "svc", "name": "Svc", "role": "service", "state": "idle"},
            {"id": "b", "name": "B", "role": "agent", "state": "idle"},
            {"id": "x", "name": "X", "role": "agent", "state": "idle", "parent": "y"},
            {"id": "y", "name": "Y", "role": "agent", "state": "idle", "parent": "x"}
        ],
        "inbox": [
            {"id": "m", "kind": "merge", "block": null, "title": "MERGE", "text": ""},
            {"id": "q", "kind": "ask", "block": "a", "title": "ASK", "text": "Which?"}
        ]
    });
    let home = Home::parse(&board).unwrap();
    let rows: Vec<(&str, usize)> = home
        .agent_rows()
        .iter()
        .map(|(b, d)| (b.name.as_str(), *d))
        .collect();
    // A parent outside the agents or on a cycle makes a root, as `blockHierarchy` does.
    assert_eq!(
        rows,
        [
            ("Lead", 0),
            ("A", 0),
            ("C", 1),
            ("B", 0),
            ("X", 0),
            ("Y", 0)
        ]
    );
    let needs: Vec<&str> = home.needs.iter().map(|n| n.title.as_str()).collect();
    assert_eq!(
        needs,
        ["ASK", "MERGE"],
        "asks first, as needsYou orders them"
    );
    assert_eq!(view::grid_columns(1280.0), 8);
    assert_eq!(view::grid_columns(1279.0), 4);
    assert_eq!(view::grid_columns(767.0), 3);
}

#[test]
fn upkeep_confirms_only_the_original_action_board_and_selected_resources() {
    let mut d = fixture();
    d.live = true;
    d.previews.clear();
    let atlas = Target::session("local", "atlas");
    let resources = || {
        vec![
            Resource {
                id: "a".repeat(64),
                fingerprint: "1".repeat(64),
                label: "First checkout".into(),
                skip_key: Some("/w/a".into()),
            },
            Resource {
                id: "b".repeat(64),
                fingerprint: "2".repeat(64),
                label: "Second checkout".into(),
                skip_key: Some("/w/b".into()),
            },
            Resource {
                id: "c".repeat(64),
                fingerprint: "3".repeat(64),
                label: "Second checkout branch".into(),
                skip_key: Some("/w/b".into()),
            },
        ]
    };
    assert!(d.open_upkeep(&atlas, Upkeep::Sweep));
    d.previewed_upkeep("local", "atlas", None, "retire", vec![], resources());
    d.previewed_upkeep("studio", "atlas", None, "sweep", vec![], resources());
    assert!(d.reading);
    assert!(d.archive_request(&atlas).is_none());
    // Board changed while this preview was in flight, before the response arrived.
    d.homes
        .get_mut(&("local".into(), "atlas".into()))
        .unwrap()
        .checkouts
        .as_mut()
        .unwrap()
        .pop();
    d.previewed_upkeep("local", "atlas", None, "sweep", vec![], resources());
    assert_eq!(d.archive_request(&atlas), Some(Err(Refusal::Changed)));
    assert_eq!(d.stale_preview(), Some(atlas.clone()));
    d.begin_preview(&atlas);
    d.previewed_upkeep("local", "atlas", None, "sweep", vec![], resources());
    d.upkeep_skip.insert("/w/b".into());
    d.upkeep_skip.insert("not-in-preview".into());
    assert_eq!(
        d.archive_request(&atlas).unwrap().unwrap(),
        json!({
            "effort": "atlas", "action": "sweep", "skip": ["/w/b"],
            "expected": [{"id": "a".repeat(64), "fingerprint": "1".repeat(64)}],
        })
    );
    d.upkeep_skip.insert("/w/a".into());
    assert_eq!(d.archive_request(&atlas), Some(Err(Refusal::Empty)));

    assert!(d.open_upkeep(&atlas, Upkeep::Retire));
    d.previewed_upkeep("local", "atlas", None, "sweep", vec![], resources());
    assert!(d.reading);
    d.previewed_upkeep("local", "atlas", None, "retire", vec![], resources());
    assert!(d.upkeep_skip.is_empty());
    assert_eq!(
        d.archive_request(&atlas).unwrap().unwrap()["action"],
        "retire"
    );
    d.applies.insert(
        (Target::session("local", "atlas"), Upkeep::Sweep),
        Apply {
            id: Some("uncertain-write".into()),
            ..Default::default()
        },
    );
    assert_eq!(d.archive_request(&atlas), Some(Err(Refusal::Busy)));
    d.host_left("local");
    assert!(d.archive_request(&atlas).is_none());
}

#[test]
fn exact_retire_confirm_is_bound_to_one_worker_and_owner_preview() {
    let mut d = Dashboard {
        live: true,
        ..Default::default()
    };
    let owner = home(
        "fixture",
        vec![],
        vec![
            block("block:a", "Worker", "agent", "working"),
            block("block:b", "Worker", "shell", "idle"),
            block("block:lead", "Lead", "orchestrator", "working"),
            block("block:cockpit", "Cockpit", "cockpit", "idle"),
            block("block:other", "Other", "unknown", "idle"),
        ],
        json!([]),
        &[],
    );
    d.homes
        .insert(("local".into(), "fixture".into()), owner.clone());
    // Both persisted owner Boards identify themselves as local, while the outer relay key
    // distinguishes the hosts (Board::snapshot requires this owner-local payload).
    d.homes.insert(("studio".into(), "fixture".into()), owner);
    let a = Target::worker("local", "fixture", "block:a");
    let b = Target::worker("local", "fixture", "block:b");
    let namesake = Target::worker("studio", "fixture", "block:a");
    let bulk = Target::session("local", "fixture");
    for bad in [
        "block:lead",
        "block:cockpit",
        "block:other",
        "block:replaced",
    ] {
        assert!(!d.open_upkeep(&Target::worker("local", "fixture", bad), Upkeep::Retire));
    }
    assert!(!d.open_upkeep(&a, Upkeep::Archive));
    assert!(d.open_upkeep(&a, Upkeep::Retire));
    let resource = Resource {
        id: "a".repeat(64),
        fingerprint: "b".repeat(64),
        label: "Worker".into(),
        skip_key: Some("Worker".into()),
    };
    for (host, block) in [
        ("studio", Some("block:a")),
        ("local", Some("block:b")),
        ("local", None),
    ] {
        d.previewed_upkeep(
            host,
            "fixture",
            block,
            "retire",
            vec![],
            vec![resource.clone()],
        );
        d.preview_failed_upkeep(host, "fixture", block, "retire", "wrong answer");
    }
    assert!(d.reading);
    assert!(d.archive_request(&a).is_none());
    d.previewed_upkeep(
        "local",
        "fixture",
        Some("block:a"),
        "retire",
        vec![],
        vec![resource.clone()],
    );
    assert_eq!(d.archive_request(&b), Some(Err(Refusal::OtherBlock)));
    assert_eq!(d.archive_request(&bulk), Some(Err(Refusal::OtherBlock)));
    assert_eq!(
        d.archive_request(&namesake),
        Some(Err(Refusal::OtherEffort))
    );
    assert_eq!(
        d.archive_request(&a),
        Some(Ok(
            json!({"effort":"fixture", "action":"retire", "block":"block:a", "exactBlock":true, "expected":[{"id":resource.id,"fingerprint":resource.fingerprint}]})
        ))
    );
    d.applies.insert(
        (b.clone(), Upkeep::Retire),
        Apply {
            id: Some("previous-b".into()),
            ..Default::default()
        },
    );
    assert_eq!(d.archive_request(&a), Some(Err(Refusal::Busy)));
    d.applies.clear();
    d.applies.insert(
        (namesake.clone(), Upkeep::Retire),
        Apply {
            id: Some("remote-a".into()),
            ..Default::default()
        },
    );
    assert!(d.archive_request(&a).unwrap().is_ok());
    // An updated display name or role still describes a different confirmation, even if an
    // owner re-read returned a valid resource for the same ID. Require a fresh explicit dialog.
    let original = d.home(&a).unwrap().blocks[0].clone();
    d.homes
        .get_mut(&("local".into(), "fixture".into()))
        .unwrap()
        .blocks[0]
        .name = "Renamed worker".into();
    d.begin_preview(&a);
    d.previewed_upkeep(
        "local",
        "fixture",
        Some("block:a"),
        "retire",
        vec![],
        vec![resource.clone()],
    );
    assert_eq!(d.archive_request(&a), Some(Err(Refusal::OtherBlock)));
    d.homes
        .get_mut(&("local".into(), "fixture".into()))
        .unwrap()
        .blocks[0] = original.clone();
    d.homes
        .get_mut(&("local".into(), "fixture".into()))
        .unwrap()
        .blocks[0]
        .role = Some("recorder".into());
    d.begin_preview(&a);
    d.previewed_upkeep(
        "local",
        "fixture",
        Some("block:a"),
        "retire",
        vec![],
        vec![resource.clone()],
    );
    assert_eq!(d.archive_request(&a), Some(Err(Refusal::OtherBlock)));
    d.homes
        .get_mut(&("local".into(), "fixture".into()))
        .unwrap()
        .blocks[0] = original;
    for resources in [
        vec![],
        vec![resource.clone(), resource.clone()],
        vec![Resource {
            id: "wrong".into(),
            ..resource.clone()
        }],
    ] {
        d.begin_preview(&a);
        d.previewed_upkeep(
            "local",
            "fixture",
            Some("block:a"),
            "retire",
            vec![],
            resources,
        );
        assert!(matches!(
            d.archive_request(&a),
            Some(Err(Refusal::Empty | Refusal::InvalidResource))
        ));
    }
    d.begin_preview(&a);
    d.previewed_upkeep(
        "local",
        "fixture",
        Some("block:a"),
        "retire",
        vec![],
        vec![resource],
    );
    d.homes
        .get_mut(&("local".into(), "fixture".into()))
        .unwrap()
        .blocks[0]
        .id = "block:successor".into();
    assert_eq!(d.archive_request(&a), Some(Err(Refusal::OtherBlock)));
    d.applies.clear();
    assert!(d.exact_block_available(&namesake));
    assert!(d.open_upkeep(&namesake, Upkeep::Retire));
    let resource = Resource {
        id: "c".repeat(64),
        fingerprint: "d".repeat(64),
        label: "Worker".into(),
        skip_key: None,
    };
    d.previewed_upkeep(
        "local",
        "fixture",
        Some("block:a"),
        "retire",
        vec![],
        vec![resource.clone()],
    );
    assert!(
        d.reading,
        "same raw owner identity over the wrong relay is still rejected"
    );
    d.previewed_upkeep(
        "studio",
        "fixture",
        Some("block:a"),
        "retire",
        vec![],
        vec![resource.clone()],
    );
    assert_eq!(
        d.archive_request(&namesake),
        Some(Ok(
            json!({"effort":"fixture", "action":"retire", "block":"block:a", "exactBlock":true, "expected":[{"id":resource.id,"fingerprint":resource.fingerprint}]})
        ))
    );
}

#[test]
fn exact_stop_confirmation_has_scoped_controls_and_safe_cancel_and_loss_states() {
    use crate::tests::{act, has_state, node, press, read, tree, window_sized};
    use rune::a11y::Action;
    let mut rt = window_sized((1280., 820.));
    let target = Target::worker("local", "atlas", "block:proof_B");
    let key = |purpose: &str| target.key(&format!("retire-{purpose}"));
    rt.update(|s, tx| {
        let home = s
            .dashboard
            .homes
            .get_mut(&("local".into(), "atlas".into()))
            .unwrap();
        let row = home.blocks.iter_mut().find(|row| row.id == "b").unwrap();
        row.id = "block:proof_B".into();
        row.role = Some("shell".into());
        let session = s
            .nav
            .sessions
            .iter_mut()
            .find(|row| row.host == "local" && row.id == "atlas")
            .unwrap();
        let row = session
            .workers
            .iter_mut()
            .find(|row| row.id == "b")
            .unwrap();
        row.id = "block:proof_B".into();
        row.role = Some("shell".into());
        s.open(target.clone(), tx);
        s.drafts
            .insert(target.clone(), rune::TextEdit::new("Keep this draft"));
        s.worker_selection
            .choose(&target, Some(&target), &["block:proof_B".into()], false);
        s.dashboard.live = true;
        assert!(s.dashboard.open_upkeep(&target, Upkeep::Retire));
        s.dashboard.upkeep_opener = Some(target.key("worker"));
    });
    rt.frame(0.);
    let nodes = tree(&rt);
    let dialog = node(&nodes, &key("dialog")).unwrap();
    assert_eq!(dialog["name"], "Stop Worker B?");
    assert!(
        dialog["description"]
            .as_str()
            .unwrap()
            .contains("shell, block:proof_B) in atlas on host local")
    );
    let confirm = node(&nodes, &key("confirm")).unwrap();
    assert_eq!(confirm["name"], "Stop");
    assert!(has_state(&confirm, "disabled"));
    assert!(
        confirm["description"]
            .as_str()
            .unwrap()
            .contains("block:proof_B")
    );

    for purpose in ["cancel", "dialog-close"] {
        let help = node(&nodes, &key(purpose)).unwrap()["description"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(
            help.contains("Stop")
                && help.contains("Worker B (shell, block:proof_B) in atlas on host local")
        );
    }

    // An exact resource can be validated without a live engine. The fixture still cannot press it.
    rt.update(|s, _| {
        s.dashboard.previewed_upkeep(
            "local",
            "atlas",
            Some("block:proof_B"),
            "retire",
            vec![],
            vec![Resource {
                id: "a".repeat(64),
                fingerprint: "b".repeat(64),
                label: "Worker B".into(),
                skip_key: None,
            }],
        );
        assert!(matches!(s.dashboard.archive_request(&target), Some(Ok(_))));
        s.dashboard.applies.insert(
            (target.clone(), Upkeep::Retire),
            Apply {
                id: Some("private-pending".into()),
                ..Apply::default()
            },
        );
    });
    rt.frame(0.);
    let nodes = tree(&rt);
    assert_eq!(node(&nodes, &key("confirm")).unwrap()["name"], "Closing…");
    assert!(has_state(
        &node(&nodes, &key("cancel")).unwrap(),
        "disabled"
    ));
    assert!(has_state(
        &node(&nodes, &key("dialog-close")).unwrap(),
        "disabled"
    ));
    press(&mut rt, rune::Key::Escape);
    assert!(
        node(&tree(&rt), &key("dialog")).is_some(),
        "busy confirmation closed on Escape"
    );

    // Lost reply: no repeat. The recovery action explains inspection and the original recipient.
    rt.update(|s, _| {
        s.dashboard
            .applies
            .get_mut(&(target.clone(), Upkeep::Retire))
            .unwrap()
            .failure = Some("The exact worker reply was lost.".into())
    });
    rt.frame(0.);
    let nodes = tree(&rt);
    assert!(has_state(
        &node(&nodes, &key("confirm")).unwrap(),
        "disabled"
    ));
    let dismiss = node(&nodes, &key("dismiss")).unwrap();
    let help = dismiss["description"].as_str().unwrap();
    assert!(
        help.contains("Sends no close request")
            && help.contains("Stop")
            && help.contains("Worker B (shell, block:proof_B) in atlas on host local")
    );
    act(&mut rt, &key("cancel"), Action::Click);
    let nodes = tree(&rt);
    assert!(node(&nodes, &key("dialog")).is_none());
    assert!(has_state(
        &node(&nodes, &target.key("worker")).unwrap(),
        "focused"
    ));
    assert!(read(&mut rt, |s| s.drafts[&target].text
        == "Keep this draft"
        && s.worker_selection.contains(&target)
        && s.dashboard
            .applies
            .get(&(target.clone(), Upkeep::Retire))
            .is_some_and(
                |entry| entry.id.as_deref() == Some("private-pending")
            )));

    // The host-qualified namesake has the same name and ID but a different role and intent.
    let peer = Target::worker("studio", "atlas", "block:proof_B");
    rt.update(|s, _| {
        let home = s
            .dashboard
            .homes
            .get_mut(&("studio".into(), "atlas".into()))
            .unwrap();
        home.blocks.iter_mut().find(|row| row.id == "b").unwrap().id = "block:proof_B".into();
        let session = s
            .nav
            .sessions
            .iter_mut()
            .find(|row| row.host == "studio" && row.id == "atlas")
            .unwrap();
        session
            .workers
            .iter_mut()
            .find(|row| row.id == "b")
            .unwrap()
            .id = "block:proof_B".into();
        assert!(s.dashboard.open_upkeep(&peer, Upkeep::Retire));
    });
    rt.frame(0.);
    let nodes = tree(&rt);
    for purpose in ["confirm", "cancel", "dialog-close"] {
        let control = node(&nodes, &peer.key(&format!("retire-{purpose}"))).unwrap();
        let help = control["description"].as_str().unwrap();
        assert!(
            help.contains("Retire")
                && help.contains("Worker B (agent, block:proof_B) in atlas on host studio")
        );
        assert!(!help.contains("host local"));
    }
}

#[test]
fn one_worker_on_another_host_is_closed_there_only_and_an_older_host_says_why_not() {
    use crate::Shell;
    use crate::tests::{act, has_state, node, read, tree, window_sized};
    use rune::a11y::Action;
    // Three hosts with the same effort and worker. As host-relay.mjs, only `studio` says it takes one exact worker.
    const RELAY: &str = r#"
import json, sys
log, host = sys.argv[1:]
def emit(frame): print(json.dumps(frame), flush=True)
emit({'version':1, 'engine':'typescript', 'link':'up'})
for line in sys.stdin:
    frame = json.loads(line)
    op, params = frame['op'], frame.get('params', {})
    if op == 'ping':
        emit({'id':frame['id'], 'result':{'runtime':'typescript', 'exactUpkeep':host == 'studio', 'protocol':{'version':1, 'operations':['portfolio','board','transcript.slice','upkeep.preview','upkeep.apply']}}})
        continue
    if op.startswith('upkeep.'):
        with open(log, 'a') as out: out.write(json.dumps([host, op, params])+'\n')
    if op == 'portfolio': result = [{'name':'Fixture', 'effort':True, 'live':True}]
    elif op == 'board': result = {'host':'local', 'name':'Fixture', 'blocks':[{'id':'block:stop','name':'Worker B','role':'agent','state':'idle'}]}
    elif op == 'upkeep.preview': result = {'lines':['would retire Worker B'], 'resources':[{'id':'a'*64,'fingerprint':'f'*64,'label':'Worker B'}]}
    elif op == 'upkeep.apply': result = {'lines':['retired Worker B'], 'resources':[{'id':'a'*64,'label':'Worker B','status':'applied'}]}
    else: result = {'messages':[]}
    emit({'version':1, 'id':frame['id'], 'result':result})
"#;
    let log = std::env::temp_dir().join(format!("rune-remote-close-{}", std::process::id()));
    let _ = std::fs::remove_file(&log);
    let asked = || -> Vec<Value> {
        std::fs::read_to_string(&log)
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    };
    let wait = |rt: &mut rune::Runtime<Shell>, what: &str, done: &dyn Fn(&[Value]) -> bool| {
        let start = std::time::Instant::now();
        loop {
            rt.update(|s, tx| {
                s.poll(start.elapsed().as_secs_f64(), tx);
            });
            rt.frame(0.0);
            if done(&tree(rt)) {
                return;
            }
            assert!(start.elapsed().as_secs() < 20, "never saw {what}");
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    };
    let hosts = ["local", "studio", "attic"];
    let mut rt = window_sized((1280., 820.));
    rt.update(|s, _| {
        s.connect(
            hosts
                .map(|host| {
                    let command = ["python3", "-c", RELAY, log.to_str().unwrap(), host];
                    (host.into(), command.map(String::from).to_vec())
                })
                .to_vec(),
            std::sync::Arc::new(|| {}),
        );
        s.sidebar.scope = Some(crate::sidebar::Scope::Other);
        for host in hosts {
            s.history
                .set_folder(Target::session(host, "Fixture").key("session"), true);
        }
    });
    let [local, studio, attic] = hosts.map(|host| Target::worker(host, "Fixture", "block:stop"));
    wait(&mut rt, "every host's worker", &|nodes| {
        [&local, &studio, &attic]
            .iter()
            .all(|t| node(nodes, &t.key("worker")).is_some())
    });

    act(&mut rt, &attic.key("row-menu"), Action::Click);
    let older = node(&tree(&rt), &attic.key("worker-retire")).unwrap();
    assert!(has_state(&older, "disabled"));
    let why = older["description"].as_str().unwrap();
    assert!(why.contains("does not offer closing one worker"), "{why}");
    rt.update(|s, _| s.menu = None);
    rt.frame(0.);
    assert!(asked().is_empty());

    act(&mut rt, &studio.key("row-menu"), Action::Click);
    act(&mut rt, &studio.key("worker-retire"), Action::Click);
    let confirm = studio.key("retire-confirm");
    wait(&mut rt, "that host's preview", &|nodes| {
        node(nodes, &confirm).is_some_and(|n| !has_state(&n, "disabled"))
    });
    act(&mut rt, &confirm, Action::Click);
    wait(&mut rt, "one close on that host", &|_| asked().len() >= 2);
    let exact =
        json!({"effort": "Fixture", "action": "retire", "block": "block:stop", "exactBlock": true});
    let mut applied = exact.clone();
    applied["expected"] = json!([{"id": "a".repeat(64), "fingerprint": "f".repeat(64)}]);
    assert_eq!(
        asked()[..2],
        [
            json!(["studio", "upkeep.preview", exact]),
            json!(["studio", "upkeep.apply", applied])
        ]
    );
    assert!(asked().iter().all(|call| call[0] == "studio"));
    assert!(read(&mut rt, |s| s.nav.worker(&local).is_some()
        && s.nav.worker(&attic).is_some()));
    drop(rt);
    let _ = std::fs::remove_file(&log);
}

#[test]
fn exact_stop_dialog_refuses_noop_and_stale_then_applies_only_explicit_private_confirmation() {
    use crate::Shell;
    use crate::tests::{act, has_state, node, read, tree, window_sized};
    use rune::a11y::Action;
    const RELAY: &str = r#"
import json, os, sys, time
log = sys.argv[1]
can_apply = sys.argv[2] == 'local'
expected = [{'id': 'a'*64, 'fingerprint': 'f'*64}]
exact = {'effort': 'Fixture', 'action': 'retire', 'block': 'block:stop', 'exactBlock': True}
def emit(frame): print(json.dumps(frame), flush=True)
emit({'version':1, 'engine':'typescript', 'link':'up'})
for line in sys.stdin:
    frame = json.loads(line)
    op, params = frame['op'], frame.get('params', {})
    if op == 'ping':
        emit({'id':frame['id'], 'result':{'runtime':'typescript', 'protocol':{'version':1, 'operations':['portfolio','board','transcript.slice','upkeep.preview']+(['upkeep.apply'] if can_apply else [])}}})
        continue
    if op == 'portfolio': result = [{'name':'Fixture', 'effort':True, 'live':True}]
    elif op == 'board': result = {'host':'local', 'name':'Fixture', 'blocks':[{'id':'block:stop','name':'Worker B','role':'shell' if can_apply else 'agent','state':'idle'}, {'id':'block:other','name':'Worker A','role':'agent','state':'working'}]}
    elif op == 'transcript.slice': result = {'messages':[]}
    elif op == 'upkeep.preview':
        if params == dict(exact, block='block:other') and can_apply:
            with open(log+'.agent-preview', 'a') as out: out.write(json.dumps(params)+'\n')
            emit({'version':1, 'id':frame['id'], 'result':{'lines':['would retire Worker A'], 'resources':[{'id':'b'*64,'fingerprint':'e'*64,'label':'Worker A'}]}})
            continue
        assert params == exact, params
        with open(log+'.preview', 'a') as out: out.write(json.dumps(params)+'\n')
        if os.path.exists(log+'.keep'):
            result = {'lines':['kept Worker B: an active queue launch uses it'], 'resources':[]}
        elif os.path.exists(log+'.stale'):
            result = {'lines':['kept Worker B: another operation is using its block'], 'resources':[]}
        else:
            result = {'lines':['would retire Worker B'], 'resources':[dict(expected[0], label='Worker B')]}
    elif op == 'upkeep.apply':
        assert can_apply, 'unsupported owner must never receive a close write'
        assert params == dict(exact, expected=expected), params
        with open(log, 'a') as out: out.write(json.dumps(params)+'\n')
        while os.path.exists(log+'.hold'): time.sleep(0.01)
        if os.path.exists(log+'.stale'):
            result = {'lines':['stale Worker B'], 'resources':[{'id':expected[0]['id'], 'label':'Worker B', 'status':'stale'}]}
        else:
            result = {'lines':['retired Worker B'], 'resources':[{'id':expected[0]['id'], 'label':'Worker B', 'status':'applied'}]}
    else: raise ValueError(op)
    emit({'version':1, 'id':frame['id'], 'result':result})
"#;
    fn wait(rt: &mut rune::Runtime<Shell>, what: &str, done: impl Fn(&[Value]) -> bool) {
        let start = std::time::Instant::now();
        loop {
            rt.update(|s, tx| {
                s.poll(start.elapsed().as_secs_f64(), tx);
                s.poll_upkeep_success(start.elapsed().as_secs_f64(), tx);
            });
            rt.frame(0.0);
            if done(&tree(rt)) {
                return;
            }
            assert!(start.elapsed().as_secs() < 20, "never saw {what}");
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }
    let log = std::env::temp_dir().join(format!("rune-exact-stop-proof-{}", std::process::id()));
    let hold = std::path::PathBuf::from(format!("{}.hold", log.display()));
    let keep = std::path::PathBuf::from(format!("{}.keep", log.display()));
    let stale = std::path::PathBuf::from(format!("{}.stale", log.display()));
    let peer_log = std::path::PathBuf::from(format!("{}.studio", log.display()));
    let local_preview = std::path::PathBuf::from(format!("{}.preview", log.display()));
    let peer_preview = std::path::PathBuf::from(format!("{}.preview", peer_log.display()));
    let agent_preview = std::path::PathBuf::from(format!("{}.agent-preview", log.display()));
    for path in [
        &log,
        &hold,
        &keep,
        &stale,
        &peer_log,
        &local_preview,
        &peer_preview,
        &agent_preview,
    ] {
        let _ = std::fs::remove_file(path);
    }
    let writes = || -> Vec<Value> {
        std::fs::read_to_string(&log)
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    };
    let mut rt = window_sized((1280., 820.));
    let relay = |path: &std::path::Path, host: &str| {
        ["python3", "-c", RELAY, path.to_str().unwrap(), host]
            .map(String::from)
            .to_vec()
    };
    rt.update(|s, _| {
        s.connect(
            vec![
                ("local".into(), relay(&log, "local")),
                ("studio".into(), relay(&peer_log, "studio")),
            ],
            std::sync::Arc::new(|| {}),
        );
        // Both fixture efforts are outside a project. Choose the same visible scope
        // as the operator before checking the two hosts' identically named workers.
        s.sidebar.scope = Some(crate::sidebar::Scope::Other);
        for host in ["local", "studio"] {
            s.history
                .set_folder(Target::session(host, "Fixture").key("session"), true);
        }
    });
    let target = Target::worker("local", "Fixture", "block:stop");
    let other = Target::worker("local", "Fixture", "block:other");
    let namesake = Target::worker("studio", "Fixture", "block:stop");
    let key = |purpose: &str| target.key(&format!("retire-{purpose}"));
    wait(&mut rt, "private owner Board", |nodes| {
        node(nodes, &target.key("worker")).is_some()
            && node(nodes, &other.key("worker")).is_some()
            && node(nodes, &namesake.key("worker")).is_some()
    });
    rt.update(|s, tx| {
        s.open(other.clone(), tx);
        s.drafts.insert(
            target.clone(),
            rune::TextEdit::new("Keep stopped worker draft"),
        );
        s.drafts.insert(
            other.clone(),
            rune::TextEdit::new("Keep current worker draft"),
        );
        s.worker_selection
            .choose(&target, None, &["block:stop".into()], false);
    });
    rt.frame(0.0);
    // A namesake on another owner advertises read but not apply: no close or preview is routed
    // there, even though its role and exact block are otherwise eligible.
    act(&mut rt, &namesake.key("row-menu"), Action::Click);
    let remote_close = node(&tree(&rt), &namesake.key("worker-retire")).unwrap();
    assert_eq!(remote_close["name"], "Retire…");
    assert!(has_state(&remote_close, "disabled"));
    assert!(
        remote_close["description"]
            .as_str()
            .unwrap()
            .contains("host studio")
    );
    assert!(
        remote_close["description"]
            .as_str()
            .unwrap()
            .contains("does not offer")
    );
    assert!(!peer_preview.exists() && !peer_log.exists());
    rt.update(|s, _| s.menu = None);
    rt.frame(0.);

    // A visible multi-selection must offer one exact set confirmation, without a write.
    rt.update(|s, _| {
        s.worker_selection.choose(
            &other,
            None,
            &["block:stop".into(), "block:other".into()],
            false,
        )
    });
    rt.frame(0.);
    assert!(!has_state(
        &node(
            &tree(&rt),
            &Target::session("local", "Fixture").key("worker-selection-retire")
        )
        .unwrap(),
        "disabled"
    ));
    act(&mut rt, &target.key("row-menu"), Action::Click);
    let multi_close = node(&tree(&rt), &target.key("worker-retire")).unwrap();
    // The renderer reserves the ellipsis for the single-worker confirmation.
    assert_eq!(multi_close["name"], "Retire 2 selected");
    assert!(
        multi_close["description"]
            .as_str()
            .unwrap()
            .contains("confirmation")
    );
    assert!(!has_state(&multi_close, "disabled"));
    assert!(!local_preview.exists() && writes().is_empty());
    rt.update(|s, _| {
        s.menu = None;
        s.clear_worker_selection();
        s.worker_selection
            .choose(&target, None, &["block:stop".into()], false);
    });
    rt.frame(0.);

    // A stale rendered recipient cannot open a preview after the visible Board identity changes.
    rt.update(|s, tx| {
        let snapshot =
            crate::worker_actions::close_targets(&s.nav, &target, std::slice::from_ref(&target))
                .into_iter()
                .next()
                .unwrap();
        s.menu = Some(target.clone());
        let worker = s
            .nav
            .sessions
            .iter_mut()
            .find(|session| session.host == "local" && session.id == "Fixture")
            .unwrap()
            .workers
            .iter_mut()
            .find(|worker| worker.id == "block:stop")
            .unwrap();
        worker.role = Some("agent".into());
        crate::dashboard::open_worker_close(s, tx, &snapshot);
        assert!(s.dashboard.archive.is_none());
        s.nav
            .sessions
            .iter_mut()
            .find(|session| session.host == "local" && session.id == "Fixture")
            .unwrap()
            .workers
            .iter_mut()
            .find(|worker| worker.id == "block:stop")
            .unwrap()
            .role = Some("shell".into());
        s.menu = None;
    });
    rt.frame(0.);
    assert!(!local_preview.exists() && writes().is_empty());

    // The agent role uses Retire and its own owner resource; cancel does not send or disturb
    // the separate selected shell's draft.
    act(&mut rt, &other.key("row-menu"), Action::Click);
    let agent_close = node(&tree(&rt), &other.key("worker-retire")).unwrap();
    assert_eq!(agent_close["name"], "Retire…");
    assert!(!has_state(&agent_close, "disabled"));
    act(&mut rt, &other.key("worker-retire"), Action::Click);
    let agent_key = |purpose: &str| other.key(&format!("retire-{purpose}"));
    wait(&mut rt, "exact agent preview", |nodes| {
        node(nodes, &agent_key("confirm")).is_some_and(|confirm| !has_state(&confirm, "disabled"))
    });
    assert_eq!(
        node(&tree(&rt), &agent_key("dialog")).unwrap()["name"],
        "Retire Worker A?"
    );
    assert!(agent_preview.exists() && !local_preview.exists() && writes().is_empty());
    act(&mut rt, &agent_key("cancel"), Action::Click);
    assert!(read(&mut rt, |s| s.worker_selection.contains(&target)
        && s.drafts[&other].text == "Keep current worker draft"));

    // Exercise the actual registered sidebar action for the whole preview/confirm workflow.
    let open_confirmation = |rt: &mut rune::Runtime<Shell>| {
        act(rt, &target.key("row-menu"), Action::Click);
        let row = node(&tree(rt), &target.key("worker-retire")).unwrap();
        assert_eq!(row["name"], "Stop…");
        assert!(!has_state(&row, "disabled"));
        assert!(row["description"].as_str().unwrap().contains("block:stop"));
        act(rt, &target.key("worker-retire"), Action::Click);
        assert!(node(&tree(rt), &key("dialog")).is_some());
    };
    let open = |rt: &mut rune::Runtime<Shell>| {
        open_confirmation(rt);
        wait(rt, "exact preview", |nodes| {
            node(nodes, &key("confirm")).is_some_and(|confirm| !has_state(&confirm, "disabled"))
        });
    };
    // The real owner leaves no actionable resource while a queue claim uses the block.
    std::fs::write(&keep, "").unwrap();
    open_confirmation(&mut rt);
    let explanation = crate::model::item_key("retire-preview-disposition", &target, "0");
    wait(&mut rt, "exact no-op reason", |nodes| {
        node(nodes, &explanation)
            .is_some_and(|line| line["name"] == "kept Worker B: an active queue launch uses it")
    });
    let confirm = node(&tree(&rt), &key("confirm")).unwrap();
    assert!(has_state(&confirm, "disabled"));
    assert!(
        confirm["description"]
            .as_str()
            .unwrap()
            .contains("active queue launch")
    );
    assert!(writes().is_empty());
    act(&mut rt, &key("cancel"), Action::Click);
    std::fs::remove_file(&keep).unwrap();
    open(&mut rt);
    assert!(writes().is_empty());
    act(&mut rt, &key("cancel"), Action::Click);
    assert!(writes().is_empty());
    assert!(read(&mut rt, |s| s.worker_selection.contains(&target)
        && s.nav.open_target() == Some(&other)));

    // A route change (for example a link or history transition) discards the old preview, not
    // the drafts or recipient selection. It cannot leave a hidden confirmation actionable.
    open(&mut rt);
    rt.update(|s, tx| s.go(crate::model::Selection::Open(namesake.clone()), tx));
    rt.frame(0.0);
    assert!(node(&tree(&rt), &key("dialog")).is_none());
    assert!(read(&mut rt, |s| s.dashboard.archive.is_none()
        && s.worker_selection.contains(&target)
        && !s.worker_selection.contains(&namesake)
        && s.dashboard.exact_close.is_none()
        && s.drafts[&target].text == "Keep stopped worker draft"
        && s.drafts[&other].text == "Keep current worker draft"));
    assert!(writes().is_empty() && !peer_log.exists());
    rt.update(|s, tx| s.go(crate::model::Selection::Open(other.clone()), tx));
    rt.frame(0.0);
    assert!(read(&mut rt, |s| s.worker_selection.contains(&target)));
    // The exact resource becomes stale after the operator read it. No success is reported,
    // even if the owner omitted its optional reason. The new preview explains why it is kept.
    open(&mut rt);
    std::fs::write(&stale, "").unwrap();
    act(&mut rt, &key("confirm"), Action::Click);
    let outcome = crate::model::item_key("retire-outcome", &target, "0");
    wait(&mut rt, "scoped stale and kept result", |nodes| {
        node(nodes, &outcome).is_some_and(|row| row["name"] == "Worker B · Stale")
            && node(nodes, &explanation).is_some_and(|row| {
                row["name"] == "kept Worker B: another operation is using its block"
            })
    });
    let nodes = tree(&rt);
    assert!(node(&nodes, &key("done")).is_none());
    assert!(has_state(
        &node(&nodes, &key("confirm")).unwrap(),
        "disabled"
    ));
    assert_eq!(writes().len(), 1);
    assert!(read(&mut rt, |s| s.worker_selection.contains(&target)
        && s.drafts[&target].text == "Keep stopped worker draft"));
    act(&mut rt, &key("cancel"), Action::Click);
    std::fs::remove_file(&stale).unwrap();
    open(&mut rt);
    std::fs::write(&hold, "").unwrap();
    act(&mut rt, &key("confirm"), Action::Click);
    wait(&mut rt, "one newly confirmed private apply", |nodes| {
        writes().len() == 2
            && node(nodes, &key("confirm")).is_some_and(|confirm| confirm["name"] == "Closing…")
    });
    rt.update(|s, _| s.confirm_upkeep(&target, Upkeep::Retire));
    assert_eq!(writes().len(), 2);
    std::fs::remove_file(&hold).unwrap();
    wait(&mut rt, "scoped confirmed success", |nodes| {
        node(nodes, &key("done")).is_some()
    });
    let expected = json!({"effort":"Fixture", "action":"retire", "block":"block:stop", "exactBlock":true, "expected":[{"id":"a".repeat(64),"fingerprint":"f".repeat(64)}]});
    assert_eq!(writes(), [expected.clone(), expected]);
    let done = node(&tree(&rt), &key("done")).unwrap();
    assert_eq!(done["name"], "Stopped Worker B");
    let dismiss = node(&tree(&rt), &key("close")).unwrap();
    let help = dismiss["description"].as_str().unwrap();
    assert!(
        help.contains("Stop")
            && help.contains("Worker B (shell, block:stop) in Fixture on host local")
    );
    assert!(!help.contains("Retire"));
    assert!(
        done["description"]
            .as_str()
            .unwrap()
            .contains("shell, block:stop) in Fixture on host local")
    );
    assert!(read(&mut rt, |s| s.nav.open_target() == Some(&other)
        && !s.worker_selection.contains(&target)
        && s.drafts[&target].text == "Keep stopped worker draft"
        && s.drafts[&other].text == "Keep current worker draft"));
    assert!(!peer_preview.exists() && !peer_log.exists());

    // On a narrow window the drawer is an overlay. Opening Stop must close the drawer so the
    // confirmation is actionable, and Cancel restores the always-visible sidebar toggle.
    drop(rt);
    let mut narrow = window_sized((767., 800.));
    narrow.update(|s, _| {
        s.connect(
            vec![("local".into(), relay(&log, "local"))],
            std::sync::Arc::new(|| {}),
        );
        s.sidebar.scope = Some(crate::sidebar::Scope::Other);
        s.history
            .set_folder(Target::session("local", "Fixture").key("session"), true);
    });
    act(&mut narrow, "sidebar-toggle", Action::Click);
    wait(&mut narrow, "narrow worker row", |nodes| {
        node(nodes, &target.key("worker")).is_some()
    });
    act(&mut narrow, &target.key("row-menu"), Action::Click);
    act(&mut narrow, &target.key("worker-retire"), Action::Click);
    wait(&mut narrow, "narrow exact close preview", |nodes| {
        node(nodes, &key("confirm")).is_some_and(|confirm| !has_state(&confirm, "disabled"))
    });
    assert!(!read(&mut narrow, |s| s.sidebar.drawer_open));
    act(&mut narrow, &key("cancel"), Action::Click);
    assert!(node(&tree(&narrow), &key("dialog")).is_none());
    assert!(has_state(
        &node(&tree(&narrow), "sidebar-toggle").unwrap(),
        "focused"
    ));
    assert_eq!(writes().len(), 2);
    drop(narrow);
    for path in [log, local_preview, peer_preview, peer_log, agent_preview] {
        let _ = std::fs::remove_file(path);
    }
}

#[test]
fn sidebar_retire_batch_fences_exact_receipts_and_current_finished_eligibility() {
    use crate::Shell;
    use crate::tests::{act, has_state, node, read, tree, window_sized};
    use rune::a11y::Action;
    const RELAY: &str = r#"
import json, os, sys
log, mode = sys.argv[1:]
blocks = ['block:first', 'block:second']
def resource(block):
    return {'id': ('a' if block == blocks[0] else 'b')*64, 'fingerprint': ('f' if block == blocks[0] else 'e')*64}
def emit(frame): print(json.dumps(frame), flush=True)
def apply_count():
    return len(open(log).readlines()) if os.path.exists(log) else 0
emit({'version':1,'engine':'typescript','link':'up'})
for line in sys.stdin:
    frame=json.loads(line)
    op, params=frame['op'], frame.get('params',{})
    if op=='ping':
        protocol={'version':1,'operations':['portfolio','board','transcript.slice','upkeep.preview','upkeep.apply']}
        if mode not in ['success','unknown-recovery','unsupported']: protocol['upkeepFinishedOnly']=True
        emit({'id':frame['id'],'result':{'runtime':'typescript','protocol':protocol}})
        continue
    if op=='portfolio': result=[{'name':'Synthetic batch','effort':True,'live':True}]
    elif op=='board':
        count=apply_count()
        first={'id':blocks[0],'name':'First worker','role':'agent','state':'done'}
        second={'id':blocks[1],'name':'Second worker','role':'agent','state':'done'}
        if count and mode=='active': second['state']='working'
        if count and mode=='new-pr': second['prs']=[{'state':'open'}]
        if mode=='new-pr': second['verdict']={'verdict':'accepted'}
        rows=[first, second] if count == 0 or mode in ['stale','unknown'] else [second]
        result={'host':'local','name':'Synthetic batch','blocks':rows,
                'revision':{'host':'local','epoch':'changed' if count and mode=='epoch' else 'owner-batch','sequence':count,'observedAt':'2026-12-18T00:00:00.000Z'}}
        with open(log+'.boards','a') as out: out.write(str(count)+'\n')
    elif op=='transcript.slice': result={'messages':[]}
    elif op=='upkeep.preview':
        block=params['block']
        expected={'effort':'Synthetic batch','action':'retire','block':block,'exactBlock':True}
        if mode not in ['success','unknown-recovery','unsupported']: expected['finishedOnly']=True
        assert params==expected and block in blocks
        with open(log+'.preview','a') as out: out.write(json.dumps(params)+'\n')
        result={'lines':['would retire '+block],'resources':[] if mode=='noop' and block==blocks[0] else [dict(resource(block),label=block)]}
    elif op=='upkeep.apply':
        block=params['block']; count=apply_count()
        assert block==blocks[count], (block,count)
        expected={'effort':'Synthetic batch','action':'retire','block':block,'exactBlock':True,'expected':[resource(block)]}
        if mode not in ['success','unknown-recovery','unsupported']: expected['finishedOnly']=True
        assert params==expected
        with open(log,'a') as out: out.write(json.dumps(params)+'\n')
        status='unknown' if mode in ['unknown','unknown-recovery'] else ('stale' if mode=='stale' and count==0 else 'applied')
        result={'lines':['close '+block],'resources':[{'id':resource(block)['id'],'label':block,'status':status}]}
    else: raise ValueError(op)
    emit({'version':1,'id':frame['id'],'result':result})
"#;
    fn wait(rt: &mut rune::Runtime<Shell>, what: &str, done: impl Fn(&[Value]) -> bool) {
        let start = std::time::Instant::now();
        loop {
            rt.update(|s, tx| {
                s.poll(start.elapsed().as_secs_f64(), tx);
            });
            rt.frame(0.0);
            if done(&tree(rt)) {
                return;
            }
            assert!(start.elapsed().as_secs() < 20, "never saw {what}");
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }
    for (mode, writes_expected) in [
        ("success", 2),
        ("stale", 2),
        ("unknown", 1),
        ("unknown-recovery", 1),
        ("unsupported", 0),
        ("active", 1),
        ("new-pr", 1),
        ("epoch", 1),
        ("noop", 0),
    ] {
        let log = std::env::temp_dir().join(format!(
            "rune-sidebar-retire-batch-{}-{mode}",
            std::process::id()
        ));
        let previews = std::path::PathBuf::from(format!("{}.preview", log.display()));
        let boards = std::path::PathBuf::from(format!("{}.boards", log.display()));
        let journal = std::path::PathBuf::from(format!("{}.journal", log.display()));
        for path in [&log, &previews, &boards, &journal] {
            let _ = std::fs::remove_file(path);
        }
        let writes = || {
            std::fs::read_to_string(&log)
                .unwrap_or_default()
                .lines()
                .map(|line| serde_json::from_str::<Value>(line).unwrap())
                .collect::<Vec<_>>()
        };
        let scope = Target::session("local", "Synthetic batch");
        let first = Target::worker("local", "Synthetic batch", "block:first");
        let second = Target::worker("local", "Synthetic batch", "block:second");
        let key = |purpose: &str| scope.key(&format!("worker-retire-batch-{purpose}"));
        let mut rt = window_sized((1280., 820.));
        rt.update(|s, _| {
            s.connect(
                vec![(
                    "local".into(),
                    ["python3", "-c", RELAY, log.to_str().unwrap(), mode]
                        .map(String::from)
                        .to_vec(),
                )],
                std::sync::Arc::new(|| {}),
            );
            if mode == "unknown-recovery" {
                s.live
                    .as_mut()
                    .unwrap()
                    .client
                    .use_journal(journal.clone())
                    .unwrap();
            }
            s.sidebar.scope = Some(crate::sidebar::Scope::Other);
            s.history.set_folder(scope.key("session"), true);
        });
        // The live sidebar defaults to Active and folds completed workers. Their
        // actual Board-derived count must appear before either action is exercised.
        wait(&mut rt, "synthetic exact owner Board", |nodes| {
            node(nodes, &scope.key("bursts-rest")).is_some_and(|row| row["name"] == "Completed (2)")
        });
        if mode == "unsupported" {
            act(&mut rt, &scope.key("bursts-menu"), Action::Click);
            let nodes = tree(&rt);
            let menu = node(&nodes, &scope.key("bursts-retire-finished")).unwrap();
            assert_eq!(menu["name"], "Retire finished (2)");
            assert!(has_state(&menu, "disabled"));
            assert!(
                menu["description"]
                    .as_str()
                    .unwrap()
                    .contains("does not support checking")
            );
            assert!(writes().is_empty());
            assert!(!previews.exists());
            drop(rt);
            for path in [&log, &previews, &boards, &journal] {
                let _ = std::fs::remove_file(path);
            }
            continue;
        }
        if matches!(mode, "success" | "unknown-recovery") {
            act(&mut rt, &scope.key("bursts-rest"), Action::Click);
            let nodes = tree(&rt);
            assert!(node(&nodes, &first.key("worker")).is_some());
            assert!(node(&nodes, &second.key("worker")).is_some());
            rt.update(|s, _| {
                s.worker_selection.begin_selecting(&scope);
                s.worker_selection.choose(
                    &first,
                    None,
                    &["block:first".into(), "block:second".into()],
                    false,
                );
                s.worker_selection.choose(
                    &second,
                    None,
                    &["block:first".into(), "block:second".into()],
                    false,
                );
            });
            rt.frame(0.);
            act(
                &mut rt,
                &scope.key("worker-selection-retire"),
                Action::Click,
            );
            wait(&mut rt, "selected previews", |nodes| {
                node(nodes, &key("confirm")).is_some_and(|confirm| !has_state(&confirm, "disabled"))
            });
            assert!(writes().is_empty());
            act(&mut rt, &key("cancel"), Action::Click);
            assert!(node(&tree(&rt), &key("dialog")).is_none());
            assert!(read(&mut rt, |s| s.worker_selection.contains(&first)
                && s.worker_selection.contains(&second)));
            act(
                &mut rt,
                &scope.key("worker-selection-retire"),
                Action::Click,
            );
        } else {
            act(&mut rt, &scope.key("bursts-menu"), Action::Click);
            let menu = node(&tree(&rt), &scope.key("bursts-retire-finished")).unwrap();
            assert_eq!(menu["name"], "Retire finished (2)");
            assert!(!has_state(&menu, "disabled"));
            act(&mut rt, &scope.key("bursts-retire-finished"), Action::Click);
        }
        assert_eq!(
            node(&tree(&rt), &key("dialog")).unwrap()["name"],
            "Retire 2 blocks?"
        );
        for target in [&first, &second] {
            let row = node(
                &tree(&rt),
                &crate::model::item_key(
                    "worker-retire-batch-recipient",
                    &scope,
                    target.worker.as_deref().unwrap(),
                ),
            )
            .unwrap();
            assert!(
                row["description"]
                    .as_str()
                    .unwrap()
                    .contains(target.worker.as_deref().unwrap())
            );
        }
        if mode == "noop" {
            wait(&mut rt, "both previews", |_| {
                std::fs::read_to_string(&previews).is_ok_and(|data| data.lines().count() == 2)
            });
            assert!(has_state(
                &node(&tree(&rt), &key("confirm")).unwrap(),
                "disabled"
            ));
            act(&mut rt, &key("cancel"), Action::Click);
        } else {
            wait(&mut rt, "exact set ready for one approval", |nodes| {
                node(nodes, &key("confirm")).is_some_and(|confirm| !has_state(&confirm, "disabled"))
            });
            assert!(writes().is_empty());
            act(&mut rt, &key("confirm"), Action::Click);
            wait(&mut rt, "scoped terminal batch outcome", |nodes| {
                node(nodes, &key("cancel")).is_some_and(|button| {
                    button["name"] == "Close" && !has_state(&button, "disabled")
                })
            });
            if mode == "success" {
                assert_eq!(
                    node(&tree(&rt), &key("dialog")).unwrap()["name"],
                    "Retired 2 blocks"
                );
                assert!(!read(&mut rt, |s| s.worker_selection.contains(&first)
                    || s.worker_selection.contains(&second)));
            } else {
                assert!(
                    node(&tree(&rt), &key("dialog")).unwrap()["name"]
                        .as_str()
                        .unwrap()
                        .contains("Could not close")
                );
            }
            let second_row = node(
                &tree(&rt),
                &crate::model::item_key("worker-retire-batch-recipient", &scope, "block:second"),
            )
            .unwrap();
            if writes_expected == 1 {
                assert!(
                    second_row["description"]
                        .as_str()
                        .unwrap()
                        .contains("Not sent")
                );
            }
            if matches!(mode, "unknown" | "unknown-recovery") {
                assert!(read(&mut rt, |s| s
                    .live
                    .as_ref()
                    .unwrap()
                    .client
                    .submissions()
                    .iter()
                    .any(|entry| entry.params["block"] == "block:first"
                        && matches!(
                            entry.state,
                            crate::engine::recovery::State::InspectStatus
                        ))));
            }
            act(&mut rt, &key("cancel"), Action::Click);
            assert!(node(&tree(&rt), &key("dialog")).is_none());
        }
        if mode == "unknown-recovery" {
            let original = read(&mut rt, |s| {
                s.live
                    .as_ref()
                    .unwrap()
                    .client
                    .submissions()
                    .iter()
                    .find(|entry| {
                        entry.host == "local"
                            && entry.params["effort"] == scope.session
                            && entry.params["block"] == "block:first"
                    })
                    .unwrap()
                    .clone()
            });
            let recovery =
                crate::model::item_key("worker-retire-recovery-dismiss", &first, &original.id);
            // Real owner Board now omits the worker whose reply was lost, although the
            // second selected worker remains. Recovery must not depend on its old row.
            rt.update(|s, _| {
                let updates = s.live.as_mut().unwrap().client.refresh_board(&scope);
                s.apply(updates);
            });
            wait(
                &mut rt,
                "owner now reports only the second worker",
                |nodes| {
                    node(nodes, &first.key("worker")).is_none()
                        && node(nodes, &second.key("worker")).is_some()
                },
            );
            assert!(read(&mut rt, |s| s.nav.worker(&first).is_none()
                && s.nav.worker(&second).is_some()));
            let action = node(&tree(&rt), &recovery)
                .expect("unresolved exact receipt remains accessible after closing the batch");
            assert!(
                action["description"]
                    .as_str()
                    .unwrap()
                    .contains("block:first in Synthetic batch on host local")
            );
            assert_eq!(writes().len(), 1);
            // Drop this window and reload its actual durable journal into a new client,
            // while the owner still reports the first worker absent.
            drop(rt);
            rt = window_sized((1280., 820.));
            rt.update(|s, _| {
                s.connect(
                    vec![(
                        "local".into(),
                        ["python3", "-c", RELAY, log.to_str().unwrap(), mode]
                            .map(String::from)
                            .to_vec(),
                    )],
                    std::sync::Arc::new(|| {}),
                );
                s.live
                    .as_mut()
                    .unwrap()
                    .client
                    .use_journal(journal.clone())
                    .unwrap();
            });
            wait(
                &mut rt,
                "original exact recovery receipt after restart",
                |nodes| node(nodes, &recovery).is_some(),
            );
            assert!(read(&mut rt, |s| s
                .live
                .as_ref()
                .unwrap()
                .client
                .submissions()
                .iter()
                .any(|entry| entry.id == original.id
                    && entry.host == original.host
                    && entry.op == original.op
                    && entry.params == original.params
                    && entry.digest == original.digest
                    && matches!(
                        entry.state,
                        crate::engine::recovery::State::InspectStatus
                    ))));
            assert_eq!(writes().len(), 1, "restarting never resends a close");
            act(&mut rt, &recovery, Action::Click);
            wait(
                &mut rt,
                "explicit inspection dismissal persisted without replay",
                |nodes| {
                    node(nodes, &recovery).is_none()
                        && std::fs::read_to_string(&journal)
                            .ok()
                            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
                            .is_some_and(|entries| {
                                entries.as_array().is_some_and(|entries| entries.is_empty())
                            })
                },
            );
            assert!(read(&mut rt, |s| s
                .live
                .as_ref()
                .unwrap()
                .client
                .submissions()
                .iter()
                .all(|entry| entry.id != original.id)));
            assert_eq!(writes().len(), 1);
        }
        let sent = writes();
        assert_eq!(sent.len(), writes_expected, "{mode}: {sent:?}");
        if writes_expected == 2 {
            let observed = std::fs::read_to_string(&boards).unwrap();
            assert!(
                observed.lines().any(|count| count == "1"),
                "post-receipt Board must be read before the next exact apply"
            );
        }
        drop(rt);
        for path in [&log, &previews, &boards, &journal] {
            let _ = std::fs::remove_file(path);
        }
    }
}
