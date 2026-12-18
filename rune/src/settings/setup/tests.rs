use std::fs;

use rune::a11y::Action;
use serde_json::{Value, json};

use super::*;
use crate::engine::Reads;
use crate::tests::{act, has_state, node, rect, tree, window_sized};

#[test]
fn setup_probes_only_executable_metadata() {
    let dir = std::env::temp_dir().join(format!("rune-setup-tools-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let rex = dir.join("rex");
    fs::write(&rex, "synthetic executable; must never be run").unwrap();
    fs::set_permissions(&rex, fs::Permissions::from_mode(0o700)).unwrap();
    fs::create_dir(dir.join("gh")).unwrap();
    let tools = tools_in(std::slice::from_ref(&dir));
    fs::remove_dir_all(dir).unwrap();
    assert!(tools.rex);
    assert!(!tools.github);
}

fn local_incident_reply(history: Value) -> Vec<Update> {
    let mut reads = Reads::new(["local".into(), "studio".into()]);
    assert!(reads.setup_incidents(1).is_some());
    assert!(reads.take_outgoing().is_empty());
    for host in ["local", "studio"] {
        reads.line(host, r#"{"version":1,"engine":"typescript","link":"up"}"#);
        let request = reads.take_outgoing().pop().unwrap();
        let q: serde_json::Value = serde_json::from_str(&request.1).unwrap();
        reads.line(
            host,
            &json!({"id": q["id"], "result": {"runtime": "typescript", "protocol": {
                "version": 1, "audiences": ["app"], "operations": ["diagnostics.incidents.read"]
            }}})
            .to_string(),
        );
    }
    assert!(reads.setup_incidents(2).is_none());
    let [(host, frame)] = reads.take_outgoing().try_into().unwrap();
    let frame: serde_json::Value = serde_json::from_str(&frame).unwrap();
    assert_eq!(host, "local");
    assert_eq!(frame["op"], "diagnostics.incidents.read");
    assert_eq!(frame["audience"], "app");
    assert_eq!(frame["params"], json!({"build": env!("CARGO_PKG_VERSION")}));
    reads.line(
        "local",
        &json!({"id": frame["id"], "result": history}).to_string(),
    )
}

#[test]
fn setup_uses_the_local_application_relay_and_projects_only_summary_fields() {
    let updates = local_incident_reply(json!({"scope": "desktop", "version": 1, "incidents": [
        {"code": "electron.renderer-hang", "build": "1.2.3-dev.9", "count": 3, "extra": "synthetic-private"},
        {"code": "renderer.error", "build": "synthetic-private", "count": 1},
        {"code": "synthetic-private", "build": "1.2.3", "count": 1}
    ]}));
    let [
        Update::Config {
            reply:
                Reply::Incidents {
                    request: 2,
                    summary: Some(summary),
                },
            ..
        },
    ] = updates.as_slice()
    else {
        panic!("unexpected reply: {updates:?}");
    };
    assert_eq!(summary.groups.len(), 2);
    assert_eq!(summary.groups[0].build, "1.2.3-dev.9");
    assert_eq!(summary.groups[1].build, "unknown");
    assert!(!format!("{updates:?}").contains("synthetic-private"));
}

#[test]
fn incident_preview_formats_only_safe_fields_and_scrolls_inside_the_settings_page() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../../tests/fixtures/rune/settings/incidents-scroll.json"
    ))
    .unwrap();
    let viewport = |index: usize| fixture["viewport"][index].as_f64().unwrap() as f32;
    let page_y = fixture["scroll"]["pageY"].as_f64().unwrap();
    let preview_y = fixture["scroll"]["previewY"].as_f64().unwrap();
    let mut rt = window_sized((viewport(0), viewport(1)));
    rt.update(|s, tx| s.open_settings("settings", tx));
    rt.frame(0.0);
    act(&mut rt, "settings-section-setup", Action::Click);
    rt.update(|s, _| {
        let now = Instant::now();
        s.global_setup.link = HostStatus::Ready;
        s.global_setup.settle(
            now,
            Some(Tools {
                rex: true,
                github: true,
            }),
        );
        s.global_setup.history = Some(History::Loading {
            request: 2,
            deadline: now + TIMEOUT,
        });
        for update in local_incident_reply(fixture["history"].clone()) {
            s.settings_update(update);
        }
    });
    rt.frame(0.0);

    let nodes = tree(&rt);
    let disclosure = node(&nodes, "setup-view-incidents").unwrap();
    assert!(has_state(&disclosure, "expanded"));
    assert!(
        disclosure["description"]
            .as_str()
            .unwrap()
            .contains("read-only summary")
    );
    let code = node(&nodes, "setup-incidents-code").unwrap();
    let rendered = code["name"].as_str().unwrap();
    assert!(
        rendered.starts_with("{\n  \"version\": 1,\n  \"scope\": \"desktop\",\n  \"incidents\": [")
    );
    let parsed: Value = serde_json::from_str(rendered).unwrap();
    let expected: Vec<_> = fixture["history"]["incidents"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| json!({"code": row["code"], "build": row["build"], "count": row["count"]}))
        .collect();
    assert_eq!(
        parsed,
        json!({"version": 1, "scope": "desktop", "incidents": expected, "evictedGroups": 4})
    );

    let [x, y, width, height] = rect(&rt, "setup-view-incidents");
    assert_eq!(
        rect(&rt, "setup-incidents-summary"),
        [x, y + height, width, 320.0]
    );
    let [text_x, text_y, _, text_h] = rect(&rt, "setup-incidents-code");
    assert_eq!([text_x, text_y], [x + 13.0, y + height + 13.0]);
    assert_eq!(text_h, rendered.lines().count() as f32 * 16.0);

    rt.update(|_, tx| tx.scroll_to_instant_f64("settings-scroll", 0.0, page_y));
    rt.frame(0.0);
    assert_eq!(rt.scroll_offset_f64("settings-scroll"), Some((0.0, page_y)));
    assert_eq!(
        rt.scroll_offset_f64("setup-incidents-summary"),
        Some((0.0, 0.0))
    );
    rt.update(|_, tx| tx.scroll_to_instant_f64("setup-incidents-summary", 0.0, preview_y));
    rt.frame(0.0);
    assert_eq!(rt.scroll_offset_f64("settings-scroll"), Some((0.0, page_y)));
    assert_eq!(
        rt.scroll_offset_f64("setup-incidents-summary"),
        Some((0.0, preview_y))
    );
    // The paired Electron fixture uses these viewport bounds at the same scroll offsets.
    assert_eq!(
        rect(&rt, "setup-view-incidents"),
        [353.0, 504.0, 814.0, 20.0]
    );
    assert_eq!(
        rect(&rt, "setup-incidents-summary"),
        [353.0, 524.0, 814.0, 320.0]
    );
}

#[test]
fn global_setup_retains_results_through_refresh_and_keeps_credentials_out_of_the_tree() {
    let mut rt = window_sized((1280.0, 820.0));
    rt.update(|s, tx| s.open_settings("settings", tx));
    rt.frame(0.0);
    act(&mut rt, "settings-section-setup", Action::Click);
    let nodes = tree(&rt);
    let button = node(&nodes, "setup-check-again").unwrap();
    assert_eq!(button["name"], "Check again");
    assert_eq!(rect(&rt, "setup-check-again")[3], 32.0);
    assert!(has_state(&button, "disabled"));
    assert!(node(&nodes, "setup-unknown").is_some());
    assert!(
        nodes
            .iter()
            .all(|n| n["name"] != "Save key" && n["name"] != "Remove saved key")
    );
    assert!(
        nodes
            .iter()
            .all(|n| n["role"] != "password-input" && n["role"] != "text-input")
    );

    let (send, reply) = mpsc::channel();
    rt.update(|s, _| {
        let state = &mut s.global_setup;
        let now = Instant::now();
        state.link = HostStatus::Ready;
        state.settle(
            now,
            Some(Tools {
                rex: true,
                github: false,
            }),
        );
        state.load = Some((reply, now + TIMEOUT));
    });
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert!(node(&nodes, "setup-checking").is_some());
    let description = |id| {
        node(&nodes, id).unwrap()["description"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    assert!(description("setup-status-rex-link").starts_with("Live Effort link verified"));
    assert!(description("setup-status-github").starts_with("Needs setup"));
    assert!(description("setup-status-linear").starts_with("Optional"));
    assert_eq!(rect(&rt, "setup-status-rex")[3], 33.0);

    drop(send);
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert!(node(&nodes, "setup-check-failed").is_some());
    assert!(
        node(&nodes, "setup-status-rex").unwrap()["description"]
            .as_str()
            .unwrap()
            .starts_with("Needs setup")
    );

    rt.update(|s, tx| {
        let state = &mut s.global_setup;
        let now = Instant::now();
        state.settle(
            now - STALE_AFTER,
            Some(Tools {
                rex: true,
                github: true,
            }),
        );
        assert!(state.poll(now, tx));
    });
    rt.frame(0.0);
    assert!(node(&tree(&rt), "setup-stale").is_some());

    act(&mut rt, "setup-view-incidents", Action::Click);
    let nodes = tree(&rt);
    assert!(has_state(
        &node(&nodes, "setup-view-incidents").unwrap(),
        "expanded"
    ));
    assert!(node(&nodes, "setup-incidents-unavailable").is_some());
    act(&mut rt, "setup-view-incidents", Action::Click);
    assert!(node(&tree(&rt), "setup-incidents-unavailable").is_none());
}

#[test]
fn a_closed_or_reopened_incident_disclosure_ignores_old_answers() {
    let mut state = State::default();
    let deadline = Instant::now() + TIMEOUT;
    state.history = Some(History::Loading {
        request: 1,
        deadline,
    });
    state.close_history();
    state.history_answer(1, None);
    assert!(state.history.is_none());
    state.history = Some(History::Loading {
        request: 2,
        deadline,
    });
    state.history_answer(1, None);
    assert!(matches!(
        state.history,
        Some(History::Loading { request: 2, .. })
    ));
    state.history_answer(2, None);
    assert!(matches!(state.history, Some(History::Unavailable)));
}
