//! Drives the real window state, view and key routing headlessly, and reads the results back
//! from the accessibility tree an agent or screen reader sees.

use rune::a11y::Action;
use rune::{Env, Key, KeyEvent, Runtime};
use serde_json::Value;

use super::*;
use fixture::{array, str};
use model::Selection;

fn window() -> Runtime<Shell> {
    window_sized(shell().size)
}

fn window_sized(size: (f32, f32)) -> Runtime<Shell> {
    let mut rt = rune::App::new(shell()).headless_runtime(size, Env::new(false, 1.0));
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

/// The transcript's lines, read from its `message:` rows.
fn transcript_lines(nodes: &[Value], target: &Target) -> Option<Vec<Value>> {
    let mut log = Vec::new();
    flatten(&node(nodes, &target.key("transcript"))?, &mut log);
    let prefix = format!("{}:", target.key("message"));
    Some(
        log.iter()
            .filter(|n| n["key"].as_str().is_some_and(|k| k.starts_with(&prefix)))
            .map(|n| n["name"].clone())
            .collect(),
    )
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
        let expected_controls: Vec<String> = match &selection {
            Selection::Open(t) if t.worker.is_some() => vec![t.key("composer"), t.key("send")],
            _ => vec![],
        };
        assert_eq!(
            conversation_controls(&rt),
            expected_controls,
            "step {i}: controls"
        );
        if expect["sessionKind"] == "session" {
            assert!(!effort_actions);
            let promote =
                node(&nodes, &open_session.unwrap().key("make-effort")).expect("make-effort");
            assert!(has_state(&promote, "disabled"), "step {i}: {promote}");
        }
        assert_eq!(expect["outboundCommands"], 0);
        for n in nodes.iter().filter(|n| n["role"] == "button") {
            // Only an effort row's menu trigger acts, and it only opens the menu.
            if n["key"]
                .as_str()
                .is_some_and(|k| k.starts_with("row-menu:"))
            {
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
    // Tab leaves the list for the conversation's controls, in reading order.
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

fn rect(rt: &Runtime<Shell>, key: &str) -> [f32; 4] {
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

/// Rects measured in the React renderer at 960 × 600 and 1280 × 800, scale 1, with the same
/// fixture and the open worker's row focused (the evidence folder's `eft-parity-react-*.json`).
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
            ("sidebar", [0.0, 0.0, 256.0, 600.0]),
            ("sidebar-toggle", [8.0, 10.0, 32.0, 32.0]),
            ("wordmark", [50.0, 16.0, 5089.0 * 20.0 / 1495.0, 20.0]),
            ("project-scope", [8.0, 60.0, 239.0, 32.0]),
            ("sidebar-list", [0.0, 136.0, 255.0, 368.0]),
            ("shelf:local", [10.0, 136.0, 235.0, 32.0]),
            ("session:local:atlas", [8.0, 177.0, 239.0, 32.0]),
            ("collapse:local:atlas", [193.0, 181.0, 24.0, 24.0]),
            ("row-menu:local:atlas", [217.0, 181.0, 24.0, 24.0]),
            ("bursts-section:local:atlas", [36.0, 210.0, 211.0, 32.0]),
            ("worker:local:atlas:a", [8.0, 243.0, 239.0, 36.0]),
            ("worker:local:atlas:inserted", [8.0, 280.0, 239.0, 36.0]),
            ("worker:local:atlas:b", [8.0, 317.0, 239.0, 36.0]),
            ("session:local:scratch", [8.0, 362.0, 239.0, 32.0]),
            ("no-blocks:local:scratch", [8.0, 395.0, 239.0, 32.0]),
            ("make-effort:local:scratch", [8.0, 428.0, 239.0, 34.0]),
            ("shelf:studio", [10.0, 463.0, 235.0, 32.0]),
            ("setup-guide", [8.0, 508.0, 239.0, 44.0]),
            ("settings", [8.0, 560.0, 32.0, 32.0]),
            ("conversation-header", [256.0, 0.0, 704.0, 52.0]),
            ("right-panel-toggle", [919.0, 12.0, 28.0, 28.0]),
            ("message:local:atlas:b:0", [308.0, 78.0, 600.0, 22.75]),
            ("message:local:atlas:b:1", [308.0, 108.75, 600.0, 22.75]),
            ("composer-row:local:atlas:b", [304.0, 472.0, 608.0, 108.0]),
            ("composer:local:atlas:b", [317.0, 485.0, 582.0, 50.0]),
            ("send:local:atlas:b", [871.0, 539.0, 32.0, 32.0]),
        ],
    );
    assert_eq!(rect(&rt, "conversation-title")[0], 348.0);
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
            ("worker:studio:atlas:b", [8.0, 460.0, 239.0, 36.0]),
            ("shelf:local", [10.0, 26.0, 235.0, 32.0]),
            ("message:studio:atlas:b:0", [308.0, 78.0, 600.0, 22.75]),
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
            ("sidebar-list", [0.0, 136.0, 255.0, 568.0]),
            ("worker:studio:atlas:b", [8.0, 570.0, 239.0, 36.0]),
            ("conversation-header", [256.0, 0.0, 644.0, 52.0]),
            ("inspector:studio:atlas:b", [900.0, 0.0, 380.0, 800.0]),
            (
                "inspector-tab:session",
                [909.0, 14.0, rect(&rt, "inspector-tab:session")[2], 24.0],
            ),
            ("right-panel-toggle", [1239.0, 12.0, 28.0, 28.0]),
            ("composer-row:studio:atlas:b", [304.0, 672.0, 548.0, 108.0]),
            ("composer:studio:atlas:b", [317.0, 685.0, 522.0, 50.0]),
            ("send:studio:atlas:b", [811.0, 739.0, 32.0, 32.0]),
        ],
    );
    let toggle = node(&tree(&rt), "right-panel-toggle").unwrap();
    assert!(has_state(&toggle, "checked"), "{toggle}");
}

#[test]
fn the_inspector_docks_by_the_renderers_rule() {
    use view::inspector_width;
    assert_eq!(inspector_width(960.0), None);
    assert_eq!(inspector_width(1015.0), None, "a 759-point row is a sheet");
    assert_eq!(
        inspector_width(1016.0),
        Some(320.0),
        "docked at its narrowest"
    );
    assert_eq!(
        inspector_width(1060.0),
        Some(364.0),
        "the chat keeps 27.5rem"
    );
    assert_eq!(inspector_width(1280.0), Some(380.0));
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
        answer(request, {"blocks": [{"id": "block:" + w, "name": "Worker " + w, "state": "idle"} for w in "ab"]})
    elif second:
        slice_of(request, "after restart")
    elif down:
        open(restarted, "w").close()
        break
    else:
        held.append(request)
        if len(held) == 3:
            for request, text in zip(reversed(held), ["final A", "B", "oldest A"]):
                slice_of(request, text)
            say({"version": 1, "engine": "typescript", "link": "down"})
            down = True
"#;

/// Frames the window until `done`, applying updates the way `poll` does.
fn pump(rt: &mut Runtime<Shell>, what: &str, done: impl Fn(&[Value]) -> bool) {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    loop {
        rt.update(|s, _| {
            s.poll();
        });
        rt.frame(0.0);
        if done(&tree(rt)) {
            return;
        }
        assert!(std::time::Instant::now() < deadline, "never saw {what}");
        std::thread::yield_now();
    }
}

fn labelled(nodes: &[Value], key: &str, label: &str) -> bool {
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
    });

    let a = Target::worker("local", "Atlas", "block:a");
    let b = Target::worker("local", "Atlas", "block:b");
    pump(&mut rt, "the board", |n| {
        node(n, &a.key("worker")).is_some()
    });
    for target in [&a, &b, &a] {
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

    // The engine goes away on this read, and the window says so rather than showing it as live.
    open_by_keyboard(&mut rt, &a);
    pump(&mut rt, "the lost host", |n| {
        labelled(n, "conversation-status", "host-unavailable")
    });
    pump(&mut rt, "the restarted engine's conversation", |n| {
        labelled(n, "conversation-status", "idle")
            && transcript_lines(n, &a).is_some_and(|l| l.iter().any(|x| x == "after restart"))
    });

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
