//! What the Burst dialog and its toast say once the owner has answered a launch.

use rune::Runtime;
use rune::a11y::Action;

use super::{ARCHIVE_RELAY, act, has_state, node, pump, read, tree, window_sized};
use crate::Shell;
use crate::engine::Update;
use crate::model::Target;

fn atlas() -> Target {
    Target::session("local", "atlas")
}

/// Launches one burst of Atlas; `name` picks how the relay answers it.
fn launched(name: &str) -> (Runtime<Shell>, std::path::PathBuf) {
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
    pump(&mut rt, "the plan", |n| {
        node(n, &atlas().key("burst-plan")).is_some()
    });
    start(&mut rt);
    (rt, log)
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

    // The owner's config changes, its profiles are read and the plan is checked again.
    config_changed(&mut rt);
    pump(&mut rt, "the plan again", |n| {
        node(n, &atlas().key("burst-start")).is_some_and(|x| !has_state(&x, "disabled"))
    });
    assert!(failure(&rt), "the warning outlives the check");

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
