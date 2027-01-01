//! What the Burst dialog and its toast say once the owner has answered a launch.

use rune::Runtime;
use rune::a11y::Action;

use super::{ARCHIVE_RELAY, act, has_state, node, pump, read, rect, tree, window_sized};
use crate::Shell;
use crate::engine::Update;
use crate::model::Target;

fn atlas() -> Target {
    Target::session("local", "atlas")
}

/// Launches one burst of Atlas; `name` picks how the relay answers it.
fn launched(name: &str) -> (Runtime<Shell>, std::path::PathBuf) {
    let (mut rt, log) = opened(name);
    pump(&mut rt, "the plan", |n| {
        node(n, &atlas().key("burst-plan")).is_some()
    });
    start(&mut rt);
    (rt, log)
}

/// Opens Atlas's Burst dialog; `name` picks how the relay answers its plan check and launch.
fn opened(name: &str) -> (Runtime<Shell>, std::path::PathBuf) {
    let log = std::env::temp_dir().join(format!("rune-{name}-{}", std::process::id()));
    let _ = std::fs::remove_file(&log);
    let relay = [
        "python3",
        "-c",
        ARCHIVE_RELAY,
        log.to_str().unwrap(),
        crate::dashboard::FIXTURE,
    ]
    .map(String::from);
    let mut rt = window_sized((1280.0, 800.0));
    rt.update(|s, _| {
        s.connect(
            vec![("local".into(), relay.to_vec())],
            std::sync::Arc::new(|| {}),
        );
        s.sidebar.scope = Some(crate::sidebar::Scope::Project {
            host: "local".into(),
            key: "app".into(),
        });
    });
    pump(&mut rt, "Atlas", |n| {
        node(n, &atlas().key("session")).is_some()
    });
    rt.update(|s, tx| s.open(atlas(), tx));
    pump(&mut rt, "Burst", |n| {
        node(n, &atlas().key("dashboard-burst")).is_some_and(|x| !has_state(&x, "disabled"))
    });
    act(&mut rt, &atlas().key("dashboard-burst"), Action::Click);
    (rt, log)
}

/// `key` is drawn whole between the scrolled form and the buttons, which stay inside the window.
fn in_sight(rt: &mut Runtime<Shell>, key: &str) {
    // The dialog takes its height from the last frame's sizes.
    for _ in 0..3 {
        rt.frame(0.0);
    }
    let [_, form, _, form_height] = rect(rt, &atlas().key("burst-fields"));
    let [_, top, _, height] = rect(rt, key);
    let [_, footer, _, footer_height] = rect(rt, &atlas().key("burst-footer"));
    assert!(height > 0.0 && form_height > 0.0);
    assert!(form + form_height <= top, "{key} is in the scrolled form");
    assert!(top + height <= footer && footer + footer_height <= 800.0);
}

fn start(rt: &mut Runtime<Shell>) {
    rt.update(|s, _| {
        s.dashboard.burst_drafts.entry(atlas()).or_default().text = "A task".into();
    });
    rt.frame(0.0);
    act(rt, &atlas().key("burst-start"), Action::Click);
}

fn config_changed(rt: &mut Runtime<Shell>) {
    rt.update(|s, _| {
        s.apply(vec![Update::ConfigChanged {
            host: "local".into(),
        }]);
    });
    rt.frame(0.0);
}

fn failure(rt: &Runtime<Shell>) -> bool {
    node(&tree(rt), &atlas().key("burst-failure")).is_some_and(|x| {
        assert_eq!(x["name"], "Could not start the burst. Fixture refusal");
        true
    })
}

#[test]
fn a_failed_launch_stays_in_the_dialog_through_a_recheck() {
    let (mut rt, log) = launched("failed-burst");
    pump(&mut rt, "the failure", |n| {
        node(n, &atlas().key("burst-failure")).is_some()
    });
    assert!(failure(&rt));
    in_sight(&mut rt, &atlas().key("burst-failure"));

    // The owner's config changes, its profiles are read and the plan is checked again.
    config_changed(&mut rt);
    pump(&mut rt, "the plan again", |n| {
        node(n, &atlas().key("burst-start")).is_some_and(|x| !has_state(&x, "disabled"))
    });
    assert!(failure(&rt), "the warning outlives the check");
    in_sight(&mut rt, &atlas().key("burst-failure"));

    // Closing it is the end of the warning.
    rt.update(|s, _| s.dashboard.burst = None);
    rt.frame(0.0);
    act(&mut rt, &atlas().key("dashboard-burst"), Action::Click);
    pump(&mut rt, "a new plan", |n| {
        node(n, &atlas().key("burst-plan")).is_some()
    });
    assert!(!failure(&rt));

    // So is another launch, until that one's answer.
    start(&mut rt);
    pump(&mut rt, "the second failure", |n| {
        node(n, &atlas().key("burst-failure")).is_some()
    });
    config_changed(&mut rt);
    pump(&mut rt, "ready to retry", |n| {
        node(n, &atlas().key("burst-start")).is_some_and(|x| !has_state(&x, "disabled"))
    });
    act(&mut rt, &atlas().key("burst-start"), Action::Click);
    assert!(!failure(&rt), "a new launch replaces the old one's warning");
    let _ = std::fs::remove_file(log);
}

#[test]
fn a_long_failure_scrolls_and_leaves_start_in_the_window() {
    let (mut rt, log) = launched("failed-burst-long");
    let failure = atlas().key("burst-failure");
    pump(&mut rt, "the failure", |n| node(n, &failure).is_some());
    // The dialog grows to its new height over several frames.
    for _ in 0..30 {
        rt.frame(1.0 / 60.0);
    }
    let [_, form, _, form_height] = rect(&rt, &atlas().key("burst-fields"));
    let [_, top, _, height] = rect(&rt, &atlas().key("burst-problems"));
    let [_, start, _, start_height] = rect(&rt, &atlas().key("burst-start"));
    assert!(height > 40.0 && form_height > 100.0 && form + form_height <= top);
    assert!(top + height <= start && start + start_height <= 800.0);
    let before = rect(&rt, &failure)[1];
    rt.wheel(640.0, top + height / 2.0, -200.0);
    rt.frame(1.0 / 60.0);
    rt.frame(1.0 / 60.0);
    assert!(
        rect(&rt, &failure)[1] < before,
        "the rest scrolls into view"
    );
    let _ = std::fs::remove_file(log);
}

#[test]
fn a_failed_launch_checks_the_plan_again_by_itself() {
    let (mut rt, log) = launched("failed-burst-alone");
    pump(&mut rt, "the failure", |n| {
        node(n, &atlas().key("burst-failure")).is_some()
    });
    // No config change, focus or press: only the app's own poll, which `pump` leaves out, past its
    // debounce. Start comes back with the answer to a new check.
    for now in [0.0, 0.2] {
        rt.update(|s, tx| {
            s.poll_burst_choices(now, tx);
        });
    }
    pump(&mut rt, "ready to retry", |n| {
        node(n, &atlas().key("burst-start")).is_some_and(|x| !has_state(&x, "disabled"))
    });
    assert!(failure(&rt), "the warning outlives the check");
    let checks = std::fs::read_to_string(log.with_extension("checks")).unwrap();
    assert_eq!(checks.lines().count(), 2, "one for opening, one after");
    let _ = std::fs::remove_file(log.with_extension("checks"));
    let _ = std::fs::remove_file(log);
}

#[test]
fn a_refused_plan_says_why_beside_start() {
    let (mut rt, log) = opened("refused-burst");
    let refusal = |n: &[serde_json::Value]| {
        n.iter()
            .find(|x| x["name"] == "A branch named work already exists.")
            .and_then(|x| x["key"].as_str().map(str::to_owned))
    };
    pump(&mut rt, "the refusal", |n| refusal(n).is_some());
    let key = refusal(&tree(&rt)).unwrap();
    in_sight(&mut rt, &key);
    let _ = std::fs::remove_file(log);
}

#[test]
fn a_failed_plan_check_gives_the_owners_reason_and_stops_checking() {
    let (mut rt, log) = opened("unchecked-burst");
    let error = atlas().key("burst-error");
    pump(&mut rt, "the reason", |n| node(n, &error).is_some());
    let nodes = tree(&rt);
    assert_eq!(
        node(&nodes, &error).unwrap()["name"],
        "The owner could not check the burst. Choose a Repo or Directory for this burst. \
         The orchestrator has no usable directory."
    );
    assert!(!nodes.iter().any(|x| x["name"] == "Checking skills…"));
    in_sight(&mut rt, &error);
    let _ = std::fs::remove_file(log);
}

#[test]
fn a_started_bursts_toast_names_it_and_promises_no_receipt() {
    for (name, title) in [
        ("started-burst", "Burst started"),
        ("waiting-burst", "Burst starting"),
    ] {
        let (mut rt, log) = launched(name);
        pump(&mut rt, title, |n| {
            n.iter()
                .any(|x| x["role"] == "status" && x["name"] == title)
        });
        let nodes = tree(&rt);
        assert!(nodes.iter().any(|x| x["name"] == "started fixture-worker"));
        for x in &nodes {
            let about = x["description"].as_str().unwrap_or_default();
            assert!(!about.contains("receipt remains available"), "{about}");
        }
        assert!(read(&mut rt, |s| {
            let client = &s.live.as_ref().unwrap().client;
            !client.submissions().iter().any(|e| e.op == "burst.create")
        }));
        let _ = std::fs::remove_file(log);
    }
}
