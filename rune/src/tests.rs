//! Drives the real window state, view and key routing headlessly, and reads the results back
//! from the accessibility tree an agent or screen reader sees.

use rune::a11y::Action;
use rune::{Env, Key, KeyEvent, Runtime};
use serde_json::Value;

use super::*;
use fixture::{array, str};
use model::Selection;

fn window() -> Runtime<Shell> {
    let spec = shell();
    let size = spec.size;
    let mut rt = rune::App::new(spec).headless_runtime(size, Env::new(false, 1.0));
    rt.frame(0.0);
    rt
}

fn press(rt: &mut Runtime<Shell>, key: Key) {
    rt.key(KeyEvent {
        key,
        mods: Default::default(),
    });
    rt.frame(0.0);
}

fn act(rt: &mut Runtime<Shell>, key: &str, action: Action) {
    assert!(
        rt.accessibility_action(key, action, None),
        "{key} refused {action:?}"
    );
    rt.frame(0.0);
}

/// Focuses a sidebar row by its accessibility ID and activates it with Return.
fn open_by_keyboard(rt: &mut Runtime<Shell>, target: &Target) {
    act(rt, &target.key("worker"), Action::Focus);
    press(rt, Key::Enter);
}

fn read<T>(rt: &mut Runtime<Shell>, f: impl FnOnce(&Shell) -> T) -> T {
    let mut out = None;
    rt.update(|s, _| out = Some(f(s)));
    rt.frame(0.0);
    out.unwrap()
}

fn flatten(node: &Value, out: &mut Vec<Value>) {
    out.push(node.clone());
    for child in node["children"].as_array().into_iter().flatten() {
        flatten(child, out);
    }
}

fn tree(rt: &Runtime<Shell>) -> Vec<Value> {
    let mut nodes = Vec::new();
    flatten(&rt.accessibility_json(), &mut nodes);
    nodes
}

fn node(nodes: &[Value], key: &str) -> Option<Value> {
    let mut found = nodes.iter().filter(|n| n["key"] == key);
    let node = found.next().cloned();
    assert!(found.next().is_none(), "{key} is not unique");
    node
}

fn has_state(node: &Value, state: &str) -> bool {
    node["states"]
        .as_array()
        .is_some_and(|s| s.iter().any(|v| v == state))
}

/// Keys of the controls inside the conversation pane, in order.
fn conversation_controls(rt: &Runtime<Shell>) -> Vec<String> {
    let nodes = tree(rt);
    let mut pane = Vec::new();
    flatten(
        &node(&nodes, "conversation").expect("conversation pane"),
        &mut pane,
    );
    pane.iter()
        .filter(|n| {
            n["actions"]
                .as_array()
                .is_some_and(|a| a.iter().any(|v| v == "focus"))
        })
        .map(|n| {
            n["key"]
                .as_str()
                .expect("every control is keyed")
                .to_owned()
        })
        .collect()
}

fn selected_rows(nodes: &[Value]) -> Vec<String> {
    nodes
        .iter()
        .filter(|n| n["role"] == "list-box-option" && has_state(n, "selected"))
        .map(|n| n["key"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn replays_the_navigation_fixture_through_the_window() {
    let trace = fixture::trace();
    let mut rt = window();
    for (i, step) in array(&trace["steps"]).enumerate() {
        let (action, expect) = (&step["action"], &step["expect"]);
        let mut was_observation = false;
        rt.update(|s, _| was_observation = fixture::observe(&mut s.nav, action));
        rt.frame(0.0);
        if !was_observation {
            match str(&action["type"]) {
                "open-link" => {
                    let target = fixture::target(&action["target"]).unwrap();
                    rt.update(|s, tx| s.open(target, tx));
                    rt.frame(0.0);
                }
                "open-worker-by-keyboard" => {
                    open_by_keyboard(&mut rt, &fixture::target(&action["target"]).unwrap())
                }
                "edit-draft" => {
                    let open = read(&mut rt, |s| s.nav.open_target().cloned()).unwrap();
                    act(&mut rt, &open.key("composer"), Action::Focus);
                    press(&mut rt, Key::Text(str(&action["text"]).into()));
                }
                other => panic!("step {i}: unknown action {other}"),
            }
        }

        let nodes = tree(&rt);
        let (selection, status) = read(&mut rt, |s| {
            (s.nav.selection.clone(), s.nav.status().map(str::to_owned))
        });
        let expected = fixture::target(&expect["selection"]);
        let open = match &selection {
            Selection::Open(target) => Some(target.clone()),
            _ => None,
        };
        assert_eq!(open, expected, "step {i}: selection");
        assert_eq!(
            status.as_deref(),
            expect["status"].as_str(),
            "step {i}: status"
        );
        assert_eq!(
            node(&nodes, "conversation-status")
                .map(|n| n["name"].clone())
                .unwrap_or(Value::Null),
            expect["status"],
            "step {i}: visible status"
        );
        let row = |t: &Target| {
            t.key(if t.worker.is_some() {
                "worker"
            } else {
                "session"
            })
        };
        assert_eq!(
            selected_rows(&nodes),
            open.iter().map(row).collect::<Vec<_>>(),
            "step {i}: selected rows"
        );

        if expect["focus"] == "selected-worker" {
            let key = open.as_ref().unwrap().key("worker");
            assert!(
                has_state(&node(&nodes, &key).unwrap(), "focused"),
                "step {i}: focus left {key}"
            );
        }
        if let Some(order) = expect["workerOrder"].as_array() {
            let session = open.as_ref().unwrap();
            let prefix = format!("{}:", session.session_target().key("worker"));
            let rows: Vec<_> = nodes
                .iter()
                .filter_map(|n| n["key"].as_str()?.strip_prefix(&prefix).map(Value::from))
                .collect();
            assert_eq!(&rows, order, "step {i}: worker order");
        }
        if let Some(output) = expect["output"].as_array() {
            let log = node(&nodes, &open.as_ref().unwrap().key("transcript")).expect("transcript");
            let lines: Vec<_> = log["children"]
                .as_array()
                .unwrap()
                .iter()
                .map(|m| m["name"].clone())
                .collect();
            assert_eq!(&lines, output, "step {i}: transcript");
        }
        if let Some(draft) = expect["draft"].as_str() {
            let composer = node(&nodes, &open.as_ref().unwrap().key("composer")).expect("composer");
            assert_eq!(
                composer["value"].as_str().unwrap_or(""),
                draft,
                "step {i}: draft"
            );
        }
        if let Some(target) = fixture::target(&expect["unresolvedTarget"]) {
            assert!(
                matches!(&selection, Selection::Unresolved(t, _) if *t == target),
                "step {i}: unresolved"
            );
        }

        // Only the controls valid for what is open exist, and none of them can mutate.
        let controls = conversation_controls(&rt);
        let effort_actions = controls
            .iter()
            .any(|k| k.starts_with("sweep:") || k.starts_with("archive-effort:"));
        if let Some(expected) = expect["effortActions"].as_bool() {
            assert_eq!(
                effort_actions, expected,
                "step {i}: effort actions {controls:?}"
            );
        }
        let expected_controls: Vec<String> = match (
            &selection,
            read(&mut rt, |s| s.nav.open_session().map(|s| s.kind)),
        ) {
            (Selection::Open(t), Some(model::SessionKind::Plain)) => vec![t.key("make-effort")],
            (Selection::Open(t), Some(model::SessionKind::Effort)) => {
                let mut keys = vec![
                    t.session_target().key("sweep"),
                    t.session_target().key("archive-effort"),
                ];
                if t.worker.is_some() {
                    keys.extend([t.key("composer"), t.key("send")]);
                }
                keys
            }
            _ => vec![],
        };
        assert_eq!(controls, expected_controls, "step {i}: controls");
        if expect["sessionKind"] == "session" {
            assert!(!effort_actions);
        }
        assert_eq!(expect["outboundCommands"], 0);
        for n in nodes.iter().filter(|n| n["role"] == "button") {
            assert!(
                has_state(n, "disabled")
                    && !n["actions"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|a| a == "click"),
                "step {i}: {n} can dispatch"
            );
        }
    }
}

#[test]
fn namesakes_are_targeted_by_host_qualified_id_after_reordering() {
    let mut rt = window();
    let local = Target::worker("local", "atlas", "b");
    let studio = Target::worker("studio", "atlas", "b");
    let nodes = tree(&rt);
    let namesakes: Vec<_> = nodes
        .iter()
        .filter(|n| n["name"] == "Worker B" && n["role"] == "list-box-option")
        .collect();
    assert_eq!(namesakes.len(), 2);
    assert_ne!(namesakes[0]["key"], namesakes[1]["key"]);
    let studio_row = node(&nodes, &studio.key("worker")).unwrap();
    assert_eq!(
        studio_row["description"],
        "Open the conversation with Worker B (worker b) in Atlas on host studio. Status: working."
    );
    assert!(
        studio_row["actions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a == "click")
    );

    // An agent targets the row by ID: focus it, then activate it.
    act(&mut rt, &studio.key("worker"), Action::Focus);
    act(&mut rt, &studio.key("worker"), Action::Click);
    for host in ["studio", "local"] {
        rt.update(|s, _| {
            let worker = model::Worker {
                id: "b".into(),
                name: "Worker B".into(),
                state: "idle".into(),
                output: vec![],
            };
            // A namesake that is not `b`: same name, different ID, inserted above.
            s.nav.insert_worker(
                host,
                "atlas",
                Some("b"),
                model::Worker {
                    id: "b2".into(),
                    ..worker
                },
            );
        });
        rt.frame(0.0);
    }
    rt.update(|s, _| s.nav.append_output(&studio, "Studio B keeps going."));
    rt.frame(0.0);

    let nodes = tree(&rt);
    assert!(has_state(
        &node(&nodes, &studio.key("worker")).unwrap(),
        "focused"
    ));
    assert_eq!(selected_rows(&nodes), [studio.key("worker")]);
    let log = node(&nodes, &studio.key("transcript")).unwrap();
    assert_eq!(
        log["children"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["name"].clone())
            .collect::<Vec<_>>(),
        ["Studio B started.", "Studio B keeps going."]
    );
    assert!(node(&nodes, &local.key("transcript")).is_none());
    let send = node(&nodes, &studio.key("send")).unwrap();
    assert!(
        send["description"]
            .as_str()
            .unwrap()
            .starts_with("Send the draft to Worker B in Atlas on host studio.")
    );
    assert_eq!(
        node(&nodes, &studio.key("composer")).unwrap()["description"],
        "Draft a message to Worker B in Atlas on host studio. The draft stays with this worker on this host."
    );
    assert_eq!(
        node(&nodes, "conversation-subtitle").unwrap()["name"],
        "Atlas · studio"
    );
}

#[test]
fn arrow_keys_move_through_the_sidebar_and_return_opens() {
    let mut rt = window();
    press(&mut rt, Key::Tab);
    let focused = |rt: &Runtime<Shell>| -> Vec<String> {
        tree(rt)
            .iter()
            .filter(|n| has_state(n, "focused"))
            .map(|n| n["key"].as_str().unwrap_or("").to_owned())
            .collect()
    };
    assert_eq!(focused(&rt), ["session:local:atlas"]);
    press(&mut rt, Key::Down);
    press(&mut rt, Key::Down);
    assert_eq!(focused(&rt), ["worker:local:atlas:b"]);
    assert_eq!(
        read(&mut rt, |s| s.nav.selection.clone()),
        Selection::None,
        "arrows move focus without opening"
    );
    press(&mut rt, Key::Enter);
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(Target::worker("local", "atlas", "b"))
    );
    press(&mut rt, Key::Down);
    press(&mut rt, Key::Down);
    press(&mut rt, Key::Enter);
    assert_eq!(focused(&rt), ["worker:studio:atlas:b"]);
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(Target::worker("studio", "atlas", "b"))
    );
    // Tab leaves the list for the conversation's controls, in reading order.
    press(&mut rt, Key::Tab);
    assert_eq!(focused(&rt), ["sweep:studio:atlas"]);
}

#[test]
fn transcript_scroll_positions_are_kept_per_host() {
    let mut rt = window();
    let local = Target::worker("local", "atlas", "b");
    let studio = Target::worker("studio", "atlas", "b");
    rt.update(|s, _| {
        for target in [&local, &studio] {
            for n in 0..40 {
                s.nav
                    .append_output(target, format!("{} line {n}", target.host));
            }
        }
    });
    rt.frame(0.0);
    let offset = |rt: &Runtime<Shell>, t: &Target| {
        rt.scroll_offset_f64(&t.key("transcript"))
            .expect("transcript mounted")
            .1
    };

    let mut left = Vec::new();
    for (target, up) in [(&local, 300.0), (&studio, 700.0)] {
        open_by_keyboard(&mut rt, target);
        rt.settle_all();
        rt.frame(0.0);
        let bottom = offset(&rt, target);
        assert!(
            bottom > 1000.0,
            "a new transcript opens at its end ({bottom})"
        );
        // shortcut: headless wheel input left the viewport still, so this scrolls as Tx does.
        rt.update(|_, tx| {
            tx.scroll_to_instant(target.key("transcript"), 0.0, (bottom - up) as f32)
        });
        rt.settle_all();
        rt.frame(0.0);
        left.push(offset(&rt, target));
    }
    assert!(
        left[0] > 0.0 && left[1] > 0.0 && (left[0] - left[1]).abs() > 100.0,
        "{left:?}"
    );

    for (target, expected) in [(&local, left[0]), (&studio, left[1]), (&local, left[0])] {
        open_by_keyboard(&mut rt, target);
        rt.settle_all();
        rt.frame(0.0);
        assert!(
            (offset(&rt, target) - expected).abs() < 0.5,
            "{} restored to {} not {expected}",
            target.host,
            offset(&rt, target)
        );
    }

    // Left at its end, a transcript reopens at its end and keeps following new output.
    rt.update(|_, tx| tx.scroll_to_instant(local.key("transcript"), 0.0, f32::MAX));
    rt.frame(0.0);
    open_by_keyboard(&mut rt, &studio);
    open_by_keyboard(&mut rt, &local);
    rt.update(|s, _| s.nav.append_output(&local, "local streams on"));
    rt.settle_all();
    rt.frame(0.0);
    let end = rt.scroll_max_f64(&local.key("transcript")).unwrap().1;
    assert!(
        end > left[0] && (offset(&rt, &local) - end).abs() < 0.5,
        "{} not at end {end}",
        offset(&rt, &local)
    );
}
