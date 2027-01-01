//! Drives the real window state, view and key routing headlessly, and reads the results back
//! from the accessibility tree an agent or screen reader sees.

use rune::a11y::Action;
use rune::{Env, Key, KeyEvent, Runtime};
use serde_json::Value;

use super::*;
use fixture::{array, str};
use model::{InboxItem, InboxKind, Selection};

#[path = "tests/transcript_rows.rs"]
mod transcript_rows;

fn window() -> Runtime<Shell> {
    window_sized(shell().size)
}

pub(crate) fn window_sized(size: (f32, f32)) -> Runtime<Shell> {
    let mut rt = app().headless_runtime(size, Env::new(false, 1.0));
    rt.frame(0.0);
    rt
}

/// The window after every board observation in the trace, as `--scene observed` starts.
fn observed(size: (f32, f32)) -> Runtime<Shell> {
    let mut rt = window_sized(size);
    rt.update(|s, _| {
        for step in array(&fixture::trace()["steps"]) {
            fixture::observe(&mut s.nav, &step["action"]);
        }
    });
    rt.frame(0.0);
    rt
}

/// Plain body text uses a positional suffix; stable row and action keys use message IDs.
fn transcript_lines(nodes: &[Value], target: &Target) -> Option<Vec<Value>> {
    let mut log = Vec::new();
    flatten(&node(nodes, &target.key("transcript"))?, &mut log);
    let prefix = format!("{}:", target.key("message"));
    Some(
        log.iter()
            .filter(|n| {
                n["key"]
                    .as_str()
                    .and_then(|key| key.strip_prefix(&prefix))
                    .is_some_and(|suffix| suffix.parse::<usize>().is_ok())
            })
            .map(|n| n["name"].clone())
            .collect(),
    )
}

pub(crate) fn press(rt: &mut Runtime<Shell>, key: Key) {
    rt.key(KeyEvent {
        key,
        mods: Default::default(),
    });
    rt.frame(0.0);
}

pub(crate) fn act(rt: &mut Runtime<Shell>, key: &str, action: Action) {
    assert!(
        rt.accessibility_action(key, action, None),
        "{key} refused {action:?}"
    );
    rt.frame(0.0);
}

/// Focuses a specific control by its accessibility ID and activates it with Return.
fn activate_by_return(rt: &mut Runtime<Shell>, key: &str) {
    act(rt, key, Action::Focus);
    press(rt, Key::Enter);
}

/// Focuses a sidebar row by its accessibility ID and activates it with Return.
pub(crate) fn open_by_keyboard(rt: &mut Runtime<Shell>, target: &Target) {
    act(rt, &target.key("worker"), Action::Focus);
    press(rt, Key::Enter);
}

pub(crate) fn read<T>(rt: &mut Runtime<Shell>, f: impl FnOnce(&Shell) -> T) -> T {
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

pub(crate) fn tree(rt: &Runtime<Shell>) -> Vec<Value> {
    let mut nodes = Vec::new();
    flatten(&rt.accessibility_json(), &mut nodes);
    nodes
}

pub(crate) fn node(nodes: &[Value], key: &str) -> Option<Value> {
    let mut found = nodes.iter().filter(|n| n["key"] == key);
    let node = found.next().cloned();
    assert!(found.next().is_none(), "{key} is not unique");
    node
}

pub(crate) fn has_state(node: &Value, state: &str) -> bool {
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
            let prefix = format!(
                "{}:",
                Target::session(&session.host, &session.session).key("worker")
            );
            let rows: Vec<_> = nodes
                .iter()
                .filter_map(|n| n["key"].as_str()?.strip_prefix(&prefix).map(Value::from))
                .collect();
            assert_eq!(&rows, order, "step {i}: worker order");
        }
        if let Some(output) = expect["output"].as_array() {
            let lines = transcript_lines(&nodes, open.as_ref().unwrap()).expect("transcript");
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

        // Only the controls valid for what is open exist, and none of them can mutate. Effort
        // upkeep lives in the effort row's actions menu, as the renderer keeps it.
        let open_session = open.as_ref().map(|t| Target::session(&t.host, &t.session));
        let effort_actions = open_session
            .as_ref()
            .is_some_and(|t| node(&nodes, &t.key("row-menu")).is_some());
        if let Some(expected) = expect["effortActions"].as_bool() {
            assert_eq!(effort_actions, expected, "step {i}: effort actions");
        }
        let controls = conversation_controls(&rt);
        match &selection {
            Selection::Open(t) if t.worker.is_some() => {
                assert_eq!(
                    controls,
                    [t.key("composer"), t.key("send")],
                    "step {i}: controls"
                )
            }
            // A session opens its dashboard: effort upkeep only for an effort (EFT-318).
            Selection::Open(t) => {
                let effort = expect["sessionKind"] != "session";
                for purpose in ["dashboard-sweep", "dashboard-retire", "dashboard-more"] {
                    assert_eq!(
                        controls.contains(&t.key(purpose)),
                        effort,
                        "step {i}: {purpose}"
                    );
                }
                assert_eq!(
                    node(&nodes, &t.key("dashboard-make-effort")).is_some(),
                    !effort,
                    "step {i}: make-effort"
                );
            }
            // A link that resolves to nothing offers no action at all (EFT-317).
            _ => assert!(controls.is_empty(), "step {i}: controls {controls:?}"),
        }
        if expect["sessionKind"] == "session" {
            assert!(!effort_actions);
            let promote =
                node(&nodes, &open_session.unwrap().key("make-effort")).expect("make-effort");
            assert!(has_state(&promote, "disabled"), "step {i}: {promote}");
        }
        assert_eq!(expect["outboundCommands"], 0);
        for n in nodes.iter().filter(|n| n["role"] == "button") {
            if n["key"] == "setup-guide" {
                assert!(has_state(n, "collapsed"));
                for action in ["click", "focus", "expand"] {
                    assert!(n["actions"].as_array().unwrap().iter().any(|a| a == action));
                }
                continue;
            }
            // Only local presentation acts: an effort row's menu trigger, the workspace panel's
            // toggle and its Config disclosure, and burst rows, the dashboard's tabs and Blocks
            // rows and checkout menus (local navigation and copying), Back and Forward,
            // Settings, Project and New effort, which send nothing without an engine.
            if n["key"].as_str().is_some_and(|k| {
                [
                    "row-menu:",
                    "burst-config:",
                    "burst:",
                    "collapse:",
                    "shelf:",
                    "bursts:",
                    "mark-read:",
                    "bursts-menu:",
                    "bursts-rest:",
                    "dashboard-more:",
                    "dashboard-tab-",
                    "dashboard-block:",
                    "checkouts-scope-",
                    "checkout-fold-toggle:",
                    "checkout-agent:",
                    "checkout-menu:",
                ]
                .iter()
                .any(|p| k.starts_with(p))
                    || [
                        "right-panel-toggle",
                        "project-scope",
                        "sidebar-clear-search",
                        "sidebar-toggle",
                        "history-back",
                        "history-forward",
                        "settings",
                        "project-scope",
                        "new-effort",
                    ]
                    .contains(&k)
            }) {
                continue;
            }
            assert!(
                has_state(n, "disabled")
                    && !n["actions"]
                        .as_array()
                        .into_iter()
                        .flatten()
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
        "Open the conversation with Worker B (worker b) in Atlas on host studio. Status: Working."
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
                accepted: false,
                unfinished: false,
                since: None,
                output: vec![],
                ..Default::default()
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
    assert_eq!(
        transcript_lines(&nodes, &studio).unwrap(),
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
    let rex = node(&nodes, &studio.key("open-in-rex")).unwrap();
    assert_eq!(rex["name"], "Open in Rex");
    assert!(
        rex["description"]
            .as_str()
            .unwrap()
            .starts_with("Opens the Rex block for Worker B in Atlas on host studio.")
    );
    assert!(node(&nodes, &local.key("open-in-rex")).is_none());
}

#[test]
fn arrow_keys_move_through_the_sidebar_and_return_opens() {
    let mut rt = window();
    let focused = |rt: &Runtime<Shell>| -> Vec<String> {
        tree(rt)
            .iter()
            .filter(|n| has_state(n, "focused"))
            .map(|n| n["key"].as_str().unwrap_or("").to_owned())
            .collect()
    };
    // The newly actionable project selector and search field precede the session list.
    press(&mut rt, Key::Tab);
    assert_eq!(focused(&rt), ["project-scope"]);
    press(&mut rt, Key::Tab);
    assert_eq!(focused(&rt), ["sidebar-search"]);
    press(&mut rt, Key::Tab);
    assert_eq!(focused(&rt), ["new-effort"]);
    act(&mut rt, "session:local:atlas", Action::Focus);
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
    // Hosts in order: local's Atlas and Scratch, then studio's Atlas and its worker.
    for _ in 0..3 {
        press(&mut rt, Key::Down);
    }
    press(&mut rt, Key::Enter);
    assert_eq!(focused(&rt), ["worker:studio:atlas:b"]);
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(Target::worker("studio", "atlas", "b"))
    );
    // Tab leaves the list for the sidebar's Setup guide and Settings, then the conversation's controls, in
    // reading order.
    press(&mut rt, Key::Tab);
    assert_eq!(focused(&rt), ["setup-guide"]);
    press(&mut rt, Key::Tab);
    assert_eq!(focused(&rt), ["settings"]);
    press(&mut rt, Key::Tab);
    assert_eq!(focused(&rt), ["composer:studio:atlas:b"]);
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
                    .append_output(target, &format!("{} line {n}", target.host));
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
        let end = rt.scroll_max_f64(&target.key("transcript")).unwrap().1;
        assert!(
            bottom > 800.0 && (bottom - end).abs() < 0.5,
            "a new transcript opens at its end ({bottom} of {end})"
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

#[test]
fn effort_upkeep_is_in_the_effort_rows_actions_menu() {
    let mut rt = window();
    let atlas = Target::session("local", "atlas");
    let nodes = tree(&rt);
    let trigger = node(&nodes, &atlas.key("row-menu")).expect("menu trigger");
    assert_eq!(trigger["name"], "Atlas: actions");
    assert!(node(&nodes, &Target::session("local", "scratch").key("row-menu")).is_none());
    assert!(
        node(&nodes, &atlas.key("sweep")).is_none(),
        "closed until opened"
    );

    act(&mut rt, &atlas.key("row-menu"), Action::Click);
    rt.settle_all();
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert!(has_state(
        &node(&nodes, &atlas.key("row-menu")).unwrap(),
        "expanded"
    ));
    let sweep = node(&nodes, &atlas.key("sweep")).expect("sweep");
    let archive = node(&nodes, &atlas.key("archive-effort")).expect("archive");
    assert_eq!(sweep["name"], "Sweep finished work…");
    assert_eq!(sweep["role"], "menu-item");
    assert_eq!(archive["name"], "Archive effort…");
    assert!(sweep["description"].as_str().unwrap().starts_with(
        "Preview cleaning up merged work in the Atlas on host local effort before anything changes."
    ));
    assert!(archive["description"].as_str().unwrap().starts_with(
        "Preview archiving the Atlas on host local effort and what it leaves on disk."
    ));
    for item in [&sweep, &archive] {
        assert!(has_state(item, "disabled"), "{item}");
        assert!(
            !item["actions"]
                .as_array()
                .unwrap()
                .iter()
                .any(|a| a == "click")
        );
    }
    assert!(
        has_state(&sweep, "focused"),
        "the menu focuses its first item"
    );

    press(&mut rt, Key::Escape);
    rt.settle_all();
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert!(node(&nodes, &atlas.key("sweep")).is_none());
    assert!(has_state(
        &node(&nodes, &atlas.key("session")).unwrap(),
        "focused"
    ));
}

pub(crate) fn rect(rt: &Runtime<Shell>, key: &str) -> [f32; 4] {
    let found: Vec<_> = rt
        .elements()
        .into_iter()
        .filter(|e| e.key.as_deref() == Some(key))
        .collect();
    assert_eq!(found.len(), 1, "{key}");
    found[0].rect
}

fn assert_rects(rt: &Runtime<Shell>, expected: &[(&str, [f32; 4])]) {
    let wrong: Vec<_> = expected
        .iter()
        .map(|(key, want)| (*key, *want, rect(rt, key)))
        .filter(|(_, want, got)| want.iter().zip(got).any(|(a, b)| (a - b).abs() > 0.01))
        .collect();
    assert!(wrong.is_empty(), "(key, React, Rune): {wrong:#?}");
}

#[test]
fn native_chrome_is_outside_the_content_viewport() {
    let rt = window_sized((960.0, 600.0));
    assert_eq!(rt.chrome_insets(), rune::ChromeInsets::default());
    assert_eq!(rect(&rt, "effort-shell"), [0.0, 0.0, 960.0, 600.0]);
}

/// Rects measured in the React renderer at 960 × 600 and 1280 × 800, scale 1, with the same
/// fixture and the open worker's row focused (the evidence folder's `eft-parity-react-*.json`),
/// at Electron's macOS sidebar width: 272, not the browser's 256 (EFT-379). Every row in the
/// sidebar is 16 wider and everything beside it starts 16 further right.
#[test]
fn matches_the_renderer_geometry() {
    let local = Target::worker("local", "atlas", "b");
    let studio = Target::worker("studio", "atlas", "b");
    let mut rt = observed((960.0, 600.0));
    open_by_keyboard(&mut rt, &local);
    rt.settle_all();
    rt.frame(0.0);
    assert_rects(
        &rt,
        &[
            ("sidebar", [0.0, 0.0, 272.0, 600.0]),
            // The standard native titlebar is outside the viewport.
            ("sidebar-toggle", [10.0, 12.0, 28.0, 28.0]),
            ("wordmark", [50.0, 16.0, 5089.0 * 20.0 / 1495.0, 20.0]),
            (
                "history-back",
                [54.0 + 5089.0 * 20.0 / 1495.0, 12.0, 28.0, 28.0],
            ),
            (
                "history-forward",
                [82.0 + 5089.0 * 20.0 / 1495.0, 12.0, 28.0, 28.0],
            ),
            ("project-scope", [8.0, 60.0, 255.0, 32.0]),
            // The actual EFT-384 Electron reference input: h-8 wrapper, 21pt text field.
            ("sidebar-search", [40.0, 101.5, 183.0, 21.0]),
            ("sidebar-list", [0.0, 136.0, 271.0, 368.0]),
            ("shelf:local", [10.0, 136.0, 251.0, 32.0]),
            ("session:local:atlas", [8.0, 177.0, 255.0, 32.0]),
            ("collapse:local:atlas", [209.0, 181.0, 24.0, 24.0]),
            ("row-menu:local:atlas", [233.0, 181.0, 24.0, 24.0]),
            ("bursts-section:local:atlas", [36.0, 210.0, 227.0, 32.0]),
            ("worker:local:atlas:a", [8.0, 243.0, 255.0, 36.0]),
            ("worker:local:atlas:inserted", [8.0, 280.0, 255.0, 36.0]),
            ("worker:local:atlas:b", [8.0, 317.0, 255.0, 36.0]),
            ("session:local:scratch", [8.0, 362.0, 255.0, 32.0]),
            ("no-blocks:local:scratch", [8.0, 395.0, 255.0, 32.0]),
            ("make-effort:local:scratch", [8.0, 428.0, 255.0, 34.0]),
            ("shelf:studio", [10.0, 463.0, 251.0, 32.0]),
            ("setup-guide", [8.0, 508.0, 255.0, 44.0]),
            ("settings", [8.0, 560.0, 32.0, 32.0]),
            ("conversation-header", [272.0, 0.0, 688.0, 52.0]),
            ("right-panel-toggle", [919.0, 12.0, 28.0, 28.0]),
            ("message:local:atlas:b:0", [324.0, 78.0, 584.0, 22.75]),
            ("message:local:atlas:b:1", [324.0, 108.75, 584.0, 22.75]),
            ("composer-row:local:atlas:b", [320.0, 472.0, 592.0, 108.0]),
            ("composer:local:atlas:b", [333.0, 485.0, 566.0, 50.0]),
            ("send:local:atlas:b", [871.0, 539.0, 32.0, 32.0]),
        ],
    );
    assert_eq!(rect(&rt, "conversation-title")[0], 364.0);
    assert!(
        rt.elements()
            .iter()
            .all(|e| !e.key.as_deref().unwrap_or("").starts_with("inspector"))
    );

    // Opening Studio's Worker B, below the list's end, scrolls it into view as Chromium's
    // focus() does: centred if needed, so the list stops at its end (110 points down). The
    // reveal reads the presented frame, so it lands on a later one, before Return opens the row.
    act(&mut rt, &studio.key("worker"), Action::Focus);
    rt.frame(0.25);
    rt.frame(0.5);
    press(&mut rt, Key::Enter);
    assert_rects(
        &rt,
        &[
            ("worker:studio:atlas:b", [8.0, 460.0, 255.0, 36.0]),
            ("shelf:local", [10.0, 26.0, 251.0, 32.0]),
            ("message:studio:atlas:b:0", [324.0, 78.0, 584.0, 22.75]),
        ],
    );

    // Wide enough to dock it, the session inspector opens at 380 points and the chat narrows.
    let mut rt = observed((1280.0, 800.0));
    open_by_keyboard(&mut rt, &studio);
    rt.settle_all();
    rt.frame(0.0);
    assert_rects(
        &rt,
        &[
            ("sidebar-list", [0.0, 136.0, 271.0, 568.0]),
            ("worker:studio:atlas:b", [8.0, 570.0, 255.0, 36.0]),
            ("conversation-header", [272.0, 0.0, 628.0, 52.0]),
            ("inspector:studio:atlas:b", [900.0, 0.0, 380.0, 800.0]),
            (
                "inspector-tab:session",
                [909.0, 14.0, rect(&rt, "inspector-tab:session")[2], 24.0],
            ),
            ("right-panel-toggle", [1239.0, 12.0, 28.0, 28.0]),
            ("composer-row:studio:atlas:b", [320.0, 672.0, 532.0, 108.0]),
            ("composer:studio:atlas:b", [333.0, 685.0, 506.0, 50.0]),
            ("send:studio:atlas:b", [811.0, 739.0, 32.0, 32.0]),
        ],
    );
    let toggle = node(&tree(&rt), "right-panel-toggle").unwrap();
    assert!(has_state(&toggle, "checked"), "{toggle}");
}

#[test]
fn the_inspector_docks_by_the_renderers_rule() {
    use view::inspector_width;
    let beside = |window| inspector_width(window, theme::sidebar_width(window, None));
    assert_eq!(beside(960.0), None);
    assert_eq!(beside(1031.0), None, "a 759-point row is a sheet");
    assert_eq!(beside(1032.0), Some(320.0), "docked at its narrowest");
    assert_eq!(beside(1076.0), Some(364.0), "the chat keeps 27.5rem");
    assert_eq!(beside(1280.0), Some(380.0));
    // With no sidebar in the row (collapsed, or a drawer), the whole window is the row.
    assert_eq!(inspector_width(760.0, 0.0), Some(320.0));
}

#[test]
fn the_rex_mark_draws_the_renderers_outline() {
    let squash = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    let source = theme::REX_SOURCE;
    let shapes = &source[source.find("<path").unwrap()..source.find("</g>").unwrap()];
    assert!(squash(theme::REX.body).contains(&squash(shapes)));
}

#[test]
fn the_wordmark_copy_draws_the_renderers_paths() {
    let paths = |svg: &str| -> Vec<String> {
        svg.split("<path")
            .skip(1)
            .map(|p| p.split("/>").next().unwrap().to_owned())
            .collect()
    };
    let copy = include_str!("../assets/effort-wordmark.svg");
    assert!(!paths(theme::WORDMARK_SOURCE).is_empty());
    assert_eq!(paths(copy), paths(theme::WORDMARK_SOURCE));
}

/// A relay that holds the first two conversation reads until the third, then answers newest
/// first. After that it reports Rex down, and exits on the next conversation read. Its next run
/// answers straight away.
const HELD_RELAY: &str = r#"
import json, os, sys
log, restarted = sys.argv[1], sys.argv[1] + ".restarted"
def say(frame):
    print(json.dumps(frame), flush=True)
def answer(request, result):
    say({"version": 1, "id": request["id"], "result": result})
def slice_of(request, text):
    answer(request, {"messages": [{"id": "m", "role": "assistant", "text": text}]})
def revision(sequence):
    return {"host": "local", "epoch": "new" if second else "old", "sequence": sequence, "observedAt": "2026-12-13T10:00:00Z"}
second = os.path.exists(restarted)
held, down = [], False
say({"version": 1, "engine": "typescript", "link": "up"})
for line in sys.stdin:
    request = json.loads(line)
    with open(log, "a") as out:
        out.write(request["op"] + "\n")
    op = request["op"]
    if op == "ping":
        ops = ["portfolio", "board", "transcript.slice"]
        say({"id": request["id"], "result": {"runtime": "typescript", "protocol": {"version": 1, "operations": ops}}})
    elif op == "portfolio":
        answer(request, [{"name": "Atlas", "effort": True, "live": True}])
    elif op == "board":
        answer(request, {"name": "Atlas", "host": "local", "revision": revision(1), "blocks": [{"id": "block:" + w, "name": "Worker " + w, "state": "idle"} for w in "ab"]})
    elif second:
        slice_of(request, "after restart")
    elif down:
        open(restarted, "w").close()
        break
    else:
        held.append(request)
        if len(held) == 1:
            say({"version": 1, "patch": {"effort": "Atlas", "block": "block:a", "fields": {"state": "working"}, "revision": revision(2)}})
        if len(held) == 3:
            for request, text in zip(reversed(held), ["final A", "B", "oldest A"]):
                slice_of(request, text)
            say({"version": 1, "engine": "typescript", "link": "down"})
            down = True
"#;

/// Frames the window until `done`, applying updates the way `poll` does.
pub(crate) fn pump(rt: &mut Runtime<Shell>, what: &str, done: impl Fn(&[Value]) -> bool) {
    let start = std::time::Instant::now();
    let deadline = start + std::time::Duration::from_secs(20);
    loop {
        rt.update(|s, tx| {
            s.poll(start.elapsed().as_secs_f64(), tx);
        });
        rt.frame(0.0);
        if done(&tree(rt)) {
            return;
        }
        assert!(std::time::Instant::now() < deadline, "never saw {what}");
        std::thread::yield_now();
    }
}

pub(crate) fn labelled(nodes: &[Value], key: &str, label: &str) -> bool {
    node(nodes, key).is_some_and(|n| n["name"] == label)
}

#[test]
fn a_late_read_never_reaches_the_window_and_a_restarted_engine_is_read_again() {
    let log = std::env::temp_dir().join(format!("rune-held-{}", std::process::id()));
    let _ = std::fs::remove_file(&log);
    let _ = std::fs::remove_file(log.with_extension("restarted"));
    let relay = ["python3", "-c", HELD_RELAY, log.to_str().unwrap()].map(String::from);
    let mut rt = window();
    rt.update(|s, _| {
        s.connect(
            vec![("local".into(), relay.to_vec())],
            std::sync::Arc::new(|| {}),
        );
        s.sidebar.scope = Some(crate::sidebar::Scope::Other);
    });

    assert!(read(&mut rt, |s| s.presentation.is_empty()));
    // The fixture's setup count says nothing about this Mac.
    rt.frame(0.0);
    let nodes = tree(&rt);
    let guide = node(&nodes, "setup-guide").expect("the setup guide is drawn");
    assert!(
        guide["description"]
            .as_str()
            .unwrap()
            .contains("not checked")
    );
    assert!(!Value::from(nodes).to_string().contains("0/1"));
    let a = Target::worker("local", "Atlas", "block:a");
    let b = Target::worker("local", "Atlas", "block:b");
    // A live window's folders start closed.
    rt.update(|s, _| {
        s.history
            .set_folder(Target::session("local", "Atlas").key("session"), true)
    });
    pump(&mut rt, "the board", |n| {
        node(n, &a.key("worker")).is_some()
    });
    open_by_keyboard(&mut rt, &a);
    pump(&mut rt, "the partial Board patch", |n| {
        labelled(n, "conversation-status", "working") && selected_rows(n) == [a.key("worker")]
    });
    for target in [&b, &a] {
        open_by_keyboard(&mut rt, target);
    }
    // Rex going down follows all three replies, so the oldest has been delivered by now.
    pump(&mut rt, "rex-down", |n| {
        labelled(n, "conversation-status", "rex-down")
    });
    let shown = |rt: &Runtime<Shell>, t: &Target| transcript_lines(&tree(rt), t);
    assert_eq!(shown(&rt, &a), Some(vec![Value::from("final A")]));
    assert_eq!(selected_rows(&tree(&rt)), [a.key("worker")]);

    // An unknown host selects nothing and asks nobody, namesake or not.
    let sent = std::fs::read_to_string(&log).unwrap();
    rt.update(|s, tx| s.open(Target::worker("nowhere", "Atlas", "block:a"), tx));
    rt.frame(0.0);
    assert!(labelled(
        &tree(&rt),
        "conversation-status",
        "host-not-found"
    ));
    assert_eq!(std::fs::read_to_string(&log).unwrap(), sent);
    // So does a link: an unknown host, a host segment no connection can have, or one that is not
    // a page (EFT-365). Back over them asks nobody either. (IDs another host owns need a second
    // host: `route.rs` and `tests/navigation.rs` cover them.)
    for link in [
        "/nowhere/Atlas/block%3Aa",
        "/LOCAL/Atlas",
        "/local/Atlas/block%3Aa/more",
        "/local/%ZZ",
    ] {
        rt.update(|s, tx| s.follow(link, tx));
        rt.frame(0.0);
        assert!(selected_rows(&tree(&rt)).is_empty(), "{link}");
    }
    for _ in 0..3 {
        rt.update(|s, tx| {
            s.back(tx);
        });
        rt.frame(0.0);
        assert!(selected_rows(&tree(&rt)).is_empty());
    }
    assert_eq!(std::fs::read_to_string(&log).unwrap(), sent);
    assert_eq!(
        read(&mut rt, |s| s.sidebar_effective_scope()),
        Some(crate::sidebar::Scope::Other)
    );
    assert!(node(&tree(&rt), &a.key("worker")).is_some());

    // The engine goes away on this read, and the window says so rather than showing it as live.
    open_by_keyboard(&mut rt, &a);
    pump(&mut rt, "the lost host", |n| {
        labelled(n, "conversation-status", "host-unavailable")
    });
    pump(&mut rt, "the restarted engine's conversation", |n| {
        labelled(n, "conversation-status", "idle")
            && transcript_lines(n, &a).is_some_and(|l| l.iter().any(|x| x == "after restart"))
    });

    // The panel does not describe what this build never read.
    let drawn = |rt: &Runtime<Shell>, key: &str| {
        rt.elements().iter().any(|e| e.key.as_deref() == Some(key))
    };
    rt.click("right-panel-toggle");
    rt.settle_all();
    rt.frame(0.0);
    assert!(drawn(&rt, "inspector-tab:session") && drawn(&rt, "inspector-session"));
    pump(&mut rt, "the unsupported Session capability", |nodes| {
        node(nodes, &a.key("session-unavailable")).is_some()
    });
    rt.click("inspector-tab:work");
    rt.frame(0.0);
    assert!(drawn(&rt, "work-empty"));
    assert!(!drawn(&rt, "session-note"));
    rt.click("inspector-tab:bursts");
    rt.frame(0.0);
    assert!(drawn(&rt, &a.key("burst")));
    assert!(!drawn(&rt, &a.key("burst-details")));

    let ops = std::fs::read_to_string(&log).unwrap();
    for op in ops.lines() {
        assert!(
            ["ping", "portfolio", "board", "transcript.slice"].contains(&op),
            "{op} is not a read"
        );
    }
    std::fs::remove_file(&log).unwrap();
    std::fs::remove_file(log.with_extension("restarted")).unwrap();
}

/// The same window against a real owner: prints what its accessibility tree shows for one
/// worker, to compare with the desktop's read. Uses the environment `live_relay.rs` describes,
/// with an owner already running on the private stage.
#[test]
#[ignore = "needs a live worker and a private Effort stage"]
fn shows_one_live_worker_in_the_window() {
    let var = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("set {name}"));
    let target = Target::worker("local", &var("RUNE_LIVE_EFFORT"), &var("RUNE_LIVE_BLOCK"));
    let relay = [&var("RUNE_LIVE_ENGINE"), "serve", "--connect-only"].map(String::from);
    let mut rt = window();
    rt.update(|s, _| {
        s.connect(
            vec![("local".into(), relay.to_vec())],
            std::sync::Arc::new(|| {}),
        );
    });
    act(&mut rt, "project-scope", Action::Click);
    pump(&mut rt, "the owner's project choices", |n| {
        n.iter().any(|node| {
            node["key"].as_str().is_some_and(|key| {
                key.starts_with("project-open:")
                    || key.starts_with("sidebar-scope-project:")
                    || key == "sidebar-scope-other"
            })
        })
    });
    rt.update(|s, _| {
        s.sidebar.scope = Some(s.sidebar_scope_for(&target));
        s.sidebar.scope_menu = false;
        s.history
            .set_folder(target.session_target().key("session"), true);
    });
    pump(&mut rt, "the worker's row", |n| {
        node(n, &target.key("worker")).is_some()
    });
    open_by_keyboard(&mut rt, &target);
    pump(&mut rt, "its conversation", |n| {
        transcript_lines(n, &target).is_some_and(|l| !l.is_empty())
    });
    let nodes = tree(&rt);
    let name = |key: String| node(&nodes, &key).map(|n| n["name"].clone());
    println!(
        "window {}",
        serde_json::json!({
            "row": name(target.key("worker")),
            "state": name("conversation-status".into()),
            "lines": transcript_lines(&nodes, &target),
        })
    );
}

fn element(rt: &Runtime<Shell>, key: &str) -> rune::ElementInfo {
    let mut found = rt
        .elements()
        .into_iter()
        .filter(|e| e.key.as_deref() == Some(key));
    let e = found.next().unwrap_or_else(|| panic!("{key} is drawn"));
    assert!(found.next().is_none(), "{key} is not unique");
    e
}

fn near(got: [f32; 4], want: [f32; 4], within: f32) -> bool {
    got.iter().zip(want).all(|(a, b)| (a - b).abs() <= within)
}

#[test]
fn fixture_metadata_is_scoped_to_the_fixtures_own_workers() {
    let shown = fixture::presentation(&fixture::trace());
    let inserted = array(&fixture::trace()["steps"])
        .map(|step| &step["action"])
        .find(|a| a["type"] == "insert-worker")
        .map(|a| Target::worker(str(&a["host"]), str(&a["session"]), str(&a["worker"]["id"])))
        .expect("the trace inserts a worker");
    for target in [
        Target::worker("local", "atlas", "a"),
        Target::worker("local", "atlas", "b"),
        Target::worker("studio", "atlas", "b"),
        inserted,
    ] {
        assert!(shown.contains_key(&target), "{target:?}");
    }
    assert_eq!(shown.len(), 4, "nothing beyond the trace's workers");
    assert!(!shown.contains_key(&Target::worker("local", "atlas", "live")));
}

/// The renderer's adapter metadata, measured in Chromium at 960 and 1280 (the evidence folder's
/// `eft-370-react-metadata-{narrow,wide}-initial.json`), and gone for a target it does not name.
#[test]
fn draws_the_renderers_harness_checkout_and_model() {
    let studio = Target::worker("studio", "atlas", "b");
    for (size, checkout_x, model) in [
        ((960.0, 600.0), 754.5625, [675.6875, 541.0, 151.3125, 28.0]),
        ((1280.0, 800.0), 750.5625, [615.6875, 741.0, 151.3125, 28.0]),
    ] {
        let mut rt = observed(size);
        open_by_keyboard(&mut rt, &studio);
        for (key, want, within) in [
            ("harness", [430.234, 17.984, 96.328, 16.0], 0.1),
            ("checkout", [checkout_x, 18.0, 89.4375, 16.0], 0.1),
            ("model", model, 0.1),
        ] {
            let got = rect(&rt, &studio.key(key));
            assert!(near(got, want, within), "{key} at {size:?}: {got:?}");
        }
        let nodes = tree(&rt);
        let model = node(&nodes, &studio.key("model")).unwrap();
        assert_eq!(model["name"], "Model: Claude Code · Default · Medium");
        assert!(has_state(&model, "disabled"));
        assert_eq!(
            node(&nodes, &studio.key("checkout")).unwrap()["name"],
            "Checkout demo · writer"
        );
        assert_eq!(
            node(&nodes, &studio.key("harness")).unwrap()["name"],
            "Claude Code"
        );
    }

    let mut rt = observed((960.0, 600.0));
    rt.update(|s, _| s.presentation.clear());
    open_by_keyboard(&mut rt, &studio);
    let nodes = tree(&rt);
    for key in ["harness", "checkout", "model"] {
        assert!(node(&nodes, &studio.key(key)).is_none(), "{key}");
    }
}

/// Base UI's menu: opened by pointer nothing is highlighted, opened from the keyboard the first
/// item is (focus-visible, which paints its `bg-accent`). Either way the trigger stays pressed
/// and the popup blurs what is behind it as `dropdown-glass` does.
#[test]
fn the_effort_menu_opens_as_the_renderers_does() {
    let atlas = Target::session("local", "atlas");
    let mut rt = window();
    rt.click(&atlas.key("row-menu"));
    rt.settle_all();
    rt.frame(0.0);
    assert_eq!(
        element(&rt, &atlas.key("row-menu-popup")).backdrop_blur,
        12.0
    );
    let sweep = element(&rt, &atlas.key("sweep"));
    assert!(sweep.focused && !sweep.focus_visible, "no highlight");
    let trigger = element(&rt, &atlas.key("row-menu"));
    assert_eq!(
        trigger.fill,
        theme::Palette::new(false).accent,
        "the open trigger is pressed"
    );

    press(&mut rt, Key::Escape);
    rt.settle_all();
    rt.frame(0.0);
    act(&mut rt, &atlas.key("session"), Action::Focus);
    press(&mut rt, Key::ContextMenu);
    rt.settle_all();
    rt.frame(0.0);
    let sweep = element(&rt, &atlas.key("sweep"));
    assert!(
        sweep.focused && sweep.focus_visible,
        "the first item, highlighted"
    );
}

/// `RightPanelSheet` at 960: closed until the toggle opens it over a blurred backdrop, with the
/// toggle inside its modal; every tab shows its surface; Escape and the toggle close it.
#[test]
fn the_narrow_window_opens_the_panel_as_a_sheet() {
    let studio = Target::worker("studio", "atlas", "b");
    let mut rt = observed((960.0, 600.0));
    open_by_keyboard(&mut rt, &studio);
    assert!(tree(&rt).iter().all(|n| n["role"] != "dialog"), "closed");

    rt.click("right-panel-toggle");
    rt.settle_all();
    rt.frame(0.0);
    assert!(near(
        rect(&rt, &studio.key("inspector")),
        [556.8, 0.0, 403.2, 600.0],
        0.01
    ));
    assert_eq!(rect(&rt, "right-panel-toggle"), [919.0, 12.0, 28.0, 28.0]);
    assert_eq!(element(&rt, "sheet-backdrop").backdrop_blur, 4.0);
    let nodes = tree(&rt);
    let toggle = node(&nodes, "right-panel-toggle").expect("one toggle, in the sheet");
    assert!(has_state(&toggle, "checked"), "{toggle}");
    assert!(has_state(
        &node(&nodes, "inspector-tab:session").unwrap(),
        "focused"
    ));
    for (tab, surface, line) in [
        ("inbox", "inspector-inbox", "inbox-empty"),
        ("work", "inspector-work", "work-empty"),
        ("blocks", "inspector-blocks", "blocks-empty"),
        ("bursts", "inspector-bursts", "all-bursts:studio:atlas:b"),
        ("session", "inspector-session", "session-note"),
    ] {
        rt.click(&format!("inspector-tab:{tab}"));
        rt.frame(0.0);
        let nodes = tree(&rt);
        assert_eq!(node(&nodes, surface).unwrap()["role"], "tab-panel");
        assert!(
            rt.elements().iter().any(|e| e.key.as_deref() == Some(line)),
            "{tab}"
        );
    }
    // `ThreadDetailsSection`s under the Bursts tab, the open burst marked current.
    rt.click("inspector-tab:bursts");
    rt.frame(0.0);
    assert_eq!(
        node(&tree(&rt), &studio.key("burst")).unwrap()["current"],
        "page"
    );

    press(&mut rt, Key::Escape);
    rt.settle_all();
    rt.frame(0.0);
    assert!(read(&mut rt, |s| !s.sheet_open));
    assert!(element(&rt, "right-panel-toggle").focused, "focus returns");

    rt.click("right-panel-toggle");
    rt.settle_all();
    rt.frame(0.0);
    rt.click("right-panel-toggle");
    rt.settle_all();
    rt.frame(0.0);
    assert!(read(&mut rt, |s| !s.sheet_open), "the toggle closes it");
}

/// Docked at 1280: open beside the conversation until toggled closed, tabs switch in place.
#[test]
fn the_wide_window_docks_the_panel_and_switches_tabs() {
    let studio = Target::worker("studio", "atlas", "b");
    let mut rt = observed((1280.0, 800.0));
    open_by_keyboard(&mut rt, &studio);
    assert_eq!(
        rect(&rt, &studio.key("inspector")),
        [900.0, 0.0, 380.0, 800.0]
    );
    rt.click("inspector-tab:bursts");
    rt.settle_all();
    rt.frame(0.0);
    let tab = rect(&rt, "inspector-tab:bursts");
    assert!(near(tab, [1045.0, 14.0, 80.516, 24.0], 0.01), "{tab:?}");
    rt.click("right-panel-toggle");
    rt.settle_all();
    rt.frame(0.0);
    assert!(read(&mut rt, |s| s.dock_closed));
    assert!(
        rt.elements()
            .iter()
            .all(|e| e.key.as_deref() != Some(&studio.key("inspector")))
    );
}

/// The sidebar row's `animate-[spin_3s_linear_infinite]` has no reduced-motion override, so it
/// keeps turning; the working line's `animate-spin` stops under `motion-reduce`.
#[test]
fn working_indicators_turn_as_the_renderers_do() {
    let studio = Target::worker("studio", "atlas", "b");
    for reduced in [false, true] {
        let mut rt = observed((960.0, 600.0));
        rt.set_system_reduced_motion(reduced);
        open_by_keyboard(&mut rt, &studio);
        rt.frame(0.25);
        let phases: Vec<_> = rt
            .elements()
            .into_iter()
            .filter_map(|e| e.loop_phase.map(|p| (e.rect, p)))
            .collect();
        assert!(!phases.is_empty());
        for (rect, phase) in phases {
            let row_spinner = rect[0] < theme::sidebar_width(960.0, None);
            if row_spinner || !reduced {
                assert!(phase > 0.0, "turning at {rect:?} (reduced: {reduced})");
            } else {
                assert_eq!(phase, 0.0, "held at {rect:?}");
            }
        }
    }
}

#[test]
fn the_claude_mark_draws_the_renderers_path() {
    let d = include_str!("../assets/claude-mark.d");
    assert!(theme::HARNESS_SOURCE.contains("viewBox=\"0 0 256 257\""));
    assert!(theme::HARNESS_SOURCE.contains(&format!("<path d=\"{d}\"")));
}

/// Serves `tests/fixtures/rune/operator/needs-you-replay.json`: each Board read answers the
/// phase named in `LOG.phase`, and a change of that file arrives as the next ordered `home`
/// patch. The first `block.send` is recorded and then the relay dies before replying: the
/// engine may have typed it, and its acknowledgement is lost. Later sends are delivered and
/// appear in the transcript.
const OPERATOR_RELAY: &str = r#"
import json, os, sys, threading, time
log, fixture = sys.argv[1], json.loads(sys.argv[2])
phase_file, lost = log + ".phase", log + ".lost"
lock, epoch, seq = threading.Lock(), "e%d" % os.getpid(), [1]
messages = list(fixture["transcript"])
def say(frame):
    with lock:
        print(json.dumps(frame), flush=True)
def record(line):
    with open(log, "a") as out:
        out.write(line + "\n")
def phase():
    try:
        return open(phase_file).read().strip()
    except OSError:
        return fixture["order"][0]
def revision():
    return {"host": "local", "epoch": epoch, "sequence": seq[0], "observedAt": "2026-12-16T10:00:00Z"}
def home():
    return dict(fixture["phases"][phase()], name="Atlas", host="local", revision=revision())
def watch():
    shown = phase()
    while True:
        time.sleep(0.02)
        if phase() != shown:
            shown = phase()
            seq[0] += 1
            say({"version": 1, "patch": {"effort": "Atlas", "home": home(), "revision": revision()}})
threading.Thread(target=watch, daemon=True).start()
say({"version": 1, "engine": "typescript", "link": "up"})
for line in sys.stdin:
    request = json.loads(line)
    op = request["op"]
    record(op if op != "block.send" else "block.send " + json.dumps(request["params"], sort_keys=True, separators=(",", ":")))
    answer = lambda result: say({"version": 1, "id": request["id"], "result": result})
    if op == "ping":
        ops = ["portfolio", "board", "transcript.slice", "screen", "block.send"]
        say({"id": request["id"], "result": {"runtime": "typescript", "protocol": {"version": 1, "operations": ops, "audiences": ["app"]}}})
    elif op == "portfolio":
        answer([{"name": "Atlas", "effort": True, "live": True}])
    elif op == "board":
        answer(home())
    elif op == "screen":
        answer(fixture["screens"].get(request["params"]["block"], ""))
    elif op == "transcript.slice":
        answer({"messages": messages if request["params"]["block"] == "block:a" else []})
    elif op == "block.send" and not os.path.exists(lost):
        open(lost, "w").close()
        os._exit(0)
    elif op == "block.send":
        messages.append({"id": "m%d" % (len(messages) + 1), "role": "user", "text": request["params"]["text"]})
        answer({"status": "delivered", "message": "Sent"})
        say({"version": 1, "event": {"event": "transcript.changed", "effort": "Atlas", "block": request["params"]["block"]}})
"#;

const OPERATOR_REPLAY: &str =
    include_str!("../../tests/fixtures/rune/operator/needs-you-replay.json");

/// The effort status of `worker` on its sidebar row and its Bursts tab row, which must agree.
fn statuses(rt: &mut Runtime<Shell>, worker: &Target) -> Vec<String> {
    let described = |nodes: &[Value], key: &str| {
        let description = node(nodes, key).expect(key)["description"]
            .as_str()
            .unwrap()
            .to_owned();
        description
            .rsplit_once("Status: ")
            .map(|(_, s)| s.trim_end_matches('.').to_owned())
            .unwrap()
    };
    let mut seen = vec![described(&tree(rt), &worker.key("worker"))];
    rt.update(|s, _| s.panel = Panel::Bursts);
    rt.frame(0.0);
    seen.push(described(&tree(rt), &worker.key("burst")));
    rt.update(|s, _| s.panel = Panel::Inbox);
    rt.frame(0.0);
    seen
}

fn sends(log: &std::path::Path) -> Vec<String> {
    std::fs::read_to_string(log)
        .unwrap_or_default()
        .lines()
        .filter(|l| l.starts_with("block.send"))
        .map(str::to_owned)
        .collect()
}

fn keyed<'a>(nodes: &'a [Value], prefix: &str) -> Vec<&'a Value> {
    nodes
        .iter()
        .filter(|n| n["key"].as_str().is_some_and(|k| k.starts_with(prefix)))
        .collect()
}

#[test]
fn operator_relay_phase_reader_never_observes_a_truncated_transition() {
    use crate::engine::recovery::write_atomic;
    use std::sync::Barrier;
    let path =
        std::env::temp_dir().join(format!("rune-operator-atomic-phase-{}", std::process::id()));
    write_atomic(&path, b"running").unwrap();
    let start = Barrier::new(2);
    std::thread::scope(|threads| {
        let reader = threads.spawn(|| {
            start.wait();
            for _ in 0..2000 {
                let phase = std::fs::read_to_string(&path).unwrap();
                assert!(
                    matches!(phase.as_str(), "running" | "question"),
                    "relay observed an incomplete phase: {phase:?}"
                );
                std::thread::yield_now();
            }
        });
        start.wait();
        for phase in ["question", "running"].into_iter().cycle().take(32) {
            write_atomic(&path, phase.as_bytes()).unwrap();
        }
        reader.join().unwrap();
    });
    std::fs::remove_file(path).unwrap();
}

#[test]
fn needs_you_answer_and_a_lost_acknowledgement_agree_everywhere() {
    let replay: Value = serde_json::from_str(OPERATOR_REPLAY).unwrap();
    let log = std::env::temp_dir().join(format!("rune-operator-{}", std::process::id()));
    // `LOG.phase` and `LOG.lost` are the relay's own names for these files.
    let phase_path = std::path::PathBuf::from(format!("{}.phase", log.display()));
    let lost_path = std::path::PathBuf::from(format!("{}.lost", log.display()));
    for f in [&log, &phase_path, &lost_path] {
        let _ = std::fs::remove_file(f);
    }
    let relay = [
        "python3",
        "-c",
        OPERATOR_RELAY,
        log.to_str().unwrap(),
        OPERATOR_REPLAY,
    ]
    .map(String::from);
    let mut rt = window_sized((1280.0, 800.0));
    rt.update(|s, _| {
        s.connect(
            vec![("local".into(), relay.to_vec())],
            std::sync::Arc::new(|| {}),
        );
        s.sidebar.scope = Some(crate::sidebar::Scope::Other);
    });
    let a = Target::worker("local", "Atlas", "block:a");
    let b = Target::worker("local", "Atlas", "block:b");
    let scope = Target::session("local", "Atlas");
    // A live window's folders start closed.
    rt.update(|s, _| {
        s.history
            .set_folder(Target::session("local", "Atlas").key("session"), true)
    });
    pump(&mut rt, "the board", |n| {
        node(n, &a.key("worker")).is_some()
    });
    open_by_keyboard(&mut rt, &a);
    rt.update(|s, _| s.panel = Panel::Inbox);

    let check = |rt: &mut Runtime<Shell>, phase: &str| {
        // The Python relay watches this file concurrently. It must see the old or complete new
        // phase, never a transient empty file that would terminate its Board-event watcher.
        crate::engine::recovery::write_atomic(&phase_path, phase.as_bytes()).unwrap();
        let want = &replay["expect"][phase];
        let label = |code: &str| match code {
            "needs-you" => "Needs you",
            "working" => "Working",
            _ => "Idle",
        };
        let (wa, wb) = (label(str(&want["block:a"])), label(str(&want["block:b"])));
        pump(rt, phase, |n| {
            node(n, &a.key("worker")).is_some_and(|r| {
                r["description"]
                    .as_str()
                    .unwrap()
                    .ends_with(&format!("Status: {wa}."))
            }) && node(n, &b.key("worker")).is_some_and(|r| {
                r["description"]
                    .as_str()
                    .unwrap()
                    .ends_with(&format!("Status: {wb}."))
            })
        });
        assert_eq!(statuses(rt, &a), [wa, wa], "{phase}");
        assert_eq!(statuses(rt, &b), [wb, wb], "{phase}");
        let nodes = tree(rt);
        let asks: Vec<_> = keyed(&nodes, "inbox-item:")
            .iter()
            .filter(|n| n["description"].as_str().unwrap().starts_with("Question"))
            .map(|n| n["key"].as_str().unwrap().to_owned())
            .collect();
        let want: Vec<_> = array(&want["asks"])
            .map(|id| model::item_key("inbox-item", &scope, str(id)))
            .collect();
        assert_eq!(asks, want, "{phase}");
    };

    check(&mut rt, "running");
    check(&mut rt, "question");

    // Read and archive are marks on this device: the question still needs you.
    let ask = |purpose: &str| model::item_key(purpose, &scope, "ask-1");
    act(&mut rt, &ask("inbox-read"), Action::Click);
    act(&mut rt, &ask("inbox-archive"), Action::Click);
    let nodes = tree(&rt);
    assert!(
        node(&nodes, &ask("inbox-item")).is_none(),
        "archived leaves Active"
    );
    // The conversation keeps the block's own Rex state, as the renderer's header line does.
    assert!(labelled(&nodes, "conversation-status", "blocked"));
    assert!(
        node(&nodes, &a.key("worker")).unwrap()["description"]
            .as_str()
            .unwrap()
            .ends_with("Status: Needs you.")
    );
    act(&mut rt, "inbox-filter:archive", Action::Click);
    act(&mut rt, "inbox-filter-option:archive:all", Action::Click);
    let nodes = tree(&rt);
    assert!(labelled(&nodes, &ask("inbox-state"), "Read"));
    assert!(labelled(&nodes, &ask("inbox-archive"), "Restore"));
    assert!(has_state(
        &node(&nodes, "inbox-filter:archive").unwrap(),
        "focused"
    ));
    act(&mut rt, &ask("inbox-archive"), Action::Click);

    // The answer goes to Worker A on this host; its acknowledgement is lost with the relay.
    let answer = str(&replay["answer"]).to_owned();
    let type_answer = |rt: &mut Runtime<Shell>| {
        let text = answer.clone();
        let target = a.clone();
        rt.update(move |s, _| s.drafts.entry(target).or_default().text = text);
        act(rt, &a.key("composer"), Action::Focus);
        press(rt, Key::Enter);
    };
    type_answer(&mut rt);
    pump(&mut rt, "the unconfirmed delivery", |n| {
        keyed(n, "delivery:")
            .iter()
            .any(|d| d["name"] == "Delivery not confirmed")
    });
    let one = vec![format!(
        "block.send {}",
        serde_json::json!({"block": "block:a", "effort": "Atlas", "text": answer})
    )];
    assert_eq!(sends(&log), one);
    assert_eq!(read(&mut rt, |s| s.drafts[&a].text.clone()), "");
    let nodes = tree(&rt);
    // Sending and then losing the relay leave the operator where they were typing.
    let focus: Vec<_> = nodes
        .iter()
        .filter(|n| has_state(n, "focused"))
        .map(|n| n["key"].clone())
        .collect();
    assert_eq!(focus, [serde_json::json!(a.key("composer"))]);
    let pending = keyed(&nodes, "pending:");
    assert_eq!(pending.len(), 1);
    // The notice wraps inside the conversation instead of running off its left edge.
    let lane = element(&rt, &a.key("transcript")).rect;
    let notice = keyed(&nodes, "delivery:")[0]["key"]
        .as_str()
        .unwrap()
        .to_owned();
    let drawn = element(&rt, &notice).rect;
    let (top, right) = (drawn[1], drawn[0] + drawn[2]);
    let mut row = rt.elements().into_iter().filter(|e| {
        let end = e.rect[0] + e.rect[2];
        e.rect[1] >= top && e.rect[1] < top + drawn[3] && end > drawn[0] && end <= right + 1.0
    });
    assert!(
        row.all(|e| e.rect[0] >= lane[0]),
        "{notice} stays in the lane"
    );
    assert_eq!(pending[0]["name"], answer.as_str());

    // A failed send no longer shows Sent, but it never clears the mark of a newer one.
    assert!(read(&mut rt, |s| !s.operator.sent_at.contains_key(&a)));
    let newer = a.clone();
    rt.update(move |s, _| {
        let now = std::time::SystemTime::now();
        s.operator.sent_at.insert(newer.clone(), now);
        s.operator.last_send.insert(newer, "newer-send".into());
    });

    // The engine got it after all: the question resolves, the uncertainty stays for inspection.
    check(&mut rt, "answer");
    assert!(read(&mut rt, |s| s.operator.sent_at.contains_key(&a)));
    assert!(
        keyed(&tree(&rt), "delivery:")
            .iter()
            .any(|d| d["name"] == "Delivery not confirmed")
    );
    // The same message is not sent again while it is unconfirmed.
    type_answer(&mut rt);
    let nodes = tree(&rt);
    assert!(
        node(&nodes, &a.key("send-error")).unwrap()["name"]
            .as_str()
            .unwrap()
            .contains("not confirmed")
    );
    assert_eq!(sends(&log), one);

    // Dismissing sends nothing; the operator may then send it once more, and it is delivered.
    let dismiss = keyed(&nodes, "delivery-dismiss:")[0]["key"]
        .as_str()
        .unwrap()
        .to_owned();
    act(&mut rt, &dismiss, Action::Click);
    assert!(keyed(&tree(&rt), "delivery:").is_empty());
    assert_eq!(sends(&log), one);
    act(&mut rt, &a.key("send"), Action::Click);
    pump(&mut rt, "the delivered answer in the transcript", |n| {
        keyed(n, "pending:").is_empty()
            && transcript_lines(n, &a)
                .is_some_and(|l| l.last() == Some(&Value::from(answer.as_str())))
    });
    assert_eq!(sends(&log).len(), 2);

    // Who wrote each user turn, as the engine recorded it.
    let nodes = tree(&rt);
    let author = |i: usize| {
        node(&nodes, &format!("{}:{i}", a.key("message-author"))).unwrap()["name"].clone()
    };
    assert_eq!(author(0), "Kickoff from Effort");
    assert_eq!(author(1), "Message from Worker B");
    assert_eq!(author(3), "You");

    check(&mut rt, "failed-start");
    let nodes = tree(&rt);
    let report = model::item_key("inbox-item", &scope, "done-1");
    // Worker A is open, so its report is read as it arrives (`ChatView`'s visit effect).
    assert!(
        node(&nodes, &report).unwrap()["description"]
            .as_str()
            .unwrap()
            .contains(". Read.")
    );
    // Opening the reporting worker reads its report, not the question.
    open_by_keyboard(&mut rt, &b);
    open_by_keyboard(&mut rt, &a);
    let nodes = tree(&rt);
    assert!(labelled(
        &nodes,
        &model::item_key("inbox-state", &scope, "done-1"),
        "Read"
    ));
    assert!(labelled(
        &nodes,
        &model::item_key("inbox-state", &scope, "ask-2"),
        "Unread"
    ));
    assert!(
        node(&nodes, &a.key("screen")).is_none(),
        "A has a transcript"
    );

    // Worker B has no transcript and has said nothing: `BlockScreen` shows its terminal, with
    // its state, role and folder above it, and the composer still answers it.
    open_by_keyboard(&mut rt, &b);
    let screen = str(&replay["screens"]["block:b"]).to_owned();
    let shows =
        |n: &[Value]| node(n, &b.key("screen-text")).is_some_and(|t| t["name"] == screen.as_str());
    pump(&mut rt, "B's screen", shows);
    let nodes = tree(&rt);
    assert!(labelled(&nodes, "conversation-status", "idle"));
    assert_eq!(
        node(&nodes, &b.key("screen")).unwrap()["name"],
        "Worker B screen"
    );
    assert!(node(&nodes, &b.key("composer")).is_some());
    // A send the owner confirms leaves no bubble waiting for a conversation B does not have;
    // the screen stays.
    let text = "Retry the harness.".to_owned();
    rt.update({
        let (b, text) = (b.clone(), text.clone());
        move |s, _| s.drafts.entry(b).or_default().text = text
    });
    act(&mut rt, &b.key("composer"), Action::Focus);
    press(&mut rt, Key::Enter);
    pump(&mut rt, "B's send confirmed and retired", |n| {
        keyed(n, "pending:").is_empty() && keyed(n, "delivery:").is_empty() && shows(n)
    });
    assert_eq!(sends(&log).len(), 3);
    assert!(sends(&log)[2].contains("block:b") && sends(&log)[2].contains(&text));

    for f in [&log, &phase_path, &lost_path] {
        let _ = std::fs::remove_file(f);
    }
}

/// Opening a worker replaces the conversation the way the renderer's route does: what the
/// previous selection showed is gone from the next frame, not faded over the new one. Rune's
/// default exit fade would otherwise hold it there, and a window that stops drawing keeps it.
#[test]
fn opening_a_worker_leaves_nothing_of_the_previous_view_painted() {
    let mut rt = window_sized((1280.0, 800.0));
    let painted = |rt: &Runtime<Shell>, key: &str| {
        rt.elements().iter().any(|e| e.key.as_deref() == Some(key))
    };
    assert!(painted(&rt, "conversation-empty"));
    let a = Target::worker("local", "atlas", "a");
    let b = Target::worker("local", "atlas", "b");
    open_by_keyboard(&mut rt, &a);
    assert!(
        !painted(&rt, "conversation-empty"),
        "the empty state lingers"
    );
    assert!(painted(&rt, &a.key("transcript")));
    open_by_keyboard(&mut rt, &b);
    for gone in [
        a.key("transcript"),
        a.key("composer"),
        a.key("composer-lane"),
    ] {
        assert!(!painted(&rt, &gone), "{gone} lingers under Worker B");
    }
    assert!(painted(&rt, &b.key("transcript")));
    // The same for the workspace panel's tabs: the Session surface is gone when Inbox shows.
    act(&mut rt, "inspector-tab:session", Action::Click);
    assert!(painted(&rt, "session-note"));
    act(&mut rt, "inspector-tab:inbox", Action::Click);
    assert!(!painted(&rt, "session-note"), "the Session surface lingers");
}

/// The Inbox as `ChatRightPanel` and `InboxCompletion` draw it, in dark: the tab count is
/// amber while a question waits, Mark read is an `outline` button and Archive a `ghost` one,
/// and a completion report states Read or Unread above its text where a question states it below.
#[test]
fn the_inbox_is_styled_as_the_renderers() {
    let replay: Value = serde_json::from_str(OPERATOR_REPLAY).unwrap();
    let items: Vec<InboxItem> = array(&replay["phases"]["failed-start"]["inbox"])
        .map(|i| InboxItem {
            id: str(&i["id"]).into(),
            kind: if str(&i["kind"]) == "ask" {
                InboxKind::Ask
            } else {
                InboxKind::Done
            },
            block: Some(str(&i["block"]).into()),
            title: str(&i["title"]).into(),
            text: str(&i["text"]).into(),
            generation: [&i["generation"], &i["at"]]
                .into_iter()
                .find_map(|g| g.as_str().map(str::to_owned)),
            actionable: true,
        })
        .collect();
    let mut rt = app().headless_runtime((1280.0, 800.0), Env::new(true, 1.0));
    rt.frame(0.0);
    let p = theme::Palette::new(true);
    rt.update(move |s, _| {
        s.nav
            .sessions
            .iter_mut()
            .find(|x| x.id == "atlas")
            .unwrap()
            .inbox = items;
        s.panel = Panel::Inbox;
    });
    open_by_keyboard(&mut rt, &Target::worker("local", "atlas", "a"));
    let scope = Target::session("local", "atlas");
    let key = |purpose: &str, id: &str| model::item_key(purpose, &scope, id);

    let count = element(&rt, "inspector-tab-count:inbox");
    assert_eq!(count.text.as_deref(), Some("2"));
    assert_eq!(count.text_color, Some(p.warning_fg));
    assert_eq!(count.text_style.unwrap().weight, 500.0);

    let mark = element(&rt, &key("inbox-read", "ask-2"));
    assert_eq!(mark.border_color, Some(p.input));
    assert_eq!(mark.fill, p.input.alpha(p.input.a * 0.32), "bg-input/32");
    let archive = element(&rt, &key("inbox-archive", "ask-2"));
    assert!(archive.fill.a == 0.0 && archive.border_color.is_none_or(|c| c.a == 0.0));

    let y = |purpose: &str, id: &str| element(&rt, &key(purpose, id)).rect[1];
    assert!(
        y("inbox-state", "done-1") < y("inbox-text", "done-1"),
        "report"
    );
    assert!(
        y("inbox-text", "ask-2") < y("inbox-state", "ask-2"),
        "question"
    );

    // With the question archived, the count is the report alone and no longer needs attention.
    act(&mut rt, &key("inbox-archive", "ask-2"), Action::Click);
    rt.settle_all();
    rt.frame(0.0);
    let count = element(&rt, "inspector-tab-count:inbox");
    assert_eq!(count.text.as_deref(), Some("1"));
    assert_eq!(count.text_color, Some(p.muted));
    assert_eq!(count.text_style.unwrap().weight, 400.0);
}

/// EFT-366: the live composer offers the paperclip as `ChatComposer` does where the client can
/// upload, and no mic, as it does where `dictation` is not offered. Cancelling the Open panel and
/// a file gone before the send both leave the draft as it was; a notification click opens its
/// own host, effort and worker.
#[test]
fn attachments_keep_the_draft_and_a_notification_click_opens_its_worker() {
    let log = std::env::temp_dir().join(format!("rune-attach-{}", std::process::id()));
    let lost = std::path::PathBuf::from(format!("{}.lost", log.display()));
    let _ = std::fs::remove_file(&log);
    std::fs::write(&lost, "").unwrap(); // every send is delivered
    let relay = [
        "python3",
        "-c",
        OPERATOR_RELAY,
        log.to_str().unwrap(),
        OPERATOR_REPLAY,
    ]
    .map(String::from);
    let mut rt = window_sized((1280.0, 800.0));
    rt.update(|s, _| {
        s.connect(
            vec![("local".into(), relay.to_vec())],
            std::sync::Arc::new(|| {}),
        );
        s.sidebar.scope = Some(crate::sidebar::Scope::Other);
    });
    let a = Target::worker("local", "Atlas", "block:a");
    let b = Target::worker("local", "Atlas", "block:b");
    // A live window's folders start closed.
    rt.update(|s, _| {
        s.history
            .set_folder(Target::session("local", "Atlas").key("session"), true)
    });
    pump(&mut rt, "the board", |n| {
        node(n, &a.key("worker")).is_some()
    });
    open_by_keyboard(&mut rt, &a);
    let nodes = tree(&rt);
    let attach = node(&nodes, &a.key("attach")).expect("the paperclip");
    assert_eq!(attach["name"], "Attach files");
    assert!(!has_state(&attach, "disabled"));
    assert!(
        node(&nodes, &a.key("dictate")).is_none(),
        "no mic without dictation"
    );

    let draft = "Look at these";
    rt.update(|s, _| s.drafts.entry(a.clone()).or_default().text = draft.into());
    let dir = std::env::temp_dir().join(format!("rune-attach-files-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let (kept, gone) = (dir.join("kept.txt"), dir.join("gone.txt"));
    std::fs::write(&kept, "kept").unwrap();
    std::fs::write(&gone, "gone").unwrap();

    // Cancel: nothing changes, and the caret is back in the draft.
    act(&mut rt, &a.key("attach"), Action::Click);
    assert!(rt.file_dialog().is_some(), "the Open panel is up");
    rt.resolve_file_dialog_files(None).unwrap();
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert!(node(&nodes, &a.key("attachments")).is_none());
    assert!(has_state(
        &node(&nodes, &a.key("composer")).unwrap(),
        "focused"
    ));
    assert_eq!(read(&mut rt, |s| s.drafts[&a].text.clone()), draft);

    // Two files, one of which is gone before the send: refused by name, nothing sent or lost.
    act(&mut rt, &a.key("attach"), Action::Click);
    rt.resolve_file_dialog_files(Some(vec![kept.clone(), gone.clone()]))
        .unwrap();
    rt.frame(0.0);
    let row = |n: usize| model::item_key("attachment", &a, &n.to_string());
    let nodes = tree(&rt);
    assert_eq!(node(&nodes, &row(0)).unwrap()["name"], "kept.txt");
    assert_eq!(node(&nodes, &row(1)).unwrap()["name"], "gone.txt");
    std::fs::remove_file(&gone).unwrap();
    act(&mut rt, &a.key("send"), Action::Click);
    let nodes = tree(&rt);
    let error = node(&nodes, &a.key("send-error")).unwrap()["name"].clone();
    assert_eq!(error, "gone.txt is no longer available.");
    assert_eq!(read(&mut rt, |s| s.drafts[&a].text.clone()), draft);
    assert!(node(&nodes, &row(1)).is_some());
    assert!(sends(&log).is_empty());
    // The refusal is the renderer's toast, top right, never under the composer.
    rt.frame(1.0);
    let nodes = tree(&rt);
    let rect = |key: &str| -> Vec<f64> {
        let b = node(&nodes, key).unwrap()["bounds"].clone();
        (0..4).map(|i| b[i].as_f64().unwrap()).collect()
    };
    let (alert, card) = (rect(&a.key("send-error")), rect(&a.key("composer-row")));
    let apart = alert[1] + alert[3] <= card[1]
        || alert[0] >= card[0] + card[2]
        || alert[0] + alert[2] <= card[0];
    assert!(apart, "{alert:?} overlaps {card:?}");

    // Dismiss is a live control that clears only the notice: the draft and both files stay, and
    // nothing is sent. The next send is refused again, by name.
    let dismiss = node(&nodes, &a.key("send-error-dismiss")).unwrap();
    assert_eq!(dismiss["name"], "Dismiss");
    assert_eq!(
        dismiss["description"],
        "Closes this notice. Nothing is sent."
    );
    assert!(!has_state(&dismiss, "disabled"), "{dismiss}");
    assert!(
        dismiss["actions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|x| x == "click"),
        "{dismiss}"
    );
    act(&mut rt, &a.key("send-error-dismiss"), Action::Click);
    let nodes = tree(&rt);
    assert!(node(&nodes, &a.key("send-error")).is_none());
    assert!(has_state(
        &node(&nodes, &a.key("composer")).unwrap(),
        "focused"
    ));
    assert!(node(&nodes, &row(0)).is_some() && node(&nodes, &row(1)).is_some());
    assert_eq!(read(&mut rt, |s| s.drafts[&a].text.clone()), draft);
    assert!(sends(&log).is_empty());
    act(&mut rt, &a.key("send"), Action::Click);
    let nodes = tree(&rt);
    assert_eq!(
        node(&nodes, &a.key("send-error")).unwrap()["name"],
        "gone.txt is no longer available."
    );
    assert!(sends(&log).is_empty());

    // Removing it sends the text and the kept file's copy, once, to this worker on this host.
    let remove = model::item_key("attachment-remove", &a, "1");
    assert_eq!(node(&nodes, &remove).unwrap()["name"], "Remove gone.txt");
    act(&mut rt, &remove, Action::Click);
    act(&mut rt, &a.key("send"), Action::Click);
    pump(&mut rt, "the delivered message", |n| {
        keyed(n, "pending:").is_empty()
    });
    let sent = sends(&log);
    assert_eq!(sent.len(), 1);
    let params: Value = serde_json::from_str(sent[0].trim_start_matches("block.send ")).unwrap();
    assert_eq!(
        (params["effort"].clone(), params["block"].clone()),
        ("Atlas".into(), "block:a".into())
    );
    let (text, path) = params["text"].as_str().unwrap().split_once('\n').unwrap();
    assert_eq!(text, draft);
    assert!(
        path.starts_with(&format!(
            "{}/Atlas/uploads/a/",
            integrations::attachments::state_root().display()
        )),
        "{path}"
    );
    assert_eq!(std::fs::read_to_string(path).unwrap(), "kept");
    let nodes = tree(&rt);
    assert!(node(&nodes, &a.key("attachments")).is_none());
    assert!(
        node(&nodes, &a.key("send-error")).is_none(),
        "a send that goes clears the toast"
    );
    assert_eq!(read(&mut rt, |s| s.drafts[&a].text.clone()), "");

    // A click on Worker B's notification, through the handler macOS calls, opens Worker B.
    rt.update(|s, _| {
        let click = s.notes.on_click(std::sync::Arc::new(|| {}));
        let note = integrations::notes::Note {
            key: "k".into(),
            kind: Some(crate::model::InboxKind::Ask),
            title: "Question · Atlas".into(),
            body: "Which port?".into(),
            target: Some(b.clone()),
        };
        click(rune_notify::Click {
            id: integrations::notes::id(&note),
            info: integrations::notes::info(&note),
        });
    });
    rt.update(|s, tx| assert!(s.open_clicked(tx)));
    rt.frame(0.0);
    assert_eq!(selected_rows(&tree(&rt)), [b.key("worker")]);
    rt.update(|s, tx| assert!(!s.open_clicked(tx), "a click opens once"));

    for f in [&log, &lost] {
        std::fs::remove_file(f).unwrap();
    }
    std::fs::remove_dir_all(&dir).unwrap();
    std::fs::remove_dir_all(integrations::attachments::state_root()).unwrap();
}

/// The installed app's dictation helper, for EFT-375's checks: `hello` with the protocol in
/// argv 2; `state` answers what `<log>.state` holds (`ready` without it); `transcribe` waits
/// while `<log>.hold` exists, then answers `heard N`. Each request's op, `start` and `model`
/// are logged, so a check reads what was asked without answering anything itself.
const DICTATE_HELPER: &str = r#"
import json, os, sys, time
log, protocol = sys.argv[1], int(sys.argv[2])
def say(a):
    print("@effort-dictate " + json.dumps(a), flush=True)
heard = 0
print("ggml_metal_init: a native line, not an answer", flush=True)
for line in sys.stdin:
    r = json.loads(line)
    with open(log, "a") as out:
        out.write("%s %s %s\n" % (r["op"], r.get("start", ""), r.get("model", "")))
    if r["op"] == "hello":
        say({"id": r["id"], "ok": {"protocol": protocol, "ops": ["hello", "state", "models", "transcribe"], "version": "0.1.3"}})
    elif r["op"] == "state":
        try:
            state = json.load(open(log + ".state"))
        except OSError:
            state = {"state": "ready", "bytes": 1}
        say({"id": r["id"], "ok": state})
    elif r["op"] == "transcribe":
        while os.path.exists(log + ".hold"):
            time.sleep(0.01)
        heard += 1
        say({"id": r["id"], "ok": {"text": "heard %d" % heard}})
"#;

/// A live window on the operator relay whose mic runs [`DICTATE_HELPER`] speaking `protocol`,
/// with worker A open; the helper's log; A and B.
fn dictating(name: &str, protocol: u64) -> (Runtime<Shell>, std::path::PathBuf, Target, Target) {
    let dir = std::env::temp_dir().join(format!("{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let (log, helper_log) = (dir.join("relay"), dir.join("helper"));
    std::fs::write(dir.join("relay.lost"), "").unwrap(); // every send is delivered
    let relay = [
        "python3",
        "-c",
        OPERATOR_RELAY,
        log.to_str().unwrap(),
        OPERATOR_REPLAY,
    ]
    .map(String::from);
    let helper = [
        "python3",
        "-c",
        DICTATE_HELPER,
        helper_log.to_str().unwrap(),
        &protocol.to_string(),
    ]
    .map(String::from);
    let mut rt = window_sized((1280.0, 800.0));
    rt.update(|s, _| {
        s.connect(
            vec![("local".into(), relay.to_vec())],
            std::sync::Arc::new(|| {}),
        );
        s.sidebar.scope = Some(crate::sidebar::Scope::Other);
        s.mic.found = Some(integrations::dictation::Found::Helper(helper.to_vec()));
        s.mic.wake = Some(std::sync::Arc::new(|| {}));
        s.history
            .set_folder(Target::session("local", "Atlas").key("session"), true);
    });
    let a = Target::worker("local", "Atlas", "block:a");
    let b = Target::worker("local", "Atlas", "block:b");
    pump(&mut rt, "the board", |n| {
        node(n, &a.key("worker")).is_some()
    });
    open_by_keyboard(&mut rt, &a);
    (rt, helper_log, a, b)
}

/// [`pump`] with the mic's poll too.
fn pump_mic(rt: &mut Runtime<Shell>, what: &str, done: impl Fn(&Shell, &[Value]) -> bool) {
    let start = std::time::Instant::now();
    loop {
        rt.update(|s, tx| {
            let now = start.elapsed().as_secs_f64();
            s.poll(now, tx);
            s.poll_mic(now, tx);
        });
        rt.frame(0.0);
        let nodes = tree(rt);
        if read(rt, |s| done(s, &nodes)) {
            return;
        }
        assert!(start.elapsed().as_secs() < 20, "never saw {what}");
        std::thread::sleep(std::time::Duration::from_millis(2));
    }
}

/// A synthetic microphone recording into `target`'s draft: 2.5 s of speech then a pause, so one
/// segment closes.
fn speak(rt: &mut Runtime<Shell>, target: &Target) -> rune::AudioInputFeeder {
    let config =
        rune::AudioInputConfig::new(16_000, 1).buffer_duration(std::time::Duration::from_secs(5));
    let (stream, feeder) = rune::AudioInputStream::open_synthetic(config).unwrap();
    let target = target.clone();
    rt.update(move |s, _| s.mic.recorded(target, stream));
    rt.frame(0.0);
    feeder.push_sine(440.0, 0.2, 40_000);
    feeder.push_samples(&[0.0; 11_200]);
    feeder
}

fn draft(rt: &mut Runtime<Shell>, target: &Target) -> String {
    read(rt, |s| {
        s.drafts
            .get(target)
            .map(|d| d.text.clone())
            .unwrap_or_default()
    })
}

fn transcribed(log: &std::path::Path) -> usize {
    std::fs::read_to_string(log)
        .unwrap_or_default()
        .lines()
        .filter(|l| l.starts_with("transcribe"))
        .count()
}

/// EFT-375: the live composer's mic, from the installed app's helper. Its text lands at the
/// caret of the draft it was recorded for; Return stops the recording and sends nothing; and an
/// answer still out when the person opens B and comes back to A (A→B→A) is dropped, so it never
/// lands in either draft, while the next recording's text does.
#[test]
fn dictation_types_into_its_own_draft_and_drops_an_answer_from_before_a_switch() {
    let (mut rt, log, a, b) = dictating("rune-dictate", integrations::dictation::PROTOCOL);
    pump_mic(&mut rt, "the mic", |_, n| {
        node(n, &a.key("dictate")).is_some()
    });
    let mic = node(&tree(&rt), &a.key("dictate")).unwrap();
    assert_eq!(
        (&mic["role"], &mic["name"]),
        (&"button".into(), &"Dictate (hold to talk)".into())
    );
    let what = mic["description"].as_str().unwrap();
    assert!(
        what.contains("the draft for") && what.contains("on host local"),
        "{what}"
    );
    assert!(!has_state(&mic, "checked") && !has_state(&mic, "disabled"));
    // The effort's settings: this relay does not offer them, so the desktop's defaults.
    assert!(
        std::fs::read_to_string(&log)
            .unwrap()
            .contains("state False whisper")
    );

    rt.update(|s, _| {
        let mut edit = rune::TextEdit::new("Note:");
        edit.set_caret(5);
        s.drafts.insert(a.clone(), edit);
    });
    let _mic = speak(&mut rt, &a);
    let on = node(&tree(&rt), &a.key("dictate")).unwrap();
    assert!(has_state(&on, "checked"), "{on}");
    assert_eq!(on["name"], "Stop dictating (Enter); Esc discards");
    pump_mic(&mut rt, "the first text", |s, _| {
        s.drafts.get(&a).is_some_and(|d| d.text == "Note: heard 1")
    });
    // Return in the draft stops the recording; nothing is sent.
    act(&mut rt, &a.key("composer"), Action::Focus);
    press(&mut rt, Key::Enter);
    let off = node(&tree(&rt), &a.key("dictate")).unwrap();
    assert!(!has_state(&off, "checked"), "{off}");
    assert_eq!(draft(&mut rt, &a), "Note: heard 1");

    // A→B→A while the second segment is out: its answer is late and goes nowhere.
    let hold = std::path::PathBuf::from(format!("{}.hold", log.display()));
    std::fs::write(&hold, "").unwrap();
    let _mic = speak(&mut rt, &a);
    pump_mic(&mut rt, "the second segment out", |_, _| {
        transcribed(&log) == 2
    });
    open_by_keyboard(&mut rt, &b);
    assert!(
        !read(&mut rt, |s| s.mic.recording(&a)),
        "opening B let the microphone go"
    );
    open_by_keyboard(&mut rt, &a);
    std::fs::remove_file(&hold).unwrap();
    // The next recording's text can only go once the late answer is in: one is out at a time.
    let _mic = speak(&mut rt, &a);
    pump_mic(&mut rt, "the third text", |s, _| {
        s.drafts.get(&a).is_some_and(|d| d.text.contains("heard 3"))
    });
    assert_eq!(draft(&mut rt, &a), "Note: heard 1 heard 3");
    assert_eq!(draft(&mut rt, &b), "", "B's draft never takes A's words");
}

/// Closing the window only hides it, but the microphone does not go on hearing the room.
#[test]
fn closing_the_window_stops_a_recording() {
    let (mut rt, log, a, _) = dictating("rune-dictate-close", integrations::dictation::PROTOCOL);
    pump_mic(&mut rt, "the mic", |_, n| {
        node(n, &a.key("dictate")).is_some()
    });
    let feeder = speak(&mut rt, &a);
    pump_mic(&mut rt, "the first text", |s, _| {
        s.drafts.get(&a).is_some_and(|d| d.text == "heard 1")
    });
    rt.request_close();
    assert!(!read(&mut rt, |s| s.mic.recording(&a)));
    feeder.push_sine(440.0, 0.2, 40_000);
    feeder.push_samples(&[0.0; 11_200]);
    let start = std::time::Instant::now();
    while start.elapsed().as_millis() < 300 {
        rt.update(|s, tx| {
            s.poll_mic(100.0 + start.elapsed().as_secs_f64(), tx);
        });
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    assert_eq!(transcribed(&log), 1);
    assert_eq!(draft(&mut rt, &a), "heard 1", "the draft stays");
}

/// The shared mic's task destination is the mounted Burst generation, never the session's
/// worker composer. Cancel/reopen drops a late transcript even while the same effort stays open.
#[test]
fn burst_task_dictation_keeps_drafts_separate_and_drops_a_closed_generation() {
    let dir = std::env::temp_dir().join(format!("rune-burst-dictate-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let owner_log = dir.join("owner");
    let helper_log = dir.join("helper");
    let relay = [
        "python3",
        "-c",
        ARCHIVE_RELAY,
        owner_log.to_str().unwrap(),
        crate::dashboard::FIXTURE,
    ]
    .map(String::from);
    let helper = [
        "python3",
        "-c",
        DICTATE_HELPER,
        helper_log.to_str().unwrap(),
        &integrations::dictation::PROTOCOL.to_string(),
    ]
    .map(String::from);
    let mut rt = window_sized((1280.0, 800.0));
    let atlas = Target::session("local", "atlas");
    let worker = Target::worker("local", "atlas", "a");
    rt.update(|s, _| {
        s.connect(
            vec![("local".into(), relay.to_vec())],
            std::sync::Arc::new(|| {}),
        );
        // ARCHIVE_RELAY lists both fixture efforts under the local app project.
        s.sidebar.scope = Some(crate::sidebar::Scope::Project {
            host: "local".into(),
            key: "app".into(),
        });
        s.mic.found = Some(integrations::dictation::Found::Helper(helper.to_vec()));
        s.mic.wake = Some(std::sync::Arc::new(|| {}));
        s.drafts
            .insert(worker.clone(), rune::TextEdit::new("Worker unchanged"));
    });
    pump(&mut rt, "Atlas", |n| {
        node(n, &atlas.key("session")).is_some()
    });
    rt.update(|s, tx| s.open(atlas.clone(), tx));
    rt.frame(0.0);
    pump(&mut rt, "Burst available", |n| {
        node(n, &atlas.key("dashboard-burst")).is_some_and(|x| !has_state(&x, "disabled"))
    });
    act(&mut rt, &atlas.key("dashboard-burst"), Action::Click);
    pump_mic(&mut rt, "the Burst task mic", |_, n| {
        node(n, &atlas.key("burst-task-dictate"))
            .is_some_and(|x| x["name"] == "Dictate (hold to talk)")
    });
    let mic = node(&tree(&rt), &atlas.key("burst-task-dictate")).unwrap();
    assert_eq!(mic["role"], "button");
    let description = mic["description"].as_str().unwrap();
    assert!(
        description.contains("Burst task in atlas on host local"),
        "{description}"
    );
    let first_scope = read(&mut rt, |s| s.burst_task_scope().unwrap());

    act(&mut rt, &atlas.key("burst-task"), Action::Focus);
    press(&mut rt, Key::Text("Task:".into()));
    rt.update(|s, _| assert!(s.bind_burst_mic(&atlas)));
    let _first = speak(&mut rt, &atlas);
    pump_mic(&mut rt, "the first task transcript", |s, _| {
        s.dashboard
            .burst_drafts
            .get(&atlas)
            .is_some_and(|d| d.text == "Task: heard 1")
    });
    let launch = node(&tree(&rt), &atlas.key("burst-start")).unwrap();
    assert!(
        has_state(&launch, "disabled"),
        "cannot launch while recording"
    );
    act(&mut rt, &atlas.key("burst-task"), Action::Focus);
    press(&mut rt, Key::Enter);
    assert!(!read(&mut rt, |s| s.mic.recording(&atlas)));

    let hold = dir.join("helper.hold");
    std::fs::write(&hold, "").unwrap();
    rt.update(|s, _| assert!(s.bind_burst_mic(&atlas)));
    let _second = speak(&mut rt, &atlas);
    pump_mic(&mut rt, "the second segment out", |_, _| {
        transcribed(&helper_log) == 2
    });
    // A notice from this mounted recording must not appear in the same effort's next modal,
    // even before its asynchronous microphone poll retires the old generation.
    rt.update(|s, _| {
        s.mic.notice = Some(integrations::mic::Notice {
            target: atlas.clone(),
            title: "Dictation failed",
            why: "Synthetic old generation".into(),
        });
    });
    rt.frame(0.0);
    let current_notice = tree(&rt);
    let alert = node(&current_notice, &atlas.key("dictate-error")).unwrap();
    assert_eq!(alert["role"], "alert");
    let dismiss = node(&current_notice, &atlas.key("dictate-error-dismiss")).unwrap();
    assert_eq!(dismiss["role"], "button");
    assert!(
        dismiss["description"]
            .as_str()
            .unwrap()
            .contains("atlas on host local")
    );
    assert!(
        dismiss["actions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|action| action == "click")
    );
    act(&mut rt, &atlas.key("dictate-error-dismiss"), Action::Click);
    assert!(node(&tree(&rt), &atlas.key("dictate-error")).is_none());
    assert_eq!(
        read(&mut rt, |s| s.dashboard.burst_drafts[&atlas].text.clone()),
        "Task: heard 1"
    );
    // A second notice tests the immediate generation switch independently of dismissal.
    rt.update(|s, _| {
        s.mic.notice = Some(integrations::mic::Notice {
            target: atlas.clone(),
            title: "Dictation failed",
            why: "Synthetic old generation".into(),
        })
    });
    rt.frame(0.0);
    act(&mut rt, &atlas.key("burst-cancel"), Action::Click);
    assert!(read(&mut rt, |s| s.burst_task_scope().is_none()));
    act(&mut rt, &atlas.key("dashboard-burst"), Action::Click);
    assert_ne!(
        read(&mut rt, |s| s.burst_task_scope().unwrap()),
        first_scope
    );
    assert!(
        node(&tree(&rt), &atlas.key("dictate-error")).is_none(),
        "old modal notice does not flash in the new task"
    );
    pump_mic(
        &mut rt,
        "the reopened task and canceled recording",
        |s, _| !s.mic.burst_busy(&atlas) && s.dashboard.burst_drafts[&atlas].text.is_empty(),
    );
    std::fs::remove_file(&hold).unwrap();
    rt.update(|s, _| assert!(s.bind_burst_mic(&atlas)));
    let _third = speak(&mut rt, &atlas);
    pump_mic(&mut rt, "the third transcript", |s, _| {
        s.dashboard.burst_drafts[&atlas].text == "heard 3"
    });
    assert_eq!(draft(&mut rt, &worker), "Worker unchanged");
    assert_eq!(
        draft(&mut rt, &atlas),
        "",
        "the task must not become a composer draft"
    );
    assert!(!owner_log.exists(), "dictating never launches a burst");
    rt.update(|s, _| s.stop_burst_mic(&atlas));
    drop(rt);
    std::fs::remove_dir_all(&dir).unwrap();
}

/// EFT-375: a microphone the system refuses (a preview without the audio-input entitlement
/// reads as Denied) says why, as `DictateButton` does, keeps the draft and records nothing;
/// Dismiss closes the notice and the caret goes back to the draft.
#[test]
fn a_denied_microphone_says_why_and_keeps_the_draft() {
    rune::FakeMicrophone::silence()
        .permission(rune::MicPermission::Undetermined)
        .answers(rune::MicPermission::Denied)
        .install();
    let (mut rt, _log, a, _) = dictating("rune-dictate-deny", integrations::dictation::PROTOCOL);
    pump_mic(&mut rt, "the mic", |_, n| {
        node(n, &a.key("dictate")).is_some()
    });
    rt.update(|s, _| {
        s.drafts.insert(a.clone(), rune::TextEdit::new("Keep this"));
    });
    act(&mut rt, &a.key("dictate"), Action::Click);
    pump_mic(&mut rt, "the notice", |_, n| {
        node(n, &a.key("dictate-error")).is_some()
    });
    let nodes = tree(&rt);
    let notice = node(&nodes, &a.key("dictate-error")).unwrap();
    assert_eq!(notice["role"], "alert");
    assert_eq!(notice["name"], integrations::mic::DENIED);
    let mic = node(&nodes, &a.key("dictate")).unwrap();
    assert_eq!(mic["name"], integrations::mic::DENIED);
    assert!(!has_state(&mic, "checked"));
    assert!(!read(&mut rt, |s| s.mic.recording(&a)));
    assert_eq!(draft(&mut rt, &a), "Keep this");
    let dismiss = node(&nodes, &a.key("dictate-error-dismiss")).unwrap();
    assert_eq!(
        (&dismiss["role"], &dismiss["name"]),
        (&"button".into(), &"Dismiss".into())
    );
    act(&mut rt, &a.key("dictate-error-dismiss"), Action::Click);
    let nodes = tree(&rt);
    assert!(node(&nodes, &a.key("dictate-error")).is_none());
    assert!(has_state(
        &node(&nodes, &a.key("composer")).unwrap(),
        "focused"
    ));
    assert_eq!(draft(&mut rt, &a), "Keep this");
    rune::FakeMicrophone::uninstall();
}

/// EFT-375: while macOS asks for the microphone, the mic says it is waiting, not recording: no
/// Stop, not checked, no timer. Return in the draft sends nothing then; a press on the mic (as Esc)
/// cancels, and the answer that comes after starts nothing. The fake's undecided answer is a
/// prompt still up.
#[test]
fn asking_for_the_microphone_is_not_recording_and_return_sends_nothing() {
    rune::FakeMicrophone::silence()
        .permission(rune::MicPermission::Undetermined)
        .answers(rune::MicPermission::Undetermined) // the prompt stays up
        .install();
    let (mut rt, _log, a, _) = dictating("rune-dictate-ask", integrations::dictation::PROTOCOL);
    pump_mic(&mut rt, "the mic", |_, n| {
        node(n, &a.key("dictate")).is_some()
    });
    rt.update(|s, _| {
        s.drafts.insert(a.clone(), rune::TextEdit::new("Keep this"));
    });
    act(&mut rt, &a.key("dictate"), Action::Click);
    let asking = node(&tree(&rt), &a.key("dictate")).unwrap();
    assert_eq!(asking["name"], integrations::mic::ASKING, "{asking}");
    assert!(!has_state(&asking, "checked"), "{asking}");
    assert!(
        asking["description"]
            .as_str()
            .is_some_and(|d| d.contains("Esc cancels") && !d.contains("Recording")),
        "{asking}"
    );
    assert!(!read(&mut rt, |s| s.mic.recording(&a)));
    // Return while the prompt is up: nothing is sent and the draft stays.
    act(&mut rt, &a.key("composer"), Action::Focus);
    press(&mut rt, Key::Enter);
    assert_eq!(draft(&mut rt, &a), "Keep this");
    assert!(
        read(&mut rt, |s| s.mic.asking(&a)),
        "Return does not cancel"
    );
    // A press cancels; the answer then is dropped: no notice, no recording.
    act(&mut rt, &a.key("dictate"), Action::Click);
    pump_mic(&mut rt, "the cancelled ask", |s, _| !s.mic.asking(&a));
    // macOS's late answer (a person clicked the prompt after all): it starts nothing.
    rt.update(|s, _| s.mic.permitted(rune::MicPermission::Denied));
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert!(node(&nodes, &a.key("dictate-error")).is_none());
    assert_eq!(
        node(&nodes, &a.key("dictate")).unwrap()["name"],
        "Dictate (hold to talk)"
    );
    assert_eq!(draft(&mut rt, &a), "Keep this");
    rune::FakeMicrophone::uninstall();
}

/// EFT-375: the desktop's hold to talk. A mouse press held past 300 ms records while held and
/// stops on release; a quick tap starts, and the next tap stops. The keyboard's and
/// accessibility's click toggles, also right after a mouse press released off the mic, whose
/// release never came to it. Neither sends.
#[test]
fn holding_the_mic_records_until_release_and_a_tap_toggles() {
    rune::FakeMicrophone::silence()
        .permission(rune::MicPermission::Undetermined)
        .answers(rune::MicPermission::Undetermined) // the prompt stays up
        .install();
    let (mut rt, _log, a, _) = dictating("rune-dictate-hold", integrations::dictation::PROTOCOL);
    pump_mic(&mut rt, "the mic", |_, n| {
        node(n, &a.key("dictate")).is_some()
    });
    let mic = element(&rt, &a.key("dictate"));
    let (x, y) = (
        mic.rect[0] + mic.rect[2] / 2.0,
        mic.rect[1] + mic.rect[3] / 2.0,
    );
    let asking = |rt: &mut Runtime<Shell>| read(rt, |s| s.mic.asking(&a));
    let tap = |rt: &mut Runtime<Shell>, hold: u64| {
        rt.pointer_down(x, y);
        rt.frame(0.0);
        std::thread::sleep(std::time::Duration::from_millis(hold));
        rt.pointer_up(x, y);
        rt.frame(0.0);
    };
    // Hold: down starts; a release after 300 ms stops (here, cancels the ask).
    rt.pointer_down(x, y);
    rt.frame(0.0);
    assert!(asking(&mut rt), "down starts");
    std::thread::sleep(std::time::Duration::from_millis(350));
    rt.pointer_up(x, y);
    rt.frame(0.0);
    assert!(!asking(&mut rt), "a held release stops");
    // Tap: a quick release keeps it started; a second tap stops.
    tap(&mut rt, 0);
    assert!(asking(&mut rt), "a tap starts and stays");
    tap(&mut rt, 0);
    assert!(!asking(&mut rt), "a second tap stops");
    // A press released off the mic: no click comes. Accessibility's click right after toggles.
    rt.pointer_down(x, y);
    rt.frame(0.0);
    assert!(asking(&mut rt));
    rt.pointer_up(x, y - 200.0);
    rt.frame(0.0);
    assert!(
        asking(&mut rt),
        "a release off the mic leaves it started, as the renderer's"
    );
    act(&mut rt, &a.key("dictate"), Action::Click);
    assert!(
        !asking(&mut rt),
        "the next click is not taken for that press's"
    );
    act(&mut rt, &a.key("dictate"), Action::Click);
    assert!(asking(&mut rt), "click starts");
    act(&mut rt, &a.key("dictate"), Action::Click);
    assert!(!asking(&mut rt), "click stops");
    rune::FakeMicrophone::uninstall();
}

/// EFT-375: a model download that failed offers to try again, and the press asks the helper to
/// download it (`state` with `start`); an app whose helper speaks another protocol, as an older
/// or newer Effort app's would, has no mic, and the composer works without it.
#[test]
fn a_failed_model_retries_and_another_helper_version_has_no_mic() {
    let (mut rt, log, a, _) = dictating("rune-dictate-retry", integrations::dictation::PROTOCOL);
    let state = format!("{}.state", log.display());
    std::fs::write(
        &state,
        r#"{"state": "error", "error": "Download failed: HTTP 500", "bytes": 1}"#,
    )
    .unwrap();
    pump_mic(&mut rt, "the retry", |_, n| {
        node(n, &a.key("dictate"))
            .is_some_and(|m| m["name"] == "Download failed: HTTP 500 Press to try again.")
    });
    std::fs::remove_file(&state).unwrap();
    act(&mut rt, &a.key("dictate"), Action::Click);
    pump_mic(&mut rt, "the model ready", |_, n| {
        node(n, &a.key("dictate")).is_some_and(|m| m["name"] == "Dictate (hold to talk)")
    });
    assert!(
        std::fs::read_to_string(&log)
            .unwrap()
            .contains("state True whisper")
    );

    let (mut rt, _, a, _) = dictating("rune-dictate-old", integrations::dictation::PROTOCOL + 1);
    pump_mic(&mut rt, "the helper refused", |s, _| {
        s.mic.found
            == Some(integrations::dictation::Found::Unavailable(
                integrations::dictation::TOO_OLD,
            ))
    });
    let nodes = tree(&rt);
    assert!(node(&nodes, &a.key("dictate")).is_none());
    assert!(node(&nodes, &a.key("send")).is_some());
}

/// EFT-362: a session opens its dashboard. Two efforts share /r/app; each checkout row names
/// its owners and each agent its own effort. A plain session and an unresolved link offer no
/// effort action. Archive confirms only the preview it shows, for the effort it was read for.
/// The dashboard as `EffortDashboard` lays it out: the Dashboard and Orchestrator tabs, the
/// project row and the lead's task, eight metrics on one line at 1280 points and four to a line
/// below 1280, the Board's observation, Needs you and the nested Blocks.
#[test]
fn the_dashboard_lays_out_its_sections_and_metric_grid_as_the_renderer() {
    let bounds = |n: &Value| -> [f64; 4] {
        let b = n["bounds"].as_array().expect("bounds");
        std::array::from_fn(|i| b[i].as_f64().unwrap())
    };
    let atlas = Target::session("local", "atlas");
    let labels = [
        "working",
        "needs-you",
        "done",
        "ready-to-merge",
        "live-bursts",
        "last-activity",
        "prs-checked",
        "engine",
    ];
    for (width, columns) in [(1280.0, 8), (1000.0, 4)] {
        let mut rt = window_sized((width, 800.0));
        act(&mut rt, &atlas.key("session"), Action::Focus);
        press(&mut rt, Key::Enter);
        let nodes = tree(&rt);
        let cells: Vec<[f64; 4]> = labels
            .iter()
            .map(|l| bounds(&node(&nodes, &atlas.key(&format!("metric-{l}"))).expect(l)))
            .collect();
        let glance = bounds(&node(&nodes, &atlas.key("dashboard-glance")).unwrap());
        for (i, c) in cells.iter().enumerate() {
            let (line, column) = (i / columns, i % columns);
            let first = cells[line * columns];
            assert_eq!(c[1], first[1], "{width}: {} shares its line", labels[i]);
            if column > 0 {
                let left = cells[i - 1];
                assert!(left[0] + left[2] <= c[0], "{width}: {} overlaps", labels[i]);
            }
            if line > 0 {
                let above = cells[i - columns];
                assert_eq!(c[0], above[0], "{width}: {} keeps its column", labels[i]);
                assert!(above[1] + above[3] < c[1], "{width}: {} wraps", labels[i]);
            }
            assert!(c[2] >= 48.0, "{width}: {} is {}pt wide", labels[i], c[2]);
            assert!(
                c[0] >= glance[0] && c[0] + c[2] <= glance[0] + glance[2] + 0.5,
                "{width}: {} stays in the grid",
                labels[i]
            );
        }
        assert!(
            glance[0] + glance[2] <= width as f64,
            "{width}: the grid fits the window"
        );
        if width < 1280.0 {
            continue;
        }

        // The tabs replace the Dashboard crumb, side by side.
        let tab = |k: &str| node(&nodes, &atlas.key(k)).expect(k);
        let (shown, lead) = (
            tab("dashboard-tab-dashboard"),
            tab("dashboard-tab-orchestrator"),
        );
        assert_eq!(shown["current"], "page");
        assert_eq!(lead["name"], "Orchestrator");
        assert_eq!(
            lead["description"],
            "Opens Atlas lead's chat (worker lead) in atlas on host local."
        );
        let (a, b) = (bounds(&shown), bounds(&lead));
        assert!(a[1] == b[1] && a[3] == 32.0 && a[0] + a[2] <= b[0]);

        let project = node(&nodes, &atlas.key("dashboard-project")).unwrap();
        assert_eq!(project["name"], "app");
        assert!(has_state(
            &node(&nodes, &atlas.key("dashboard-project-open")).unwrap(),
            "disabled"
        ));
        assert_eq!(
            node(&nodes, &atlas.key("dashboard-task")).unwrap()["name"],
            "Ship login and search."
        );
        assert!(
            node(&nodes, &atlas.key("metric-prs-checked")).unwrap()["name"]
                .as_str()
                .unwrap()
                .starts_with("PRs checked: ")
        );
        assert!(
            node(&nodes, &atlas.key("dashboard-observed")).unwrap()["name"]
                .as_str()
                .unwrap()
                .starts_with("Board observed on this Mac ")
        );
        assert_eq!(
            node(&nodes, &atlas.key("dashboard-needs-you")).unwrap()["name"],
            "Needs you, 1"
        );
        let merge = "pr:https://example.test/o/app/pull/7";
        assert_eq!(
            node(&nodes, &model::item_key("needs-you-item", &atlas, merge)).unwrap()["name"],
            "MERGE app#7"
        );
        assert!(node(&nodes, &model::item_key("needs-you-open", &atlas, merge)).is_none());

        // Blocks: the lead, then Worker A and the burst it started, one under another.
        let rows: Vec<Value> = ["lead", "a", "b"]
            .iter()
            .map(|id| node(&nodes, &model::item_key("dashboard-block", &atlas, id)).expect(id))
            .collect();
        // Each row names its checkout as `CheckoutChip` does; a block with none names nothing.
        assert_eq!(
            rows[0]["description"],
            "Idle. Ship login and search. Checkout app · main · writer. Open Atlas lead's chat (worker lead) in atlas on host local."
        );
        assert_eq!(
            rows[1]["description"],
            "Working. Writing the login form. Checkout login · login · writer. Open Worker A's chat (worker a) in atlas on host local."
        );
        assert_eq!(
            rows[2]["description"],
            "Idle. Search. Open Worker B's chat (worker b) in atlas on host local."
        );
        for pair in rows.windows(2) {
            let (top, next) = (bounds(&pair[0]), bounds(&pair[1]));
            assert!(top[0] == next[0] && top[1] + top[3] <= next[1]);
        }
        // `OpenInRexButton` ends each row, 16 points in from the card's right edge, after the
        // row's own button; nothing is sent from it in this build.
        let card = bounds(&node(&nodes, &atlas.key("dashboard-blocks")).unwrap());
        for (row, (id, name)) in
            rows.iter()
                .zip([("lead", "Atlas lead"), ("a", "Worker A"), ("b", "Worker B")])
        {
            let rex = node(&nodes, &model::item_key("dashboard-block-rex", &atlas, id)).expect(id);
            assert_eq!(rex["name"], format!("Open {name} in Rex"));
            assert!(has_state(&rex, "disabled"));
            let (r, b) = (bounds(&rex), bounds(row));
            assert_eq!(r[2], 24.0);
            assert!(
                b[0] + b[2] + 16.0 <= r[0] + 0.5,
                "{id}: Rex follows the row"
            );
            let gap = card[0] + card[2] - (r[0] + r[2]);
            assert!(
                (16.0..=17.5).contains(&gap),
                "{id}: Rex is {gap}pt from the edge"
            );
        }
        act(
            &mut rt,
            &model::item_key("dashboard-block", &atlas, "a"),
            Action::Click,
        );
        assert_eq!(
            read(&mut rt, |s| s.nav.open_target().cloned()),
            Some(Target::worker("local", "atlas", "a"))
        );
    }
}

/// A host that stops answering keeps its last Board, says so, and offers no actions on it, as
/// `EffortDashboard` does with an away host since EFT-373.
#[test]
fn an_away_hosts_dashboard_keeps_its_last_board_without_actions() {
    let mut rt = window_sized((1280.0, 800.0));
    let atlas = Target::session("local", "atlas");
    act(&mut rt, &atlas.key("session"), Action::Focus);
    press(&mut rt, Key::Enter);
    assert!(node(&tree(&rt), &atlas.key("dashboard-away")).is_none());
    let engine = |rt: &Runtime<Shell>| node(&tree(rt), &atlas.key("metric-engine")).unwrap();
    assert_eq!(engine(&rt)["name"], "Engine: Running");
    rt.update(|s, _| {
        for (host, state) in &mut s.nav.hosts {
            if host == "local" {
                *state = model::HostState::Unavailable;
            }
        }
    });
    rt.frame(0.0);
    let nodes = tree(&rt);
    let away = node(&nodes, &atlas.key("dashboard-away")).expect("the away alert");
    assert_eq!(away["role"], "alert");
    assert_eq!(away["name"], "Showing the last Board of Atlas");
    assert_eq!(engine(&rt)["name"], "Engine: Not answering");
    for gone in ["dashboard-more", "dashboard-burst", "dashboard-sweep"] {
        assert!(
            node(&nodes, &atlas.key(gone)).is_none(),
            "{gone} is offered"
        );
    }
    for kept in [
        "metric-working",
        "dashboard-blocks",
        "dashboard-tab-orchestrator",
    ] {
        assert!(node(&nodes, &atlas.key(kept)).is_some(), "{kept} is gone");
    }
    let lane = model::item_key("checkout-lane", &atlas, "local:/w/handover");
    assert!(
        node(&nodes, &lane).is_some(),
        "the map keeps the sibling's lane"
    );
}

#[test]
fn the_dashboard_breadcrumb_starts_at_the_same_place_without_an_orchestrator() {
    let mut rt = window_sized((1280.0, 800.0));
    let mut left = |target: Target, orchestrator: bool| {
        rt.update(|s, tx| {
            let key = (target.host.clone(), target.session.clone());
            if let Some(home) = s.dashboard.homes.get_mut(&key)
                && !orchestrator
            {
                home.orchestrator = None;
            }
            s.open(target.clone(), tx);
        });
        rt.frame(0.0);
        let tabs = node(&tree(&rt), &target.key("dashboard-tabs"));
        assert_eq!(tabs.is_some(), orchestrator);
        rect(&rt, "conversation-subtitle")[0]
    };
    let atlas = Target::session("local", "atlas");
    let with = left(atlas.clone(), true);
    // A name too short for the breadcrumb's 60-point group sits at that group's end.
    for target in [
        atlas,
        Target::session("local", "scratch"),
        Target::session("local", "gone"),
    ] {
        let x = left(target.clone(), false);
        assert!((with..with + 5.0).contains(&x), "{target:?} at {x}");
    }
}

/// Identical labels and IDs are deliberately projected on two hosts. The active dashboard's
/// contextual help and navigation targets must both follow its exact host/effort/worker.
#[test]
fn dashboard_needs_you_and_orchestrator_metadata_qualify_same_name_owners() {
    let mut rt = window_sized((1280.0, 800.0));
    let local = Target::session("local", "atlas");
    let studio = Target::session("studio", "atlas");
    let need_id = "ask:fixture/a";
    rt.update(|s, _| {
        let mut home = s.dashboard.home(&local).unwrap().clone();
        home.needs.push(crate::dashboard::home::Need {
            id: need_id.into(),
            merge: false,
            block: Some("a".into()),
            title: "ASK Worker A".into(),
            text: "Synthetic question".into(),
            actionable: true,
        });
        s.dashboard
            .homes
            .insert((local.host.clone(), local.session.clone()), home.clone());
        // Both route projections must contain the exact Board's orchestrator and worker IDs.
        s.nav
            .sessions
            .iter_mut()
            .find(|session| session.host == local.host && session.id == local.session)
            .unwrap()
            .workers = home.blocks.clone();
        home.host = studio.host.clone();
        s.dashboard
            .homes
            .insert((studio.host.clone(), studio.session.clone()), home);
        let mut peer = s.nav.session(&local.host, &local.session).unwrap().clone();
        peer.host = studio.host.clone();
        let session = s
            .nav
            .sessions
            .iter_mut()
            .find(|s| s.host == studio.host && s.id == studio.session)
            .unwrap();
        *session = peer;
    });
    for target in [&local, &studio] {
        rt.update(|s, tx| s.open(target.clone(), tx));
        rt.frame(0.0);
        let nodes = tree(&rt);
        let lead_key = target.key("dashboard-tab-orchestrator");
        let link_key = model::item_key("needs-you-open", target, need_id);
        let lead = node(&nodes, &lead_key).expect("orchestrator action");
        let link = node(&nodes, &link_key).expect("Needs you Open chat action");
        let block_key = model::item_key("dashboard-block", target, "a");
        let parent_key = format!("{}:/r/app", target.host);
        let folded_lane = model::item_key(
            "checkout-lane",
            target,
            &format!("{}:/w/old-fix", target.host),
        );
        let fold_key = model::item_key("checkout-fold-toggle", target, &parent_key);
        let block = node(&nodes, &block_key).expect("exact dashboard worker action");
        let fold = node(&nodes, &fold_key).expect("exact checkout fold action");
        assert_eq!(block["role"], "button");
        assert_eq!(block["name"], "Worker A");
        assert_eq!(
            block["description"],
            format!(
                "Working. Writing the login form. Checkout login · login · writer. Open Worker A's chat (worker a) in atlas on host {}.",
                target.host
            )
        );
        assert_eq!(fold["role"], "button");
        assert_eq!(fold["name"], "1 finished checkout");
        assert_eq!(
            fold["description"],
            format!(
                "Show the 1 finished checkout under checkout app on host {} in the dashboard for atlas on host {}. Its PR is merged or closed and nobody works in it.",
                target.host, target.host
            )
        );
        assert!(has_state(&fold, "collapsed"));
        assert!(node(&nodes, &folded_lane).is_none());
        assert_eq!(lead["role"], "button");
        assert_eq!(link["role"], "link");
        assert_eq!(
            lead["description"],
            format!(
                "Opens Atlas lead's chat (worker lead) in atlas on host {}.",
                target.host
            )
        );
        assert_eq!(
            link["description"],
            format!(
                "Open Worker A's chat (worker a) in atlas on host {} to review ASK Worker A.",
                target.host
            )
        );
        for control in [&lead, &link, &block, &fold] {
            let actions = control["actions"].as_array().unwrap();
            assert!(
                actions.contains(&Value::String("focus".into()))
                    && actions.contains(&Value::String("click".into())),
                "{control}"
            );
            assert!(!has_state(control, "disabled"));
        }
        assert_ne!(
            model::item_key("needs-you-open", &local, need_id),
            model::item_key("needs-you-open", &studio, need_id)
        );
        assert_ne!(
            model::item_key("dashboard-block", &local, "a"),
            model::item_key("dashboard-block", &studio, "a")
        );
        assert_ne!(
            model::item_key("checkout-fold-toggle", &local, "local:/r/app"),
            model::item_key("checkout-fold-toggle", &studio, "studio:/r/app")
        );
        activate_by_return(&mut rt, &fold_key);
        rt.settle_all();
        rt.frame(0.0);
        let expanded = node(&tree(&rt), &fold_key).expect("expanded exact checkout fold");
        assert!(has_state(&expanded, "expanded"));
        assert_eq!(
            expanded["description"],
            format!(
                "Fold the 1 finished checkout under checkout app on host {} in the dashboard for atlas on host {} again.",
                target.host, target.host
            )
        );
        assert!(node(&tree(&rt), &folded_lane).is_some());
        activate_by_return(&mut rt, &fold_key);
        rt.settle_all();
        rt.frame(0.0);
        assert!(node(&tree(&rt), &folded_lane).is_none());
        activate_by_return(&mut rt, &block_key);
        assert_eq!(
            read(&mut rt, |s| s.nav.open_target().cloned()),
            Some(Target::worker(&target.host, &target.session, "a"))
        );
        rt.update(|s, tx| s.open(target.clone(), tx));
        rt.frame(0.0);
        act(&mut rt, &link_key, Action::Focus);
        press(&mut rt, Key::Enter);
        assert_eq!(
            read(&mut rt, |s| s.nav.open_target().cloned()),
            Some(Target::worker(&target.host, &target.session, "a"))
        );
        rt.update(|s, tx| s.open(target.clone(), tx));
        rt.frame(0.0);
        act(&mut rt, &lead_key, Action::Click);
        assert_eq!(
            read(&mut rt, |s| s.nav.open_target().cloned()),
            Some(Target::worker(&target.host, &target.session, "lead"))
        );
    }
}

/// An engine for Archive's Confirm: the dashboard fixture's Boards, a preview whose fingerprint
/// follows `LOG.phase` (`first`, `changed`: Worker C starts, `silent`: the engine's state moves
/// with no Board change), and an `upkeep.apply` that applies only that fingerprint.
const ARCHIVE_RELAY: &str = r#"
import json, os, sys, threading, time
log, fixture = sys.argv[1], json.loads(sys.argv[2])
phase_file, lock, seq = log + ".phase", threading.Lock(), [1]
ID, FP = "a" * 64, {"first": "1" * 64, "changed": "2" * 64, "silent": "3" * 64}
def say(frame):
    with lock:
        print(json.dumps(frame), flush=True)
def phase():
    try:
        return open(phase_file).read().strip()
    except OSError:
        return "first"
def revision():
    return {"host": "local", "epoch": "e%d" % os.getpid(), "sequence": seq[0], "observedAt": "2026-12-16T10:00:00Z"}
def home(name):
    board = next(b for b in fixture["boards"] if b["host"] == "local" and b["name"] == name)
    board = json.loads(json.dumps(board))
    if name == "atlas" and phase() != "first":
        board["blocks"].append({"id": "c", "name": "Worker C", "role": "agent", "state": "working"})
    return dict(board, revision=revision())
def watch():
    shown = phase()
    while True:
        time.sleep(0.02)
        if phase() != shown:
            shown = phase()
            seq[0] += 1
            say({"version": 1, "patch": {"effort": "atlas", "home": home("atlas"), "revision": revision()}})
threading.Thread(target=watch, daemon=True).start()
say({"version": 1, "engine": "typescript", "link": "up"})
for line in sys.stdin:
    request = json.loads(line)
    op, params = request["op"], request.get("params", {})
    answer = lambda result: say({"version": 1, "id": request["id"], "result": result})
    if op == "ping":
        ops = ["portfolio", "board", "upkeep.preview", "upkeep.apply", "effort.diagnosis", "profiles", "burst.check", "burst.create", "operation.lookup", "checkout.action"]
        say({"id": request["id"], "result": {"runtime": "typescript", "protocol": {"version": 1, "operations": ops, "audiences": ["app"]}}})
    elif op == "portfolio":
        answer([{"name": n, "effort": True, "live": True, "projectKey": "app"} for n in ("atlas", "beacon")])
    elif op == "board":
        answer(home(params["effort"]))
    elif op == "effort.diagnosis":
        answer({"session": params["effort"], "problems": ["Fixture warning: pending test configuration" if "upkeep-geometry" in log else "Fixture warning"]})
    elif op == "profiles":
        profiles = [{"name":"backend","agent":"codex","default":True,"until":"report","place":"worktree"}]
        if "profile-opener" in log:
            with open(log + ".profiles", "a") as out:
                out.write(params["effort"]+"\n")
            if params["effort"] == "atlas":
                def profiles_later(rid=request["id"], rows=profiles):
                    while os.path.exists(log + ".profiles-hold"):
                        time.sleep(0.01)
                    say({"version":1,"id":rid,"result":rows})
                threading.Thread(target=profiles_later, daemon=True).start()
            else:
                answer([])
        else:
            answer(profiles)
    elif op == "burst.check":
        if "failed-burst-alone" in log:
            with open(log + ".checks", "a") as out:
                out.write("check\n")
        if "unchecked-burst" in log:
            say({"version": 1, "id": request["id"], "code": "operation_failed", "error": "Choose a Repo or Directory for this burst. The orchestrator has no usable directory."})
            continue
        advanced = "advanced" in log
        skills = [{"name":"base-skill","path":"/fixture/base","source":"/fixture/base","scope":"repo","delivery":None,"others":[],"available":False,"reason":"Fixture unavailable"}] if advanced else []
        if "/fixture/extra" in params.get("skills", []):
            skills += [{"name":"extra-skill","path":"/fixture/extra","source":"/fixture/extra","scope":"repo","delivery":"native","seen":"/fixture/extra","others":[],"available":True,"reason":""}]
        offers = [{"name":"extra-skill","path":"/fixture/extra","source":"/fixture/extra","scope":"repo","delivery":"native"}] if advanced else []
        answer({"agent": "codex", "kind": "codex", "model": None, "model_source": "default", "skills": skills, "unavailable": ["base-skill"] if advanced else [], "discoverable": offers, "layout": {"policy": "ask" if advanced else "automatic", "checkout": params.get("dir", params.get("repo", "/fixture/checkout")), "role": "writer", "refused": "A branch named work already exists." if "refused-burst" in log else None}, "pr_without_remote": "refused-burst" in log or "failed-burst" in log})
    elif op == "burst.create":
        with open(log, "a") as out:
            out.write(json.dumps(params, sort_keys=True) + "\n")
        if "typed-queue" in log and params.get("after"):
            answer({"phase":"queued","requestId":params["requestId"],"effort":params["effort"],"name":params["name"],"queueId":"fixture-queue-1","after":"owner-resolved-a","afterName":"Resolved Worker A"})
        elif "failed-burst" in log:
            answer({"phase":"failed","requestId":params["requestId"],"effort":params["effort"],"message":"Fixture refusal" + " and its reason" * (400 if "failed-burst-long" in log else 0)})
        elif params.get("after"):
            answer({"phase":"queued","requestId":params["requestId"],"effort":params["effort"]})
        else:
            answer({"phase":"started","requestId":params["requestId"],"effort":params["effort"],"name":"fixture-worker","harness":"waiting" if "waiting-burst" in log else "ready"})
    elif op == "operation.lookup":
        if "restored-queue" in log:
            answer({"operation":"burst.create","host":"owner-machine.local","result":{"phase":"queued","requestId":params["requestId"],"effort":params["effort"],"name":"restored-proof","queueId":"fixture-restored-queue","after":"owner-resolved-a","afterName":"Resolved Worker A"}})
        else:
            answer({"operation":"burst.create", "result":{"phase":"started","requestId": params["requestId"], "effort": params["effort"]}})
    elif op == "checkout.action":
        with open(log, "a") as out:
            out.write(json.dumps(params, sort_keys=True) + "\n")
        def checkout_later(rid=request["id"], params=params):
            while os.path.exists(log + ".checkout-hold"):
                time.sleep(0.02)
            parent = params["path"] if params["action"] == "fork" else None
            path = "/w/fixture-fork" if parent else params["path"]
            output = {"name":params["name"],"path":path,"parent":parent} if parent else {}
            result = {"command":params["action"],"path":path,"parent":parent,"branch":"fixture","commit":"fixture","state":None,"conflicts":[],"output":output,"text":"Fixture checkout result","exitCode":0}
            say({"version": 1, "id": rid, "result": result})
        threading.Thread(target=checkout_later, daemon=True).start()
    elif op == "upkeep.preview" and params["action"] in ("sweep", "retire"):
        action = params["action"]
        lines = ["would retire Worker A", "would retire Worker B"]
        if action == "sweep" and "upkeep-geometry" in log:
            lines.append("kept /w/handover: another effort uses it")
        answer({"lines": lines, "resources": [
            {"id": "d" * 64, "fingerprint": "9" * 64, "label": "Worker A", "skipKey": "Worker A"},
            {"id": "e" * 64, "fingerprint": "8" * 64, "label": "Worker B", "skipKey": "Worker B"}]})
    elif op == "upkeep.preview" and params["effort"] == "beacon":
        with open(log + ".reads", "a") as out:
            out.write("beacon\n")
        answer({"lines": ["would close Beacon lead (orchestrator)"], "resources": [{"id": "b" * 64, "fingerprint": "9" * 64, "label": "Beacon"}]})
    elif op == "upkeep.preview":
        with open(log + ".reads", "a") as out:
            out.write("atlas\n")
        lines = ["would close Atlas lead (orchestrator)", "would close Worker A (agent)"]
        if phase() != "first":
            lines.append("would close Worker C (agent)")
        answer({"lines": lines + ["would keep worktree login (/w/login)"], "resources": [{"id": ID, "fingerprint": FP[phase()], "label": "Atlas"}]})
    elif op == "upkeep.apply":
        with open(log, "a") as out:
            out.write(json.dumps(params, sort_keys=True) + "\n")
        # `LOG.hold` keeps the answer back until it is removed; `LOG.stale` makes it stale.
        def later(rid=request["id"], params=params):
            answer = lambda result: say({"version": 1, "id": rid, "result": result})
            while os.path.exists(log + ".hold"):
                time.sleep(0.02)
            fresh = params.get("expected") == [{"id": ID, "fingerprint": FP[phase()]}]
            if fresh and not os.path.exists(log + ".stale"):
                answer({"lines": ["closed Atlas lead (orchestrator)", "kept worktree login (/w/login)"], "resources": [{"id": ID, "label": "Atlas", "status": "applied"}]})
            else:
                answer({"lines": [], "resources": [{"id": ID, "label": "Atlas", "status": "stale", "reason": "changed since the preview"}]})
        threading.Thread(target=later, daemon=True).start()
"#;

#[test]
fn sidebar_effort_upkeep_previews_the_row_owner_without_switching_workers_or_sending_early() {
    let log = std::env::temp_dir().join(format!("rune-sidebar-upkeep-{}", std::process::id()));
    let phase_path = std::path::PathBuf::from(format!("{}.phase", log.display()));
    let reads_path = std::path::PathBuf::from(format!("{}.reads", log.display()));
    for path in [&log, &phase_path, &reads_path] {
        let _ = std::fs::remove_file(path);
    }
    let relay = [
        "python3",
        "-c",
        ARCHIVE_RELAY,
        log.to_str().unwrap(),
        crate::dashboard::FIXTURE,
    ]
    .map(String::from);
    let writes = || -> Vec<Value> {
        std::fs::read_to_string(&log)
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    };
    let mut rt = window_sized((1280.0, 800.0));
    let atlas = Target::session("local", "atlas");
    let beacon = Target::worker("local", "beacon", "api");
    rt.update(|s, _| {
        s.connect(
            vec![("local".into(), relay.to_vec())],
            std::sync::Arc::new(|| {}),
        );
        s.sidebar.scope = Some(crate::sidebar::Scope::Project {
            host: "local".into(),
            key: "app".into(),
        });
        s.history
            .set_folder(beacon.session_target().key("session"), true);
    });
    pump(&mut rt, "both sidebar efforts and Beacon worker", |nodes| {
        node(nodes, &atlas.key("row-menu")).is_some()
            && node(nodes, &beacon.key("worker")).is_some()
    });
    open_by_keyboard(&mut rt, &beacon);
    rt.update(|s, _| {
        s.drafts.insert(
            beacon.clone(),
            TextEdit::new("Preserve the selected worker draft"),
        );
    });
    rt.frame(0.0);
    let check_selection = |rt: &mut Runtime<Shell>| {
        assert_eq!(
            read(rt, |s| s.nav.open_target().cloned()),
            Some(beacon.clone())
        );
        assert_eq!(
            read(rt, |s| s.drafts[&beacon].text.clone()),
            "Preserve the selected worker draft"
        );
    };
    let open = |rt: &mut Runtime<Shell>, menu: &str, action: &str| {
        act(rt, &atlas.key("row-menu"), Action::Click);
        let key = atlas.key(menu);
        pump(rt, "row owner's supported upkeep menu", |nodes| {
            node(nodes, &key).is_some_and(|item| !has_state(&item, "disabled"))
        });
        let item = node(&tree(rt), &key).unwrap();
        assert_eq!(item["role"], "menu-item");
        assert!(item["description"].as_str().unwrap().contains("host local"));
        assert!(
            item["actions"]
                .as_array()
                .unwrap()
                .iter()
                .any(|a| a == "click")
        );
        activate_by_return(rt, &key);
        let dialog = atlas.key(&format!("{action}-dialog"));
        let confirm = atlas.key(&format!("{action}-confirm"));
        pump(rt, "exact sidebar upkeep preview", |nodes| {
            node(nodes, &confirm).is_some_and(|item| !has_state(&item, "disabled"))
        });
        assert_eq!(node(&tree(rt), &dialog).unwrap()["role"], "dialog");
        assert!(
            node(
                &tree(rt),
                &beacon.session_target().key(&format!("{action}-dialog"))
            )
            .is_none()
        );
        assert!(
            node(&tree(rt), &confirm).unwrap()["description"]
                .as_str()
                .unwrap()
                .contains("atlas on host local")
        );
        assert!(has_state(
            &node(&tree(rt), &atlas.key(&format!("{action}-cancel"))).unwrap(),
            "focused"
        ));
        check_selection(rt);
    };

    open(&mut rt, "sweep", "sweep");
    assert!(
        writes().is_empty(),
        "opening and focusing Sweep must not dispatch"
    );
    press(&mut rt, Key::Escape);
    assert!(node(&tree(&rt), &atlas.key("sweep-dialog")).is_none());
    assert!(has_state(
        &node(&tree(&rt), &atlas.key("session")).unwrap(),
        "focused"
    ));
    check_selection(&mut rt);
    open(&mut rt, "sweep", "sweep");
    assert!(writes().is_empty());
    activate_by_return(&mut rt, &atlas.key("sweep-confirm"));
    pump(&mut rt, "the one owner Sweep apply", |_| {
        writes().len() == 1
    });
    assert_eq!(
        writes(),
        [
            serde_json::json!({"action":"sweep","effort":"atlas","skip":[],"expected":[
                {"id":"d".repeat(64),"fingerprint":"9".repeat(64)},
                {"id":"e".repeat(64),"fingerprint":"8".repeat(64)}
            ]})
        ]
    );
    pump(&mut rt, "the owner stale Sweep response settles", |nodes| {
        node(nodes, &atlas.key("sweep-outcomes")).is_some()
    });
    act(&mut rt, &atlas.key("sweep-cancel"), Action::Click);
    check_selection(&mut rt);

    open(&mut rt, "archive-effort", "archive");
    assert_eq!(writes().len(), 1, "opening Archive must not send");
    // Neither the current worker's effort nor a same-named peer owns this preview.
    rt.update(|s, _| {
        s.confirm_upkeep(&beacon.session_target(), crate::dashboard::Upkeep::Archive);
        s.confirm_upkeep(
            &Target::session("studio", "atlas"),
            crate::dashboard::Upkeep::Archive,
        );
        let home = s
            .dashboard
            .homes
            .get_mut(&("local".into(), "atlas".into()))
            .unwrap();
        home.checkouts.as_mut().unwrap().pop();
        s.confirm_upkeep(&atlas, crate::dashboard::Upkeep::Archive);
        assert!(
            s.dashboard.applied(&atlas).is_none(),
            "a stale Board must refuse confirmation"
        );
    });
    rt.frame(0.0);
    assert!(has_state(
        &node(&tree(&rt), &atlas.key("archive-confirm")).unwrap(),
        "disabled"
    ));
    assert_eq!(
        writes().len(),
        1,
        "stale and wrong-owner confirmation dispatched nothing"
    );

    std::fs::write(&phase_path, "changed").unwrap();
    pump(&mut rt, "the updated Atlas Board and preview", |nodes| {
        node(nodes, &atlas.key("archive-confirm")).is_some_and(|item| !has_state(&item, "disabled"))
            && keyed(nodes, "archive-step:")
                .iter()
                .any(|step| step["name"] == "Close Worker C (agent)")
    });
    assert_eq!(writes().len(), 1);
    activate_by_return(&mut rt, &atlas.key("archive-confirm"));
    pump(
        &mut rt,
        "Atlas archive result in the original worker view",
        |nodes| node(nodes, &atlas.key("archive-done")).is_some(),
    );
    assert_eq!(
        writes()[1],
        serde_json::json!({"action":"close","effort":"atlas","expected":[
            {"id":"a".repeat(64),"fingerprint":"2".repeat(64)}
        ]})
    );
    assert_eq!(
        writes().len(),
        2,
        "one write per visible exact confirmation"
    );
    check_selection(&mut rt);
    assert!(has_state(
        &node(&tree(&rt), &atlas.key("session")).unwrap(),
        "focused"
    ));

    // React requires a live session for Sweep, while Archive can close an effort whose run ended.
    rt.update(|s, _| {
        s.dashboard
            .portfolio
            .iter_mut()
            .find(|row| row.host == "local" && row.name == "atlas")
            .unwrap()
            .live = false;
    });
    rt.frame(0.0);
    act(&mut rt, &atlas.key("row-menu"), Action::Click);
    let nodes = tree(&rt);
    assert!(has_state(
        &node(&nodes, &atlas.key("sweep")).unwrap(),
        "disabled"
    ));
    assert!(!has_state(
        &node(&nodes, &atlas.key("archive-effort")).unwrap(),
        "disabled"
    ));
    assert_eq!(writes().len(), 2);
    for path in [&log, &phase_path, &reads_path] {
        let _ = std::fs::remove_file(path);
    }
}

/// Archive's answer belongs to the dialog that confirmed it. Atlas confirms, and while its
/// `upkeep.apply` is out the operator opens Beacon's preview: Atlas's stale answer neither shows
/// in Beacon's dialog nor reads Atlas's preview again over it. Reopened while its write is out,
/// Atlas's own dialog keeps Confirm off, sends nothing more, and shows the answer when it lands.
#[test]
fn an_archives_answer_stays_with_the_dialog_that_confirmed_it() {
    let log = std::env::temp_dir().join(format!("rune-archive-cross-{}", std::process::id()));
    let side = |ext: &str| std::path::PathBuf::from(format!("{}.{ext}", log.display()));
    let clean = || {
        let _ = std::fs::remove_file(&log);
        for ext in ["phase", "reads", "hold", "stale"] {
            let _ = std::fs::remove_file(side(ext));
        }
    };
    clean();
    let relay = [
        "python3",
        "-c",
        ARCHIVE_RELAY,
        log.to_str().unwrap(),
        crate::dashboard::FIXTURE,
    ]
    .map(String::from);
    let applies = || {
        std::fs::read_to_string(&log)
            .unwrap_or_default()
            .lines()
            .count()
    };
    // The engine logs a write after Rune shows it sent: wait for it to have arrived.
    let arrived = |rt: &mut Runtime<Shell>, n: usize| {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        while applies() < n {
            assert!(
                std::time::Instant::now() < deadline,
                "write {n} never arrived"
            );
            pump(rt, "a frame", |_| true);
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    };
    let reads = |who: &str| {
        std::fs::read_to_string(side("reads"))
            .unwrap_or_default()
            .lines()
            .filter(|l| *l == who)
            .count()
    };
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
    let atlas = Target::session("local", "atlas");
    let beacon = Target::session("local", "beacon");
    let open_archive = |rt: &mut Runtime<Shell>, t: &Target| {
        pump(rt, "the session row", |n| {
            node(n, &t.key("session")).is_some()
        });
        act(rt, &t.key("session"), Action::Focus);
        press(rt, Key::Enter);
        pump(rt, "the dashboard", |n| {
            node(n, &t.key("dashboard-more")).is_some()
        });
        act(rt, &t.key("dashboard-more"), Action::Click);
        act(rt, &t.key("dashboard-menu-archive-effort"), Action::Click);
        pump(rt, "its live preview", |n| {
            node(n, &t.key("archive-confirm")).is_some_and(|c| !has_state(&c, "disabled"))
        });
    };
    let steps = |n: &[Value], t: &Target| -> Vec<String> {
        n.iter()
            .filter(|x| {
                x["key"].as_str().is_some_and(|k| {
                    k.starts_with(&format!("archive-step:{}:{}:", t.host, t.session))
                })
            })
            .map(|x| x["name"].as_str().unwrap().to_owned())
            .collect()
    };
    let outcomes = |n: &[Value]| {
        n.iter()
            .filter(|x| {
                x["key"]
                    .as_str()
                    .is_some_and(|k| k.starts_with("archive-outcome"))
            })
            .count()
    };

    // Atlas confirms; its answer is held back.
    open_archive(&mut rt, &atlas);
    std::fs::write(side("hold"), "").unwrap();
    std::fs::write(side("stale"), "").unwrap();
    act(&mut rt, &atlas.key("archive-confirm"), Action::Click);
    pump(&mut rt, "Atlas archiving", |n| {
        node(n, &atlas.key("archive-confirm")).is_some_and(|c| c["name"] == "Archiving…")
    });
    arrived(&mut rt, 1);
    act(&mut rt, &atlas.key("archive-cancel"), Action::Click);

    // Beacon's preview opens while Atlas's write is out: none of Atlas's state shows in it.
    open_archive(&mut rt, &beacon);
    let shown = tree(&rt);
    assert_eq!(steps(&shown, &beacon), ["Close Beacon lead (orchestrator)"]);
    let confirm = node(&shown, &beacon.key("archive-confirm")).unwrap();
    assert_eq!(confirm["name"], "Archive effort");
    assert!(
        confirm["description"]
            .as_str()
            .unwrap()
            .starts_with("Archives beacon on host local")
    );
    let atlas_reads = reads("atlas");

    // Atlas's stale answer lands while Beacon's dialog is open.
    std::fs::remove_file(side("hold")).unwrap();
    for _ in 0..2000 {
        if read(&mut rt, |s| {
            s.dashboard.applied(&atlas).is_some_and(|a| a.id.is_none())
        }) {
            break;
        }
        pump(&mut rt, "a frame", |_| true);
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    for _ in 0..20 {
        pump(&mut rt, "a frame", |_| true);
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    let after = tree(&rt);
    assert_eq!(
        read(&mut rt, |s| s
            .dashboard
            .applied(&atlas)
            .map(|a| a.outcomes.clone())),
        Some(vec!["Atlas · changed since the preview".to_owned()]),
        "the answer is kept as Atlas's"
    );
    assert!(read(&mut rt, |s| s.dashboard.applied(&beacon).is_none()));
    assert_eq!(
        outcomes(&after),
        0,
        "Atlas's outcome shows in Beacon's dialog"
    );
    assert_eq!(steps(&after, &beacon), ["Close Beacon lead (orchestrator)"]);
    assert!(steps(&after, &atlas).is_empty());
    assert!(!has_state(
        &node(&after, &beacon.key("archive-confirm")).unwrap(),
        "disabled"
    ));
    assert_eq!(
        reads("atlas"),
        atlas_reads,
        "Atlas's preview was read over Beacon's dialog"
    );
    assert_eq!(applies(), 1, "nothing more was sent");

    // Atlas's dialog reopened while its write is out: Confirm stays off, a press sends nothing,
    // and the answer, when it lands, shows here.
    act(&mut rt, &beacon.key("archive-cancel"), Action::Click);
    std::fs::remove_file(side("stale")).unwrap();
    open_archive(&mut rt, &atlas);
    std::fs::write(side("hold"), "").unwrap();
    act(&mut rt, &atlas.key("archive-confirm"), Action::Click);
    pump(&mut rt, "Atlas archiving", |n| {
        node(n, &atlas.key("archive-confirm")).is_some_and(|c| c["name"] == "Archiving…")
    });
    act(&mut rt, &atlas.key("archive-cancel"), Action::Click);
    act(&mut rt, &atlas.key("dashboard-more"), Action::Click);
    act(
        &mut rt,
        &atlas.key("dashboard-menu-archive-effort"),
        Action::Click,
    );
    let reopened = node(&tree(&rt), &atlas.key("archive-confirm")).unwrap();
    assert_eq!(reopened["name"], "Archiving…");
    assert!(has_state(&reopened, "disabled"));
    arrived(&mut rt, 2);
    rt.update(|s, _| s.confirm_archive(&atlas));
    std::thread::sleep(std::time::Duration::from_millis(100));
    assert_eq!(
        applies(),
        2,
        "one write per confirmed preview, none replayed"
    );
    std::fs::remove_file(side("hold")).unwrap();
    pump(&mut rt, "Archive effort done in Atlas's toast", |n| {
        node(n, &atlas.key("archive-done")).is_some()
    });
    assert_eq!(applies(), 2);
    clean();
}

/// Confirm sends `upkeep.apply` once per press, only for the preview on screen, bound to its
/// host and Board: a changed Board refuses before anything is sent, an engine-side change comes
/// back stale and is previewed again, and the fresh preview archives.
#[test]
fn archive_confirm_sends_only_the_fresh_preview_it_shows() {
    let log = std::env::temp_dir().join(format!("rune-archive-{}", std::process::id()));
    let phase_path = std::path::PathBuf::from(format!("{}.phase", log.display()));
    for f in [&log, &phase_path] {
        let _ = std::fs::remove_file(f);
    }
    let _ = std::fs::remove_file(format!("{}.reads", log.display()));
    let relay = [
        "python3",
        "-c",
        ARCHIVE_RELAY,
        log.to_str().unwrap(),
        crate::dashboard::FIXTURE,
    ]
    .map(String::from);
    let applies = || -> Vec<Value> {
        std::fs::read_to_string(&log)
            .unwrap_or_default()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect()
    };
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
    let atlas = Target::session("local", "atlas");
    pump(&mut rt, "the Atlas Board", |n| {
        node(n, &atlas.key("session")).is_some()
    });
    act(&mut rt, &atlas.key("session"), Action::Focus);
    press(&mut rt, Key::Enter);
    pump(&mut rt, "the dashboard", |n| {
        node(n, &atlas.key("dashboard-more")).is_some()
    });
    act(&mut rt, &atlas.key("dashboard-more"), Action::Click);
    act(
        &mut rt,
        &atlas.key("dashboard-menu-archive-effort"),
        Action::Click,
    );
    let enabled = |n: &[Value]| {
        node(n, &atlas.key("archive-confirm"))
            .is_some_and(|c| !has_state(&c, "disabled") && c["name"] == "Archive effort")
    };
    pump(&mut rt, "the live preview", enabled);
    let confirm = node(&tree(&rt), &atlas.key("archive-confirm")).unwrap();
    assert!(confirm["description"].as_str().unwrap().starts_with(
        "Archives atlas on host local: sends upkeep.apply once, with only the 1 resource"
    ));

    // The Board changes under the preview: Confirm refuses before anything is sent.
    rt.update(|s, _| {
        let home = s
            .dashboard
            .homes
            .get_mut(&("local".into(), "atlas".into()))
            .unwrap();
        home.checkouts.as_mut().unwrap().pop();
        s.confirm_archive(&atlas);
        assert!(
            s.dashboard.applied(&atlas).is_none(),
            "a stale preview was confirmed"
        );
    });
    assert!(applies().is_empty());
    // A real Board change: the dialog reads the preview again and shows Worker C. The preview can
    // answer before the Board's patch lands, and the patch then retires it: wait for both.
    std::fs::write(&phase_path, "changed").unwrap();
    for _ in 0..2000 {
        let has_c = read(&mut rt, |s| {
            s.dashboard
                .home(&atlas)
                .is_some_and(|h| h.blocks.iter().any(|b| b.name == "Worker C"))
        });
        if has_c {
            break;
        }
        pump(&mut rt, "a frame", |_| true);
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    pump(&mut rt, "the re-read preview", |n| {
        enabled(n)
            && keyed(n, "archive-step:")
                .iter()
                .any(|s| s["name"] == "Close Worker C (agent)")
    });
    assert!(
        applies().is_empty(),
        "nothing was sent while previews changed"
    );

    // The engine moved on without a Board change: the apply comes back stale and is previewed again.
    std::fs::write(&phase_path, "silent").unwrap();
    std::thread::sleep(std::time::Duration::from_millis(200));
    act(&mut rt, &atlas.key("archive-confirm"), Action::Click);
    pump(&mut rt, "the stale outcome", |n| {
        node(n, &model::item_key("archive-outcome", &atlas, "0"))
            .is_some_and(|o| o["name"] == "Atlas · changed since the preview")
    });
    pump(&mut rt, "the fresh preview", enabled);
    act(&mut rt, &atlas.key("archive-confirm"), Action::Click);
    pump(&mut rt, "Archive effort done", |n| {
        node(n, &atlas.key("archive-done")).is_some()
    });
    let fp = |c: char| serde_json::json!([{"id": "a".repeat(64), "fingerprint": c.to_string().repeat(64)}]);
    assert_eq!(
        applies(),
        [
            serde_json::json!({"action": "close", "effort": "atlas", "expected": fp('2')}),
            serde_json::json!({"action": "close", "effort": "atlas", "expected": fp('3')}),
        ],
        "one apply per press, each with exactly the preview it confirmed"
    );
    let nodes = tree(&rt);
    let done: Vec<_> = keyed(&nodes, "archive-done-item:")
        .iter()
        .map(|n| n["name"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(
        done,
        [
            "Closed Atlas lead (orchestrator)",
            "Worktree login (/w/login)"
        ]
    );
    assert!(node(&nodes, &atlas.key("archive-confirm")).is_none());
    assert!(node(&nodes, &atlas.key("archive-dialog")).is_none());
    rt.update(|s, tx| {
        s.poll_upkeep_success(1000.0, tx);
    });
    rt.frame(0.0);
    assert!(node(&tree(&rt), &atlas.key("archive-done")).is_none());
    act(&mut rt, &atlas.key("dashboard-more"), Action::Click);
    act(
        &mut rt,
        &atlas.key("dashboard-review-archive-result"),
        Action::Click,
    );
    assert!(node(&tree(&rt), &atlas.key("archive-done")).is_some());
    assert_eq!(applies().len(), 2, "reviewing the result sends no write");
    act(&mut rt, &atlas.key("archive-close"), Action::Click);
    assert!(node(&tree(&rt), &atlas.key("archive-dialog")).is_none());
    for f in [&log, &phase_path] {
        let _ = std::fs::remove_file(f);
    }
}

#[test]
fn checkout_agent_opens_its_own_effort_even_when_the_label_matches() {
    let mut rt = window_sized((1280.0, 800.0));
    let atlas = Target::session("local", "atlas");
    let api = Target::worker("local", "beacon", "api");
    rt.update(|s, _| {
        let home = s.dashboard.home(&api).unwrap();
        s.nav.sessions.push(model::Session {
            host: "local".into(),
            id: "beacon".into(),
            name: "Beacon".into(),
            label: None,
            kind: model::SessionKind::Effort,
            workers: home.blocks.clone(),
            inbox: vec![],
        });
        let wrong = s
            .nav
            .sessions
            .iter_mut()
            .find(|e| e.host == "studio" && e.id == "atlas")
            .unwrap();
        wrong.workers.push(model::Worker {
            id: "api".into(),
            name: "api".into(),
            ..Default::default()
        });
    });
    act(&mut rt, &atlas.key("session"), Action::Focus);
    press(&mut rt, Key::Enter);
    let dot = model::item_key("checkout-agent", &api, "local:/w/api");
    act(&mut rt, &dot, Action::Click);
    assert_eq!(read(&mut rt, |s| s.nav.open_target().cloned()), Some(api));
}

#[test]
fn the_dashboard_shows_owners_and_binds_archive_to_its_preview() {
    let mut rt = window_sized((1280.0, 800.0));
    let atlas = Target::session("local", "atlas");
    act(&mut rt, &atlas.key("session"), Action::Focus);
    press(&mut rt, Key::Enter);
    let nodes = tree(&rt);
    let lane = |nodes: &[Value], path: &str| {
        node(
            nodes,
            &model::item_key("checkout-lane", &atlas, &format!("local:{path}")),
        )
    };
    let described = |nodes: &[Value], path: &str| {
        lane(nodes, path).expect(path)["description"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    assert!(
        described(&nodes, "/r/app")
            .ends_with("Known to atlas, beacon; no burst of these efforts made it.")
    );
    assert!(described(&nodes, "/w/login").ends_with("Made by a burst of atlas. Known to atlas."));
    assert!(
        described(&nodes, "/w/handover")
            .ends_with("Known to beacon; no burst of these efforts made it.")
    );
    assert!(
        described(&nodes, "/w/handover").contains("Merge back and Abandon run in beacon."),
        "nothing on Beacon's lane runs in Atlas"
    );
    assert!(
        lane(&nodes, "/w/old-fix").is_none(),
        "a closed burst's merged worktree is folded"
    );
    let api = Target::worker("local", "beacon", "api");
    let dot = node(
        &nodes,
        &model::item_key("checkout-agent", &api, "local:/w/api"),
    )
    .expect("Beacon's agent on the project map");
    assert_eq!(dot["name"], "api");
    assert!(
        dot["description"]
            .as_str()
            .unwrap()
            .starts_with("api of beacon on host local, writer in api: needs you.")
    );
    assert!(!has_state(&dot, "disabled"));
    assert!(
        dot["actions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|action| action == "click")
    );

    // Unfold the finished checkout: it is Atlas's closed burst's.
    act(
        &mut rt,
        &model::item_key("checkout-fold-toggle", &atlas, "local:/r/app"),
        Action::Click,
    );
    let nodes = tree(&rt);
    assert!(described(&nodes, "/w/old-fix").ends_with("Made by a burst of atlas. Known to atlas."));
    // This effort's lanes only: Beacon's own checkouts leave.
    act(&mut rt, &atlas.key("checkouts-scope-effort"), Action::Click);
    let nodes = tree(&rt);
    assert!(lane(&nodes, "/w/api").is_none() && lane(&nodes, "/w/handover").is_none());
    assert!(lane(&nodes, "/w/login").is_some());

    // Archive effort: the preview names Atlas's own worktrees, never Beacon's.
    act(&mut rt, &atlas.key("dashboard-more"), Action::Click);
    rt.settle_all();
    rt.frame(0.0);
    for purpose in ["dashboard-menu-sweep", "dashboard-menu-retire"] {
        assert!(has_state(
            &node(&tree(&rt), &atlas.key(purpose)).unwrap(),
            "disabled"
        ));
    }
    act(
        &mut rt,
        &atlas.key("dashboard-menu-archive-effort"),
        Action::Click,
    );
    rt.settle_all();
    rt.frame(0.0);
    let nodes = tree(&rt);
    let kept: Vec<_> = nodes
        .iter()
        .filter(|n| {
            n["key"]
                .as_str()
                .is_some_and(|k| k.starts_with("archive-kept-item:"))
        })
        .map(|n| n["name"].as_str().unwrap().to_owned())
        .collect();
    assert!(kept.contains(&"Worktree old-fix (/w/old-fix)".to_owned()));
    assert!(
        kept.iter()
            .all(|k| !k.contains("/w/handover") && !k.contains("/w/api"))
    );
    let confirm = node(&nodes, &atlas.key("archive-confirm")).unwrap();
    assert!(has_state(&confirm, "disabled"));
    assert!(confirm["description"].as_str().unwrap().starts_with(
        "Would send upkeep.apply for atlas on host local with the 1 resource this preview listed."
    ));

    // The effort changes under the open preview: it confirms nothing until read again.
    rt.update(|s, _| {
        let home = s
            .dashboard
            .homes
            .get_mut(&("local".into(), "atlas".into()))
            .unwrap();
        home.checkouts.as_mut().unwrap().pop();
    });
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert!(node(&nodes, &atlas.key("archive-stale")).is_some());
    assert!(
        node(&nodes, &atlas.key("archive-confirm")).unwrap()["description"]
            .as_str()
            .unwrap()
            .starts_with("The effort changed since this preview.")
    );
    // `DialogPopup`'s Close (32 points at `end-2 top-2`) does what Cancel does.
    let bounds = |n: &Value| -> [f64; 4] {
        let b = n["bounds"].as_array().expect("bounds");
        std::array::from_fn(|i| b[i].as_f64().unwrap())
    };
    let dialog = bounds(&node(&nodes, &atlas.key("archive-dialog")).unwrap());
    let close = node(&nodes, &atlas.key("archive-dialog-close")).unwrap();
    assert_eq!(close["name"], "Close");
    let x = bounds(&close);
    assert_eq!((x[2], x[3]), (32.0, 32.0));
    assert!((dialog[0] + dialog[2] - (x[0] + x[2]) - 8.0).abs() <= 1.0);
    assert!((x[1] - dialog[1] - 8.0).abs() <= 1.0);
    act(&mut rt, &atlas.key("archive-dialog-close"), Action::Click);
    rt.settle_all();
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert!(node(&nodes, &atlas.key("archive-dialog")).is_none());
    assert!(has_state(
        &node(&nodes, &atlas.key("dashboard-more")).unwrap(),
        "focused"
    ));

    // A plain session's dashboard: no effort upkeep, only its promotion (EFT-318).
    let scratch = Target::session("local", "scratch");
    act(&mut rt, &scratch.key("session"), Action::Focus);
    press(&mut rt, Key::Enter);
    let nodes = tree(&rt);
    for purpose in ["dashboard-sweep", "dashboard-retire", "dashboard-more"] {
        assert!(node(&nodes, &scratch.key(purpose)).is_none(), "{purpose}");
    }
    assert!(node(&nodes, &scratch.key("dashboard-make-effort")).is_some());
    // A link to a host this window does not know: no dashboard, nothing to act on (EFT-317).
    rt.update(|s, tx| s.open(Target::session("unknown", "atlas"), tx));
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert!(nodes.iter().all(|n| {
        !n["key"]
            .as_str()
            .is_some_and(|k| k.starts_with("dashboard"))
    }));
}

mod approvals;
mod attachments;
mod burst_outcomes;
mod changes_rows;
mod closing;
mod control_operability;
mod conversation;
mod freshness;
mod navigation;
mod send_outcomes;
mod sidebar;
mod sidebar_attention;
mod start;
mod upkeep_dialog;
mod work_review;

/// Workers `a` and `b` change the same file name; `a`'s first diff is answered only after `b`'s
/// has been, and the Board patch that follows shows the window has taken both replies. `e` has no
/// changes, and reading `c`'s ends the host for good.
const DIFF_RELAY: &str = r#"
import json, os, sys, time
log = sys.argv[1]
gone = log + ".gone"
if os.path.exists(gone):
    time.sleep(60)
def rev(sequence):
    return {"host": "local", "epoch": "e", "sequence": sequence, "observedAt": "2026-12-16T10:00:00Z"}
def say(frame):
    print(json.dumps(frame), flush=True)
def answer(request, result):
    say({"version": 1, "id": request["id"], "result": result})
def diff(request, text, source="checkout", files=True):
    patch = "@@ -1,2 +1,2 @@\n ctx\n-old\n+" + text + "\n@@ -9 +9,2 @@\n tail\n+more\n"
    value = {"source": source, "base": "origin/main", "branch": "w", "note": None,
             "jj": {"projectKey": "k", "enabled": True, "colocated": True},
             "files": [{"path": "src/same.txt", "old_path": None, "status": "modified", "additions": 2,
                        "deletions": 1, "binary": False, "truncated": False, "patch": patch}] if files else []}
    answer(request, {"status": "ready", "diff": value})
say({"version": 1, "engine": "typescript", "link": "up"})
held = None
released = False
for line in sys.stdin:
    request = json.loads(line)
    op, params = request["op"], request.get("params", {})
    if op == "ping":
        ops = ["portfolio", "board", "transcript.slice", "block.diff"]
        answer_ping = {"id": request["id"], "result": {"runtime": "typescript", "protocol": {"version": 1, "operations": ops}}}
        say(answer_ping)
    elif op == "portfolio":
        answer(request, [{"name": "Atlas", "effort": True, "live": True}])
    elif op == "board":
        answer(request, {"name": "Atlas", "host": "local", "revision": rev(1),
                         "blocks": [{"id": "block:" + w, "name": "Worker", "state": "idle"} for w in "abec"]})
    elif op == "transcript.slice":
        answer(request, {"messages": []})
    elif op == "block.diff":
        with open(log, "a") as out:
            out.write(params["block"] + " " + str(params["recorded"]) + "\n")
        worker = params["block"][-1]
        if worker == "a" and held is None:
            held = request
        elif worker == "b" and not params["recorded"]:
            if released:
                continue  # Answered once: a re-read would paper over a late reply that got in.
            diff(request, "from b")
            if held:
                released = True
                diff(held, "stale a")
                # The marker is another worker's row, so nothing reads `b` again to paper over it.
                say({"version": 1, "patch": {"effort": "Atlas", "block": "block:e", "fields": {"state": "working"}, "revision": rev(2)}})
        elif params["recorded"]:
            diff(request, "recorded " + worker, "jj")
        elif worker == "e":
            diff(request, "", files=False)
        elif worker == "c":
            open(gone, "w").close()
            break
        else:
            diff(request, "from " + worker)
"#;

#[test]
fn a_delayed_diff_never_replaces_the_selected_workers() {
    let log = std::env::temp_dir().join(format!("rune-diff-{}", std::process::id()));
    let _ = std::fs::remove_file(&log);
    let _ = std::fs::remove_file(format!("{}.gone", log.display()));
    let relay = ["python3", "-c", DIFF_RELAY, log.to_str().unwrap()].map(String::from);
    let mut rt = window_sized((1440.0, 900.0));
    rt.update(|s, _| {
        s.connect(
            vec![("local".into(), relay.to_vec())],
            std::sync::Arc::new(|| {}),
        );
        s.sidebar.scope = Some(crate::sidebar::Scope::Other);
        s.history
            .set_folder(Target::session("local", "Atlas").key("session"), true);
    });
    let [a, b, e, c] =
        ["a", "b", "e", "c"].map(|w| Target::worker("local", "Atlas", &format!("block:{w}")));
    let file = |t: &Target| model::item_key("changes-file", t, "src/same.txt");
    let lines = |nodes: &[Value]| {
        nodes
            .iter()
            .filter(|n| {
                n["key"]
                    .as_str()
                    .is_some_and(|k| k.starts_with("diff-line:") && !k.contains(":column:"))
            })
            .map(|n| n["name"].as_str().unwrap_or("").to_owned())
            .collect::<Vec<_>>()
    };
    pump(&mut rt, "the board", |n| {
        node(n, &a.key("worker")).is_some()
    });
    open_by_keyboard(&mut rt, &a);
    rt.update(|s, _| s.panel = Panel::Changes);
    pump(&mut rt, "a's diff being asked", |n| {
        node(n, &a.key("changes-state")).is_some() && log.exists()
    });
    // Changes stays with the block it was picked on: B opens on Session.
    let show = |rt: &mut Runtime<Shell>| {
        assert!(
            node(&tree(rt), "inspector-tab:changes").is_none_or(|t| !has_state(&t, "selected"))
        );
        pump(rt, "the Changes tab", |n| {
            node(n, "inspector-tab:changes").is_some()
        });
        act(rt, "inspector-tab:changes", Action::Click);
    };
    open_by_keyboard(&mut rt, &b);
    assert!(node(&tree(&rt), &b.key("changes")).is_none());
    show(&mut rt);
    pump(&mut rt, "b's diff and the late one for a", |n| {
        node(n, &file(&b)).is_some()
            && node(n, &e.key("worker")).is_some_and(|row| {
                row["description"]
                    .as_str()
                    .is_some_and(|d| d.ends_with("Status: Working."))
            })
    });
    act(&mut rt, &file(&b), Action::Click);
    let nodes = tree(&rt);
    assert!(node(&nodes, &file(&a)).is_none());
    assert!(lines(&nodes).contains(&"Added line 2: from b".to_owned()));
    assert!(!Value::from(nodes).to_string().contains("stale a"));

    // Every control of the tab is named for this worker on this host, with help and a role.
    let nodes = tree(&rt);
    for purpose in [
        "changes-source-live",
        "changes-source-recorded",
        "changes-expand-all",
        "changes-filter-toggle",
        "changes-layout-unified",
        "changes-layout-split",
        "changes-wrap",
    ] {
        let found = node(&nodes, &b.key(purpose)).unwrap_or_else(|| panic!("no {purpose}"));
        for field in ["role", "name", "description"] {
            assert!(
                found[field].as_str().is_some_and(|v| !v.is_empty()),
                "{purpose} has no {field}"
            );
        }
    }
    assert!(node(&nodes, "inspector-tab:changes").is_some());

    // Page Down and Page Up move between hunks.
    let first = format!(
        "{}:0:all:0",
        model::item_key("diff-line", &b, "src/same.txt")
    );
    let second = format!(
        "{}:1:all:0",
        model::item_key("diff-line", &b, "src/same.txt")
    );
    act(&mut rt, &first, Action::Focus);
    press(&mut rt, Key::PageDown);
    assert!(has_state(&node(&tree(&rt), &second).unwrap(), "focused"));
    press(&mut rt, Key::PageUp);
    assert!(has_state(&node(&tree(&rt), &first).unwrap(), "focused"));

    act(&mut rt, &b.key("changes-layout-split"), Action::Click);
    let shown = lines(&tree(&rt));
    assert!(
        shown.contains(&"Removed line 2: old".to_owned()),
        "{shown:?}"
    );
    act(&mut rt, &b.key("changes-wrap"), Action::Click);

    act(&mut rt, &b.key("changes-source-recorded"), Action::Click);
    pump(&mut rt, "the recorded diff", |n| {
        labelled(n, &b.key("changes-comparison"), "@ against its parents")
            && lines(n).contains(&"Added line 2: recorded b".to_owned())
    });

    // Another worker starts in live mode with its files closed.
    open_by_keyboard(&mut rt, &a);
    show(&mut rt);
    pump(&mut rt, "a's own diff", |n| node(n, &file(&a)).is_some());
    assert!(lines(&tree(&rt)).is_empty() && node(&tree(&rt), &file(&b)).is_none());
    assert!(
        std::fs::read_to_string(&log)
            .unwrap()
            .ends_with("block:a False\n")
    );

    open_by_keyboard(&mut rt, &e);
    show(&mut rt);
    pump(&mut rt, "an empty diff", |n| {
        labelled(n, &e.key("changes-state"), "No changes.")
    });

    // A host that goes away mid-read keeps no diff on screen, its own or another worker's.
    open_by_keyboard(&mut rt, &c);
    pump(&mut rt, "the lost host", |n| {
        labelled(n, "conversation-status", "host-unavailable")
    });
    let nodes = tree(&rt);
    assert!(node(&nodes, &c.key("changes")).is_none());
    assert!(node(&nodes, &file(&e)).is_none() && node(&nodes, &file(&a)).is_none());
    std::fs::remove_file(&log).unwrap();
    std::fs::remove_file(format!("{}.gone", log.display())).unwrap();
}

/// A file at the engine's bound is drawn to its last line, and the truncation note is the
/// engine's `truncated`, never this window's own count.
#[test]
fn an_open_file_shows_every_line_the_engine_sent() {
    let mut rt = window_sized((1440.0, 900.0));
    let target = Target::worker("local", "atlas", "a");
    let files = [false, true].map(|cut| {
        serde_json::json!({
            "path": if cut { "cut" } else { "whole" }, "old_path": null, "status": "added",
            "additions": 2999, "deletions": 0, "binary": false, "truncated": cut,
            "patch": format!("@@ -0,0 +1,2999 @@\n{}", "+line\n".repeat(2999)),
        })
    });
    let diff = serde_json::json!({"source": "checkout", "base": "main", "branch": null,
        "note": null, "files": files});
    rt.update(|s, tx| {
        s.open(target.clone(), tx);
        s.panel = Panel::Changes;
        s.changes.follow(&target);
        s.changes.received(&target, false, &diff);
        s.changes.open = ["whole", "cut"].map(String::from).into();
    });
    rt.frame(0.0);
    for path in ["whole", "cut"] {
        // Rows are built near the viewport, so the last one is scrolled to first.
        let last = format!("{}:0:all:2998", model::item_key("diff-line", &target, path));
        rt.update(|_, tx| tx.scroll_key_to(last.clone(), 0.0));
        rt.frame(0.0);
        assert!(
            node(&tree(&rt), &last).is_some(),
            "{path} stops before its end"
        );
    }
    let nodes = tree(&rt);
    let note = |path| node(&nodes, &model::item_key("changes-truncated", &target, path));
    assert!(note("cut").is_some() && note("whole").is_none());
}

#[test]
fn dashboard_doctor_and_sweep_are_previewed_before_any_write() {
    let log = std::env::temp_dir().join(format!("rune-upkeep-ui-{}", std::process::id()));
    for path in [
        &log,
        &std::path::PathBuf::from(format!("{}.reads", log.display())),
    ] {
        let _ = std::fs::remove_file(path);
    }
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
        // The fixture's owner portfolio assigns Atlas to project app. Startup
        // waits for an explicit scope just as the desktop chooser does.
        s.sidebar.scope = Some(crate::sidebar::Scope::Project {
            host: "local".into(),
            key: "app".into(),
        });
    });
    let atlas = Target::session("local", "atlas");
    pump(&mut rt, "Atlas Board", |n| {
        node(n, &atlas.key("session")).is_some()
    });
    act(&mut rt, &atlas.key("session"), Action::Focus);
    press(&mut rt, Key::Enter);
    pump(&mut rt, "Doctor available", |n| {
        node(n, &atlas.key("dashboard-doctor")).is_some_and(|x| !has_state(&x, "disabled"))
    });
    act(&mut rt, &atlas.key("dashboard-doctor"), Action::Click);
    pump(&mut rt, "Doctor problem read", |n| {
        node(n, &model::item_key("doctor-problem", &atlas, "0"))
            .is_some_and(|x| x["name"] == "Fixture warning")
    });
    assert!(node(&tree(&rt), &atlas.key("doctor-confirm")).is_none());
    assert!(!log.exists(), "Doctor is read-only");
    act(&mut rt, &atlas.key("doctor-cancel"), Action::Click);
    act(&mut rt, &atlas.key("dashboard-sweep"), Action::Click);
    let pick = model::item_key("sweep-pick", &atlas, &"e".repeat(64));
    pump(&mut rt, "Sweep preview with both options", |n| {
        node(n, &pick).is_some()
            && node(n, &atlas.key("sweep-confirm")).is_some_and(|x| !has_state(&x, "disabled"))
    });
    assert!(!log.exists(), "the preview did not write anything");
    let nodes = tree(&rt);
    assert!(node(&nodes, &atlas.key("sweep-confirm")).is_some_and(|n| n["name"] == "Sweep 2"));
    assert!(node(&nodes, &model::item_key("sweep-plan", &atlas, "retire")).is_some());
    act(&mut rt, &pick, Action::Click);
    assert!(node(&tree(&rt), &atlas.key("sweep-confirm")).is_some_and(|n| n["name"] == "Sweep 1"));
    assert_eq!(
        read(&mut rt, |s| s
            .dashboard
            .archive_request(&atlas)
            .unwrap()
            .unwrap()),
        serde_json::json!({"effort":"atlas","action":"sweep","skip":["Worker B"],"expected":[{"id":"d".repeat(64),"fingerprint":"9".repeat(64)}]})
    );
    act(&mut rt, &atlas.key("sweep-confirm"), Action::Click);
    pump(&mut rt, "One synthetic Sweep write", |_| {
        std::fs::read_to_string(&log).is_ok_and(|text| text.lines().count() == 1)
    });
    let actual: Value =
        serde_json::from_str(std::fs::read_to_string(&log).unwrap().trim()).unwrap();
    assert_eq!(actual["action"], "sweep");
    assert_eq!(actual["skip"], serde_json::json!(["Worker B"]));
    assert_eq!(actual["expected"].as_array().unwrap().len(), 1);
    let _ = std::fs::remove_file(log);
}

#[test]
fn dashboard_burst_checks_the_original_effort_and_requires_an_explicit_launch() {
    let log = std::env::temp_dir().join(format!("rune-burst-ui-{}", std::process::id()));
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
        // The fixture's owner portfolio assigns Atlas to project app. Startup
        // waits for an explicit scope just as the desktop chooser does.
        s.sidebar.scope = Some(crate::sidebar::Scope::Project {
            host: "local".into(),
            key: "app".into(),
        });
    });
    let atlas = Target::session("local", "atlas");
    pump(&mut rt, "Atlas Board", |n| {
        node(n, &atlas.key("session")).is_some()
    });
    act(&mut rt, &atlas.key("session"), Action::Focus);
    press(&mut rt, Key::Enter);
    pump(&mut rt, "Burst available", |n| {
        node(n, &atlas.key("dashboard-burst")).is_some_and(|x| !has_state(&x, "disabled"))
    });
    act(&mut rt, &atlas.key("dashboard-burst"), Action::Click);
    pump(&mut rt, "Owner plan", |n| {
        node(n, &atlas.key("burst-plan")).is_some()
    });
    assert!(node(&tree(&rt), &atlas.key("burst-start")).is_some_and(|x| has_state(&x, "disabled")));
    assert!(!log.exists(), "reading the owner plan does not launch");
    rt.update(|s, _| {
        s.dashboard
            .burst_drafts
            .entry(atlas.clone())
            .or_default()
            .text = "Synthetic task only".into();
    });
    rt.frame(0.0);
    assert!(
        node(&tree(&rt), &atlas.key("burst-start")).is_some_and(|x| !has_state(&x, "disabled"))
    );
    act(&mut rt, &atlas.key("burst-start"), Action::Click);
    pump(&mut rt, "One launch", |_| {
        std::fs::read_to_string(&log).is_ok_and(|t| t.lines().count() == 1)
    });
    let actual: Value =
        serde_json::from_str(std::fs::read_to_string(&log).unwrap().trim()).unwrap();
    assert_eq!(actual["effort"], "atlas");
    assert_eq!(actual["profile"], "backend");
    assert_eq!(actual["task"], "Synthetic task only");
    assert!(
        actual["requestId"]
            .as_str()
            .is_some_and(|id| !id.is_empty())
    );
    pump(&mut rt, "Settled launch", |n| {
        n.iter()
            .any(|x| x["role"] == "status" && x["name"] == "Burst started")
            && node(n, &atlas.key("burst-dialog")).is_none()
    });
    assert_eq!(std::fs::read_to_string(&log).unwrap().lines().count(), 1);
    let _ = std::fs::remove_file(&log);
}

#[test]
fn long_sweep_preview_scrolls_between_the_pinned_heading_and_actions() {
    let height = 360.0;
    let mut rt = observed((720.0, height));
    let atlas = Target::session("local", "atlas");
    let body = atlas.key("sweep-body");
    let title = atlas.key("sweep-title");
    let footer = atlas.key("sweep-footer");
    let confirm = atlas.key("sweep-confirm");
    let cancel = atlas.key("sweep-cancel");
    let dialog = atlas.key("sweep-dialog");
    let first = model::item_key("sweep-pick", &atlas, &format!("{:064x}", 1));
    rt.update(|s, tx| {
        s.open(atlas.clone(), tx);
        s.dashboard.live = true;
        assert!(
            s.dashboard
                .open_upkeep(&atlas, crate::dashboard::Upkeep::Sweep)
        );
        s.dashboard.previewed_upkeep(
            "local",
            "atlas",
            None,
            "sweep",
            (1..=45)
                .map(|i| format!("would retire Worker {i}"))
                .collect(),
            (1..=45)
                .map(|i| engine::PreviewResource {
                    id: format!("{i:064x}"),
                    fingerprint: "a".repeat(64),
                    label: format!("Worker {i}"),
                    skip_key: Some(format!("Worker {i}")),
                })
                .collect(),
        );
    });
    rt.frame(0.0);
    rt.settle_all();
    rt.frame(0.0);
    let popup = rect(&rt, &dialog);
    let heading = rect(&rt, &title);
    let actions = rect(&rt, &footer);
    let scroll = rect(&rt, &body);
    assert!(
        popup[1] >= 15.0 && popup[1] + popup[3] <= height - 15.0,
        "dialog clipped {popup:?}"
    );
    assert!(heading[1] >= popup[1] && heading[1] + heading[3] <= scroll[1]);
    assert!(scroll[1] + scroll[3] <= actions[1] + 0.1);
    assert!(
        actions[1] + actions[3] <= height,
        "footer clipped: popup {popup:?}, heading {heading:?}, scroll {scroll:?}, footer {actions:?}"
    );
    for key in [&confirm, &cancel] {
        let bounds = rect(&rt, key);
        assert!(bounds[1] >= actions[1] && bounds[1] + bounds[3] <= actions[1] + actions[3]);
    }
    assert!(rt.scroll_max_f64(&body).unwrap().1 > 1000.0);
    let nodes = tree(&rt);
    assert_eq!(node(&nodes, &body).unwrap()["name"], "Sweep preview");
    assert!(
        node(&nodes, &body).unwrap()["actions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|action| action == "scroll-down")
    );
    assert_eq!(node(&nodes, &confirm).unwrap()["name"], "Sweep 45");
    act(&mut rt, &first, Action::Click);
    assert_eq!(node(&tree(&rt), &confirm).unwrap()["name"], "Sweep 44");
    act(&mut rt, &body, Action::ScrollDown);
    rt.settle_all();
    rt.frame(0.0);
    assert!(rt.scroll_offset_f64(&body).unwrap().1 > 0.0);
    assert_eq!(rect(&rt, &title), heading);
    assert_eq!(rect(&rt, &footer), actions);
    assert_eq!(node(&tree(&rt), &confirm).unwrap()["name"], "Sweep 44");
    act(&mut rt, &cancel, Action::Click);
    assert!(node(&tree(&rt), &dialog).is_none());
}

#[test]
fn grouped_upkeep_dialog_geometry_matches_the_recorded_reference_fixture() {
    // Same synthetic lines as the paired real-renderer recording (1280x800 points).
    let log = std::env::temp_dir().join(format!("rune-upkeep-geometry-{}", std::process::id()));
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
        // The fixture's owner portfolio assigns Atlas to project app. Startup
        // waits for an explicit scope just as the desktop chooser does.
        s.sidebar.scope = Some(crate::sidebar::Scope::Project {
            host: "local".into(),
            key: "app".into(),
        });
    });
    let atlas = Target::session("local", "atlas");
    pump(&mut rt, "Atlas Board", |n| {
        node(n, &atlas.key("session")).is_some()
    });
    act(&mut rt, &atlas.key("session"), Action::Focus);
    press(&mut rt, Key::Enter);
    let mut measured = Vec::new();
    for (action, marker, reference) in [
        (
            "doctor",
            model::item_key("doctor-problem", &atlas, "0"),
            218.5,
        ),
        (
            "sweep",
            model::item_key("sweep-plan", &atlas, "retire"),
            367.5,
        ),
        (
            "retire",
            model::item_key("retire-plan", &atlas, "retire"),
            275.5,
        ),
        ("archive", atlas.key("archive-kept"), 418.5),
    ] {
        if action == "archive" {
            act(&mut rt, &atlas.key("dashboard-more"), Action::Click);
            act(
                &mut rt,
                &atlas.key("dashboard-menu-archive-effort"),
                Action::Click,
            );
        } else {
            let opener = atlas.key(&format!("dashboard-{action}"));
            pump(&mut rt, "Owner action available", |n| {
                node(n, &opener).is_some_and(|x| !has_state(&x, "disabled"))
            });
            act(&mut rt, &opener, Action::Click);
        }
        pump(&mut rt, "Owner preview", |n| node(n, &marker).is_some());
        let geometry = rect(&rt, &atlas.key(&format!("{action}-dialog")));
        measured.push((action, geometry, reference));
        assert_eq!(geometry[2], 512.0);
        assert!(
            (geometry[3] - reference).abs() <= 1.0,
            "{action} geometry {geometry:?} versus {reference}"
        );
        // Offline actual renderer DOM rects, corresponding to the earlier real Mac recording.
        let (title_y, desc_y, desc_height, body_y, footer_y, cancel_width) = match action {
            "doctor" => (315.75, 351.25, 20.0, 387.25, 443.25, 61.195),
            "sweep" => (241.25, 276.75, 40.0, 332.75, 517.75, 69.352),
            "retire" => (287.25, 322.75, 20.0, 358.75, 471.75, 69.352),
            _ => (215.75, 251.25, 100.0, 367.25, 543.25, 69.352),
        };
        let title = rect(&rt, &atlas.key(&format!("{action}-title")));
        let description = rect(&rt, &atlas.key(&format!("{action}-description")));
        let footer = rect(&rt, &atlas.key(&format!("{action}-footer")));
        let cancel = rect(&rt, &atlas.key(&format!("{action}-cancel")));
        let body_key = match action {
            "doctor" => atlas.key("doctor-problems"),
            "archive" => atlas.key("archive-steps"),
            _ => model::item_key(&format!("{action}-plan-heading"), &atlas, "retire"),
        };
        let body = rect(&rt, &body_key);
        assert_eq!(title, [409.0, title_y, 462.0, 27.5]);
        assert_eq!(description, [409.0, desc_y, 462.0, desc_height]);
        assert_eq!(footer, [385.0, footer_y, 510.0, 65.0]);
        assert_eq!(body[1], body_y);
        assert!((cancel[2] - cancel_width).abs() < 0.1);
        act(
            &mut rt,
            &atlas.key(&format!("{action}-cancel")),
            Action::Click,
        );
    }
    eprintln!("upkeep geometry relative to actual Electron recording: {measured:?}");
    assert!(!log.exists(), "Geometry only read fake owner previews");
    let _ = std::fs::remove_file(format!("{}.reads", log.display()));
}

#[test]
fn advanced_dashboard_burst_binds_launch_to_checked_dependency_and_run_only_skills() {
    let log = std::env::temp_dir().join(format!("rune-burst-advanced-ui-{}", std::process::id()));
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
        // ARCHIVE_RELAY lists both fixture efforts under the local app project.
        s.sidebar.scope = Some(crate::sidebar::Scope::Project {
            host: "local".into(),
            key: "app".into(),
        });
    });
    let atlas = Target::session("local", "atlas");
    pump(&mut rt, "Atlas Board", |n| {
        node(n, &atlas.key("session")).is_some()
    });
    act(&mut rt, &atlas.key("session"), Action::Focus);
    press(&mut rt, Key::Enter);
    pump(&mut rt, "Burst available", |n| {
        node(n, &atlas.key("dashboard-burst")).is_some_and(|x| !has_state(&x, "disabled"))
    });
    act(&mut rt, &atlas.key("dashboard-burst"), Action::Click);
    let extra = model::item_key("burst-add-skill", &atlas, "/fixture/extra");
    let base = model::item_key("burst-skill", &atlas, "/fixture/base");
    let skill_picker = atlas.key("burst-add-skill-picker");
    pump(&mut rt, "Initial plan", |n| {
        node(n, &skill_picker).is_some()
    });
    let initial = tree(&rt);
    for (purpose, role, action) in [
        ("burst-task", "multiline-text-input", "set-value"),
        ("burst-name", "text-input", "set-value"),
        ("burst-profiles", "button", "expand"),
        ("burst-run", "button", "expand"),
        ("burst-checkout", "button", "expand"),
        ("burst-add-skill-picker", "button", "expand"),
    ] {
        let control = node(&initial, &atlas.key(purpose)).unwrap();
        assert_eq!(control["role"], role);
        assert!(
            control["description"]
                .as_str()
                .unwrap()
                .contains("atlas on host local"),
            "{control}"
        );
        assert!(
            control["actions"]
                .as_array()
                .unwrap()
                .iter()
                .any(|a| a == action),
            "{control}"
        );
    }
    let disabled_start = node(&initial, &atlas.key("burst-start")).unwrap();
    assert_eq!(disabled_start["role"], "button");
    assert_eq!(
        disabled_start["name"],
        "Approve and start (1 unavailable skill)"
    );
    // The packaged renderer's Button applies -2pt horizontal margins to its Zap icon.
    let assert_launch_width = |rt: &Runtime<Shell>, expected: f32| {
        let [x, _, width, height] = rect(rt, &atlas.key("burst-start"));
        assert!(
            (width - expected).abs() < 0.25,
            "launch width {width}, expected {expected}"
        );
        assert!((x + width - 871.0).abs() < 0.1);
        assert_eq!(height, 32.0);
    };
    assert_launch_width(&rt, 290.46875);
    assert!(has_state(&disabled_start, "disabled"));
    assert!(
        disabled_start["description"]
            .as_str()
            .unwrap()
            .contains("A lost receipt is not retried automatically.")
    );
    assert_eq!(
        rect(&rt, &atlas.key("burst-dialog")),
        [384.0, 16.0, 512.0, 768.0]
    );
    rt.update(|s, _| s.zoom_level = 1.0);
    rt.frame(0.0);
    let scaled_trigger = atlas.key("burst-profiles");
    let scaled_width = rect(&rt, &scaled_trigger)[2];
    act(&mut rt, &scaled_trigger, Action::Click);
    let scaled_popup = format!("{scaled_trigger}-options");
    pump(&mut rt, "Scaled listbox", |n| {
        node(n, &scaled_popup).is_some()
    });
    assert!(
        (rect(&rt, &scaled_popup)[2] - scaled_width).abs() < 1.0,
        "anchored select matches its trigger at application zoom"
    );
    press(&mut rt, Key::Escape);
    rt.update(|s, _| s.zoom_level = 0.0);
    rt.frame(0.0);
    for (trigger, expected_count) in [
        ("burst-profiles", 1),
        ("burst-checkout", 8),
        ("burst-run", 2),
    ] {
        let key = atlas.key(trigger);
        assert_eq!(
            rect(&rt, &key)[2..],
            [462.0, 28.0],
            "{trigger} compact trigger"
        );
        act(&mut rt, &key, Action::Click);
        let popup = format!("{key}-options");
        pump(&mut rt, "Native select listbox", |n| {
            node(n, &popup).is_some()
        });
        let nodes = tree(&rt);
        let option_nodes: Vec<_> = nodes
            .iter()
            .filter(|x| {
                x["role"] == "list-box-option"
                    && x["key"].as_str().is_some_and(|k| k.starts_with("burst-"))
            })
            .collect();
        assert_eq!(option_nodes.len(), expected_count, "{trigger}");
        assert_eq!(
            option_nodes
                .iter()
                .filter(|option| has_state(option, "selected"))
                .count(),
            1
        );
        assert!((rect(&rt, &popup)[2] - 462.0).abs() < 0.1);
        for option in option_nodes {
            assert!(
                option["description"]
                    .as_str()
                    .unwrap()
                    .contains("atlas on host local"),
                "{option}"
            );
            assert!(
                option["actions"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|action| action == "click"),
                "{option}"
            );
            assert_eq!(
                rect(&rt, option["key"].as_str().unwrap())[2..],
                [452.0, 28.0]
            );
        }
        press(&mut rt, Key::Escape);
        assert!(node(&tree(&rt), &popup).is_none());
    }
    act(&mut rt, &atlas.key("burst-task"), Action::Focus);
    press(&mut rt, Key::Text("Synthetic advanced task".into()));
    act(&mut rt, &atlas.key("burst-name"), Action::Focus);
    press(&mut rt, Key::Text("EFT-123".into()));
    let nodes = tree(&rt);
    assert!(node(&nodes, &atlas.key("burst-start")).is_some_and(|x| has_state(&x, "disabled")));
    // Advance the same debounce clock as the native poll hook before waiting for the owner.
    rt.update(|s, tx| {
        s.poll_burst_choices(0.0, tx);
    });
    rt.update(|s, tx| {
        s.poll_burst_choices(0.2, tx);
    });
    // The owner rechecks changed text automatically; an old plan cannot enable launch meanwhile.
    pump(&mut rt, "Automatically checked name", |n| {
        node(n, &skill_picker).is_some()
    });
    act(&mut rt, &atlas.key("burst-run"), Action::Click);
    let after = model::item_key("burst-after", &atlas, "a");
    pump(&mut rt, "Run options", |n| node(n, &after).is_some());
    act(&mut rt, &after, Action::Click);
    pump(
        &mut rt,
        "Checked predecessor and settled dialog layout",
        |n| {
            node(n, &skill_picker).is_some()
                && node(n, &atlas.key("burst-dialog"))
                    .is_some_and(|dialog| dialog["bounds"][3].as_f64() == Some(712.5))
        },
    );
    assert_eq!(
        rect(&rt, &atlas.key("burst-dialog")),
        [384.0, 43.75, 512.0, 712.5]
    );
    assert_eq!(
        node(&tree(&rt), &atlas.key("burst-start")).unwrap()["name"],
        "Approve and queue (1 unavailable skill)"
    );
    assert_launch_width(&rt, 300.453_13);
    act(&mut rt, &skill_picker, Action::Click);
    pump(&mut rt, "Run-only skill options", |n| {
        node(n, &extra).is_some()
    });
    let offer = node(&tree(&rt), &extra).unwrap();
    assert_eq!(offer["role"], "list-box-option");
    let help = offer["description"].as_str().unwrap();
    assert!(
        help.contains("/fixture/extra")
            && help.contains("atlas on host local")
            && help.contains("does not edit the profile"),
        "{help}"
    );
    act(&mut rt, &extra, Action::Click);
    pump(&mut rt, "Added checked skill", |n| {
        node(n, &model::item_key("burst-skill", &atlas, "/fixture/extra")).is_some()
    });
    assert!(node(&tree(&rt), &atlas.key("burst-start")).is_some_and(|x| has_state(&x, "disabled")));
    let required = node(&tree(&rt), &base).unwrap();
    assert_eq!(required["role"], "check-box");
    assert!(has_state(&required, "checked"));
    assert!(
        required["description"]
            .as_str()
            .unwrap()
            .contains("/fixture/base")
    );
    assert!(
        required["description"]
            .as_str()
            .unwrap()
            .contains("atlas on host local")
    );
    act(&mut rt, &base, Action::Click);
    let nodes = tree(&rt);
    assert!(!has_state(&node(&nodes, &base).unwrap(), "checked"));
    assert!(node(&nodes, &atlas.key("burst-start")).is_some_and(
        |x| !has_state(&x, "disabled") && x["name"] == "Approve and queue without base-skill"
    ));
    assert!(!log.exists());
    act(&mut rt, &atlas.key("burst-task"), Action::Focus);
    press(&mut rt, Key::Enter);
    assert!(read(&mut rt, |s| s.dashboard.burst_drafts[&atlas]
        .text
        .ends_with('\n')));
    assert!(
        !log.exists(),
        "ordinary Return never submits a checked task"
    );
    let primary = if cfg!(target_os = "macos") {
        rune::Mods::CMD.union(rune::Mods::LOGO)
    } else {
        rune::Mods::CMD.union(rune::Mods::CTRL)
    };
    rt.key(KeyEvent {
        key: Key::Enter,
        mods: primary,
    });
    rt.frame(0.0);
    pump(&mut rt, "Synthetic queued write", |_| {
        std::fs::read_to_string(&log).is_ok_and(|x| x.lines().count() == 1)
    });
    let actual: Value =
        serde_json::from_str(std::fs::read_to_string(&log).unwrap().trim()).unwrap();
    assert_eq!(actual["after"], "a");
    assert_eq!(actual["name"], "EFT-123");
    assert_eq!(actual["skills"], serde_json::json!(["/fixture/extra"]));
    assert_eq!(actual["without"], serde_json::json!(["base-skill"]));
    assert!(actual.get("repo").is_none() && actual.get("dir").is_none());
    pump(&mut rt, "Queued receipt", |n| {
        node(n, &atlas.key("burst-check-receipt")).is_some()
    });
    act(&mut rt, &atlas.key("burst-check-receipt"), Action::Click);
    pump(&mut rt, "Read existing receipt", |n| {
        n.iter()
            .any(|x| x["role"] == "status" && x["name"] == "Burst started")
            && node(n, &atlas.key("burst-dialog")).is_none()
    });
    assert_eq!(std::fs::read_to_string(&log).unwrap().lines().count(), 1);
    let _ = std::fs::remove_file(log);
}

/// A complete queue receipt closes its original launch dialog and produces a scoped toast,
/// while the durable pending journal remains reachable by reopening Burst.
#[test]
fn typed_queued_burst_toast_keeps_the_original_receipt_available() {
    let log = std::env::temp_dir().join(format!("rune-typed-queue-{}", std::process::id()));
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
        // ARCHIVE_RELAY lists both fixture efforts under the local app project.
        s.sidebar.scope = Some(crate::sidebar::Scope::Project {
            host: "local".into(),
            key: "app".into(),
        });
    });
    let atlas = Target::session("local", "atlas");
    pump(&mut rt, "Atlas", |n| {
        node(n, &atlas.key("session")).is_some()
    });
    rt.update(|s, tx| s.open(atlas.clone(), tx));
    rt.frame(0.0);
    pump(&mut rt, "Burst available", |n| {
        node(n, &atlas.key("dashboard-burst")).is_some_and(|x| !has_state(&x, "disabled"))
    });
    activate_by_return(&mut rt, &atlas.key("dashboard-burst"));
    pump(&mut rt, "Checked owner plan", |n| {
        node(n, &atlas.key("burst-plan")).is_some()
    });
    act(&mut rt, &atlas.key("burst-task"), Action::Focus);
    press(&mut rt, Key::Text("Fake queued task".into()));
    act(&mut rt, &atlas.key("burst-name"), Action::Focus);
    press(&mut rt, Key::Text("queued-proof".into()));
    activate_by_return(&mut rt, &atlas.key("burst-run"));
    let after = model::item_key("burst-after", &atlas, "a");
    pump(&mut rt, "After option", |n| node(n, &after).is_some());
    activate_by_return(&mut rt, &after);
    rt.update(|s, tx| {
        s.poll_burst_choices(0.0, tx);
    });
    rt.update(|s, tx| {
        s.poll_burst_choices(0.2, tx);
    });
    pump(&mut rt, "Ready after checked dependency", |n| {
        node(n, &atlas.key("burst-start")).is_some_and(|x| !has_state(&x, "disabled"))
    });
    activate_by_return(&mut rt, &atlas.key("burst-start"));
    pump(&mut rt, "Exactly one synthetic queue dispatch", |_| {
        std::fs::read_to_string(&log).is_ok_and(|value| value.lines().count() == 1)
    });
    let record = read(&mut rt, |s| {
        s.live
            .as_ref()
            .unwrap()
            .client
            .submissions()
            .iter()
            .find(|e| e.op == "burst.create" && e.host == "local" && e.params["effort"] == "atlas")
            .unwrap()
            .id
            .clone()
    });
    let toast = model::item_key("burst-submitted-toast", &atlas, &record);
    let dismiss = model::item_key("burst-submitted-toast-dismiss", &atlas, &record);
    pump(&mut rt, "Typed queue toast", |n| node(n, &toast).is_some());
    let nodes = tree(&rt);
    let status = node(&nodes, &toast).unwrap();
    assert_eq!(status["name"], "Burst submitted");
    let notice = node(
        &nodes,
        &model::item_key("burst-submitted-toast-item", &atlas, &record),
    )
    .unwrap();
    assert!(
        notice["name"]
            .as_str()
            .unwrap()
            .contains("after Resolved Worker A")
    );
    let sent: Value = serde_json::from_str(std::fs::read_to_string(&log).unwrap().trim()).unwrap();
    assert_eq!(
        sent["after"], "a",
        "the original checked predecessor is still what was submitted"
    );
    assert!(
        status["description"]
            .as_str()
            .unwrap()
            .contains("atlas on host local")
    );
    assert!(node(&nodes, &atlas.key("burst-dialog")).is_none());
    assert!(read(&mut rt, |s| !s
        .dashboard
        .burst_drafts
        .contains_key(&atlas)));
    assert!(read(&mut rt, |s| s
        .live
        .as_ref()
        .unwrap()
        .client
        .submissions()
        .iter()
        .any(
            |e| e.id == record && e.state == crate::engine::recovery::State::Pending
        )));
    activate_by_return(&mut rt, &dismiss);
    assert!(node(&tree(&rt), &toast).is_none());
    activate_by_return(&mut rt, &atlas.key("dashboard-burst"));
    pump(&mut rt, "Original queued receipt", |n| {
        node(n, &atlas.key("burst-check-receipt")).is_some()
    });
    assert!(node(&tree(&rt), &atlas.key("burst-start")).is_some_and(|x| has_state(&x, "disabled")));
    activate_by_return(&mut rt, &atlas.key("burst-check-receipt"));
    pump(&mut rt, "Read original receipt", |n| {
        n.iter()
            .any(|x| x["role"] == "status" && x["name"] == "Burst started")
            && node(n, &atlas.key("burst-dialog")).is_none()
    });
    assert_eq!(std::fs::read_to_string(&log).unwrap().lines().count(), 1);
    let _ = std::fs::remove_file(log);
}

/// A previously unresolved durable submission is confirmed only by an explicit original-owner
/// receipt lookup. That complete typed queue result presents the scoped toast and never replays launch.
#[test]
fn restored_burst_queue_receipt_presents_after_explicit_lookup_without_replay() {
    let log = std::env::temp_dir().join(format!("rune-restored-queue-{}", std::process::id()));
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
        // ARCHIVE_RELAY lists both fixture efforts under the local app project.
        s.sidebar.scope = Some(crate::sidebar::Scope::Project {
            host: "local".into(),
            key: "app".into(),
        });
    });
    let atlas = Target::session("local", "atlas");
    pump(&mut rt, "Atlas", |n| {
        node(n, &atlas.key("session")).is_some()
    });
    rt.update(|s, tx| s.open(atlas.clone(), tx));
    rt.frame(0.0);
    pump(&mut rt, "Burst profiles available", |n| {
        node(n, &atlas.key("dashboard-burst")).is_some_and(|x| !has_state(&x, "disabled"))
    });
    act(&mut rt, &atlas.key("dashboard-burst"), Action::Click);
    pump(&mut rt, "Initial owner plan", |n| {
        node(n, &atlas.key("burst-plan")).is_some()
    });
    act(&mut rt, &atlas.key("burst-task"), Action::Focus);
    press(&mut rt, Key::Text("Restored synthetic task".into()));
    act(&mut rt, &atlas.key("burst-name"), Action::Focus);
    press(&mut rt, Key::Text("restored-proof".into()));
    act(&mut rt, &atlas.key("burst-run"), Action::Click);
    let after = model::item_key("burst-after", &atlas, "a");
    pump(&mut rt, "After option", |n| node(n, &after).is_some());
    act(&mut rt, &after, Action::Click);
    rt.update(|s, tx| {
        s.poll_burst_choices(0.0, tx);
        s.poll_burst_choices(0.2, tx);
    });
    pump(&mut rt, "Checked launch", |n| {
        node(n, &atlas.key("burst-start")).is_some_and(|x| !has_state(&x, "disabled"))
    });
    act(&mut rt, &atlas.key("burst-start"), Action::Click);
    pump(&mut rt, "Unresolved receipt", |n| {
        node(n, &atlas.key("burst-check-receipt")).is_some()
    });
    let id = read(&mut rt, |s| {
        s.live
            .as_ref()
            .unwrap()
            .client
            .submissions()
            .iter()
            .find(|entry| entry.op == "burst.create")
            .unwrap()
            .id
            .clone()
    });
    let toast = model::item_key("burst-submitted-toast", &atlas, &id);
    assert!(node(&tree(&rt), &toast).is_none());
    // The journal remains in the owner client; remove only ephemeral UI tracking as on restart.
    rt.update(|s, _| s.dashboard.burst_submitted.clear());
    rt.frame(0.0);
    act(&mut rt, &atlas.key("burst-cancel"), Action::Click);
    act(&mut rt, &atlas.key("dashboard-burst"), Action::Click);
    pump(&mut rt, "Original owner recovery", |n| {
        node(n, &atlas.key("burst-check-receipt")).is_some()
    });
    act(&mut rt, &atlas.key("burst-check-receipt"), Action::Click);
    pump(&mut rt, "Complete recovered typed queue receipt", |n| {
        node(n, &toast).is_some()
    });
    assert_eq!(node(&tree(&rt), &toast).unwrap()["name"], "Burst submitted");
    assert!(node(&tree(&rt), &atlas.key("burst-dialog")).is_none());
    assert!(read(&mut rt, |s| s
        .live
        .as_ref()
        .unwrap()
        .client
        .submissions()
        .iter()
        .any(
            |entry| entry.id == id && entry.state == crate::engine::recovery::State::Pending
        )));
    assert_eq!(std::fs::read_to_string(&log).unwrap().lines().count(), 1);
    let _ = std::fs::remove_file(log);
}

/// The dashboard opener describes and awaits the exact owner's profiles. A delayed response
/// from the old route cannot enable a different effort, including when that effort has no profiles.
#[test]
fn dashboard_burst_requires_nonempty_current_owner_profiles() {
    let log = std::env::temp_dir().join(format!("rune-profile-opener-{}", std::process::id()));
    let profiles = std::path::PathBuf::from(format!("{}.profiles", log.display()));
    let hold = std::path::PathBuf::from(format!("{}.profiles-hold", log.display()));
    for path in [&log, &profiles, &hold] {
        let _ = std::fs::remove_file(path);
    }
    std::fs::write(&hold, "").unwrap();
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
        // ARCHIVE_RELAY lists both fixture efforts under the local app project.
        s.sidebar.scope = Some(crate::sidebar::Scope::Project {
            host: "local".into(),
            key: "app".into(),
        });
    });
    let atlas = Target::session("local", "atlas");
    let beacon = Target::session("local", "beacon");
    let available = |n: &[Value], target: &Target| {
        node(n, &target.key("dashboard-burst")).is_some_and(|x| !has_state(&x, "disabled"))
    };
    pump(&mut rt, "Both efforts", |n| {
        node(n, &atlas.key("session")).is_some() && node(n, &beacon.key("session")).is_some()
    });
    rt.update(|s, tx| s.open(atlas.clone(), tx));
    rt.frame(0.0);
    pump(&mut rt, "Atlas profile read is held", |n| {
        std::fs::read_to_string(&profiles).is_ok_and(|text| text.contains("atlas"))
            && node(n, &atlas.key("dashboard-burst")).is_some()
    });
    let pending = node(&tree(&rt), &atlas.key("dashboard-burst")).unwrap();
    assert!(has_state(&pending, "disabled"));
    assert!(
        pending["description"]
            .as_str()
            .unwrap()
            .contains("Reading available burst profiles")
    );
    rt.update(|s, tx| s.open(beacon.clone(), tx));
    rt.frame(0.0);
    pump(&mut rt, "Beacon empty owner profiles", |n| {
        node(n, &beacon.key("dashboard-burst")).is_some_and(|x| {
            has_state(&x, "disabled")
                && x["description"]
                    .as_str()
                    .is_some_and(|d| d.contains("no available burst profiles"))
        })
    });
    std::fs::remove_file(&hold).unwrap();
    rt.update(|s, tx| {
        s.poll(1.0, tx);
        // Deliver the old owner's exact projection while Beacon remains the mounted scope.
        // Its real delayed fixture response is released above; this controls its ordering.
        s.burst_update(&crate::engine::Update::BurstProfiles {
            host: "local".into(),
            session: "atlas".into(),
            profiles: vec![crate::engine::BurstProfile {
                name: "backend".into(),
                agent: "codex".into(),
                default: true,
                model: None,
                effort: None,
                until: Some("report".into()),
                place: Some("worktree".into()),
                model_warning: None,
            }],
        });
    });
    rt.frame(0.0);
    assert!(!available(&tree(&rt), &beacon));
    rt.update(|s, tx| s.open(atlas.clone(), tx));
    rt.frame(0.0);
    pump(&mut rt, "Atlas fresh owner profiles", |n| {
        available(n, &atlas)
    });
    rt.update(|s, _| s.refresh_burst_profiles());
    rt.frame(0.0);
    assert!(
        !available(&tree(&rt), &atlas),
        "focus refresh requires a fresh profile inventory"
    );
    pump(&mut rt, "Refreshed owner profiles", |n| {
        available(n, &atlas)
    });
    act(&mut rt, &atlas.key("dashboard-burst"), Action::Click);
    pump(&mut rt, "Atlas checked plan", |n| {
        node(n, &atlas.key("burst-plan")).is_some()
    });
    assert!(node(&tree(&rt), &atlas.key("burst-start")).is_some_and(|x| has_state(&x, "disabled")));
    assert!(!log.exists(), "profile reads never launch a burst");
    let _ = std::fs::remove_file(profiles);
}

fn checkout_action_fixture() -> String {
    let mut fixture: Value = serde_json::from_str(crate::dashboard::FIXTURE).unwrap();
    let board = fixture["boards"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|b| b["host"] == "local" && b["name"] == "atlas")
        .unwrap();
    for checkout in board["checkouts"].as_array_mut().unwrap() {
        if checkout["path"] == "/w/login" || checkout["path"] == "/w/search" {
            checkout["base_commit"] = "fixture-base".into();
            checkout["head"] = "fixture-tip".into();
            checkout["branch"] = "fixture-branch".into();
            checkout["parent"] = "/r/app".into();
            checkout["own"] = false.into();
            checkout["fork"] = if checkout["path"] == "/w/login" {
                "login-fork".into()
            } else {
                "search-fork".into()
            };
        }
    }
    fixture.to_string()
}

#[test]
fn checkout_lane_actions_confirm_exact_identity_before_fake_owner_dispatch() {
    let log = std::env::temp_dir().join(format!("rune-checkout-actions-ui-{}", std::process::id()));
    let _ = std::fs::remove_file(&log);
    let fixture = checkout_action_fixture();
    let relay = [
        "python3",
        "-c",
        ARCHIVE_RELAY,
        log.to_str().unwrap(),
        &fixture,
    ]
    .map(String::from);
    let mut rt = window_sized((1280.0, 800.0));
    rt.update(|s, _| {
        s.connect(
            vec![("local".into(), relay.to_vec())],
            std::sync::Arc::new(|| {}),
        );
        // ARCHIVE_RELAY lists both fixture efforts under the local app project.
        s.sidebar.scope = Some(crate::sidebar::Scope::Project {
            host: "local".into(),
            key: "app".into(),
        });
    });
    let atlas = Target::session("local", "atlas");
    pump(&mut rt, "Atlas Board", |n| {
        node(n, &atlas.key("session")).is_some()
    });
    act(&mut rt, &atlas.key("session"), Action::Focus);
    press(&mut rt, Key::Enter);
    let clipboard = rune::clipboard::memory();
    rt.use_clipboard(&clipboard);
    let lane_key = "local:/w/login";
    let writer = Target::worker("local", "atlas", "a");
    let menu = model::item_key("checkout-menu", &atlas, lane_key);
    let copy = model::item_key("checkout-copy-path", &atlas, lane_key);
    let chat = model::item_key("checkout-open-writer", &writer, lane_key);
    let changes = model::item_key("checkout-show-changes", &writer, lane_key);
    pump(&mut rt, "Login checkout menu", |n| {
        node(n, &menu).is_some_and(|x| !has_state(&x, "disabled"))
    });
    assert_eq!(rect(&rt, &menu)[2..], [176.0, 24.0]);
    activate_by_return(&mut rt, &menu);
    let popup = model::item_key("checkout-menu-popup", &atlas, lane_key);
    let bounds = rect(&rt, &popup);
    assert!(
        (bounds[2] - 186.109).abs() < 2.0,
        "checkout menu width {bounds:?}"
    );
    assert_eq!(bounds[3], 215.0);
    for key in [&copy, &chat, &changes] {
        assert!(node(&tree(&rt), key).is_some_and(|n| {
            n["description"]
                .as_str()
                .is_some_and(|v| v.contains("/w/login") && v.contains("local"))
        }));
    }
    act(&mut rt, &copy, Action::Click);
    assert_eq!(
        clipboard.text().map(|t| t.to_string()).as_deref(),
        Some("/w/login")
    );
    let copied = model::item_key("checkout-copy-toast", &atlas, "/w/login");
    assert!(node(&tree(&rt), &copied).is_some_and(|n| n["name"] == "Copied the checkout's path"));
    act(
        &mut rt,
        &model::item_key("checkout-copy-toast-dismiss", &atlas, "/w/login"),
        Action::Click,
    );
    activate_by_return(&mut rt, &menu);
    act(&mut rt, &chat, Action::Click);
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(writer.clone())
    );
    rt.update(|s, tx| s.open(atlas.clone(), tx));
    rt.frame(0.0);
    activate_by_return(&mut rt, &menu);
    act(&mut rt, &changes, Action::Click);
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(writer)
    );
    assert_eq!(read(&mut rt, |s| s.panel), Panel::Changes);
    rt.update(|s, tx| s.open(atlas.clone(), tx));
    rt.frame(0.0);
    assert!(
        !log.exists(),
        "Opening chat, inspecting changes and copying a path never submits an owner mutation"
    );
    for (index, (path, action)) in [("/w/login", "merge-back"), ("/w/search", "abandon")]
        .into_iter()
        .enumerate()
    {
        let menu = model::item_key("checkout-menu", &atlas, &format!("local:{path}"));
        pump(&mut rt, "Lane menu", |n| {
            node(n, &menu).is_some_and(|x| !has_state(&x, "disabled"))
        });
        activate_by_return(&mut rt, &menu);
        let option = model::item_key(&format!("checkout-action-{action}"), &atlas, path);
        assert!(node(&tree(&rt), &option).is_some_and(|n| {
            n["description"]
                .as_str()
                .is_some_and(|d| d.contains(path) && d.contains("atlas") && d.contains("local"))
        }));
        activate_by_return(&mut rt, &option);
        let confirm = model::item_key(&format!("checkout-confirm-{action}"), &atlas, path);
        let confirm_control = node(&tree(&rt), &confirm).unwrap();
        assert_eq!(confirm_control["role"], "button");
        assert!(!has_state(&confirm_control, "disabled"));
        let help = confirm_control["description"].as_str().unwrap();
        assert!(
            help.contains(path) && help.contains("atlas") && help.contains("local"),
            "{help}"
        );
        assert!(
            confirm_control["actions"]
                .as_array()
                .unwrap()
                .iter()
                .any(|action| action == "click")
        );
        // Actual packaged renderer at 1280×800, same action text and lane title line count.
        let (dialog, title, description, footer) = if action == "merge-back" {
            (
                [384.0, 314.75, 512.0, 170.5],
                [409.0, 339.75, 462.0, 27.5],
                [409.0, 375.25, 462.0, 20.0],
                [385.0, 419.25, 510.0, 65.0],
            )
        } else {
            (
                [384.0, 304.75, 512.0, 190.5],
                [409.0, 329.75, 462.0, 27.5],
                [409.0, 365.25, 462.0, 40.0],
                [385.0, 429.25, 510.0, 65.0],
            )
        };
        for (purpose, expected) in [
            ("checkout-action-dialog", dialog),
            ("checkout-action-title", title),
            ("checkout-action-description", description),
            ("checkout-action-footer", footer),
        ] {
            assert_eq!(
                rect(&rt, &model::item_key(purpose, &atlas, path)),
                expected,
                "{action} {purpose}"
            );
        }
        assert_eq!(
            std::fs::read_to_string(&log)
                .unwrap_or_default()
                .lines()
                .count(),
            index
        );
        if index == 0 {
            // A Board observation after opening the confirmation changes only the fork tip.
            let update_head = |s: &mut Shell, head: &str| {
                let checkout = s
                    .dashboard
                    .homes
                    .get_mut(&("local".into(), "atlas".into()))
                    .unwrap()
                    .checkouts
                    .as_mut()
                    .unwrap()
                    .iter_mut()
                    .find(|c| c.path == path)
                    .unwrap();
                checkout.head = Some(head.into());
            };
            rt.update(|s, _| update_head(s, "changed-tip"));
            rt.frame(0.0);
            assert!(node(&tree(&rt), &confirm).is_some_and(|n| has_state(&n, "disabled")));
            assert!(!log.exists());
            activate_by_return(&mut rt, &model::item_key("checkout-cancel", &atlas, path));
            rt.update(|s, _| update_head(s, "fixture-tip"));
            rt.frame(0.0);
            activate_by_return(&mut rt, &menu);
            activate_by_return(&mut rt, &option);
            assert!(node(&tree(&rt), &confirm).is_some_and(|n| !has_state(&n, "disabled")));
        }
        activate_by_return(&mut rt, &confirm);
        let toast = model::item_key("checkout-action-toast-item", &atlas, path);
        pump(&mut rt, "Fake owner result notification", |n| {
            node(n, &toast).is_some_and(|x| x["name"] == "Fixture checkout result")
        });
        let recovery_id = read(&mut rt, |s| {
            s.live
                .as_ref()
                .unwrap()
                .client
                .submissions()
                .iter()
                .find(|e| e.op == "checkout.action" && e.params["path"] == path)
                .unwrap()
                .id
                .clone()
        });
        activate_by_return(
            &mut rt,
            &model::item_key("checkout-recovery-open", &atlas, &recovery_id),
        );
        let result = model::item_key("checkout-action-result", &atlas, path);
        assert!(node(&tree(&rt), &result).is_some_and(|x| x["name"] == "Fixture checkout result"));
        let records: Vec<Value> = std::fs::read_to_string(&log)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(records.len(), index + 1);
        assert_eq!(records[index]["effort"], "atlas");
        assert_eq!(records[index]["action"], action);
        assert_eq!(records[index]["path"], path);
        assert_eq!(records[index]["expected"]["baseCommit"], "fixture-base");
        assert_eq!(records[index]["expected"]["head"], "fixture-tip");
        assert!(records[index].get("requestId").is_none());
        activate_by_return(
            &mut rt,
            &model::item_key("checkout-dismiss-recovery", &atlas, path),
        );
    }
    let _ = std::fs::remove_file(log);
}

#[test]
fn dashboard_operator_navigation_preserves_drafts_and_serializes_same_owner_mutations() {
    let log =
        std::env::temp_dir().join(format!("rune-combined-dashboard-ui-{}", std::process::id()));
    let side = |ext: &str| std::path::PathBuf::from(format!("{}.{ext}", log.display()));
    let clean = || {
        let _ = std::fs::remove_file(&log);
        for ext in ["reads", "checkout-hold", "hold"] {
            let _ = std::fs::remove_file(side(ext));
        }
    };
    clean();
    let fixture = checkout_action_fixture();
    let relay = [
        "python3",
        "-c",
        ARCHIVE_RELAY,
        log.to_str().unwrap(),
        &fixture,
    ]
    .map(String::from);
    let mut rt = window_sized((1280.0, 800.0));
    rt.update(|s, _| {
        s.connect(
            vec![("local".into(), relay.to_vec())],
            std::sync::Arc::new(|| {}),
        );
        // ARCHIVE_RELAY lists both fixture efforts under the local app project.
        s.sidebar.scope = Some(crate::sidebar::Scope::Project {
            host: "local".into(),
            key: "app".into(),
        });
    });
    let atlas = Target::session("local", "atlas");
    let beacon = Target::session("local", "beacon");
    let writes = || {
        std::fs::read_to_string(&log)
            .unwrap_or_default()
            .lines()
            .count()
    };
    let navigate = |rt: &mut Runtime<Shell>, t: &Target| {
        rt.update(|s, tx| s.open(t.clone(), tx));
        rt.frame(0.0);
        pump(rt, "Owner dashboard", |n| {
            node(n, &t.key("dashboard-more")).is_some()
        });
    };
    let archive = |rt: &mut Runtime<Shell>, t: &Target| {
        act(rt, &t.key("dashboard-more"), Action::Click);
        act(rt, &t.key("dashboard-menu-archive-effort"), Action::Click);
        pump(rt, "Archive owner preview", |n| {
            node(n, &t.key("archive-steps")).is_some()
        });
    };
    pump(&mut rt, "Atlas and Beacon available", |n| {
        node(n, &atlas.key("session")).is_some() && node(n, &beacon.key("session")).is_some()
    });
    navigate(&mut rt, &atlas);
    pump(&mut rt, "Burst available", |n| {
        node(n, &atlas.key("dashboard-burst")).is_some_and(|x| !has_state(&x, "disabled"))
    });
    act(&mut rt, &atlas.key("dashboard-burst"), Action::Click);
    pump(&mut rt, "Checked owner plan", |n| {
        node(n, &atlas.key("burst-plan")).is_some()
    });
    act(&mut rt, &atlas.key("burst-task"), Action::Focus);
    press(
        &mut rt,
        Key::Text("Synthetic draft across operator routes".into()),
    );
    // A deep-link navigation unmounts the modal while retaining its effort's draft.
    navigate(&mut rt, &beacon);
    assert!(node(&tree(&rt), &atlas.key("burst-dialog")).is_none());
    assert_eq!(
        read(&mut rt, |s| s.dashboard.burst_drafts[&atlas].text.clone()),
        "Synthetic draft across operator routes"
    );
    navigate(&mut rt, &atlas);
    pump(&mut rt, "Restored owner profiles", |n| {
        node(n, &atlas.key("dashboard-burst")).is_some_and(|x| !has_state(&x, "disabled"))
    });
    act(&mut rt, &atlas.key("dashboard-burst"), Action::Click);
    pump(&mut rt, "Restored checked draft", |n| {
        node(n, &atlas.key("burst-start")).is_some_and(|x| !has_state(&x, "disabled"))
    });
    act(&mut rt, &atlas.key("burst-cancel"), Action::Click);

    let path = "/w/login";
    let menu = model::item_key("checkout-menu", &atlas, &format!("local:{path}"));
    let action = model::item_key("checkout-action-merge-back", &atlas, path);
    let confirmation = model::item_key("checkout-confirm-merge-back", &atlas, path);
    let dialog = model::item_key("checkout-action-dialog", &atlas, path);
    pump(&mut rt, "Exact checkout lane", |n| {
        node(n, &menu).is_some_and(|x| !has_state(&x, "disabled"))
    });
    act(&mut rt, &menu, Action::Click);
    act(&mut rt, &action, Action::Click);
    std::fs::write(side("checkout-hold"), "").unwrap();
    act(&mut rt, &confirmation, Action::Click);
    pump(&mut rt, "One pending checkout write", |_| writes() == 1);
    let recovery_id = read(&mut rt, |s| {
        s.live
            .as_ref()
            .unwrap()
            .client
            .submissions()
            .iter()
            .find(|e| e.op == "checkout.action" && e.params["path"] == path)
            .unwrap()
            .id
            .clone()
    });
    // The same host's other effort can still review and confirm its independent archive.
    navigate(&mut rt, &beacon);
    assert!(node(&tree(&rt), &dialog).is_none());
    assert!(node(&tree(&rt), &beacon.key("checkout-recovery")).is_none());
    archive(&mut rt, &beacon);
    assert!(
        node(&tree(&rt), &beacon.key("archive-confirm"))
            .is_some_and(|x| !has_state(&x, "disabled"))
    );
    navigate(&mut rt, &atlas);
    assert!(node(&tree(&rt), &beacon.key("archive-dialog")).is_none());
    archive(&mut rt, &atlas);
    assert!(
        node(&tree(&rt), &atlas.key("archive-confirm")).is_some_and(|n| {
            has_state(&n, "disabled")
                && n["description"]
                    .as_str()
                    .is_some_and(|d| d.contains("checkout action"))
        })
    );
    // A stale queued accessibility callback cannot bypass the visual confirmation guard.
    rt.update(|s, _| s.confirm_archive(&atlas));
    assert_eq!(writes(), 1);
    act(&mut rt, &atlas.key("archive-cancel"), Action::Click);
    let recovery = model::item_key("checkout-recovery-open", &atlas, &recovery_id);
    act(&mut rt, &recovery, Action::Click);
    std::fs::remove_file(side("checkout-hold")).unwrap();
    pump(&mut rt, "Original checkout result", |n| {
        node(n, &model::item_key("checkout-action-result", &atlas, path))
            .is_some_and(|x| x["name"] == "Fixture checkout result")
    });
    act(
        &mut rt,
        &model::item_key("checkout-dismiss-recovery", &atlas, path),
        Action::Click,
    );
    assert_eq!(writes(), 1);

    // Conversely an unsettled upkeep disables both new checkout mutations for that owner.
    archive(&mut rt, &atlas);
    std::fs::write(side("hold"), "").unwrap();
    act(&mut rt, &atlas.key("archive-confirm"), Action::Click);
    pump(&mut rt, "One pending upkeep write", |_| writes() == 2);
    act(&mut rt, &atlas.key("archive-cancel"), Action::Click);
    act(&mut rt, &menu, Action::Click);
    assert!(node(&tree(&rt), &action).is_some_and(|n| {
        has_state(&n, "disabled")
            && n["description"]
                .as_str()
                .is_some_and(|d| d.contains("upkeep action"))
    }));
    std::fs::remove_file(side("hold")).unwrap();
    pump(
        &mut rt,
        "The same checkout unlocks after the original upkeep result",
        |n| node(n, &action).is_some_and(|x| !has_state(&x, "disabled")),
    );
    assert_eq!(writes(), 2);
    clean();
}

#[test]
fn compact_burst_uses_the_default_windows_fixed_dialog_insets() {
    let log = std::env::temp_dir().join(format!(
        "rune-burst-advanced-default-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_file(&log);
    let relay = [
        "python3",
        "-c",
        ARCHIVE_RELAY,
        log.to_str().unwrap(),
        crate::dashboard::FIXTURE,
    ]
    .map(String::from);
    let mut rt = window_sized((960.0, 600.0));
    rt.update(|s, _| {
        s.connect(
            vec![("local".into(), relay.to_vec())],
            std::sync::Arc::new(|| {}),
        );
        // ARCHIVE_RELAY lists both fixture efforts under the local app project.
        s.sidebar.scope = Some(crate::sidebar::Scope::Project {
            host: "local".into(),
            key: "app".into(),
        });
    });
    let atlas = Target::session("local", "atlas");
    pump(&mut rt, "Atlas Board", |n| {
        node(n, &atlas.key("session")).is_some()
    });
    act(&mut rt, &atlas.key("session"), Action::Focus);
    press(&mut rt, Key::Enter);
    pump(&mut rt, "Burst available", |n| {
        node(n, &atlas.key("dashboard-burst")).is_some_and(|x| !has_state(&x, "disabled"))
    });
    act(&mut rt, &atlas.key("dashboard-burst"), Action::Click);
    pump(&mut rt, "Checked advanced plan", |n| {
        node(n, &atlas.key("burst-add-skill-picker")).is_some()
    });
    assert_eq!(
        rect(&rt, &atlas.key("burst-dialog")),
        [224.0, 16.0, 512.0, 568.0]
    );
    assert_eq!(rect(&rt, &atlas.key("burst-profiles"))[2..], [462.0, 28.0]);
    act(&mut rt, &atlas.key("burst-cancel"), Action::Click);
    assert!(!log.exists(), "Only owner plan reads were performed");
    let _ = std::fs::remove_file(log);
}

#[test]
fn unassigned_configured_efforts_keep_display_labels_and_only_agent_rows_count_as_bursts() {
    let relay = r#"
import json,sys
print(json.dumps({"version":1,"engine":"typescript","link":"up"}),flush=True)
for line in sys.stdin:
 f=json.loads(line);op=f['op'];p=f.get('params',{})
 if op=='ping': result={'runtime':'typescript','protocol':{'version':1,'audiences':['app'],'operations':['portfolio','board','effort.init','call']}}
 elif op=='portfolio': result=[{'name':'Burst','session':'Burst','effort':True,'live':True},{'name':'Effort-App','session':'Effort App','effort':True,'live':True}]
 elif op=='board':
  blocks={'Burst':[{'id':'block:shell-a','name':'Build shell','role':'shell','profile':None,'state':'idle'},{'id':'block:cockpit-a','name':'Board','role':'cockpit','profile':None,'state':'idle'},{'id':'block:legacy-lead','name':'Legacy lead','role':'shell','profile':None,'state':'idle'}], 'Effort-App':[{'id':'block:agent-b','name':'Single worker','role':'agent','profile':'fixture','state':'idle'}]}[p['effort']]
  result={'name':p['effort'],'session':p['effort'],'host':'local','blocks':blocks,'orchestrator':'block:legacy-lead' if p['effort']=='Burst' else None,'inbox':[]}
 else: raise RuntimeError('No adoption or other write expected: '+op)
 print(json.dumps({'version':1,'id':f['id'],'result':result}),flush=True)
"#;
    let mut rt = window_sized((1280., 820.));
    let burst = Target::session("local", "Burst");
    let effort = Target::session("local", "Effort-App");
    let shell = Target::worker("local", "Burst", "block:shell-a");
    let cockpit = Target::worker("local", "Burst", "block:cockpit-a");
    let legacy_lead = Target::worker("local", "Burst", "block:legacy-lead");
    let agent = Target::worker("local", "Effort-App", "block:agent-b");
    rt.update(|s, _| {
        s.connect(
            vec![(
                "local".into(),
                vec!["python3".into(), "-c".into(), relay.into()],
            )],
            std::sync::Arc::new(|| {}),
        );
        s.sidebar.scope = Some(crate::sidebar::Scope::Other);
        for target in [&burst, &effort] {
            s.history.set_folder(target.key("session"), true);
        }
    });
    pump(&mut rt, "both real-shaped configured sessions", |nodes| {
        node(nodes, &shell.key("worker")).is_some() && node(nodes, &agent.key("worker")).is_some()
    });
    let nodes = tree(&rt);
    assert_eq!(
        node(&nodes, &effort.key("session")).unwrap()["name"],
        "Effort App"
    );
    assert!(
        node(&nodes, &effort.key("session")).unwrap()["description"]
            .as_str()
            .unwrap()
            .contains("already registered and has no known project")
    );
    assert!(nodes.iter().any(|n| n["name"] == "Unassigned efforts"));
    for target in [&burst, &effort] {
        assert!(node(&nodes, &target.key("make-effort")).is_none());
        assert!(!read(&mut rt, |s| s.can_adopt_session(target)));
    }
    let shells = burst.key("sidebar-blocks-shell");
    assert_eq!(node(&nodes, &shells).unwrap()["name"], "Shells 1");
    assert!(node(&nodes, &burst.key("bursts")).is_none());
    assert!(node(&nodes, &cockpit.key("worker")).is_none());
    assert!(node(&nodes, &legacy_lead.key("worker")).is_some());
    assert_eq!(
        node(&nodes, &effort.key("bursts")).unwrap()["name"],
        "Bursts 1"
    );
    assert_eq!(
        read(&mut rt, |s| s.sidebar_result_targets()),
        vec![
            burst.clone(),
            legacy_lead,
            shell.clone(),
            effort.clone(),
            agent.clone()
        ]
    );
    act(&mut rt, &shells, Action::Click);
    assert!(node(&tree(&rt), &shell.key("worker")).is_none());
    act(&mut rt, &shells, Action::Click);
    act(&mut rt, &agent.key("worker"), Action::Click);
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(agent.clone())
    );
    assert_eq!(
        node(&tree(&rt), "conversation-subtitle").unwrap()["name"],
        "Effort App · local"
    );
}

/// A real native tree may not expose two actions for a single owner Board selector, even if
/// a portfolio names both the configured effort and the unaddressable plain Rex label.
#[test]
fn same_host_portfolio_aliases_never_duplicate_native_sidebar_controls() {
    let relay = r#"
import sys,json
assert sys.argv[1] in ("local", "studio")
print(json.dumps({"version":1,"engine":"typescript","link":"up"}),flush=True)
for line in sys.stdin:
 f=json.loads(line); op=f['op']; p=f.get('params',{})
 if op=='ping': result={'runtime':'typescript','protocol':{'version':1,'operations':['portfolio','board','block.send']}}
 elif op=='portfolio': result=[{'name':'Alias','session':'Duplicate label','effort':False,'live':True},{'name':'Alias','session':'Shared label','effort':True,'live':True}, {'name':'Ambiguous','effort':False,'live':True},{'name':'Ambiguous','effort':False,'live':True}]
 elif op=='board':
  assert p=={'effort':'Alias'},p
  result={'name':'Alias','host':'local','blocks':[{'id':'block:worker','name':'Worker A','role':'agent','state':'idle'}]}
 else: raise RuntimeError(op)
 print(json.dumps({'version':1,'id':f['id'],'result':result}),flush=True)
"#;
    let mut rt = window_sized((1280., 820.));
    let a = Target::session("local", "Alias");
    let b = Target::session("studio", "Alias");
    rt.update(|s, _| {
        s.connect(
            ["local", "studio"]
                .into_iter()
                .map(|host| {
                    (
                        host.into(),
                        vec!["python3".into(), "-c".into(), relay.into(), host.into()],
                    )
                })
                .collect(),
            std::sync::Arc::new(|| {}),
        );
        s.sidebar.scope = Some(crate::sidebar::Scope::Other);
        for target in [&a, &b] {
            s.history.set_folder(target.key("session"), true);
        }
    });
    let aw = Target::worker("local", "Alias", "block:worker");
    let bw = Target::worker("studio", "Alias", "block:worker");
    pump(&mut rt, "both qualified workers", |nodes| {
        node(nodes, &aw.key("worker")).is_some() && node(nodes, &bw.key("worker")).is_some()
    });
    let nodes = tree(&rt);
    for target in [&a, &b] {
        assert!(
            node(&nodes, &target.key("session")).unwrap()["description"]
                .as_str()
                .unwrap()
                .contains("effort")
        );
        assert!(node(&nodes, &target.key("collapse")).is_some());
        assert!(node(&nodes, &target.key("row-menu")).is_some());
        assert!(
            node(
                &nodes,
                &Target::session(&target.host, "Ambiguous").key("session")
            )
            .is_none()
        );
    }
    act(&mut rt, &bw.key("worker"), Action::Click);
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(bw.clone())
    );
    let draft = "Private synthetic draft";
    rt.update(|s, _| s.drafts.entry(bw.clone()).or_default().text = draft.into());
    assert_eq!(read(&mut rt, |s| s.send_blocked(&bw)), None);
    // Both namesake hosts hold projected transcript records and action snapshots before the
    // owner reports ambiguity. Only the now-unaddressable studio selector may be revoked.
    rt.update(|s, _| {
        let live = s.live.as_mut().unwrap();
        for (worker, effort) in [(&aw, &a), (&bw, &b)] {
            live.transcript_pages.insert(worker.clone(), engine::TranscriptPage {
                records: vec![serde_json::json!({"id":"fixture","role":"assistant","text":"Private fixture"})],
                start: 0,
                whole: true,
            });
            live.action_boards.insert(effort.clone(),serde_json::json!({"actions":[]}));
        }
        // Apply exactly the invalidation emitted by the owner protocol test: the old selection
        // and draft cannot activate actions after this selector was removed on the studio connection.
        s.apply(vec![
            engine::Update::Sessions {
                host: "studio".into(),
                sessions: vec![],
            },
            engine::Update::Failed {
                host: "studio".into(),
                read: engine::Read::Board {
                    session: "Alias".into(),
                },
                code: "ambiguous_session".into(),
            },
        ]);
        let live = s.live.as_ref().unwrap();
        assert!(!live.transcript_pages.contains_key(&bw));
        assert!(!live.action_boards.contains_key(&b));
        assert!(live.transcript_pages.contains_key(&aw));
        assert!(live.action_boards.contains_key(&a));
    });
    rt.frame(0.0);
    assert!(node(&tree(&rt), &bw.key("worker")).is_none());
    assert!(node(&tree(&rt), &aw.key("worker")).is_some());
    assert!(read(&mut rt, |s| s.nav.worker(&bw).is_none()));
    assert!(
        read(&mut rt, |s| s.send_blocked(&bw))
            .unwrap()
            .contains("not on the host")
    );
    rt.update(|s, _| {
        s.send(&bw);
        s.worker_mark_read(&bw, true);
    });
    assert_eq!(read(&mut rt, |s| s.drafts[&bw].text.clone()), draft);
    assert!(read(&mut rt, |s| s
        .live
        .as_ref()
        .unwrap()
        .client
        .submissions()
        .is_empty()));
    assert!(read(&mut rt, |s| s.dashboard.home(&b).is_none()));
    // A later canonical portfolio plus a fresh owner-local Board restores the exact target;
    // the original draft remains available for the human to send explicitly.
    rt.update(|s, _| s.apply(vec![
        engine::Update::Sessions {host:"studio".into(),sessions:vec![engine::SessionRow {
            id:"Alias".into(),label:Some("Shared label".into()),effort:true,live:true,project:None,project_name:None,last_activity:None,project_lead:false,project_lead_generation:0,signals:Default::default(),
        }]},
        engine::Update::Workers { host:"studio".into(),session:"Alias".into(),rows:engine::Rows {
            workers:vec![engine::WorkerRow { id:"block:worker".into(),name:"Worker A".into(),state:"idle".into(),accepted:false,unfinished:false,reported_done:None,since:None,role:Some("agent".into()),harness:None,transcript:false,cwd:None }],
            inbox:vec![],board:serde_json::json!({"name":"Alias","host":"local","blocks":[{"id":"block:worker","name":"Worker A","role":"agent","state":"idle"}]}),
        }}
    ]));
    rt.frame(0.0);
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(bw.clone())
    );
    assert_eq!(read(&mut rt, |s| s.drafts[&bw].text.clone()), draft);
    assert_eq!(read(&mut rt, |s| s.send_blocked(&bw)), None);
}

#[test]
fn checkout_fork_and_catch_up_use_existing_owner_contract_with_checked_dialogs() {
    let log = std::env::temp_dir().join(format!("rune-fork-catch-up-ui-{}", std::process::id()));
    let _ = std::fs::remove_file(&log);
    let fixture = checkout_action_fixture();
    let relay = [
        "python3",
        "-c",
        ARCHIVE_RELAY,
        log.to_str().unwrap(),
        &fixture,
    ]
    .map(String::from);
    let mut rt = window_sized((1280.0, 800.0));
    rt.update(|s, _| {
        s.connect(
            vec![("local".into(), relay.to_vec())],
            std::sync::Arc::new(|| {}),
        );
        // ARCHIVE_RELAY lists both fixture efforts under the local app project.
        s.sidebar.scope = Some(crate::sidebar::Scope::Project {
            host: "local".into(),
            key: "app".into(),
        });
    });
    let atlas = Target::session("local", "atlas");
    pump(&mut rt, "Atlas Board", |n| {
        node(n, &atlas.key("session")).is_some()
    });
    act(&mut rt, &atlas.key("session"), Action::Focus);
    press(&mut rt, Key::Enter);
    let main = "/r/app";
    let menu = model::item_key("checkout-menu", &atlas, "local:/r/app");
    pump(&mut rt, "Main lane", |n| node(n, &menu).is_some());
    act(&mut rt, &menu, Action::Click);
    let fork = model::item_key("checkout-action-fork", &atlas, main);
    assert!(node(&tree(&rt), &fork).is_some());
    for action in ["catch-up", "merge-back", "abandon"] {
        assert!(
            node(
                &tree(&rt),
                &model::item_key(&format!("checkout-action-{action}"), &atlas, main)
            )
            .is_none()
        );
    }
    act(&mut rt, &fork, Action::Click);
    let confirm = model::item_key("checkout-confirm-fork", &atlas, main);
    let field = model::item_key("checkout-action-name", &atlas, main);
    let cancel = model::item_key("checkout-cancel", &atlas, main);
    let name_field = node(&tree(&rt), &field).unwrap();
    assert_eq!(name_field["role"], "text-input");
    let description = name_field["description"].as_str().unwrap();
    assert!(
        description.contains(main) && description.contains("atlas on host local"),
        "{description}"
    );
    assert!(
        name_field["actions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|action| action == "set-value")
    );
    assert_eq!(
        rect(
            &rt,
            &model::item_key("checkout-action-dialog", &atlas, main)
        ),
        [384.0, 271.75, 512.0, 256.5]
    );
    assert_eq!(rect(&rt, &field), [409.0, 410.25, 462.0, 28.0]);
    assert!(node(&tree(&rt), &confirm).is_some_and(|n| has_state(&n, "disabled")));
    act(&mut rt, &field, Action::Focus);
    press(&mut rt, Key::Text("bad/name".into()));
    assert!(node(&tree(&rt), &confirm).is_some_and(|n| has_state(&n, "disabled")));
    // Return within an invalid name cannot dispatch a disabled fork.
    press(&mut rt, Key::Enter);
    assert!(node(&tree(&rt), &confirm).is_some_and(|n| has_state(&n, "disabled")));
    assert!(!log.exists());
    activate_by_return(&mut rt, &cancel);
    act(&mut rt, &menu, Action::Click);
    act(&mut rt, &fork, Action::Click);
    act(&mut rt, &field, Action::Focus);
    press(&mut rt, Key::Text("fixture-fork".into()));
    assert!(node(&tree(&rt), &confirm).is_some_and(|n| !has_state(&n, "disabled")));
    assert!(!log.exists());
    activate_by_return(&mut rt, &confirm);
    pump(&mut rt, "Exact named fork result", |n| {
        node(
            n,
            &model::item_key("checkout-action-toast-item", &atlas, main),
        )
        .is_some_and(|n| n["name"] == "Fixture checkout result")
    });
    let records = || {
        std::fs::read_to_string(&log)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .collect::<Vec<_>>()
    };
    let first = records();
    assert_eq!(first.len(), 1);
    assert_eq!(first[0]["effort"], "atlas");
    assert_eq!(first[0]["path"], main);
    assert_eq!(first[0]["action"], "fork");
    assert_eq!(first[0]["name"], "fixture-fork");
    assert_eq!(first[0]["expected"]["main"], main);
    assert!(first[0].get("requestId").is_none());
    let id = read(&mut rt, |s| {
        s.live
            .as_ref()
            .unwrap()
            .client
            .submissions()
            .iter()
            .find(|e| e.op == "checkout.action" && e.params["action"] == "fork")
            .unwrap()
            .id
            .clone()
    });
    act(
        &mut rt,
        &model::item_key("checkout-recovery-open", &atlas, &id),
        Action::Click,
    );
    act(
        &mut rt,
        &model::item_key("checkout-dismiss-recovery", &atlas, main),
        Action::Click,
    );
    let path = "/w/login";
    let menu = model::item_key("checkout-menu", &atlas, "local:/w/login");
    act(&mut rt, &menu, Action::Click);
    act(
        &mut rt,
        &model::item_key("checkout-action-catch-up", &atlas, path),
        Action::Click,
    );
    assert_eq!(
        rect(
            &rt,
            &model::item_key("checkout-action-dialog", &atlas, path)
        ),
        [384.0, 304.75, 512.0, 190.5]
    );
    assert!(
        node(
            &tree(&rt),
            &model::item_key("checkout-action-name", &atlas, path)
        )
        .is_none()
    );
    act(
        &mut rt,
        &model::item_key("checkout-confirm-catch-up", &atlas, path),
        Action::Click,
    );
    pump(&mut rt, "Exact Catch up result", |n| {
        node(
            n,
            &model::item_key("checkout-action-toast-item", &atlas, path),
        )
        .is_some_and(|n| n["name"] == "Fixture checkout result")
    });
    let all = records();
    assert_eq!(all.len(), 2);
    assert_eq!(all[1]["action"], "catch-up");
    assert_eq!(all[1]["effort"], "atlas");
    assert_eq!(all[1]["path"], path);
    assert!(all[1].get("name").is_none() && all[1].get("requestId").is_none());
    assert_eq!(all[1]["expected"]["head"], "fixture-tip");
    let _ = std::fs::remove_file(log);
}

#[test]
fn sidebar_search_filters_workers_and_matches_both_hosts_without_changing_the_draft() {
    let mut rt = observed((960.0, 600.0));
    let local = Target::worker("local", "atlas", "b");
    let studio = Target::worker("studio", "atlas", "b");
    rt.update(|s, tx| {
        s.open(local.clone(), tx);
        s.drafts.insert(local.clone(), TextEdit::new("Keep local"));
    });
    act(&mut rt, "sidebar-search", Action::Focus);
    press(&mut rt, Key::Text("Worker B".into()));
    let nodes = tree(&rt);
    assert!(node(&nodes, &local.key("worker")).is_some());
    assert!(node(&nodes, &studio.key("worker")).is_some());
    assert!(node(&nodes, "worker:local:atlas:a").is_none());
    assert!(node(&nodes, "sidebar-clear-search").is_some());
    press(&mut rt, Key::Down);
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(local.clone())
    );
    act(&mut rt, "sidebar-search", Action::Focus);
    press(&mut rt, Key::Escape);
    assert!(node(&tree(&rt), "worker:local:atlas:a").is_some());
    assert_eq!(
        read(&mut rt, |s| s.drafts.get(&local).unwrap().text.clone()),
        "Keep local"
    );
}

#[test]
fn sidebar_project_scope_is_host_qualified_and_uses_portfolio_identity() {
    let mut rt = observed((960.0, 600.0));
    act(&mut rt, "project-scope", Action::Click);
    let local = Target::session("local", "app").key("sidebar-scope-project");
    let studio = Target::session("studio", "app").key("sidebar-scope-project");
    assert!(node(&tree(&rt), &local).is_some());
    assert!(node(&tree(&rt), &studio).is_some());
    act(&mut rt, &studio, Action::Click);
    let nodes = tree(&rt);
    assert!(node(&nodes, "session:studio:atlas").is_some());
    assert!(node(&nodes, "session:local:atlas").is_none());
    assert!(node(&nodes, "session:local:scratch").is_none());
}

#[test]
fn project_lead_is_a_separate_exact_conversation_and_dashboard_hides_the_owner_id() {
    let mut rt = observed((1100.0, 700.0));
    let project_key = r#"["local","/fixture/app"]"#;
    let effort = "App-lead-internal-2";
    let lead = Target::worker("local", effort, "a");
    let burst = Target::worker("local", effort, "b");
    rt.update(|s, _| {
        let session = s
            .nav
            .sessions
            .iter_mut()
            .find(|session| session.host == "local" && session.id == "atlas")
            .unwrap();
        session.id = effort.into();
        session.name = effort.into();
        session.label = Some("App lead-internal-2".into());
        session.workers[0].role = Some("orchestrator".into());
        let mut home = s
            .dashboard
            .homes
            .remove(&("local".into(), "atlas".into()))
            .unwrap();
        home.name = effort.into();
        home.orchestrator = Some("a".into());
        s.dashboard
            .homes
            .insert(("local".into(), effort.into()), home);
        s.dashboard.listed(
            "local",
            &[engine::SessionRow {
                id: effort.into(),
                label: Some("App lead-internal-2".into()),
                effort: true,
                live: true,
                project: Some(project_key.into()),
                project_name: Some("App".into()),
                last_activity: None,
                project_lead: true,
                project_lead_generation: 2,
                signals: Default::default(),
            }],
        );
        s.sidebar.scope = Some(crate::sidebar::Scope::Project {
            host: "local".into(),
            key: project_key.into(),
        });
        s.sidebar.show = Some(crate::sidebar::Show::NeedsYou);
        s.sidebar.folded_bursts.insert(lead.session_target());
    });
    assert_eq!(
        read(&mut rt, |s| s.sidebar_result_targets()),
        vec![lead.clone(), lead.session_target()]
    );
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert_eq!(
        node(&nodes, &lead.key("worker")).unwrap()["name"],
        "Team Lead"
    );
    let description = node(&nodes, &lead.key("worker")).unwrap()["description"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(description.contains("(worker a)") && description.contains("for App on host local"));
    assert!(node(&nodes, "worker:studio:atlas:a").is_none());
    assert_eq!(
        node(&nodes, &lead.session_target().key("session")).unwrap()["name"],
        "Dashboard"
    );
    assert!(node(&nodes, &burst.key("worker")).is_none());
    let menu = node(&nodes, &lead.session_target().key("row-menu")).unwrap();
    assert_eq!(menu["name"], "Team Lead: actions");
    assert!(menu["description"].as_str().unwrap().contains(effort));
    let collapse = node(&nodes, &lead.session_target().key("collapse")).unwrap();
    assert!(collapse["name"].as_str().unwrap().ends_with("Team Lead"));
    assert_eq!(
        read(&mut rt, |s| s.sidebar_result_targets()),
        vec![lead.clone(), lead.session_target()]
    );
    act(&mut rt, &lead.key("worker"), Action::Click);
    let nodes = tree(&rt);
    assert_eq!(
        node(&nodes, "conversation-title").unwrap()["name"],
        "Team Lead"
    );
    assert_eq!(
        node(&nodes, "conversation-subtitle").unwrap()["name"],
        "App · local"
    );
    assert_eq!(
        node(&nodes, &lead.key("composer")).unwrap()["name"],
        "Message Team Lead"
    );
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(lead.clone())
    );
    act(
        &mut rt,
        &lead.session_target().key("session"),
        Action::Click,
    );
    assert!(read(
        &mut rt,
        |s| matches!(&s.nav.selection, Selection::Project(project, false) if project.host == "local" && project.root == "/fixture/app")
    ));
    act(&mut rt, &lead.key("worker"), Action::Click);
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(lead.clone())
    );
    let nodes = tree(&rt);
    assert_eq!(
        node(&nodes, "conversation-title").unwrap()["name"],
        "Team Lead"
    );
    assert_eq!(
        node(&nodes, &lead.key("composer")).unwrap()["name"],
        "Message Team Lead"
    );
    act(
        &mut rt,
        &lead.session_target().key("row-menu"),
        Action::Click,
    );
    assert_eq!(
        node(&tree(&rt), &lead.session_target().key("row-menu-popup")).unwrap()["name"],
        "Team Lead: actions"
    );
    press(&mut rt, Key::Escape);
    act(&mut rt, "sidebar-search", Action::Focus);
    press(&mut rt, Key::Text("Team Lead".into()));
    assert_eq!(read(&mut rt, |s| s.sidebar_first_result()), Some(lead));
}

#[test]
fn project_without_live_lead_keeps_scoped_team_lead_and_dashboard_shortcuts() {
    let mut rt = observed((1100.0, 700.0));
    let project_key = r#"["local","/fixture/app"]"#;
    let scope = Target::session("local", project_key);
    let make_listing = |id: &str, key: &str, live, lead| engine::SessionRow {
        id: id.into(),
        label: Some(id.into()),
        effort: true,
        live,
        project: Some(key.into()),
        project_name: Some("App".into()),
        last_activity: None,
        project_lead: lead,
        project_lead_generation: 1,
        signals: Default::default(),
    };
    rt.update(|s, _| {
        s.dashboard.listed(
            "local",
            &[
                make_listing("atlas", project_key, true, false),
                make_listing("stopped-lead", project_key, false, true),
            ],
        );
        s.dashboard.listed(
            "studio",
            &[make_listing(
                "atlas",
                r#"["studio","/fixture/app"]"#,
                true,
                false,
            )],
        );
        s.sidebar.scope = Some(crate::sidebar::Scope::Project {
            host: "local".into(),
            key: project_key.into(),
        });
    });
    rt.frame(0.0);
    let nodes = tree(&rt);
    let lead_key = scope.key("project-team-lead");
    let dashboard_key = scope.key("project-dashboard");
    let lead = node(&nodes, &lead_key).unwrap();
    assert_eq!(lead["name"], "Team Lead");
    let description = lead["description"].as_str().unwrap();
    assert!(
        description.contains("recover the Team Lead for App")
            && description.contains(project_key)
            && description.contains("host local")
    );
    assert_eq!(node(&nodes, &dashboard_key).unwrap()["name"], "Dashboard");
    assert!(node(&nodes, "session:local:atlas").is_some());
    assert!(node(&nodes, "session:studio:atlas").is_none());
    act(&mut rt, &dashboard_key, Action::Click);
    assert!(read(
        &mut rt,
        |s| matches!(&s.nav.selection, Selection::Project(project, false) if project.host == "local" && project.key == project_key)
    ));
    act(&mut rt, &lead_key, Action::Click);
    assert!(read(
        &mut rt,
        |s| matches!(&s.nav.selection, Selection::Project(project, true) if project.host == "local" && project.key == project_key)
    ));
    assert!(node(&tree(&rt), "project-lead-start").is_some());
    act(&mut rt, &dashboard_key, Action::Click);
    act(&mut rt, "sidebar-search", Action::Focus);
    press(&mut rt, Key::Text("Team Lead".into()));
    let nodes = tree(&rt);
    assert!(node(&nodes, &lead_key).is_some());
    assert!(node(&nodes, "sidebar-no-matches").is_none());
    press(&mut rt, Key::Enter);
    assert!(read(
        &mut rt,
        |s| matches!(&s.nav.selection, Selection::Project(project, true) if project.host == "local" && project.key == project_key)
    ));

    // Electron keeps non-archived efforts even when their Rex sessions have stopped.
    rt.update(|s, _| {
        s.dashboard.listed(
            "local",
            &[
                make_listing("atlas", project_key, false, false),
                make_listing("stopped-lead", project_key, false, true),
            ],
        );
        s.nav
            .sessions
            .retain(|session| session.host != "local" || session.id != "atlas");
    });
    rt.frame(0.0);
    act(&mut rt, "project-scope", Action::Click);
    let picker_key = format!("project-open:{}", serde_json::json!(["local", project_key]));
    assert!(node(&tree(&rt), &picker_key).is_some());
    act(&mut rt, &picker_key, Action::Click);
    let nodes = tree(&rt);
    assert!(node(&nodes, &lead_key).is_some());
    assert!(node(&nodes, &dashboard_key).is_some());
    assert!(node(&nodes, "session:local:atlas").is_none());
    act(&mut rt, &lead_key, Action::Click);
    assert!(read(
        &mut rt,
        |s| matches!(&s.nav.selection, Selection::Project(project, true) if project.host == "local" && project.key == project_key)
    ));

    // Once every retained effort is archived, it no longer supplies a project shortcut.
    rt.update(|s, _| {
        for row in s
            .dashboard
            .portfolio
            .iter_mut()
            .filter(|row| row.host == "local")
        {
            row.signals.archived = true;
        }
    });
    rt.frame(0.0);
    assert!(node(&tree(&rt), &lead_key).is_none());
    act(&mut rt, "project-scope", Action::Click);
    assert!(node(&tree(&rt), &picker_key).is_none());
}

#[test]
fn sidebar_scope_choice_clears_search_and_selection_but_keeps_the_open_draft() {
    let mut rt = observed((960.0, 600.0));
    let local = Target::worker("local", "atlas", "a");
    let studio = Target::worker("studio", "atlas", "b");
    rt.update(|s, tx| {
        s.open(local.clone(), tx);
        s.drafts
            .insert(local.clone(), TextEdit::new("Draft to retain"));
    });
    act(&mut rt, "project-scope", Action::Click);
    act(&mut rt, "sidebar-scope-project:local:app", Action::Click);
    rt.update(|s, _| s.select_worker(&local, &["a".into()], false));
    act(&mut rt, "sidebar-search", Action::Focus);
    press(&mut rt, Key::Text("Worker A".into()));
    assert!(read(&mut rt, |s| s.worker_selection.contains(&local)));
    assert!(node(&tree(&rt), "sidebar-clear-search").is_some());

    act(&mut rt, "project-scope", Action::Click);
    act(&mut rt, "sidebar-scope-project:studio:app", Action::Click);
    let nodes = tree(&rt);
    assert!(node(&nodes, "sidebar-clear-search").is_none());
    assert!(node(&nodes, &studio.key("worker")).is_some());
    assert!(node(&nodes, &local.key("worker")).is_none());
    assert!(has_state(
        &node(&nodes, "project-scope").unwrap(),
        "focused"
    ));
    assert!(!read(&mut rt, |s| s.worker_selection.contains(&local)));
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(local.clone())
    );
    assert_eq!(
        read(&mut rt, |s| s.drafts.get(&local).unwrap().text.clone()),
        "Draft to retain"
    );
}

#[test]
fn sidebar_completed_and_other_folds_are_independent_by_preset_and_host() {
    let mut rt = observed((960.0, 600.0));
    rt.update(|s, _| {
        for session in &mut s.nav.sessions {
            if session.id == "atlas" {
                session.workers[0].state = "done".into();
            }
        }
    });
    let local = Target::session("local", "atlas");
    let studio = Target::session("studio", "atlas");
    let folded = |rt: &Runtime<Shell>, target: &Target, label: &str| {
        let n = node(&tree(rt), &target.key("bursts-rest")).unwrap();
        assert!(n["name"].as_str().unwrap().starts_with(label));
        !has_state(&n, "expanded")
    };
    act(&mut rt, &local.key("bursts-menu"), Action::Click);
    act(&mut rt, &local.key("bursts-show-NeedsYou"), Action::Click);
    assert!(folded(&rt, &local, "Other"));
    act(&mut rt, &local.key("bursts-rest"), Action::Click);
    assert!(!folded(&rt, &local, "Other"));
    assert!(folded(&rt, &studio, "Other"));
    act(&mut rt, &local.key("bursts-menu"), Action::Click);
    act(&mut rt, &local.key("bursts-show-Active"), Action::Click);
    assert!(folded(&rt, &local, "Completed"));
    assert!(folded(&rt, &studio, "Completed"));
    act(&mut rt, &local.key("bursts-rest"), Action::Click);
    assert!(!folded(&rt, &local, "Completed"));
    act(&mut rt, &local.key("bursts-menu"), Action::Click);
    act(&mut rt, &local.key("bursts-show-NeedsYou"), Action::Click);
    assert!(!folded(&rt, &local, "Other"));
    assert!(folded(&rt, &studio, "Other"));
}

#[test]
fn sidebar_working_keeps_actual_work_and_attention_while_idle_and_finished_remain_reachable() {
    let mut rt = observed((1280.0, 900.0));
    let scope = Target::session("local", "atlas");
    let key = |id: &str| Target::worker("local", "atlas", id).key("worker");
    rt.update(|s, _| {
        let session = s
            .nav
            .sessions
            .iter_mut()
            .find(|session| session.host == "local" && session.id == "atlas")
            .unwrap();
        let template = session.workers[0].clone();
        session.workers = [
            ("working", "Working burst", "working"),
            ("old-idle", "Old idle burst", "idle"),
            ("finished", "Finished burst", "done"),
            ("unread", "Unread completion", "done"),
            ("question", "Waiting for you", "idle"),
            ("selected", "Selected idle burst", "idle"),
        ]
        .into_iter()
        .map(|(id, name, state)| {
            let mut worker = template.clone();
            worker.id = id.into();
            worker.name = name.into();
            worker.state = state.into();
            worker.since = Some("2000-01-01T00:00:00Z".into());
            worker.accepted = false;
            worker.unfinished = false;
            worker
        })
        .collect();
        session.inbox = [("unread", InboxKind::Done), ("question", InboxKind::Ask)]
            .into_iter()
            .map(|(id, kind)| InboxItem {
                id: format!("fixture:{id}"),
                kind,
                block: Some(id.into()),
                title: id.into(),
                text: "fixture".into(),
                generation: Some("1".into()),
                actionable: true,
            })
            .collect();
        s.operator.sent_at.insert(
            Target::worker("local", "atlas", "question"),
            std::time::SystemTime::now(),
        );
    });
    rt.frame(0.0);
    open_by_keyboard(&mut rt, &Target::worker("local", "atlas", "selected"));
    act(&mut rt, &scope.key("bursts-menu"), Action::Click);
    assert_eq!(
        node(&tree(&rt), &scope.key("bursts-show-Active")).unwrap()["name"],
        "Open"
    );
    act(&mut rt, &scope.key("bursts-show-Working"), Action::Click);
    let nodes = tree(&rt);
    for id in ["working", "question", "unread", "selected"] {
        assert!(node(&nodes, &key(id)).is_some(), "hidden {id}");
    }
    for id in ["old-idle", "finished"] {
        assert!(node(&nodes, &key(id)).is_none(), "incorrectly shown {id}");
    }
    assert!(
        node(&nodes, &key("question")).unwrap()["description"]
            .as_str()
            .unwrap()
            .contains("Status: Needs you.")
    );
    assert!(
        node(&nodes, &key("selected")).unwrap()["description"]
            .as_str()
            .unwrap()
            .contains("No completion has been reported. Status: Idle.")
    );
    assert!(
        node(&nodes, &key("working")).unwrap()["description"]
            .as_str()
            .unwrap()
            .contains("Status: Working.")
    );
    assert!(
        node(&nodes, &key("unread")).unwrap()["description"]
            .as_str()
            .unwrap()
            .contains("Unread completion report.")
    );
    assert_eq!(
        node(&nodes, &scope.key("bursts-rest")).unwrap()["name"],
        "Other (2)"
    );
    act(&mut rt, &scope.key("bursts-rest"), Action::Click);
    rt.settle_all();
    rt.frame(0.0);
    let idle = Target::worker("local", "atlas", "old-idle");
    let done = Target::worker("local", "atlas", "finished");
    assert_eq!(
        element(&rt, &idle.key("worker-status-label"))
            .text
            .as_deref(),
        Some("Idle")
    );
    assert_eq!(
        element(&rt, &done.key("worker-status-label"))
            .text
            .as_deref(),
        Some("Done")
    );
    rt.update(|s, _| {
        s.operator
            .sent_at
            .insert(idle.clone(), std::time::SystemTime::now());
    });
    rt.frame(0.0);
    assert_eq!(
        element(&rt, &idle.key("worker-status-label"))
            .text
            .as_deref(),
        Some("Sent")
    );
    assert!(
        node(&tree(&rt), &idle.key("worker")).unwrap()["description"]
            .as_str()
            .unwrap()
            .contains("awaiting a new worker status")
    );
    act(&mut rt, &scope.key("bursts-rest"), Action::Click);
    assert!(
        node(&tree(&rt), &idle.key("worker")).is_none(),
        "recent send is not observed working"
    );
}

#[test]
fn sidebar_filter_folds_hidden_workers_and_search_opens_the_host_and_bursts() {
    let mut rt = observed((960.0, 600.0));
    let local = Target::session("local", "atlas");
    act(&mut rt, &local.key("bursts-menu"), Action::Click);
    act(&mut rt, &local.key("bursts-show-NeedsYou"), Action::Click);
    let nodes = tree(&rt);
    assert!(node(&nodes, "worker:local:atlas:a").is_none());
    assert!(node(&nodes, &local.key("bursts-rest")).is_some());
    act(&mut rt, &local.key("bursts-rest"), Action::Click);
    assert!(node(&tree(&rt), "worker:local:atlas:a").is_some());
    act(&mut rt, &local.key("bursts"), Action::Click);
    assert!(node(&tree(&rt), "worker:local:atlas:a").is_none());
    act(&mut rt, "shelf:local", Action::Click);
    assert!(node(&tree(&rt), "session:local:atlas").is_none());
    act(&mut rt, "sidebar-search", Action::Focus);
    press(&mut rt, Key::Text("Worker A".into()));
    assert!(node(&tree(&rt), "worker:local:atlas:a").is_some());
    press(&mut rt, Key::Escape);
    assert!(node(&tree(&rt), "session:local:atlas").is_none());
}

#[test]
fn sidebar_search_scope_and_bursts_menu_match_measured_desktop_layout() {
    let mut rt = observed((1280.0, 800.0));
    let effort = Target::session("local", "atlas");
    let local = Target::session("local", "app").key("sidebar-scope-project");
    let studio = Target::session("studio", "app").key("sidebar-scope-project");
    let bounds = |rt: &Runtime<Shell>, key: &str| {
        node(&tree(rt), key).expect(key)["bounds"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n.as_f64().unwrap())
            .collect::<Vec<_>>()
    };
    let dimensions = |rt: &Runtime<Shell>, key: &str, width: f64, height: f64| {
        let rect = bounds(rt, key);
        assert!(
            (rect[2] - width).abs() < 0.5 && (rect[3] - height).abs() < 0.5,
            "{key}: {rect:?}, expected {width}×{height}"
        );
    };
    dimensions(&rt, "project-scope", 255.0, 32.0);
    act(&mut rt, "sidebar-search", Action::Focus);
    press(&mut rt, Key::Text("Worker B".into()));
    dimensions(&rt, "sidebar-clear-search", 24.0, 24.0);
    dimensions(&rt, "sidebar-search", 151.0, 21.0);
    act(&mut rt, "sidebar-clear-search", Action::Click);
    act(&mut rt, "project-scope", Action::Click);
    dimensions(&rt, &local, 247.0, 44.0);
    dimensions(&rt, &studio, 247.0, 44.0);
    dimensions(&rt, "sidebar-scope-other", 247.0, 28.0);
    assert_eq!(node(&tree(&rt), &local).unwrap()["name"], "app · This Mac");
    assert_eq!(node(&tree(&rt), &studio).unwrap()["name"], "app · studio");
    assert!(has_state(
        &node(&tree(&rt), "sidebar-scope-add-project").unwrap(),
        "disabled"
    ));
    assert!(bounds(&rt, &local)[1] < bounds(&rt, &studio)[1]);
    assert!(bounds(&rt, &studio)[1] < bounds(&rt, "sidebar-scope-other")[1]);
    press(&mut rt, Key::Escape);
    act(&mut rt, &effort.key("bursts-menu"), Action::Click);
    let popup = format!("{}-popup", effort.key("bursts-menu"));
    dimensions(&rt, &popup, 160.0, 364.0);
    let top = bounds(&rt, &popup)[1];
    for (key, offset) in [
        ("bursts-show-Active", 33.0),
        ("bursts-show-Working", 61.0),
        ("bursts-show-NeedsYou", 89.0),
        ("bursts-show-All", 117.0),
        ("bursts-sort-Status", 182.0),
        ("bursts-sort-Recent", 210.0),
        ("bursts-sort-Name", 238.0),
        ("bursts-retire-finished", 275.0),
        ("bursts-menu-mark-read", 303.0),
        ("bursts-menu-select", 331.0),
    ] {
        let key = effort.key(key);
        dimensions(&rt, &key, 150.0, 28.0);
        assert!(
            (bounds(&rt, &key)[1] - top - offset).abs() < 0.5,
            "{key} offset"
        );
    }
    assert_eq!(
        crate::sidebar::project_location(r#"["local","/fixture/project"]"#),
        "/fixture/project"
    );
    assert_eq!(
        crate::sidebar::project_location("legacy/project"),
        "legacy/project"
    );
}

#[test]
fn sidebar_select_mode_taps_exact_workers_marks_their_completion_and_preserves_navigation() {
    let mut rt = observed((1280.0, 800.0));
    let local = Target::session("local", "atlas");
    let a = Target::worker("local", "atlas", "a");
    let b = Target::worker("local", "atlas", "b");
    rt.update(|s, tx| {
        s.open(a.clone(), tx);
        s.drafts
            .insert(a.clone(), TextEdit::new("Keep the current draft"));
        for session in s
            .nav
            .sessions
            .iter_mut()
            .filter(|session| session.id == "atlas")
        {
            let worker = session
                .workers
                .iter_mut()
                .find(|worker| worker.id == "b")
                .unwrap();
            worker.role = Some("agent".into());
            worker.state = "idle".into();
            worker.accepted = false;
            worker.unfinished = false;
            session.inbox.push(InboxItem {
                id: "select-mode-report".into(),
                kind: InboxKind::Done,
                block: Some("b".into()),
                title: "Done".into(),
                text: "Synthetic".into(),
                generation: Some("1".into()),
                actionable: false,
            });
        }
        let home = s
            .dashboard
            .homes
            .get_mut(&("local".into(), "atlas".into()))
            .unwrap();
        home.details.entry("b".into()).or_default().open_pr = false;
    });
    act(&mut rt, &local.key("bursts-menu"), Action::Click);
    let nodes = tree(&rt);
    let retire = node(&nodes, &local.key("bursts-retire-finished")).unwrap();
    assert_eq!(retire["name"], "Retire finished (1)");
    assert!(has_state(&retire, "disabled"));
    assert!(!has_state(
        &node(&nodes, &local.key("bursts-menu-mark-read")).unwrap(),
        "disabled"
    ));
    act(&mut rt, &local.key("bursts-menu-select"), Action::Click);
    let nodes = tree(&rt);
    assert_eq!(
        node(&nodes, &local.key("worker-selection-bar")).unwrap()["name"],
        "Tap rows to select"
    );
    assert!(has_state(
        &node(&nodes, &local.key("worker-selection-mark-read")).unwrap(),
        "disabled"
    ));
    assert!(
        node(&nodes, &b.key("worker")).unwrap()["description"]
            .as_str()
            .unwrap()
            .contains("Toggle selection for")
    );
    act(&mut rt, &b.key("worker"), Action::Click);
    assert!(read(&mut rt, |s| s.worker_selection.contains(&b)));
    assert!(
        !read(&mut rt, |s| s.worker_selection.contains(&a)),
        "tap mode must not seed the open worker"
    );
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(a.clone())
    );
    assert_eq!(
        node(&tree(&rt), &local.key("worker-selection-bar")).unwrap()["name"],
        "1 selected"
    );
    act(
        &mut rt,
        &local.key("worker-selection-mark-read"),
        Action::Click,
    );
    assert!(!read(&mut rt, |s| s
        .operator
        .unread_report(s.nav.session("local", "atlas").unwrap(), "b")));
    assert!(read(&mut rt, |s| s
        .operator
        .unread_report(s.nav.session("studio", "atlas").unwrap(), "b")));
    act(&mut rt, &b.key("worker"), Action::Click);
    assert_eq!(
        node(&tree(&rt), &local.key("worker-selection-bar")).unwrap()["name"],
        "Tap rows to select"
    );
    act(&mut rt, &local.key("bursts-menu"), Action::Click);
    assert_eq!(
        node(&tree(&rt), &local.key("bursts-menu-select")).unwrap()["name"],
        "Done selecting"
    );
    act(&mut rt, &local.key("bursts-menu-select"), Action::Click);
    assert!(node(&tree(&rt), &local.key("worker-selection-bar")).is_none());
    assert_eq!(
        read(&mut rt, |s| s.drafts[&a].text.clone()),
        "Keep the current draft"
    );
    rt.update(|s, _| {
        s.dashboard
            .homes
            .get_mut(&("local".into(), "atlas".into()))
            .unwrap()
            .details
            .get_mut("b")
            .unwrap()
            .open_pr = true;
        let session = s.nav.session("local", "atlas").unwrap();
        for item in session
            .inbox
            .iter()
            .filter(|item| item.block.as_deref() == Some("b"))
        {
            s.operator.set_read(session, item, false);
        }
    });
    act(&mut rt, &local.key("bursts-menu"), Action::Click);
    assert_eq!(
        node(&tree(&rt), &local.key("bursts-retire-finished")).unwrap()["name"],
        "Retire finished (0)"
    );
    act(&mut rt, &local.key("bursts-menu-mark-read"), Action::Click);
    assert!(!read(&mut rt, |s| s
        .operator
        .unread_report(s.nav.session("local", "atlas").unwrap(), "b")));
    assert!(read(&mut rt, |s| s
        .operator
        .unread_report(s.nav.session("studio", "atlas").unwrap(), "b")));
}

#[test]
fn live_inspector_surfaces_are_readable_and_scope_their_actions() {
    let mut rt = window_sized((1280.0, 800.0));
    let script = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../tests/fixtures/rune/inspector/relay.py"
    );
    rt.update(|s, _| {
        s.connect(
            vec![
                ("local".into(), vec!["python3".into(), script.into()]),
                (
                    "studio".into(),
                    vec!["python3".into(), script.into(), "Peer fixture model".into()],
                ),
            ],
            std::sync::Arc::new(|| {}),
        )
    });
    let effort = Target::session("local", "Inspector proof");
    let worker = Target::worker("local", "Inspector proof", "block:agent");
    let shell = Target::worker("local", "Inspector proof", "block:shell");
    let peer = Target::worker("studio", "Inspector proof", "block:agent");
    rt.update(|s, tx| s.open(worker.clone(), tx));
    pump(&mut rt, "the local harness session", |nodes| {
        labelled(nodes, &worker.key("session-model"), "Fixture model")
    });
    let nodes = tree(&rt);
    let ctx = node(&nodes, &worker.key("session-context-usage")).unwrap();
    assert_eq!(ctx["role"], "group");
    assert_eq!(ctx["description"], "45k / 100k. 45%.");
    assert_eq!(rect(&rt, &worker.key("session-context-usage"))[3], 24.0);
    let finished = worker.key("session-finished");
    let finished_row = node(&nodes, &finished).unwrap();
    assert_eq!(finished_row["role"], "button");
    act(&mut rt, &finished, Action::Click);
    let agent = crate::model::item_key("session-subagent", &worker, "proof-sub");
    let session_nodes = tree(&rt);
    assert!(labelled(&session_nodes, &agent, "Fixture subagent"));
    let meta = crate::model::item_key("session-subagent-meta", &worker, "proof-sub");
    assert!(labelled(&session_nodes, &meta, "completed"));

    act(&mut rt, "inspector-tab:work", Action::Click);
    let pr = crate::model::item_key("work-pr", &effort, "PROOF-1/proof/project#7");
    let elements = tree(&rt);
    let row = node(&elements, &pr).unwrap();
    assert_eq!(row["role"], "link");
    assert_eq!(row["name"], "#7 Fixture pull request · Ready to merge");
    assert!(
        row["description"]
            .as_str()
            .unwrap()
            .contains("on host local")
    );
    assert!(node(&elements, &effort.key("work-tickets")).is_some());
    assert!(node(&elements, &effort.key("work-pull-requests")).is_none());
    let ticket = crate::model::item_key("work-ticket", &effort, "PROOF-1");
    assert_eq!(rect(&rt, &ticket)[3], 32.0);

    act(&mut rt, "inspector-tab:blocks", Action::Click);
    let to = shell.key("inspector-block");
    assert_eq!(node(&tree(&rt), &to).unwrap()["role"], "link");
    let block_nodes = tree(&rt);
    assert!(node(&block_nodes, &shell.key("inspector-block-resources")).is_some());
    let port = crate::model::item_key("inspector-block-port", &shell, ":4100");
    let hold = crate::model::item_key("inspector-block-hold", &shell, "fixture-resource");
    assert!(labelled(&block_nodes, &port, ":4100"));
    assert!(labelled(&block_nodes, &hold, "fixture-resource"));
    let duplicate = crate::model::item_key("inspector-block-hold", &shell, ":4100");
    assert!(node(&block_nodes, &duplicate).is_none());
    act(&mut rt, &to, Action::Focus);
    press(&mut rt, Key::Enter);
    assert_eq!(read(&mut rt, |s| s.nav.open_target().cloned()), Some(shell));
    act(&mut rt, "inspector-tab:session", Action::Click);
    pump(&mut rt, "the shell's empty session", |nodes| {
        node(nodes, "session-note").is_some()
    });

    rt.update(|s, tx| s.open(peer.clone(), tx));
    rt.frame(0.0);
    assert!(node(&tree(&rt), &worker.key("session-model")).is_none());
    pump(&mut rt, "the peer harness session", |nodes| {
        labelled(nodes, &peer.key("session-model"), "Peer fixture model")
    });
}

#[test]
fn sidebar_section_controls_accept_return_without_entering_result_arrow_order() {
    let mut rt = window();
    let scope = Target::session("local", "atlas");
    let shelf = crate::model::host_key("shelf", "local");
    let focus = |rt: &mut Runtime<Shell>, key: &str| {
        act(rt, key, Action::Focus);
        assert!(has_state(&node(&tree(rt), key).unwrap(), "focused"));
    };
    focus(&mut rt, &shelf);
    press(&mut rt, Key::Enter);
    assert!(node(&tree(&rt), &scope.key("session")).is_none());
    press(&mut rt, Key::Enter);
    assert!(node(&tree(&rt), &scope.key("session")).is_some());

    focus(&mut rt, &scope.key("bursts"));
    press(&mut rt, Key::Enter);
    assert!(node(&tree(&rt), "worker:local:atlas:a").is_none());
    press(&mut rt, Key::Enter);
    assert!(node(&tree(&rt), "worker:local:atlas:a").is_some());

    let menu = scope.key("bursts-menu");
    focus(&mut rt, &menu);
    press(&mut rt, Key::Enter);
    assert!(read(&mut rt, |s| s.sidebar.bursts_menu == Some(scope.clone())));
    focus(&mut rt, &scope.key("bursts-sort-Name"));
    press(&mut rt, Key::Enter);
    assert!(read(&mut rt, |s| s.sidebar.sort
        == Some(crate::sidebar::Sort::Name)
        && s.sidebar.bursts_menu.is_none()));
    assert!(has_state(&node(&tree(&rt), &menu).unwrap(), "focused"));

    focus(&mut rt, &scope.key("session"));
    press(&mut rt, Key::Down);
    assert!(has_state(
        &node(&tree(&rt), "worker:local:atlas:a").unwrap(),
        "focused"
    ));
    press(&mut rt, Key::Down);
    assert!(has_state(
        &node(&tree(&rt), "worker:local:atlas:b").unwrap(),
        "focused"
    ));
    press(&mut rt, Key::End);
    assert!(has_state(
        &node(&tree(&rt), "worker:studio:atlas:b").unwrap(),
        "focused"
    ));
    press(&mut rt, Key::Home);
    assert!(has_state(
        &node(&tree(&rt), &scope.key("session")).unwrap(),
        "focused"
    ));
    press(&mut rt, Key::Up);
    assert!(has_state(
        &node(&tree(&rt), "sidebar-search").unwrap(),
        "focused"
    ));
    assert_eq!(read(&mut rt, |s| s.nav.selection.clone()), Selection::None);

    focus(&mut rt, "project-scope");
    press(&mut rt, Key::Enter);
    assert!(read(&mut rt, |s| s.sidebar.scope_menu));
    focus(&mut rt, "sidebar-scope-other");
    press(&mut rt, Key::Enter);
    assert!(read(&mut rt, |s| s.sidebar.scope
        == Some(crate::sidebar::Scope::Other)
        && !s.sidebar.scope_menu));
    assert!(has_state(
        &node(&tree(&rt), "project-scope").unwrap(),
        "focused"
    ));
}

#[test]
fn burst_bulk_actions_exclude_the_exact_lead_and_service_rows() {
    let mut rt = observed((1280.0, 900.0));
    let local = Target::session("local", "atlas");
    rt.update(|s, _| {
        let home = s
            .dashboard
            .homes
            .get_mut(&("local".into(), "atlas".into()))
            .unwrap();
        home.orchestrator = Some("a".into());
        if let Some(detail) = home.details.get_mut("inserted") {
            detail.profile = None;
        }
        let session = s
            .nav
            .sessions
            .iter_mut()
            .find(|session| session.host == "local" && session.id == "atlas")
            .unwrap();
        // The exact lead may be a legacy agent-role block, and must still be excluded.
        for worker in &mut session.workers {
            worker.role = Some(
                if worker.id == "inserted" {
                    "service"
                } else {
                    "agent"
                }
                .into(),
            );
            worker.state = "idle".into();
            worker.accepted = true;
        }
        session.inbox = ["a", "inserted", "b"]
            .into_iter()
            .map(|id| InboxItem {
                id: format!("bulk-scope:{id}"),
                kind: InboxKind::Done,
                block: Some(id.into()),
                title: "Done".into(),
                text: "Completion fixture".into(),
                generation: Some("1".into()),
                actionable: false,
            })
            .collect();
        s.sidebar.show = Some(crate::sidebar::Show::NeedsYou);
    });
    rt.frame(0.0);
    let unread = |s: &Shell, id: &str| {
        s.operator
            .unread_report(s.nav.session("local", "atlas").unwrap(), id)
    };
    assert!(read(&mut rt, |s| unread(s, "a")
        && unread(s, "inserted")
        && unread(s, "b")));
    assert_eq!(
        read(&mut rt, |s| s.sidebar_finished_targets(&local)),
        Some(vec![Target::worker("local", "atlas", "b")])
    );
    let mark = local.key("mark-read");
    assert!(!has_state(&node(&tree(&rt), &mark).unwrap(), "disabled"));
    act(&mut rt, &mark, Action::Click);
    assert!(read(&mut rt, |s| unread(s, "a")
        && unread(s, "inserted")
        && !unread(s, "b")));
    assert!(has_state(&node(&tree(&rt), &mark).unwrap(), "disabled"));
    act(&mut rt, &local.key("bursts-menu"), Action::Click);
    assert!(has_state(
        &node(&tree(&rt), &local.key("bursts-menu-mark-read")).unwrap(),
        "disabled"
    ));
}

#[test]
fn sidebar_quick_mark_and_selection_actions_are_keyboard_operable_without_peer_marks() {
    let mut rt = window();
    let local = Target::session("local", "atlas");
    let a = Target::worker("local", "atlas", "a");
    rt.update(|s, _| {
        for session in s
            .nav
            .sessions
            .iter_mut()
            .filter(|session| session.id == "atlas")
        {
            session.inbox.push(InboxItem {
                id: "keyboard-mark-fixture".into(),
                kind: InboxKind::Done,
                block: Some("b".into()),
                title: "Done".into(),
                text: "Private keyboard fixture".into(),
                generation: Some("1".into()),
                actionable: false,
            });
        }
    });
    rt.frame(0.);
    let unread = |s: &Shell, host: &str| {
        s.operator
            .unread_report(s.nav.session(host, "atlas").unwrap(), "b")
    };
    assert!(read(&mut rt, |s| unread(s, "local") && unread(s, "studio")));
    let mark = local.key("mark-read");
    act(&mut rt, &mark, Action::Focus);
    press(&mut rt, Key::Enter);
    assert!(read(&mut rt, |s| !unread(s, "local") && unread(s, "studio")));
    assert!(has_state(&node(&tree(&rt), &mark).unwrap(), "disabled"));

    // A completed filtered row is excluded from Arrow results until its fold is opened.
    rt.update(|s, _| {
        s.sidebar.show = Some(crate::sidebar::Show::Active);
        let worker = s
            .nav
            .sessions
            .iter_mut()
            .find(|session| session.host == "local" && session.id == "atlas")
            .unwrap()
            .workers
            .iter_mut()
            .find(|worker| worker.id == "b")
            .unwrap();
        worker.state = "idle".into();
        worker.accepted = true;
    });
    rt.frame(0.);
    assert!(read(&mut rt, |s| {
        let session = s.nav.session("local", "atlas").unwrap();
        let worker = session
            .workers
            .iter()
            .find(|worker| worker.id == "b")
            .unwrap();
        session.status_of(worker) == model::Status::Accepted
    }));
    let rest = local.key("bursts-rest");
    assert!(node(&tree(&rt), "worker:local:atlas:b").is_none());
    act(&mut rt, &rest, Action::Focus);
    press(&mut rt, Key::Enter);
    assert!(node(&tree(&rt), "worker:local:atlas:b").is_some());

    let menu = local.key("bursts-menu");
    act(&mut rt, &menu, Action::Focus);
    press(&mut rt, Key::Enter);
    act(&mut rt, &local.key("bursts-menu-select"), Action::Focus);
    press(&mut rt, Key::Enter);
    act(&mut rt, &a.key("worker"), Action::Focus);
    press(&mut rt, Key::Enter);
    assert!(read(&mut rt, |s| s.worker_selection.contains(&a)));
    act(
        &mut rt,
        &local.key("worker-selection-mark-read"),
        Action::Focus,
    );
    press(&mut rt, Key::Enter);
    assert!(read(&mut rt, |s| s.worker_selection.contains(&a)
        && unread(s, "studio")));
    act(&mut rt, &local.key("worker-selection-clear"), Action::Focus);
    press(&mut rt, Key::Enter);
    assert!(read(&mut rt, |s| !s.worker_selection.active()));
    assert!(has_state(&node(&tree(&rt), &menu).unwrap(), "focused"));
}

#[test]
fn inspector_tab_counts_and_blocks_sections_match_the_renderer() {
    let board: Value = serde_json::from_str(include_str!(
        "../../tests/fixtures/rune/inspector/board.json"
    ))
    .unwrap();
    let mut home = crate::dashboard::home::Home::parse(&board).unwrap();
    for state in ["closed", "merged"] {
        let mut pr = home.prs[0].clone();
        pr.state = state.into();
        home.prs.push(pr);
    }
    let mut lead = home.blocks[0].clone();
    lead.id = "block:lead".into();
    lead.role = Some("orchestrator".into());
    home.blocks.push(lead);
    let worker = Target::worker("local", "Inspector proof", "block:agent");
    let effort = Target::session("local", "Inspector proof");
    let shell = Target::worker("local", "Inspector proof", "block:shell");
    let key = (effort.host.clone(), effort.session.clone());
    let mut rt = window_sized((1280.0, 800.0));
    rt.update(|s, tx| {
        s.nav.sessions.push(model::Session {
            host: effort.host.clone(),
            id: effort.session.clone(),
            name: effort.session.clone(),
            label: None,
            kind: model::SessionKind::Effort,
            workers: home.blocks.clone(),
            inbox: vec![],
        });
        s.dashboard.homes.insert(key.clone(), home);
        s.open(worker, tx);
        s.panel = Panel::Blocks;
    });
    rt.frame(0.0);
    assert!(node(&tree(&rt), "inspector-tabs").is_some());
    for tab in ["work", "blocks"] {
        let count = element(&rt, &format!("inspector-tab-count:{tab}"));
        assert_eq!(count.text.as_deref(), Some("1"));
    }
    let nodes = tree(&rt);
    assert!(node(&nodes, &effort.key("inspector-blocks-shell")).is_some());
    for role in ["service", "recorder", "cockpit"] {
        assert!(node(&nodes, &effort.key(&format!("inspector-blocks-{role}"))).is_none());
    }
    assert_rects(
        &rt,
        &[(&shell.key("inspector-block"), [909.0, 96.0, 331.0, 32.0])],
    );

    rt.update(|s, _| {
        let home = s.dashboard.homes.get_mut(&key).unwrap();
        let sample = home.blocks[1].clone();
        for (role, name) in [
            ("cockpit", "Proof board"),
            ("recorder", "Proof recorder"),
            ("service", "Proof service"),
        ] {
            let mut block = sample.clone();
            block.id = format!("block:{role}");
            block.name = name.into();
            block.role = Some(role.into());
            home.blocks.push(block);
        }
    });
    rt.frame(0.0);
    assert_eq!(
        element(&rt, "inspector-tab-count:blocks").text.as_deref(),
        Some("4")
    );
    let nodes = tree(&rt);
    let mut previous_y = 0.0;
    for role in ["service", "recorder", "shell", "cockpit"] {
        let group = effort.key(&format!("inspector-blocks-{role}"));
        let y = rect(&rt, &group)[1];
        assert!(y > previous_y, "{role}");
        previous_y = y;
        let target = Target::worker("local", "Inspector proof", &format!("block:{role}"));
        assert_eq!(
            node(&nodes, &target.key("inspector-block")).unwrap()["role"],
            "link"
        );
        let [_, _, w, h] = rect(&rt, &target.key("inspector-block-role-icon"));
        assert_eq!([w, h], [16.0, 16.0]);
    }

    rt.update(|s, _| {
        let home = s.dashboard.homes.get_mut(&key).unwrap();
        home.blocks
            .retain(|b| matches!(b.role.as_deref(), Some("agent" | "orchestrator")));
        home.prs.retain(|pr| pr.state != "open");
    });
    rt.frame(0.0);
    assert!(node(&tree(&rt), "blocks-empty").is_some());
    assert!(rt.elements().iter().all(|el| !matches!(
        el.key.as_deref(),
        Some("inspector-tab-count:work" | "inspector-tab-count:blocks")
    )));

    rt.update(|s, _| {
        let home = s.dashboard.homes.get_mut(&key).unwrap();
        home.tickets.clear();
        home.prs.truncate(1);
    });
    act(&mut rt, "inspector-tab:work", Action::Click);
    let nodes = tree(&rt);
    assert!(node(&nodes, &effort.key("work-tickets")).is_none());
    let prs = effort.key("work-pull-requests");
    assert!(node(&nodes, &prs).is_some());
    assert_eq!(rect(&rt, &prs)[1], 52.0);
}

#[test]
fn inspector_metadata_disambiguates_rows_and_only_focused_return_activates() {
    let mut rt = observed((1440.0, 1050.0));
    let worker = Target::worker("local", "atlas", "b");
    let effort = Target::session("local", "atlas");
    let url_a = "https://example.invalid/forge/crew/one/pull/7";
    let url_b = "https://example.invalid/forge/crew/two/pull/7";
    let incomplete_a = "https://example.invalid/fixture/one?identity=a";
    let incomplete_b = "https://example.invalid/fixture/two?identity=b";
    let board = serde_json::json!({
        "host":"local", "name":"atlas",
        "blocks":[{"id":"b","name":"Worker B","state":"idle","role":"agent"}],
        "tickets":[{"id":"PROOF-1","title":"Synthetic ticket","state":"Building",
            "prs":[incomplete_a,incomplete_b,url_a,url_b]}],
        "prs":[
            {"url":incomplete_a,"state":"open","repo":"crew/one","title":"Incomplete"},
            {"url":incomplete_b,"state":"open","n":7,"title":"Incomplete"},
            {"url":url_a,"state":"open","repo":"crew/one","n":7,"title":"Same title","block":"b"},
            {"url":url_b,"state":"open","repo":"crew/two","n":7,"title":"Same title","block":"b"},
            {"url":"https://example.invalid/crew/other/pull/4","state":"open",
                "repo":"crew/other","n":4,"title":"Other synthetic PR"}
        ]
    });
    let home = crate::dashboard::home::Home::parse(&board).unwrap();
    let scope = (effort.host.clone(), effort.session.clone());
    rt.update(|s, tx| {
        s.dashboard.homes.insert(scope.clone(), home);
        s.open(worker.clone(), tx);
        s.panel = Panel::Work;
    });
    rt.frame(0.0);

    let incomplete_rows = |rt: &Runtime<Shell>| {
        let nodes = tree(rt);
        let keys: Vec<_> = nodes.iter().filter_map(|row| row["key"].as_str()).collect();
        assert_eq!(
            keys.len(),
            keys.iter()
                .copied()
                .collect::<std::collections::HashSet<_>>()
                .len(),
            "an exported key appears more than once"
        );
        let mut incomplete: Vec<_> = keys
            .into_iter()
            .filter(|key| key.starts_with("work-pr-unidentified:"))
            .map(str::to_owned)
            .collect();
        incomplete.sort();
        assert_eq!(incomplete.len(), 2);
        assert!(
            incomplete
                .iter()
                .all(|key| !key.contains("https") && !key.contains("identity"))
        );
        incomplete
    };
    let before = incomplete_rows(&rt);
    rt.update(|s, _| {
        let home = s.dashboard.homes.get_mut(&scope).unwrap();
        home.prs.reverse();
        home.tickets[0].prs.reverse();
    });
    rt.frame(0.0);
    assert_eq!(incomplete_rows(&rt), before);

    let nodes = tree(&rt);
    let help = |nodes: &[Value], key: &str| {
        node(nodes, key).unwrap()["description"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let scope_words = ["Work Tickets (PROOF-1)", "effort atlas", "host local"];
    for repo in ["crew/one", "crew/two"] {
        let row = format!("PROOF-1/{repo}#7");
        let link = crate::model::item_key("work-pr", &effort, &row);
        let changes = crate::model::item_key("work-pr-changes", &worker, &row);
        let link_help = help(&nodes, &link);
        let changes_help = help(&nodes, &changes);
        for part in scope_words.into_iter().chain([repo, "#7"]) {
            assert!(link_help.contains(part), "{link_help}");
            assert!(changes_help.contains(part), "{changes_help}");
        }
        assert!(changes_help.contains("worker b"));
    }

    let focused = |rt: &Runtime<Shell>, key| {
        assert!(
            has_state(&node(&tree(rt), key).unwrap(), "focused"),
            "{key}"
        );
    };
    let link = crate::model::item_key("work-pr", &effort, "PROOF-1/crew/one#7");
    act(&mut rt, &link, Action::Focus);
    press(&mut rt, Key::Enter);
    // Headless Rune records the URL request in memory. The .invalid fixture is never opened.
    assert_eq!(rt.take_url_requests(), [url_a]);
    focused(&rt, &link);

    let work = effort.key("work-other-prs");
    let work_help = help(&nodes, &work);
    assert!(
        work_help.contains("Other PRs in these repos (1) in Work for effort atlas on host local")
    );
    let composer = worker.key("composer");
    act(&mut rt, &composer, Action::Focus);
    press(&mut rt, Key::Enter);
    focused(&rt, &composer);
    assert!(rt.take_url_requests().is_empty());
    assert!(!has_state(&node(&tree(&rt), &work).unwrap(), "expanded"));

    act(&mut rt, &work, Action::Focus);
    press(&mut rt, Key::Enter);
    assert!(has_state(&node(&tree(&rt), &work).unwrap(), "expanded"));
    focused(&rt, &work);
    press(&mut rt, Key::Enter);
    assert!(!has_state(&node(&tree(&rt), &work).unwrap(), "expanded"));
    focused(&rt, &work);

    let details = serde_json::from_str(include_str!(
        "../../tests/fixtures/rune/inspector/session.json"
    ))
    .unwrap();
    rt.update(|s, _| {
        s.inspector.follow(Some(&worker));
        s.inspector.receive(&engine::Update::Session {
            target: worker.clone(),
            details,
        });
    });
    act(&mut rt, "inspector-tab:session", Action::Click);
    let finished = worker.key("session-finished");
    let finished_help = help(&tree(&rt), &finished);
    assert!(
        finished_help.contains(
            "Finished subagents (1) in Session for worker b in effort atlas on host local"
        )
    );
    assert_ne!(work_help, finished_help);
    act(&mut rt, &finished, Action::Focus);
    press(&mut rt, Key::Enter);
    assert!(has_state(&node(&tree(&rt), &finished).unwrap(), "expanded"));
    focused(&rt, &finished);
    press(&mut rt, Key::Enter);
    assert!(!has_state(
        &node(&tree(&rt), &finished).unwrap(),
        "expanded"
    ));
    focused(&rt, &finished);
    assert!(rt.take_url_requests().is_empty());
}

#[test]
fn live_file_opens_only_discovered_text_for_the_selected_conversation() {
    let script = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../tests/fixtures/rune/live-file/relay.py"
    );
    for (size, dark) in [
        ((1280.0, 800.0), false),
        ((960.0, 640.0), false),
        ((1280.0, 800.0), true),
    ] {
        let mut rt = app().headless_runtime(size, Env::new(dark, 1.0));
        rt.frame(0.0);
        let p = theme::Palette::new(dark);
        rt.update(|s, _| {
            let owners = ["studio", "attic", "local"].map(|host| {
                (
                    host.into(),
                    vec!["python3".into(), script.into(), host.into()],
                )
            });
            s.connect(owners.into(), std::sync::Arc::new(|| {}));
        });
        let studio = Target::worker("studio", "Inspector proof", "block:agent");
        let attic = Target::worker("attic", "Inspector proof", "block:agent");
        let local = Target::worker("local", "Inspector proof", "block:agent");
        let link = |target: &Target| {
            format!(
                "{}:8",
                crate::model::item_key("live-file-link", target, "file-message")
            )
        };
        let studio_link = link(&studio);
        rt.update(|s, tx| s.open(studio.clone(), tx));
        pump(
            &mut rt,
            "the Studio owner resolves its File destination",
            |nodes| node(nodes, &studio_link).is_some(),
        );
        let nodes = tree(&rt);
        let action = node(&nodes, &studio_link).unwrap();
        assert_eq!(action["name"], "sample.md");
        assert!(
            action["description"]
                .as_str()
                .unwrap()
                .contains("Proof agent in effort Inspector proof on host studio")
        );
        assert!(!nodes.iter().any(|n| n["name"] == "unresolved.md"));
        act(&mut rt, &studio_link, Action::Click);
        pump(&mut rt, "Studio's own report", |nodes| {
            nodes.iter().any(|n| n["name"] == "studio synthetic File")
        });
        let header = studio.key("file-header");
        assert_eq!(rect(&rt, &header)[3], 40.0);
        act(&mut rt, &studio.key("file-source"), Action::Click);
        assert!(
            !tree(&rt)
                .iter()
                .any(|n| n["name"] == "studio synthetic File")
        );
        let mode = element(&rt, &studio.key("file-view"));
        assert_eq!(mode.fill, p.input.alpha(p.input.a * 0.4));
        let selected = element(&rt, &studio.key("file-source"));
        assert_eq!(
            selected.fill,
            if dark {
                p.input.alpha(p.input.a * 0.72)
            } else {
                p.bg
            }
        );
        assert_eq!(element(&rt, &studio.key("file-rendered")).fill.a, 0.0);
        let frame = rt
            .elements()
            .into_iter()
            .find(|el| {
                el.key.as_ref().is_some_and(|key| {
                    key.starts_with(&format!("{}:", studio.key("live-file-source-frame")))
                        && el.label.as_deref() == Some("Code block")
                })
            })
            .expect("Source uses the same read-only code block frame as the renderer");
        let frame_key = frame.key.as_ref().unwrap();
        assert_eq!(
            frame.fill,
            if dark {
                p.input.alpha(p.input.a * 0.32)
            } else {
                p.secondary
            }
        );
        let body = rect(&rt, &studio.key("file-content"));
        assert!((frame.rect[0] - body[0] - 12.0).abs() < 0.5);
        assert!((frame.rect[1] - body[1] - 4.0).abs() < 0.5);
        assert!((frame.rect[2] - body[2] + 24.0).abs() < 0.5);
        let ink = element(&rt, &studio.key("file-source-code"));
        assert!(
            ink.text
                .as_deref()
                .unwrap()
                .starts_with("# studio synthetic File")
        );
        let font = ink.text_style.unwrap();
        assert!((font.line_height - font.size * 1.375).abs() < 0.1);
        assert!((ink.rect[0] - frame.rect[0] - 15.4).abs() < 0.5);
        assert!((ink.rect[1] - frame.rect[1] - 43.8).abs() < 0.5);
        assert!(ink.wrap);
        let nodes = tree(&rt);
        assert!(node(&nodes, &format!("{frame_key}:wrap")).is_some());
        assert!(node(&nodes, &format!("{frame_key}:copy")).is_some());
        assert!(node(&nodes, &format!("{frame_key}:run")).is_none());
        act(&mut rt, &format!("{frame_key}:wrap"), Action::Click);
        assert!(!element(&rt, &studio.key("file-source-code")).wrap);
        assert!(node(&tree(&rt), &studio.key("file-source-code")).is_some());
        act(&mut rt, &format!("{frame_key}:wrap"), Action::Click);
        assert!(element(&rt, &studio.key("file-source-code")).wrap);
        assert!(node(&tree(&rt), &studio.key("file-source-code")).is_some());
        act(&mut rt, &studio.key("live-file-close"), Action::Click);
        assert!(node(&tree(&rt), &studio.key("file-region")).is_none());
        assert_eq!(
            read(&mut rt, |s| s.nav.open_target().cloned()),
            Some(studio)
        );
        // Closing the file returns to the previous inspector tab. Dismiss the narrow
        // sheet before choosing another worker from the underlying conversation.
        if read(&mut rt, |s| s.sheet_open) {
            press(&mut rt, Key::Escape);
        }

        let attic_link = link(&attic);
        rt.update(|s, tx| s.open(attic.clone(), tx));
        pump(&mut rt, "Attic's namesake File destination", |nodes| {
            node(nodes, &attic_link).is_some()
        });
        assert!(node(&tree(&rt), &studio_link).is_none());
        act(&mut rt, &attic_link, Action::Click);
        pump(&mut rt, "Attic's own report", |nodes| {
            nodes.iter().any(|n| n["name"] == "attic synthetic File")
        });
        assert!(
            !tree(&rt)
                .iter()
                .any(|n| n["name"] == "studio synthetic File")
        );

        rt.update(|s, tx| s.open(local.clone(), tx));
        pump(
            &mut rt,
            "Local's transcript without a File capability",
            |nodes| {
                nodes
                    .iter()
                    .any(|n| n["name"] == "Preview ./sample.md and ./unresolved.md.")
            },
        );
        assert!(node(&tree(&rt), &link(&local)).is_none());
        assert!(node(&tree(&rt), &attic.key("file-region")).is_none());
    }
}
