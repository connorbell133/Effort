use std::fs;
use std::sync::Arc;

use rune::a11y::Action;
use serde_json::{Value, json};

use super::*;
use crate::engine::Reads;
use crate::tests::{act, has_state, node, rect, tree, window_sized};

fn focused_return(rt: &mut rune::Runtime<Shell>, key: &str) {
    act(rt, key, Action::Focus);
    assert!(has_state(&node(&tree(rt), key).unwrap(), "focused"));
    crate::tests::press(rt, rune::Key::Enter);
}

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

#[test]
fn focusing_the_window_checks_setup_again_once_the_last_check_is_ten_seconds_old() {
    let mut rt = window_sized((960.0, 600.0));
    for (age, due) in [(9, false), (11, true)] {
        let next = Instant::now() + STALE_AFTER - Duration::from_secs(age);
        rt.update(|s, _| {
            s.global_setup.probe = Some(|| Tools {
                rex: true,
                github: true,
            });
            s.global_setup.next_refresh = Some(next);
        });
        rt.window_focus(false);
        rt.window_focus(true);
        rt.frame(0.0);
        // A check puts the next one a minute on.
        let now = crate::tests::read(&mut rt, |s| s.global_setup.next_refresh);
        assert_eq!(now != Some(next), due, "{age} s after the last check");
        assert!(crate::tests::read(&mut rt, |s| s
            .terminal
            .core
            .window_focused));
    }
}

#[test]
fn sidebar_setup_guide_shares_required_status_and_opens_setup() {
    use crate::tests::{press, read};
    use rune::Key;
    use std::sync::atomic::{AtomicUsize, Ordering};
    static RECHECKS: AtomicUsize = AtomicUsize::new(0);
    let mut rt = window_sized((960.0, 600.0));
    let initial = tree(&rt);
    let trigger = node(&initial, "setup-guide").unwrap();
    assert!(
        trigger["description"]
            .as_str()
            .unwrap()
            .contains("not checked")
    );
    assert_eq!(
        trigger["description"]
            .as_str()
            .unwrap()
            .matches("not checked")
            .count(),
        1
    );
    assert!(
        trigger["actions"]
            .as_array()
            .unwrap()
            .contains(&json!("click"))
    );
    assert_eq!(
        node(&initial, "setup-guide-progress").unwrap()["description"],
        "Status unknown"
    );
    focused_return(&mut rt, "setup-guide");
    assert!(node(&tree(&rt), "setup-guide-popup").is_some());
    assert!(has_state(
        &node(&tree(&rt), "setup-guide-check-again").unwrap(),
        "disabled"
    ));
    press(&mut rt, Key::Escape);
    assert!(node(&tree(&rt), "setup-guide-popup").is_none());
    assert!(has_state(
        &node(&tree(&rt), "setup-guide").unwrap(),
        "focused"
    ));

    rt.update(|s, _| {
        s.global_setup.probe = Some(|| Tools {
            rex: true,
            github: false,
        });
        s.global_setup.link = HostStatus::Ready;
        s.global_setup.settle(
            Instant::now(),
            Some(Tools {
                rex: true,
                github: false,
            }),
        );
    });
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert_eq!(
        node(&nodes, "setup-guide").unwrap()["name"],
        "Setup guide · Setup · 2 to check"
    );
    assert_eq!(
        node(&nodes, "setup-guide-progress").unwrap()["description"],
        "2/5"
    );
    act(&mut rt, "setup-guide", Action::Click);
    let nodes = tree(&rt);
    assert!(node(&nodes, "setup-guide-issue-rex").is_none());
    assert!(node(&nodes, "setup-guide-issue-rex-link").is_none());
    assert!(node(&nodes, "setup-guide-issue-github").is_some());
    assert!(node(&nodes, "setup-guide-issue-github-auth").is_some());
    assert!(node(&nodes, "setup-guide-issue-linear").is_none());
    let harness = node(&nodes, "setup-guide-issue-harness").unwrap();
    assert_eq!(harness["name"], "Default harness");
    assert!(
        harness["description"]
            .as_str()
            .unwrap()
            .contains("Optional. Not checked by this native build.")
    );
    assert_eq!(
        node(&nodes, "setup-guide-open-setup").unwrap()["role"],
        "link"
    );
    // Reference popup has align offset 4, 26pt viewport padding plus its border, compact
    // label-only issue rows and 28pt-high actions. Keep detail in help rather than wrapping it.
    let popup = rect(&rt, "setup-guide-popup");
    let retry = rect(&rt, "setup-guide-check-again");
    let issue = rect(&rt, "setup-guide-issue-github-auth");
    assert_eq!([popup[0], popup[2]], [12.0, 247.0]);
    assert_eq!([retry[0], retry[3]], [39.0, 28.0]);
    assert!(issue[3] <= 33.0, "required compact row is {issue:?}");
    assert!(
        node(&nodes, "setup-guide-issue-github-auth").unwrap()["description"]
            .as_str()
            .unwrap()
            .contains("Active account unverified")
    );
    assert!(!has_state(
        &node(&nodes, "setup-guide-check-again").unwrap(),
        "disabled"
    ));
    rt.update(|s, _| {
        s.global_setup.probe = Some(|| {
            RECHECKS.fetch_add(1, Ordering::SeqCst);
            Tools {
                rex: true,
                github: true,
            }
        });
    });
    focused_return(&mut rt, "setup-guide-check-again");
    crate::tests::pump(&mut rt, "refreshed guide metadata", |nodes| {
        node(nodes, "setup-guide-issue-github").is_none()
            && node(nodes, "setup-guide-issue-github-auth").is_some()
    });
    assert_eq!(RECHECKS.load(Ordering::SeqCst), 1);
    focused_return(&mut rt, "setup-guide-open-setup");
    assert!(node(&tree(&rt), "setup-guide-popup").is_none());
    assert!(node(&tree(&rt), "setup-readiness").is_some());
    assert_eq!(
        read(&mut rt, |s| s.settings.as_ref().map(Settings::section)),
        Some(Section::Setup)
    );
    rt.update(|s, tx| s.close_settings(tx));
    rt.frame(0.0);
    assert!(has_state(
        &node(&tree(&rt), "setup-guide").unwrap(),
        "focused"
    ));
    assert_eq!(
        node(&tree(&rt), "setup-guide-progress").unwrap()["description"],
        "3/5"
    );
    assert_eq!(RECHECKS.load(Ordering::SeqCst), 1);
}

#[test]
fn guide_shows_only_known_configured_linear_as_an_optional_issue() {
    use crate::settings::setup_action_receipt::{Identity, Source};
    let mut rt = window_sized((960.0, 600.0));
    rt.update(|s, _| {
        let setup = &mut s.global_setup;
        setup.link = HostStatus::Ready;
        setup.settle(
            Instant::now(),
            Some(Tools {
                rex: true,
                github: true,
            }),
        );
        setup.actions.linear = Some((Source::Saved, Identity::Attention));
    });
    rt.frame(0.0);
    assert_eq!(
        node(&tree(&rt), "setup-guide-progress").unwrap()["description"],
        "3/6"
    );
    act(&mut rt, "setup-guide", Action::Click);
    let nodes = tree(&rt);
    let issue = node(&nodes, "setup-guide-issue-linear").unwrap();
    assert!(
        issue["description"]
            .as_str()
            .unwrap()
            .contains("Optional. Linear identity check failed")
    );
    rt.update(|s, _| s.global_setup.actions.linear = Some((Source::None, Identity::Optional)));
    rt.frame(0.0);
    assert!(node(&tree(&rt), "setup-guide-issue-linear").is_none());
    // The open modal intentionally removes its background trigger from AX.
    crate::tests::press(&mut rt, rune::Key::Escape);
    assert!(node(&tree(&rt), "setup-guide-popup").is_none());
    assert_eq!(
        node(&tree(&rt), "setup-guide-progress").unwrap()["description"],
        "3/5"
    );
}

#[test]
fn sidebar_setup_harness_rows_use_owner_profile_and_skill_evidence_without_guessing_auth() {
    use crate::engine::config::{SettingRow, SetupHarnessKind};
    let mut rt = window_sized((960.0, 600.0));
    let row = |key: &str, value: &str| SettingRow {
        key: key.into(),
        value: json!(value),
        source: "global".into(),
        problem: String::new(),
        area: "Burst".into(),
    };
    let rows = |command: &str, model: &str| {
        vec![
            row("burst.default", "primary"),
            row("burst.profiles.primary.agent", "fixture-codex"),
            row("burst.profiles.primary.model", model),
            row("burst.agents.fixture-codex.kind", "codex"),
            row("burst.agents.fixture-codex.cmd", command),
        ]
    };
    rt.update(|s, _| {
        let now = Instant::now();
        s.global_setup.link = HostStatus::Ready;
        s.global_setup.settle(
            now,
            Some(Tools {
                rex: true,
                github: false,
            }),
        );
        let request = s.global_setup.harness.begin(now, false, true);
        s.global_setup
            .harness
            .settings(request, Some(&rows("codex", "model-one")), now);
        s.global_setup
            .harness
            .skills(request, SetupHarnessKind::Codex, Some(true), now);
    });
    rt.frame(0.0);
    assert_eq!(
        node(&tree(&rt), "setup-guide-progress").unwrap()["description"],
        "3/7"
    );
    act(&mut rt, "setup-guide", Action::Click);
    let nodes = tree(&rt);
    assert_eq!(
        node(&nodes, "setup-guide-issue-harness").unwrap()["name"],
        "Default harness (fixture-codex)"
    );
    assert!(
        node(&nodes, "setup-guide-issue-harness").unwrap()["description"]
            .as_str()
            .unwrap()
            .contains("model model-one")
    );
    assert_eq!(
        node(&nodes, "setup-guide-issue-harness-auth").unwrap()["name"],
        "codex authentication"
    );
    assert!(node(&nodes, "setup-guide-issue-skills").is_none());

    rt.update(|s, _| {
        let now = Instant::now();
        let next = s.global_setup.harness.begin(now, true, false);
        s.global_setup
            .harness
            .settings(next, Some(&rows("codex", "model-two")), now);
        s.global_setup
            .harness
            .skills(next - 1, SetupHarnessKind::Codex, Some(true), now);
        s.global_setup
            .harness
            .skills(next, SetupHarnessKind::Codex, Some(false), now);
    });
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert!(
        node(&nodes, "setup-guide-issue-skills").unwrap()["description"]
            .as_str()
            .unwrap()
            .contains("Optional. Not found")
    );
    assert!(
        node(&nodes, "setup-guide-issue-harness").unwrap()["description"]
            .as_str()
            .unwrap()
            .contains("model model-two")
    );
    rt.update(|s, _| {
        let now = Instant::now();
        let next = s.global_setup.harness.begin(now, true, true);
        assert_eq!(
            s.global_setup.harness.settings(
                next,
                Some(&rows("custom-wrapper codex", "model-two")),
                now
            ),
            None
        );
    });
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert_eq!(
        node(&nodes, "setup-guide-issue-harness").unwrap()["name"],
        "Default harness"
    );
    assert!(node(&nodes, "setup-guide-issue-harness-auth").is_none());
    assert!(node(&nodes, "setup-guide-issue-skills").is_none());
}

#[test]
fn optional_reminder_fingerprint_survives_rechecks_and_restores_without_hiding_required_checks() {
    use crate::engine::config::SetupHarnessKind;
    use crate::integrations::setup_read::{
        Authentication, Cli, HarnessCommands, HarnessIdentity, HarnessReadiness,
    };
    use harness::Choice;
    let mut rt = window_sized((960.0, 600.0));
    let dir = std::env::temp_dir().join(format!("rune-setup-reminders-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let file = dir.join("client-settings.json");
    let key = "rex-effort:setup-reminder-dismissed:[\"harness-auth\",\"codex authentication\",\"codex login\"]";
    let forged = "rex-effort:setup-reminder-dismissed:[\"github-auth\",\"GitHub authentication\",\"gh auth login\"]";
    fs::write(
        &file,
        serde_json::json!({(forged):"1", "otherPreference":true}).to_string(),
    )
    .unwrap();
    let prefs = file.clone();
    rt.update(move |s, _| {
        s.appearance.use_saved(prefs);
        s.global_setup.load_reminders(s.appearance.saved());
        s.global_setup.link = HostStatus::Ready;
        s.global_setup.settle(
            Instant::now(),
            Some(Tools {
                rex: true,
                github: false,
            }),
        );
        s.global_setup.harness.choice = Some(Choice {
            profile: "fixture".into(),
            agent: "codex".into(),
            model: Some("one".into()),
            kind: Some(SetupHarnessKind::Codex),
        });
        s.global_setup.harness.skills = Some(false);
        let commands = HarnessCommands {
            harness: "fixed install".into(),
            authentication: Some("codex login".into()),
            skills: Some("fixed skills".into()),
        };
        s.global_setup.harness.identity = Some(HarnessIdentity {
            kind: Some(SetupHarnessKind::Codex),
            commands: Some(commands.clone()),
        });
        s.global_setup.harness.readiness = Some(HarnessReadiness {
            kind: SetupHarnessKind::Codex,
            cli: Cli::Ready("v1.2.3".into()),
            authentication: Authentication::Unknown,
            commands: Some(commands),
        });
    });
    rt.frame(0.0);
    assert_eq!(
        node(&tree(&rt), "setup-guide-progress").unwrap()["description"],
        "3/7"
    );
    act(&mut rt, "setup-guide", Action::Click);
    let nodes = tree(&rt);
    assert!(node(&nodes, "setup-guide-dismiss-github-auth").is_none());
    assert!(
        node(&nodes, "setup-guide-dismiss-harness").is_none(),
        "verified harness is not an issue"
    );
    let dismiss = node(&nodes, "setup-guide-dismiss-harness-auth").unwrap();
    assert_eq!(dismiss["role"], "button");
    assert_eq!(dismiss["name"], "Dismiss reminder: codex authentication");
    assert!(
        dismiss["description"]
            .as_str()
            .unwrap()
            .contains("Restore it in Settings")
    );
    rt.settle_all();
    rt.frame(0.0);
    let dismiss_rect = rect(&rt, "setup-guide-dismiss-harness-auth");
    let issue_rect = rect(&rt, "setup-guide-issue-harness-auth");
    assert_eq!(issue_rect[3], 41.0, "divider follows the 40pt compact row");
    assert_eq!(dismiss_rect[1] - issue_rect[1], 6.0);
    assert_eq!(dismiss_rect[3], 28.0);
    assert!(
        (65.0..=70.0).contains(&dismiss_rect[2]),
        "compact reminder uses the same readable button typography as Check again: {dismiss_rect:?}"
    );
    focused_return(&mut rt, "setup-guide-dismiss-harness-auth");
    let nodes = tree(&rt);
    assert!(node(&nodes, "setup-guide-issue-harness-auth").is_none());
    assert!(has_state(
        &node(&nodes, "setup-guide-open-setup").unwrap(),
        "focused"
    ));
    assert!(node(&nodes, "setup-guide-issue-github-auth").is_some());
    // The popup is modal, so its background progress indicator is AX-hidden.
    crate::tests::press(&mut rt, rune::Key::Escape);
    assert!(has_state(
        &node(&tree(&rt), "setup-guide").unwrap(),
        "focused"
    ));
    assert_eq!(
        node(&tree(&rt), "setup-guide-progress").unwrap()["description"],
        "3/6 · Optional reminders dismissed"
    );
    rt.settle_all();
    rt.frame(0.0);
    assert_eq!(
        rect(&rt, "setup-guide")[3],
        64.0,
        "the additional 16pt status line has a 4pt gap above it"
    );
    focused_return(&mut rt, "setup-guide");
    let saved: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    assert_eq!(saved[key], "1");
    assert_eq!(saved["otherPreference"], true);
    rt.update(move |s, _| {
        s.global_setup.load_reminders(&saved);
        s.global_setup.harness.choice.as_mut().unwrap().model = Some("two".into());
        // After a relaunch the read-only action identity is available before any account probe.
        s.global_setup.harness.readiness = None;
    });
    rt.frame(0.0);
    assert!(
        node(&tree(&rt), "setup-guide-issue-harness-auth").is_none(),
        "same exact action across model change"
    );
    rt.update(|s, _| {
        s.global_setup
            .harness
            .identity
            .as_mut()
            .unwrap()
            .commands
            .as_mut()
            .unwrap()
            .authentication = Some("different fixed action".into())
    });
    rt.frame(0.0);
    assert!(node(&tree(&rt), "setup-guide-issue-harness-auth").is_some());
    rt.update(|s, _| {
        s.global_setup
            .harness
            .identity
            .as_mut()
            .unwrap()
            .commands
            .as_mut()
            .unwrap()
            .authentication = Some("codex login".into())
    });
    rt.frame(0.0);
    act(&mut rt, "setup-guide-open-setup", Action::Click);
    let show = node(&tree(&rt), "setup-show-reminder-harness-auth").unwrap();
    assert_eq!(show["name"], "Show reminder: codex authentication");
    rt.settle_all();
    rt.frame(0.0);
    let show_rect = rect(&rt, "setup-show-reminder-harness-auth");
    assert_eq!(show_rect[3], 28.0);
    assert!(
        (111.0..=119.0).contains(&show_rect[2]),
        "full Setup restore uses the same compact button type: {show_rect:?}"
    );
    focused_return(&mut rt, "setup-show-reminder-harness-auth");
    assert!(node(&tree(&rt), "setup-show-reminder-harness-auth").is_none());
    assert!(has_state(
        &node(&tree(&rt), "settings-section-setup").unwrap(),
        "focused"
    ));
    let saved: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    assert!(saved.get(key).is_none());
    assert_eq!(saved["otherPreference"], true);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn custom_harness_reminder_can_use_fixed_settings_identity_without_inventing_auth_or_skill_checks()
{
    use crate::integrations::setup_read::{HarnessCommands, HarnessIdentity};
    use harness::Choice;
    let mut rt = window_sized((960.0, 600.0));
    rt.update(|s, _| {
        s.global_setup.link = HostStatus::Ready;
        s.global_setup.settle(
            Instant::now(),
            Some(Tools {
                rex: true,
                github: false,
            }),
        );
        s.global_setup.harness.choice = Some(Choice {
            profile: "fixture".into(),
            agent: "wrapper".into(),
            model: None,
            kind: None,
        });
    });
    rt.frame(0.0);
    act(&mut rt, "setup-guide", Action::Click);
    assert!(node(&tree(&rt), "setup-guide-dismiss-harness").is_none());
    rt.update(|s, _| {
        s.global_setup.harness.identity = Some(HarnessIdentity {
            kind: None,
            commands: Some(HarnessCommands {
                harness: "fixed settings action".into(),
                authentication: None,
                skills: None,
            }),
        });
    });
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert!(node(&nodes, "setup-guide-issue-harness-auth").is_none());
    assert!(node(&nodes, "setup-guide-issue-skills").is_none());
    assert_eq!(
        node(&nodes, "setup-guide-dismiss-harness").unwrap()["name"],
        "Dismiss reminder: Default harness"
    );
    focused_return(&mut rt, "setup-guide-dismiss-harness");
    let nodes = tree(&rt);
    assert!(node(&nodes, "setup-guide-issue-harness").is_none());
    crate::tests::press(&mut rt, rune::Key::Escape);
    assert!(has_state(
        &node(&tree(&rt), "setup-guide").unwrap(),
        "focused"
    ));
    assert_eq!(
        node(&tree(&rt), "setup-guide-progress").unwrap()["description"],
        "2/4 · Optional reminders dismissed"
    );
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

    focused_return(&mut rt, "setup-view-incidents");
    let nodes = tree(&rt);
    assert!(has_state(
        &node(&nodes, "setup-view-incidents").unwrap(),
        "expanded"
    ));
    assert!(node(&nodes, "setup-incidents-unavailable").is_some());
    focused_return(&mut rt, "setup-view-incidents");
    assert!(node(&tree(&rt), "setup-incidents-unavailable").is_none());
}

#[test]
fn live_sidebar_reads_and_refreshes_setup_without_opening_settings() {
    use crate::settings::setup_action_receipt::{Identity, Source};

    let dir = std::env::temp_dir().join(format!("rune-setup-automatic-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let runtime = dir.join("runtime");
    fs::write(&runtime, "#!/bin/sh\nexec python3 \"$1\"\n").unwrap();
    fs::set_permissions(&runtime, fs::Permissions::from_mode(0o700)).unwrap();
    let read_script = dir.join("setup-read-helper.js");
    fs::write(
        &read_script,
        include_str!("../../../../tests/fixtures/rune/setup/helper-process.py"),
    )
    .unwrap();
    fs::write(dir.join("mode"), "ready").unwrap();
    let action_script = dir.join("setup-action-helper.js");
    fs::write(
        &action_script,
        include_str!("../../../../tests/fixtures/rune/settings/setup-action-process.py"),
    )
    .unwrap();
    let mut rt = window_sized((960.0, 600.0));
    rt.update(|s, _| {
        let state = &mut s.global_setup;
        state.probe = Some(|| Tools {
            rex: true,
            github: true,
        });
        state.link = HostStatus::Ready;
        state.next_refresh = Some(Instant::now());
        let read_runtime = runtime.clone();
        state.github_find = Some(Box::new(move || Found::Helper {
            runtime: read_runtime.clone(),
            script: read_script.clone(),
        }));
        state.github_wake = Some(Arc::new(|| {}));
        state.actions.inject(
            move || Found::Helper {
                runtime: runtime.clone(),
                script: action_script.clone(),
            },
            Arc::new(|| {}),
        );
    });
    crate::tests::pump(&mut rt, "startup account readiness", |nodes| {
        node(nodes, "setup-guide-progress").is_some_and(|n| n["description"] == "4/5")
    });
    let deadline = Instant::now() + Duration::from_secs(5);
    while !crate::tests::read(&mut rt, |s| {
        s.global_setup.actions.linear == Some((Source::None, Identity::Optional))
            && !s.global_setup.actions.client.ready()
    }) {
        assert!(
            Instant::now() < deadline,
            "startup Linear status never settled"
        );
        std::thread::yield_now();
    }
    rt.update(|s, _| {
        let state = &mut s.global_setup;
        // Simulate the next scheduled refresh after the external Rex install changed.
        state.probe = Some(|| Tools {
            rex: false,
            github: true,
        });
        state.next_refresh = Some(Instant::now() - Duration::from_secs(1));
    });
    crate::tests::pump(&mut rt, "sidebar progress updates automatically", |nodes| {
        node(nodes, "setup-guide-progress").is_some_and(|n| n["description"] == "3/5")
            && fs::read_to_string(dir.join("calls.txt"))
                .is_ok_and(|v| v == "hello\nlinear.status\nhello\nlinear.status\n")
            && fs::read_to_string(dir.join("requests.jsonl")).is_ok_and(|v| v.lines().count() == 4)
    });
    assert_eq!(
        crate::tests::read(&mut rt, |s| s.global_setup.actions.linear),
        Some((Source::None, Identity::Optional))
    );
    drop(rt);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn check_again_alone_reads_github_and_preserves_local_setup_on_close() {
    use crate::integrations::setup_read::Authentication;

    let dir = std::env::temp_dir().join(format!("rune-setup-github-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let runtime = dir.join("runtime");
    let script = dir.join("setup-read-helper.js");
    fs::write(
        &runtime,
        "#!/bin/sh\n[ \"$ELECTRON_RUN_AS_NODE\" = 1 ] || exit 91\nexec python3 \"$1\"\n",
    )
    .unwrap();
    fs::set_permissions(&runtime, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(
        &script,
        include_str!("../../../../tests/fixtures/rune/setup/helper-process.py"),
    )
    .unwrap();
    fs::write(dir.join("mode"), "ready").unwrap();

    let (wake, ready) = mpsc::channel();
    let mut rt = window_sized((1280.0, 820.0));
    rt.update(|s, tx| {
        let state = &mut s.global_setup;
        state.probe = Some(|| Tools {
            rex: true,
            github: true,
        });
        state.github_find = Some(Box::new(move || Found::Helper {
            runtime: runtime.clone(),
            script: script.clone(),
        }));
        state.github_wake = Some(Arc::new(move || {
            let _ = wake.send(());
        }));
        state.settle(
            Instant::now(),
            Some(Tools {
                rex: true,
                github: true,
            }),
        );
        s.open_settings("settings", tx);
    });
    rt.frame(0.0);
    act(&mut rt, "settings-section-setup", Action::Click);
    assert!(
        !dir.join("requests.jsonl").exists(),
        "opening made an account read"
    );
    assert!(
        node(&tree(&rt), "setup-status-github-auth").unwrap()["description"]
            .as_str()
            .unwrap()
            .starts_with("Needs setup")
    );

    act(&mut rt, "setup-check-again", Action::Click);
    let start = Instant::now();
    loop {
        rt.frame(0.0);
        if node(&tree(&rt), "setup-status-github-auth").unwrap()["description"]
            .as_str()
            .unwrap()
            .starts_with("Active account · API identity verified")
        {
            break;
        }
        ready
            .recv_timeout(Duration::from_secs(5).saturating_sub(start.elapsed()))
            .unwrap();
    }
    let nodes = tree(&rt);
    let cli = node(&nodes, "setup-status-github").unwrap();
    assert!(cli["description"].as_str().unwrap().starts_with("v2.74.1"));
    let auth = node(&nodes, "setup-status-github-auth").unwrap();
    assert!(
        auth["description"]
            .as_str()
            .unwrap()
            .contains("Repository permissions are not checked")
    );
    assert!(!format!("{nodes:?}").contains("PRIVATE_FIXTURE"));
    let requests = fs::read_to_string(dir.join("requests.jsonl")).unwrap();
    assert_eq!(requests.lines().count(), 2);
    assert!(requests.contains("\"op\": \"hello\""));
    assert!(requests.contains("\"op\": \"github\""));

    // A refresh waiting on the helper retains prior evidence. Leaving the actual
    // Setup section tears down that process, and reopening performs no account read.
    fs::write(dir.join("mode"), "hang-read").unwrap();
    rt.update(|s, _| {
        let state = &mut s.global_setup;
        assert_eq!(
            state.github.state().result.as_ref().unwrap().authentication,
            Authentication::Ready
        );
        state.load = None;
    });
    rt.frame(0.0);
    act(&mut rt, "setup-check-again", Action::Click);
    assert!(node(&tree(&rt), "setup-checking").is_some());
    let start = Instant::now();
    loop {
        rt.frame(0.0);
        let count = fs::read_to_string(dir.join("requests.jsonl"))
            .unwrap()
            .lines()
            .count();
        if count == 4 {
            break;
        }
        ready
            .recv_timeout(Duration::from_secs(5).saturating_sub(start.elapsed()))
            .unwrap();
    }
    act(&mut rt, "settings-section-appearance", Action::Click);
    rt.update(|s, _| assert!(s.global_setup.github.state().deadline().is_none()));
    act(&mut rt, "settings-section-setup", Action::Click);
    assert_eq!(
        fs::read_to_string(dir.join("requests.jsonl"))
            .unwrap()
            .lines()
            .count(),
        4
    );
    let auth = node(&tree(&rt), "setup-status-github-auth").unwrap();
    assert!(
        auth["description"]
            .as_str()
            .unwrap()
            .starts_with("Active account · API identity verified")
    );
    drop(rt);
    fs::remove_dir_all(dir).unwrap();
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

#[test]
fn actual_setup_controls_use_private_action_pipe_and_clear_the_secure_draft() {
    use crate::engine::config::SetupHarnessKind;
    use crate::settings::setup_action_receipt::{Identity, Source};
    use crate::settings::setup_actions::SavedKey;
    const CANDIDATE: &str = "fixture-credential-never-record";
    let dir = std::env::temp_dir().join(format!("rune-setup-actions-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let runtime = dir.join("runtime");
    let script = dir.join("setup-action-helper.js");
    fs::write(
        &runtime,
        "#!/bin/sh\n[ \"$ELECTRON_RUN_AS_NODE\" = 1 ] || exit 91\nexec python3 \"$1\"\n",
    )
    .unwrap();
    fs::set_permissions(&runtime, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(
        &script,
        include_str!("../../../../tests/fixtures/rune/settings/setup-action-process.py"),
    )
    .unwrap();

    let mut rt = window_sized((1280.0, 720.0));
    rt.update(|s, _| {
        let state = &mut s.global_setup;
        state.probe = Some(|| Tools {
            rex: true,
            github: true,
        });
        state.settle(
            Instant::now(),
            Some(Tools {
                rex: true,
                github: true,
            }),
        );
        state.harness.choice = Some(harness::Choice {
            profile: "fixture".into(),
            agent: "fixture-codex".into(),
            model: None,
            kind: Some(SetupHarnessKind::Codex),
        });
        state.harness.skills = Some(true);
        state.actions.inject(
            move || Found::Helper {
                runtime: runtime.clone(),
                script: script.clone(),
            },
            Arc::new(|| {}),
        );
    });
    rt.frame(0.0);

    // A real subprocess, always using the fixture. Poll only until the matching
    // receipt repaints the actual Setup view.
    macro_rules! until {
        ($condition:expr) => {{
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                rt.frame(0.016);
                if $condition {
                    break;
                }
                assert!(Instant::now() < deadline);
                std::thread::sleep(Duration::from_millis(10));
            }
        }};
    }
    // Optional harness and GitHub readiness do not start the credential action
    // helper in the compact guide. Only full Setup owns the secure editor.
    focused_return(&mut rt, "setup-guide");
    assert!(!dir.join("calls.txt").exists());
    focused_return(&mut rt, "setup-guide-check-again");
    until!(node(&tree(&rt), "setup-guide-check-again").is_some_and(|n| !has_state(&n, "disabled")));
    assert!(!dir.join("calls.txt").exists());
    focused_return(&mut rt, "setup-guide-open-setup");
    assert!(node(&tree(&rt), "setup-guide-popup").is_none());
    until!(node(&tree(&rt), "setup-linear-key").is_some());
    let nodes = tree(&rt);
    assert!(node(&nodes, "setup-status-harness-auth").is_some());
    assert!(node(&nodes, "setup-status-skills").is_some());
    assert!(node(&nodes, "setup-terminal-preview-harness").is_some());
    assert!(node(&nodes, "setup-terminal-preview-harness-auth").is_none());
    assert!(node(&nodes, "setup-terminal-preview-skills").is_none());
    let field = rect(&rt, "setup-linear-key");
    let save = rect(&rt, "setup-linear-save-key");
    let remove = rect(&rt, "setup-linear-remove-key");
    // The visible Electron Input control includes its 1pt border on both sides.
    assert_eq!([field[1], field[3]], [save[1], 32.0]);
    assert_eq!(save[3], 32.0);
    assert_eq!([remove[1], remove[3]], [save[1], save[3]]);
    let description = rt
        .elements()
        .into_iter()
        .find(|element| {
            element
                .text
                .as_deref()
                .is_some_and(|text| text.starts_with("Enter a key from Linear"))
        })
        .unwrap()
        .rect;
    assert_eq!(
        rect(&rt, "setup-linear-actions")[1],
        description[1] + description[3],
        "form begins immediately after the description"
    );
    assert_eq!(
        fs::read_to_string(dir.join("calls.txt")).unwrap(),
        "hello\n"
    );
    focused_return(&mut rt, "setup-check-again");
    until!(
        node(&tree(&rt), "setup-status-linear").unwrap()["description"]
            .as_str()
            .unwrap()
            .contains("No key configured")
    );
    rt.update(|s, _| {
        s.global_setup
            .actions
            .client
            .keys()
            .draft()
            .replace_str(CANDIDATE);
    });
    rt.frame(0.0);
    assert!(!format!("{:?}", tree(&rt)).contains(CANDIDATE));
    focused_return(&mut rt, "setup-linear-key");
    assert!(has_state(
        &node(&tree(&rt), "setup-linear-key").unwrap(),
        "focused"
    ));
    rt.update(|s, _| {
        assert_eq!(
            s.global_setup.actions.client.keys().draft().len(),
            CANDIDATE.len()
        );
    });
    assert_eq!(
        fs::read_to_string(dir.join("calls.txt")).unwrap(),
        "hello\nlinear.status\n"
    );
    for dark in [false, true] {
        use crate::settings::appearance::Mode;
        rt.update(|s, _| s.appearance.prefs.mode = if dark { Mode::Dark } else { Mode::Light });
        rt.frame(0.0);
        act(&mut rt, "setup-linear-save-key", Action::Focus);
        let palette = crate::theme::Palette::new(dark);
        let elements = rt.elements();
        let find = |key| {
            elements
                .iter()
                .find(|element| element.key.as_deref() == Some(key))
                .unwrap()
        };
        let save = find("setup-linear-save-key");
        assert!(save.focused && !save.disabled);
        assert_eq!(save.fill, palette.fg);
        assert_eq!(save.border_color, Some(palette.fg));
        let field_fill = if dark {
            palette.input.alpha(palette.input.a * 0.32)
        } else {
            palette.bg
        };
        assert_eq!(find("setup-linear-key").fill, field_fill);
    }
    focused_return(&mut rt, "setup-linear-save-key");
    until!(node(&tree(&rt), "setup-linear-refresh").is_some());
    rt.update(|s, _| {
        assert!(s.global_setup.actions.client.keys().draft().is_empty());
        assert_eq!(
            s.global_setup.actions.client.editor().saved(),
            SavedKey::Saved
        );
        assert_eq!(
            s.global_setup.actions.linear,
            Some((Source::Saved, Identity::Ready))
        );
    });
    focused_return(&mut rt, "setup-linear-refresh");
    until!(node(&tree(&rt), "setup-linear-refresh").is_none());

    let github_auth_before = rect(&rt, "setup-status-github-auth")[3];
    focused_return(&mut rt, "setup-terminal-preview-github-auth");
    until!(node(&tree(&rt), "setup-terminal-confirm").is_some_and(|n| !has_state(&n, "disabled")));
    assert!(has_state(
        &node(&tree(&rt), "setup-terminal-cancel").unwrap(),
        "focused"
    ));
    until!({
        let viewport = rect(&rt, "settings-scroll");
        let confirmation = rect(&rt, "setup-terminal-confirmation");
        confirmation[1] >= viewport[1] - 0.1
            && confirmation[1] + confirmation[3] <= viewport[1] + viewport[3] + 0.1
    });
    focused_return(&mut rt, "setup-terminal-cancel");
    assert!(node(&tree(&rt), "setup-terminal-confirm").is_none());
    assert!(has_state(
        &node(&tree(&rt), "setup-terminal-preview-github-auth").unwrap(),
        "focused"
    ));
    focused_return(&mut rt, "setup-terminal-preview-github-auth");
    until!(node(&tree(&rt), "setup-terminal-confirm").is_some_and(|n| !has_state(&n, "disabled")));
    focused_return(&mut rt, "setup-terminal-confirm");
    until!(
        node(&tree(&rt), "setup-terminal-status-github-auth").is_some_and(|n| n["name"]
            .as_str()
            .is_some_and(|name| name.contains("Opened in Terminal")))
    );
    rt.settle_all();
    rt.frame(0.0);
    let notice = rect(&rt, "setup-terminal-status-github-auth");
    let github_auth = rect(&rt, "setup-status-github-auth");
    assert_eq!(
        github_auth[3] - github_auth_before,
        16.0,
        "terminal success adds one inline XS row"
    );
    assert_eq!(notice[0], github_auth[0] + 24.0);
    assert_eq!(notice[3], 16.0);
    assert!(
        node(&tree(&rt), "setup-action-status").is_some(),
        "a terminal action preserves the credential status"
    );
    // Wait for the one fake opener receipt before requesting removal.
    until!(node(&tree(&rt), "setup-linear-remove-key").is_some_and(|n| !has_state(&n, "disabled")));
    act(&mut rt, "setup-linear-remove-key", Action::Focus);
    rt.settle_all();
    rt.frame(0.0);
    let removal_scroll = rt.scroll_offset_f64("settings-scroll").unwrap();
    focused_return(&mut rt, "setup-linear-remove-key");
    assert!(has_state(
        &node(&tree(&rt), "setup-linear-cancel-remove").unwrap(),
        "focused"
    ));
    until!({
        let viewport = rect(&rt, "settings-scroll");
        let confirmation = rect(&rt, "setup-linear-removal-confirmation");
        confirmation[1] >= viewport[1] - 0.1
            && confirmation[1] + confirmation[3] <= viewport[1] + viewport[3] + 0.1
    });
    focused_return(&mut rt, "setup-linear-cancel-remove");
    assert!(has_state(
        &node(&tree(&rt), "setup-linear-remove-key").unwrap(),
        "focused"
    ));
    rt.settle_all();
    rt.frame(0.0);
    assert!(
        (rt.scroll_offset_f64("settings-scroll").unwrap().1 - removal_scroll.1).abs() < 1.0,
        "cancel restores the user's scroll"
    );
    focused_return(&mut rt, "setup-linear-remove-key");
    focused_return(&mut rt, "setup-linear-confirm-remove");
    until!(
        node(&tree(&rt), "setup-status-linear").unwrap()["description"]
            .as_str()
            .unwrap()
            .contains("Saved key removed")
    );
    rt.settle_all();
    rt.frame(0.0);
    assert!(
        (rt.scroll_offset_f64("settings-scroll").unwrap().1 - removal_scroll.1).abs() < 1.0,
        "confirmed removal restores the user's scroll"
    );
    assert!(
        node(&tree(&rt), "setup-terminal-status-github-auth").is_some(),
        "removal preserves the other row's Terminal notice"
    );
    assert!(
        node(&tree(&rt), "setup-action-status").is_some(),
        "the credential removal has its own status"
    );
    act(&mut rt, "settings-section-appearance", Action::Click);
    assert_eq!(
        fs::read_to_string(dir.join("calls.txt")).unwrap(),
        "hello\nlinear.status\nlinear.save\nlinear.refresh\nterminal.preview\nterminal.preview\nterminal.open\nlinear.remove\n"
    );
    assert!(!format!("{:?}", tree(&rt)).contains(CANDIDATE));
    drop(rt);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn verified_harness_terminal_routes_require_a_current_owner_and_explicit_confirmation() {
    use crate::engine::config::SettingRow;
    use crate::integrations::setup_read::{HarnessCommands, HarnessIdentity};
    let dir =
        std::env::temp_dir().join(format!("rune-setup-harness-actions-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let runtime = dir.join("runtime");
    let script = dir.join("setup-action-helper.js");
    fs::write(
        &runtime,
        "#!/bin/sh\n[ \"$ELECTRON_RUN_AS_NODE\" = 1 ] || exit 91\nexec python3 \"$1\"\n",
    )
    .unwrap();
    fs::set_permissions(&runtime, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(
        &script,
        include_str!("../../../../tests/fixtures/rune/settings/setup-action-process.py"),
    )
    .unwrap();
    let seed = |s: &mut Shell, now: Instant, model: &str, command: &str| {
        let state = &mut s.global_setup;
        let row = |key: &str, value: &str| SettingRow {
            key: key.into(),
            value: value.into(),
            source: "global".into(),
            problem: String::new(),
            area: "Burst".into(),
        };
        let settings = [
            row("burst.default", "primary"),
            row("burst.profiles.primary.agent", "fixture-codex"),
            row("burst.profiles.primary.model", model),
            row("burst.agents.fixture-codex.kind", "codex"),
            row("burst.agents.fixture-codex.cmd", command),
        ];
        state.link = HostStatus::Ready;
        let generation = state.harness.begin(now, false, true);
        let kind = state.harness.settings(generation, Some(&settings), now);
        if let Some(kind) = kind {
            state.harness.skills(generation, kind, Some(false), now);
        }
        state.harness.identity = Some(HarnessIdentity {
            kind,
            commands: Some(HarnessCommands {
                harness: "fixed install".into(),
                authentication: Some("codex login".into()),
                skills: Some("fixed synthetic skill".into()),
            }),
        });
    };
    let mut rt = window_sized((1280.0, 900.0));
    rt.update(|s, _| {
        let state = &mut s.global_setup;
        state.settle(
            Instant::now(),
            Some(Tools {
                rex: true,
                github: true,
            }),
        );
        state.actions.inject(
            move || Found::Helper {
                runtime: runtime.clone(),
                script: script.clone(),
            },
            Arc::new(|| {}),
        );
        seed(s, Instant::now(), "one", "codex");
    });
    rt.frame(0.0);
    focused_return(&mut rt, "setup-guide");
    let compact = node(&tree(&rt), "setup-guide-terminal-preview-harness-auth").unwrap();
    assert_eq!(compact["role"], "button");
    assert!(compact["description"].as_str().unwrap().contains("Review"));
    assert!(node(&tree(&rt), "setup-guide-terminal-preview-skills").is_some());
    assert!(
        !dir.join("calls.txt").exists(),
        "opening the compact guide starts no action helper"
    );
    focused_return(&mut rt, "setup-guide-terminal-preview-harness-auth");
    crate::tests::pump(&mut rt, "verified full Setup actions", |nodes| {
        node(nodes, "setup-terminal-preview-harness-auth")
            .is_some_and(|n| !has_state(&n, "disabled"))
    });
    assert!(node(&tree(&rt), "setup-guide-popup").is_none());
    assert!(node(&tree(&rt), "setup-terminal-preview-skills").is_some());
    assert!(
        fs::read_to_string(dir.join("calls.txt"))
            .unwrap()
            .lines()
            .all(|op| op == "hello"),
        "compact route only reveals the full Preview control"
    );
    focused_return(&mut rt, "setup-terminal-preview-harness-auth");
    crate::tests::pump(&mut rt, "auth preview", |nodes| {
        node(nodes, "setup-terminal-confirm").is_some_and(|n| !has_state(&n, "disabled"))
    });
    assert!(
        !fs::read_to_string(dir.join("calls.txt"))
            .unwrap()
            .contains("terminal.open")
    );
    rt.update(|s, tx| {
        s.global_setup.harness.choice.as_mut().unwrap().model = Some("two".into());
        s.poll_global_setup(tx);
    });
    rt.frame(0.0);
    assert!(
        node(&tree(&rt), "setup-terminal-confirm").is_none(),
        "changed profile retires the pending preview"
    );
    assert!(
        !fs::read_to_string(dir.join("calls.txt"))
            .unwrap()
            .contains("terminal.open")
    );
    rt.update(|s, _| seed(s, Instant::now(), "two", "codex"));
    rt.frame(0.0);
    focused_return(&mut rt, "setup-terminal-preview-skills");
    crate::tests::pump(&mut rt, "skills preview", |nodes| {
        node(nodes, "setup-terminal-confirm").is_some_and(|n| !has_state(&n, "disabled"))
    });
    rt.update(|s, tx| {
        s.global_setup_update(&Update::Host {
            host: "local".into(),
            status: HostStatus::Disconnected,
        });
        s.poll_global_setup(tx);
    });
    rt.frame(0.0);
    assert!(node(&tree(&rt), "setup-terminal-confirm").is_none());
    assert!(node(&tree(&rt), "setup-terminal-preview-skills").is_none());
    assert!(
        !fs::read_to_string(dir.join("calls.txt"))
            .unwrap()
            .contains("terminal.open")
    );
    rt.update(|s, _| seed(s, Instant::now() - Duration::from_secs(61), "two", "codex"));
    rt.frame(0.0);
    assert!(node(&tree(&rt), "setup-terminal-preview-harness-auth").is_none());
    rt.update(|s, _| seed(s, Instant::now(), "two", "env codex"));
    rt.frame(0.0);
    assert!(node(&tree(&rt), "setup-terminal-preview-skills").is_none());
    rt.update(|s, _| seed(s, Instant::now(), "two", "codex"));
    rt.frame(0.0);
    focused_return(&mut rt, "setup-terminal-preview-skills");
    crate::tests::pump(&mut rt, "current skills preview", |nodes| {
        node(nodes, "setup-terminal-confirm").is_some_and(|n| !has_state(&n, "disabled"))
    });
    assert!(
        !fs::read_to_string(dir.join("calls.txt"))
            .unwrap()
            .contains("terminal.open")
    );
    focused_return(&mut rt, "setup-terminal-confirm");
    crate::tests::pump(&mut rt, "one confirmed fake opener", |nodes| {
        node(nodes, "setup-terminal-status-skills").is_some_and(|n| {
            n["name"]
                .as_str()
                .is_some_and(|text| text.contains("Opened in Terminal"))
        })
    });
    assert_eq!(
        fs::read_to_string(dir.join("calls.txt"))
            .unwrap()
            .lines()
            .filter(|op| *op == "terminal.open")
            .count(),
        1
    );
    assert_eq!(
        fs::read_to_string(dir.join("terminal-actions.txt")).unwrap(),
        "harness-auth\nskills\nskills\n"
    );
    drop(rt);
    fs::remove_dir_all(dir).unwrap();
}
