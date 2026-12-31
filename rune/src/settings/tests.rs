//! The commit-on-blur rules as `useCommitOnBlur` has them, then the Settings page in the window
//! against two stand-in hosts (`tests/fixtures/rune/settings/settings-relay.py`), driven by
//! accessibility ID as an agent would.

use rune::a11y::{Action, ActionData};
use rune::{Key, Runtime};
use serde_json::Value;

use super::*;
use crate::tests::{act, has_state, node, press, pump, read, rect, tree, window_sized};

/// Types `text` into the field as a person would after focusing it.
fn typed(field: &mut Field, text: &str) {
    field.edit = TextEdit::new(text);
}

#[test]
fn a_field_commits_its_edit_on_leaving_it() {
    let mut f = Field::default();
    assert_eq!(f.saved("2"), None);
    assert_eq!(f.edit.text, "2");
    f.focus("2");
    typed(&mut f, "9");
    assert_eq!(f.blur("2"), Some("9".into()));
    // Unchanged, or typed back to the saved value: nothing is written.
    f.focus("2");
    assert_eq!(f.blur("2"), None);
    f.focus("2");
    typed(&mut f, "4");
    typed(&mut f, "2");
    assert_eq!(f.blur("2"), None);
}

#[test]
fn a_focused_field_with_no_edit_follows_a_value_saved_elsewhere() {
    let mut f = Field::default();
    f.focus("2");
    assert_eq!(f.saved("3"), None);
    assert_eq!(f.edit.text, "3");
    assert_eq!(f.elsewhere("3"), None);
    // Return writes nothing back.
    assert_eq!(f.submit("3"), None);
}

/// EFT-331, as `config-sync.test.mjs` replays it against Electron.
#[test]
fn leaving_a_field_changed_elsewhere_writes_nothing() {
    let mut f = Field::default();
    f.saved("9");
    f.focus("9");
    typed(&mut f, "5");
    assert_eq!(f.saved("3"), None, "another client saved 3");
    assert_eq!(f.elsewhere("3"), Some("3"));
    assert_eq!(f.blur("3"), None, "Tab writes nothing");
    assert_eq!(f.edit.text, "5", "the draft is kept");
    assert_eq!(f.elsewhere("3"), Some("3"), "and so is the notice");
    // Coming back keeps the draft and what it was based on; Return chooses it.
    f.focus("3");
    assert_eq!(f.elsewhere("3"), Some("3"));
    assert_eq!(f.submit("3"), Some("5".into()));

    // Escape takes the newer value and writes nothing, also after leaving and coming back.
    f.saved("5");
    f.focus("5");
    typed(&mut f, "7");
    f.saved("6");
    assert!(f.escape("6"));
    assert_eq!(f.edit.text, "6");
    assert_eq!(f.blur("6"), None);
    assert!(!f.escape("6"), "nothing is left to discard");

    // A conflict that clears while the field is not focused commits the draft, as leaving would.
    f.saved("8");
    f.focus("8");
    typed(&mut f, "4");
    f.saved("1");
    assert_eq!(f.blur("1"), None);
    assert_eq!(f.saved("8"), Some("4".into()));
}

#[test]
fn checkout_caps_are_refused_as_the_renderer_refuses_them() {
    for ok in ["", " ", "0", "3", " 12 ", "9007199254740991"] {
        assert_eq!(cap_problem(ok), None, "{ok:?}");
    }
    let fix = "Enter 1 or more, or 0 for no cap. Not saved.";
    for (typed, why) in [
        ("-1", "-1 is below 0."),
        ("1.5", "1.5 is not a whole number."),
        ("9007199254740992", "9007199254740992 is too large."),
        ("abc", "abc has characters other than digits."),
        ("+3", "+3 has characters other than digits."),
        ("1e20", "1e20 has characters other than digits."),
        (".", ". has characters other than digits."),
    ] {
        assert_eq!(
            cap_problem(typed),
            Some(format!("{why} {fix}")),
            "{typed:?}"
        );
    }
    assert!(
        cap_problem(&"x".repeat(30))
            .unwrap()
            .starts_with(&format!("{}…", "x".repeat(24)))
    );
}

#[test]
fn a_project_name_needs_text_and_fits_the_limit() {
    assert_eq!(name_problem(" "), Some("Enter a project name.".into()));
    assert_eq!(name_problem(&"n".repeat(128)), None);
    assert_eq!(
        name_problem(&"n".repeat(129)),
        Some("Use 128 characters or fewer (now 129).".into())
    );
}

fn project(name: &str, revision: Option<&str>) -> Project {
    Project {
        name: name.into(),
        root: "/work".into(),
        host: "local".into(),
        folders: vec![],
        revision: revision.map(str::to_owned),
    }
}

/// EFT-290: an edited form is never silently replaced by, or saved over, a newer setup.
#[test]
fn a_setup_saved_elsewhere_under_an_edit_asks_before_replacing_it() {
    let mut setup = Setup::default();
    setup.read(project("A", Some("r1")));
    setup.name = TextEdit::new("B");
    setup.read(project("C", Some("r2")));
    assert_eq!(setup.name.text, "B", "the edit stays");
    assert!(setup.changed_elsewhere());
    setup.keep_edits();
    assert!(!setup.changed_elsewhere());
    assert_eq!(
        setup.baseline.as_ref().unwrap().revision.as_deref(),
        Some("r2")
    );

    setup.read(project("D", Some("r3")));
    setup.take_saved();
    assert_eq!(setup.name.text, "D");
    assert!(!setup.dirty());

    // An engine from before EFT-290 sends no revision: nothing to compare.
    let mut old = Setup::default();
    old.read(project("A", None));
    old.name = TextEdit::new("B");
    old.read(project("C", None));
    assert!(!old.changed_elsewhere());
}

// ---- The window --------------------------------------------------------------------------

const RELAY: &str = include_str!("../../../tests/fixtures/rune/settings/settings-relay.py");

fn requests(log: &std::path::Path) -> Vec<(String, String, Value)> {
    std::fs::read_to_string(log)
        .unwrap_or_default()
        .lines()
        .map(|line| {
            let mut parts = line.splitn(3, ' ');
            let (host, op) = (parts.next().unwrap(), parts.next().unwrap());
            let params = serde_json::from_str(parts.next().unwrap()).unwrap();
            (host.to_owned(), op.to_owned(), params)
        })
        .collect()
}

fn writes(log: &std::path::Path) -> Vec<(String, String, Value)> {
    requests(log)
        .into_iter()
        .filter(|(_, op, _)| op.contains('.') && op != "project.config")
        .collect()
}

/// Another client saves on `host` (Electron, in the replay this follows).
fn elsewhere(log: &std::path::Path, host: &str, change: Value) {
    let staged = format!("{}.{host}.elsewhere", log.display());
    std::fs::write(format!("{staged}.tmp"), change.to_string()).unwrap();
    std::fs::rename(format!("{staged}.tmp"), staged).unwrap();
}

fn set_value(rt: &mut Runtime<Shell>, key: &str, value: &str) {
    assert!(
        rt.accessibility_action(key, Action::SetValue, Some(ActionData::Value(value.into()))),
        "{key} refused SetValue"
    );
    rt.frame(0.0);
}

fn value(nodes: &[Value], key: &str) -> String {
    node(nodes, key).expect(key)["value"]
        .as_str()
        .unwrap_or_default()
        .to_owned()
}

fn name(nodes: &[Value], key: &str) -> Option<String> {
    node(nodes, key).map(|n| n["name"].as_str().unwrap_or_default().to_owned())
}

#[test]
fn connections_check_reads_the_saved_host_relays_on_this_device() {
    const RELAY: &str = include_str!("../../../tests/fixtures/rune/settings/connections-relay.py");
    let relay = |before, after| {
        ["python3", "-c", RELAY, before, after]
            .map(String::from)
            .to_vec()
    };
    let mut rt = window_sized((1280.0, 800.0));
    rt.update(|s, _| {
        s.connect(
            vec![
                ("studio".into(), relay("up", "down")),
                ("attic".into(), relay("locked", "up")),
                ("staged".into(), relay("up", "up")),
            ],
            std::sync::Arc::new(|| {}),
        );
        s.live.as_mut().unwrap().connections = Some(
            ["studio", "attic"]
                .into_iter()
                .map(|host| (host.into(), Default::default()))
                .collect(),
        );
    });
    act(&mut rt, "settings", Action::Click);
    act(&mut rt, "settings-section-connections", Action::Click);
    let studio = "connections-local-host-studio";
    let attic = "connections-local-host-attic";
    let studio_status = format!("{studio}-status");
    let attic_status = format!("{attic}-status");
    pump(&mut rt, "both private relay states", |n| {
        name(n, &studio_status).as_deref() == Some("Connected")
            && name(n, &attic_status).as_deref() == Some("Password needed")
    });
    let nodes = tree(&rt);
    assert!(node(&nodes, "connections-local-host-staged").is_none());
    let check = node(&nodes, "connections-local-check").unwrap();
    assert_eq!(check["role"], "button");
    assert_eq!(check["name"], "Check again");
    assert!(
        check["description"]
            .as_str()
            .unwrap()
            .contains("on this Mac")
    );
    assert_eq!(rect(&rt, "connections-local-check")[3], 24.0);
    assert_eq!(rect(&rt, studio)[3], 73.0); // Three text lines, row padding and the divider.
    assert_eq!(rect(&rt, &studio_status)[0] - rect(&rt, studio)[0], 44.0);
    assert!(rect(&rt, attic)[1] < rect(&rt, studio)[1]);
    act(&mut rt, "connections-local-check", Action::Click);
    pump(&mut rt, "the replies stay on their original host", |n| {
        name(n, &studio_status).as_deref() == Some("Not reachable")
            && name(n, &attic_status).as_deref() == Some("Connected")
    });
    assert!(
        name(&tree(&rt), &format!("{studio}-details"))
            .unwrap()
            .contains("when last seen")
    );
}

#[test]
fn settings_follow_the_hosts_capabilities_and_never_overwrite_a_newer_save() {
    let log = std::env::temp_dir().join(format!("rune-settings-{}", std::process::id()));
    let _ = std::fs::remove_file(&log);
    let relay = |host: &str, mode: &str| {
        ["python3", "-c", RELAY, log.to_str().unwrap(), host, mode]
            .map(String::from)
            .to_vec()
    };
    let mut rt = window_sized((1280.0, 800.0));
    rt.update(|s, _| {
        s.connect(
            vec![
                ("local".into(), relay("local", "full")),
                ("studio".into(), relay("studio", "reads")),
            ],
            std::sync::Arc::new(|| {}),
        );
        s.sidebar.scope = Some(crate::sidebar::Scope::Other);
    });
    let local = Target::session("local", "Atlas");
    let studio = Target::session("studio", "Atlas");
    pump(&mut rt, "both namesakes", |n| {
        node(n, &local.key("session")).is_some() && node(n, &studio.key("session")).is_some()
    });

    // Settings opens on Appearance, as the renderer's `/settings` does, the modal itself focused;
    // Agents shows the first effort.
    act(&mut rt, "settings", Action::Click);
    let nodes = tree(&rt);
    assert!(has_state(&node(&nodes, MODAL).unwrap(), "focused"));
    assert_eq!(node(&nodes, HEADING).unwrap()["name"], "Appearance");
    act(&mut rt, "settings-section-agents", Action::Click);
    let cap = local.key("cap-input");
    pump(&mut rt, "the effort picker", |n| {
        node(n, &local.key("settings-effort")).is_some()
    });
    act(&mut rt, &local.key("settings-effort"), Action::Click);
    pump(&mut rt, "the local settings", |n| node(n, &cap).is_some());
    let nodes = tree(&rt);
    assert!(node(&nodes, "conversation").is_none());
    let input = node(&nodes, &cap).unwrap();
    assert_eq!(input["name"], CAP_TITLE);
    assert!(
        input["description"]
            .as_str()
            .unwrap()
            .ends_with("saves it to Atlas on host local.")
    );
    assert!(has_state(
        &node(&nodes, &local.key("settings-effort")).unwrap(),
        "checked"
    ));
    assert!(!has_state(
        &node(&nodes, &studio.key("settings-effort")).unwrap(),
        "checked"
    ));
    assert!(
        node(&nodes, &local.key("cap-reset")).is_none(),
        "nothing of this effort's own to reset"
    );

    // The renderer's geometry for the page's critical parts at 1280 × 800: the `lg:p-10` modal's
    // `h-12` header, the `max-w-4xl px-6` column beside the 240-point section nav inside its
    // 1 px border, `SettingsRow`'s `px-4`, and the `size="sm"` (26) and default (30) inputs.
    assert_eq!(rect(&rt, "settings-header"), [281.0, 41.0, 958.0, 48.0]);
    let [x, _, w, _] = rect(&rt, &local.key("setting-cap"));
    assert_eq!((x, w), (281.0 + (958.0 - 896.0) / 2.0 + 24.0, 896.0 - 48.0));
    let [ix, _, iw, ih] = rect(&rt, &cap);
    assert_eq!((iw, ih), (224.0, 26.0));
    assert_eq!(ix + iw, x + w - 16.0, "the control ends at the row's px-4");
    pump(&mut rt, "the setup form", |n| {
        node(n, &local.key("project-name")).is_some()
    });
    let [_, _, nw, nh] = rect(&rt, &local.key("project-name"));
    assert_eq!((nw, nh), (256.0, 30.0));

    // Return saves to this effort on this host.
    act(&mut rt, &cap, Action::Focus);
    set_value(&mut rt, &cap, "09");
    press(&mut rt, Key::Enter);
    pump(&mut rt, "the saved cap", |n| value(n, &cap) == "9");
    let set = |v: &str| {
        (
            "local".to_owned(),
            "settings.set".to_owned(),
            serde_json::json!({"key": CAP_KEY, "scope": {"effort": "Atlas", "kind": "effort"}, "value": v}),
        )
    };
    assert_eq!(writes(&log), [set("9")]);

    // EFT-331: Electron saves 3 while this field holds 5. Leaving writes nothing.
    act(&mut rt, &cap, Action::Focus);
    set_value(&mut rt, &cap, "5");
    elsewhere(&log, "local", serde_json::json!({"cap": 3}));
    let notice = local.key("cap-elsewhere");
    pump(&mut rt, "the notice", |n| node(n, &notice).is_some());
    assert_eq!(
        name(&tree(&rt), &notice).unwrap(),
        "Changed elsewhere to 3 while you were editing. Your edit is not saved yet: Enter saves it over 3, Esc keeps 3."
    );
    act(&mut rt, &local.key("cap-reset"), Action::Focus);
    let nodes = tree(&rt);
    assert_eq!(value(&nodes, &cap), "5", "the draft stays after leaving");
    assert!(node(&nodes, &notice).is_some(), "and so does the notice");
    assert_eq!(writes(&log).len(), 1, "leaving wrote nothing");

    // Escape takes the newer value; Return then writes an edit over a later one, by choice.
    act(&mut rt, &cap, Action::Focus);
    press(&mut rt, Key::Escape);
    let nodes = tree(&rt);
    assert_eq!(value(&nodes, &cap), "3");
    assert!(
        node(&nodes, "settings-page").is_some(),
        "the first Escape only discards"
    );
    set_value(&mut rt, &cap, "7");
    elsewhere(&log, "local", serde_json::json!({"cap": 6}));
    pump(&mut rt, "the second notice", |n| {
        name(n, &notice).is_some_and(|t| t.starts_with("Changed elsewhere to 6"))
    });
    press(&mut rt, Key::Enter);
    pump(&mut rt, "the chosen cap", |n| value(n, &cap) == "7");
    assert_eq!(writes(&log)[1..], [set("7")]);

    // Invalid input is refused here and never sent; an engine refusal says why.
    let problem = local.key("cap-problem");
    act(&mut rt, &cap, Action::Focus);
    set_value(&mut rt, &cap, "-1");
    press(&mut rt, Key::Enter);
    assert_eq!(
        name(&tree(&rt), &problem).unwrap(),
        "-1 is below 0. Enter 1 or more, or 0 for no cap. Not saved."
    );
    assert_eq!(writes(&log).len(), 2);
    act(&mut rt, &cap, Action::Focus);
    set_value(&mut rt, &cap, "13");
    press(&mut rt, Key::Enter);
    pump(&mut rt, "the refusal", |n| {
        name(n, &problem).is_some_and(|t| {
            t == format!("Could not change {CAP_TITLE}: {CAP_KEY}: 13 is refused by this host")
        })
    });
    assert_eq!(value(&tree(&rt), &cap), "7", "the saved value stays");

    // A save nobody confirmed is read back from the host, not sent again.
    act(&mut rt, &cap, Action::Focus);
    set_value(&mut rt, &cap, "14");
    press(&mut rt, Key::Enter);
    act(&mut rt, &local.key("cap-reset"), Action::Focus);
    pump(&mut rt, "the unconfirmed save read again", |n| {
        value(n, &cap) == "14"
            && name(n, &problem)
                .is_some_and(|t| t.starts_with("The host did not confirm this change."))
    });
    assert_eq!(writes(&log)[3..], [set("14")]);
    act(&mut rt, &cap, Action::Focus);
    set_value(&mut rt, &cap, "15");
    press(&mut rt, Key::Enter);
    act(&mut rt, &local.key("cap-reset"), Action::Focus);
    pump(&mut rt, "a refusal's value read again", |n| {
        value(n, &cap) == "15"
            && name(n, &problem).is_some_and(|t| t.starts_with("Could not change"))
            && node(n, &local.key("cap-elsewhere")).is_none()
    });
    assert_eq!(writes(&log)[4..], [set("15")]);

    // Reset removes this effort's own value.
    act(&mut rt, &local.key("cap-reset"), Action::Click);
    pump(&mut rt, "the reset", |n| value(n, &cap).is_empty());
    assert_eq!(writes(&log).last().unwrap().1, "settings.unset");

    // EFT-290: the project's name saves with the revision this form loaded.
    let name_key = local.key("project-name");
    let save = local.key("setup-save");
    pump(&mut rt, "the setup", |n| {
        value(n, &name_key) == "Atlas project"
    });
    set_value(&mut rt, &name_key, "  Atlas two ");
    act(&mut rt, &save, Action::Click);
    pump(&mut rt, "the saved setup", |n| {
        node(n, &local.key("setup-saved")).is_some()
    });
    let (_, op, params) = writes(&log).pop().unwrap();
    assert_eq!(op, "project.config.update");
    assert_eq!(params["changes"], serde_json::json!({"name": "Atlas two"}));
    assert_eq!(params["setup_revision"], "r1");

    // Saved elsewhere while edited here: Save waits for a choice, and Keep my edits saves over it.
    set_value(&mut rt, &name_key, "Atlas three");
    elsewhere(&log, "local", serde_json::json!({"name": "Atlas other"}));
    let notice = local.key("setup-elsewhere");
    pump(&mut rt, "the setup notice", |n| node(n, &notice).is_some());
    let nodes = tree(&rt);
    assert!(has_state(&node(&nodes, &save).unwrap(), "disabled"));
    assert_eq!(value(&nodes, &name_key), "Atlas three");
    act(&mut rt, &local.key("setup-keep-edits"), Action::Click);
    act(&mut rt, &save, Action::Click);
    pump(&mut rt, "the kept edit saved", |n| {
        node(n, &local.key("setup-saved")).is_some() && value(n, &name_key) == "Atlas three"
    });
    assert!(node(&tree(&rt), &notice).is_none());
    let (_, _, params) = writes(&log).pop().unwrap();
    assert_eq!(params["setup_revision"], "r3");

    // The namesake on the other host: its own values, read-only, and nothing is sent there. Its
    // project setup is that host's own, as the renderer offers none on a connection (EFT-326).
    let before = writes(&log).len();
    act(&mut rt, &studio.key("settings-effort"), Action::Click);
    pump(&mut rt, "the studio settings", |n| {
        node(n, &studio.key("settings-read-only")).is_some()
            && node(n, &studio.key("setup-on-host")).is_some()
    });
    let nodes = tree(&rt);
    assert!(node(&nodes, &studio.key("project-name")).is_none());
    assert!(
        name(&nodes, &studio.key("setup-on-host"))
            .unwrap()
            .starts_with("Project setup for studio changes on studio itself")
    );
    assert!(node(&nodes, &studio.key("cap-input")).is_none());
    assert!(
        node(&nodes, &cap).is_none(),
        "no control of the local namesake is left"
    );
    assert_eq!(
        name(&nodes, &studio.key("cap-value")).unwrap(),
        format!("{CAP_TITLE} (read-only)")
    );
    assert_eq!(writes(&log).len(), before);
    assert!(requests(&log).iter().all(|(host, op, _)| host == "local"
        || !["settings.set", "settings.unset", "project.config.update"].contains(&op.as_str())));

    // Escape closes Settings and gives focus back to its button.
    press(&mut rt, Key::Escape);
    let nodes = tree(&rt);
    assert!(node(&nodes, MODAL).is_none());
    assert!(has_state(&node(&nodes, "settings").unwrap(), "focused"));
    assert!(read(&mut rt, |s| s.settings.is_none()));
    for file in [log.clone(), log.with_extension("local.elsewhere")] {
        let _ = std::fs::remove_file(file);
    }
}

/// Select A, then B, then A: an answer for the first A that arrives last cannot replace the
/// newer one, and an answer for another host's namesake never lands.
#[test]
fn an_older_answer_never_replaces_a_newer_one() {
    let mut rt = window_sized((1280.0, 800.0));
    let row = |v: i64| {
        Reply::Settings(vec![SettingRow {
            key: CAP_KEY.into(),
            value: v.into(),
            source: "effort".into(),
            problem: String::new(),
            area: "Checkout policy".into(),
        }])
    };
    let at = |host: &str, id: u64, reply: Reply| Update::Config {
        host: host.into(),
        session: "Atlas".into(),
        id,
        reply,
    };
    rt.update(|s, _| {
        s.settings = Some(State::new(
            "settings".into(),
            Some(Target::session("local", "Atlas")),
            Page::Agents,
        ));
        s.settings_update(at("local", 7, row(2)));
        s.settings_update(at("local", 3, row(9)));
        s.settings_update(at("studio", 9, row(5)));
    });
    rt.frame(0.0);
    assert_eq!(
        read(&mut rt, |s| s.settings.as_ref().unwrap().cap_saved()),
        "2"
    );
}

/// The engine answers a write with its own key's rows only (`configEdits.ts`): the other rows stay.
#[test]
fn a_write_answer_keeps_the_rows_it_does_not_name() {
    let mut rt = window_sized((1280.0, 800.0));
    let row = |key: &str, v: Value| SettingRow {
        key: key.into(),
        value: v,
        source: "effort".into(),
        problem: String::new(),
        area: "Checkout policy".into(),
    };
    let mode = "burst.checkout_policy.mode";
    rt.update(|s, _| {
        s.settings = Some(State::new(
            "settings".into(),
            Some(Target::session("local", "Atlas")),
            Page::Agents,
        ));
        for (id, reply) in [
            (
                1,
                Reply::Settings(vec![row(mode, "ask".into()), row(CAP_KEY, 2.into())]),
            ),
            (2, Reply::Written(vec![row(CAP_KEY, 4.into())])),
        ] {
            s.settings_update(Update::Config {
                host: "local".into(),
                session: "Atlas".into(),
                id,
                reply,
            });
        }
    });
    let (cap, kept) = read(&mut rt, |s| {
        let state = s.settings.as_ref().unwrap();
        (state.cap_saved(), state.row(mode).map(|r| r.value.clone()))
    });
    assert_eq!((cap.as_str(), kept), ("4", Some(Value::from("ask"))));
}

/// `ProjectSetup`'s leave rule: with an unsaved name, Escape, Back, another effort and the
/// sidebar each ask "Discard project setup edits?" first. Keep editing (or Escape there) keeps the
/// edit; Discard edits drops it and goes on. Nothing is ever sent by leaving.
#[test]
fn leaving_with_an_unsaved_project_name_asks_first() {
    let log = std::env::temp_dir().join(format!("rune-settings-leave-{}", std::process::id()));
    let _ = std::fs::remove_file(&log);
    let relay = |host: &str, mode: &str| {
        ["python3", "-c", RELAY, log.to_str().unwrap(), host, mode]
            .map(String::from)
            .to_vec()
    };
    let mut rt = window_sized((1280.0, 800.0));
    rt.update(|s, _| {
        s.connect(
            vec![
                ("local".into(), relay("local", "full")),
                ("studio".into(), relay("studio", "reads")),
            ],
            std::sync::Arc::new(|| {}),
        );
        s.sidebar.scope = Some(crate::sidebar::Scope::Other);
    });
    let local = Target::session("local", "Atlas");
    let studio = Target::session("studio", "Atlas");
    pump(&mut rt, "both namesakes", |n| {
        node(n, &local.key("session")).is_some() && node(n, &studio.key("session")).is_some()
    });
    act(&mut rt, "settings", Action::Click);
    act(&mut rt, "settings-section-agents", Action::Click);
    pump(&mut rt, "the picker", |n| {
        node(n, &local.key("settings-effort")).is_some()
    });
    act(&mut rt, &local.key("settings-effort"), Action::Click);
    let name_key = local.key("project-name");
    pump(&mut rt, "the setup", |n| {
        node(n, &name_key).is_some_and(|_| value(n, &name_key) == "Atlas project")
    });
    let dialog = "settings-discard-dialog";
    let asked = |rt: &mut Runtime<Shell>| {
        let nodes = tree(rt);
        let d = node(&nodes, dialog).expect("the discard dialog");
        assert_eq!(d["role"], "alert-dialog");
        assert_eq!(d["name"], "Discard project setup edits?");
        assert!(has_state(&node(&nodes, KEEP_EDITING).unwrap(), "focused"));
        assert!(read(rt, |s| s.settings.is_some()), "still in Settings");
    };
    let kept = |rt: &mut Runtime<Shell>| {
        let nodes = tree(rt);
        assert!(node(&nodes, dialog).is_none());
        assert_eq!(value(&nodes, &name_key), "Renamed");
        assert!(has_state(&node(&nodes, &name_key).unwrap(), "focused"));
    };

    // Escape in the name field asks; Escape in the dialog keeps editing.
    act(&mut rt, &name_key, Action::Focus);
    set_value(&mut rt, &name_key, "Renamed");
    press(&mut rt, Key::Escape);
    asked(&mut rt);
    press(&mut rt, Key::Escape);
    kept(&mut rt);

    // Back asks, as its help says; Keep editing keeps the edit.
    assert!(
        node(&tree(&rt), "settings-back").unwrap()["description"]
            .as_str()
            .is_some_and(|help| help.contains("an unsaved project name asks first"))
    );
    act(&mut rt, "settings-back", Action::Click);
    asked(&mut rt);
    act(&mut rt, KEEP_EDITING, Action::Click);
    kept(&mut rt);

    // Another section asks too: Keep editing stays on Agents.
    act(&mut rt, "settings-section-appearance", Action::Click);
    asked(&mut rt);
    act(&mut rt, KEEP_EDITING, Action::Click);
    kept(&mut rt);
    assert_eq!(node(&tree(&rt), HEADING).unwrap()["name"], "Agents");

    // Go back (a Back key, or ⌘[) leaves Settings as well, so it asks too.
    press(&mut rt, Key::BrowserBack);
    asked(&mut rt);
    act(&mut rt, KEEP_EDITING, Action::Click);
    kept(&mut rt);

    // The sidebar is inert behind the modal, as the renderer's (`AppInertWhileOpen`). Opening a
    // session another way (a notification, a link) asks too, and the conversation stays closed
    // until the edit is discarded.
    assert!(node(&tree(&rt), &local.key("session")).is_none());
    let open = local.clone();
    rt.update(move |s, tx| s.open(open, tx));
    rt.frame(0.0);
    asked(&mut rt);
    assert!(node(&tree(&rt), "conversation").is_none());
    act(&mut rt, KEEP_EDITING, Action::Click);
    kept(&mut rt);

    // Another effort asks; Discard edits drops the edit and shows that effort.
    act(&mut rt, &studio.key("settings-effort"), Action::Click);
    asked(&mut rt);
    act(&mut rt, DISCARD_EDITS, Action::Click);
    pump(&mut rt, "studio's settings", |n| {
        node(n, &studio.key("setup-on-host")).is_some()
    });
    assert!(has_state(
        &node(&tree(&rt), &studio.key("settings-effort")).unwrap(),
        "checked"
    ));

    // With no unsaved name, leaving asks nothing; with one, Discard edits opens the session.
    act(&mut rt, &local.key("settings-effort"), Action::Click);
    pump(&mut rt, "the local setup", |n| {
        node(n, &name_key).is_some_and(|_| value(n, &name_key) == "Atlas project")
    });
    set_value(&mut rt, &name_key, "Renamed");
    let open = local.clone();
    rt.update(move |s, tx| s.open(open, tx));
    rt.frame(0.0);
    asked(&mut rt);
    act(&mut rt, DISCARD_EDITS, Action::Click);
    pump(&mut rt, "the conversation", |n| {
        node(n, "conversation").is_some()
    });
    assert!(read(&mut rt, |s| s.settings.is_none()));
    act(&mut rt, "settings", Action::Click);
    pump(&mut rt, "the picker", |n| node(n, MODAL).is_some());
    press(&mut rt, Key::Escape);
    assert!(
        node(&tree(&rt), dialog).is_none(),
        "nothing unsaved: no question"
    );
    assert!(read(&mut rt, |s| s.settings.is_none()));
    assert!(
        writes(&log).is_empty(),
        "leaving sends nothing: {:?}",
        writes(&log)
    );
}

/// `AppRouteModal` at each breakpoint, measured against the renderer's classes: `lg:p-10` and
/// `sm:p-6` around a popup of at most 80 × 60 rem that fills the window below `sm` (no border),
/// the 240-point section nav (56, icons only, below `md`), the `h-12` header and its `size-7`
/// Close (`size-8` below `sm`) at `pe-2`, and Agents, the current section.
#[test]
fn settings_is_the_renderers_modal_at_each_breakpoint() {
    for (size, popup, nav) in [
        ((1600.0, 1100.0), [160.0, 70.0, 1280.0, 960.0], 240.0),
        ((1280.0, 800.0), [40.0, 40.0, 1200.0, 720.0], 240.0),
        ((1024.0, 800.0), [40.0, 40.0, 944.0, 720.0], 240.0),
        ((1023.0, 800.0), [24.0, 24.0, 975.0, 752.0], 240.0),
        ((900.0, 700.0), [24.0, 24.0, 852.0, 652.0], 240.0),
        ((800.0, 800.0), [24.0, 24.0, 752.0, 752.0], 240.0),
        ((700.0, 600.0), [24.0, 24.0, 652.0, 552.0], 56.0),
        ((640.0, 600.0), [24.0, 24.0, 592.0, 552.0], 56.0),
        ((639.0, 600.0), [0.0, 0.0, 639.0, 600.0], 56.0),
        ((600.0, 600.0), [0.0, 0.0, 600.0, 600.0], 56.0),
    ] {
        let mut rt = window_sized(size);
        rt.update(|s, tx| s.open_settings("settings", tx));
        rt.frame(0.0);
        // Below sm the popup fills the content viewport; native titlebar is above it.
        let [x, y, w, h] = popup;
        let b = if size.0 < 640.0 { 0.0 } else { 1.0 };
        assert_eq!(rect(&rt, MODAL), popup, "{size:?}");
        assert_eq!(
            rect(&rt, "settings-nav"),
            [x + b, y + b, nav, h - 2.0 * b],
            "{size:?}"
        );
        let header = [x + b + nav, y + b, w - 2.0 * b - nav, 48.0];
        assert_eq!(rect(&rt, "settings-header"), header, "{size:?}");
        let close = if size.0 < 640.0 { 32.0 } else { 28.0 };
        assert_eq!(
            rect(&rt, "settings-back"),
            [
                header[0] + header[2] - 8.0 - close,
                header[1] + (47.0 - close) / 2.0,
                close,
                close
            ],
            "{size:?}"
        );
        // `SidebarGroup`'s `p-2`, the headings (`text-xs`, hidden below `md`, where a rule and
        // `pt-4` part the groups), `gap-4` between groups and `gap-1` between `h-8` rows.
        let agents_y = if nav > 56.0 {
            8.0 + (16.0 + 4.0 + 3.0 * 32.0 + 2.0 * 4.0) + 16.0 + 16.0 + 4.0 + 2.0 * 36.0
        } else {
            8.0 + (3.0 * 32.0 + 2.0 * 4.0) + 16.0 + 17.0 + 2.0 * 36.0
        };
        assert_eq!(
            rect(&rt, "settings-section-agents"),
            [x + b + 8.0, y + b + agents_y, nav - 1.0 - 16.0, 32.0],
            "{size:?}"
        );
    }
}

/// The modal's semantics and focus, as `AppRouteModal`: the popup is a named dialog that takes
/// focus on open and Tab stays inside it. A keyboard or assistive close (Escape, Return on Close)
/// gives the opener focus with its ring; a pointer press on Close or the backdrop paints none.
/// Every Settings section is available.
#[test]
fn settings_focus_stays_in_the_modal_and_returns_after_a_keyboard_close() {
    let mut rt = window_sized((1280.0, 800.0));
    let ring = |rt: &Runtime<Shell>| {
        rt.elements()
            .into_iter()
            .find(|e| e.key.as_deref() == Some("settings"))
            .is_some_and(|e| e.focused && e.focus_visible)
    };
    let focused = |rt: &Runtime<Shell>| -> Vec<String> {
        tree(rt)
            .iter()
            .filter(|n| has_state(n, "focused"))
            .map(|n| n["key"].as_str().unwrap_or("").to_owned())
            .collect()
    };
    // Opening and closing swap at once: no fading conversation under the modal, nor a fading
    // modal over the conversation, which a background window would keep painted (EFT-381 live run).
    let exiting = |rt: &Runtime<Shell>| -> Vec<String> {
        rt.elements()
            .into_iter()
            .filter(|e| e.exiting)
            .filter_map(|e| e.key)
            .collect()
    };
    let open = |rt: &mut Runtime<Shell>| {
        act(rt, "settings", Action::Click);
        rt.frame(0.0);
        assert_eq!(focused(rt), [MODAL]);
        assert_eq!(exiting(rt), Vec::<String>::new());
    };
    open(&mut rt);
    let nodes = tree(&rt);
    let dialog = node(&nodes, MODAL).unwrap();
    assert_eq!(dialog["role"], "dialog");
    assert_eq!(dialog["name"], "Settings");
    assert!(
        dialog["description"]
            .as_str()
            .unwrap()
            .contains("Escape or Close")
    );
    let close = node(&nodes, "settings-back").unwrap();
    assert_eq!(close["role"], "button");
    assert_eq!(close["name"], "Close");
    assert!(
        close["description"]
            .as_str()
            .unwrap()
            .starts_with("Close (Esc)")
    );
    assert!(node(&nodes, HEADING).is_some());
    for section in Section::ALL {
        let key = format!("settings-section-{}", section.id());
        assert!(
            !has_state(&node(&nodes, &key).unwrap(), "disabled"),
            "{key}"
        );
    }
    assert!(node(&nodes, "conversation").is_none());

    // Tab cycles inside the modal and never reaches the sidebar behind it.
    let mut seen = Vec::new();
    for _ in 0..=Section::ALL.len() {
        press(&mut rt, Key::Tab);
        seen.extend(focused(&rt));
    }
    assert!(seen.iter().any(|k| k == "settings-back"), "{seen:?}");
    assert!(
        !seen
            .iter()
            .any(|k| k == "settings" || k.starts_with("session:")),
        "{seen:?}"
    );

    // Escape: back to the opener.
    press(&mut rt, Key::Escape);
    assert!(read(&mut rt, |s| s.settings.is_none()));
    assert_eq!(exiting(&rt), Vec::<String>::new());
    assert_eq!(focused(&rt), ["settings"]);
    assert!(ring(&rt));

    // Close pressed by keyboard (Return on the focused button) also returns focus.
    open(&mut rt);
    act(&mut rt, "settings-back", Action::Focus);
    press(&mut rt, Key::Enter);
    assert!(read(&mut rt, |s| s.settings.is_none()));
    assert_eq!(focused(&rt), ["settings"]);
    assert!(ring(&rt));

    // A pointer press on Close, or on the backdrop, closes with no ring on the opener.
    for at in [None, Some((12.0, 12.0))] {
        open(&mut rt);
        let (x, y) = at.unwrap_or_else(|| {
            let [x, y, w, h] = rect(&rt, "settings-back");
            (x + w / 2.0, y + h / 2.0)
        });
        rt.pointer_down(x, y);
        rt.frame(0.0);
        rt.pointer_up(x, y);
        rt.frame(0.0);
        assert!(read(&mut rt, |s| s.settings.is_none()), "{at:?}");
        assert!(!ring(&rt), "{at:?}");
    }
}

/// A local engine whose discovery reply is this test's own process and the given fields.
fn engine_with(rt: &mut Runtime<Shell>, result: Value) {
    const RELAY: &str = r#"
import json, sys
print(json.dumps({"link": "up", "engine": "typescript", "version": 1}), flush=True)
for line in sys.stdin:
    frame = json.loads(line)
    if frame.get("op") == "ping":
        print(json.dumps({"id": frame["id"], "result": json.loads(sys.argv[1])}), flush=True)
"#;
    let argv = ["python3", "-c", RELAY, &result.to_string()].map(String::from);
    rt.update(|s, _| {
        s.connect(
            vec![("local".into(), argv.to_vec())],
            std::sync::Arc::new(|| {}),
        );
    });
}

#[test]
fn about_names_the_preview_and_the_engine_that_answers() {
    let mut rt = window_sized((1280.0, 800.0));
    act(&mut rt, "settings", Action::Click);
    act(&mut rt, "settings-section-about", Action::Click);
    let nodes = tree(&rt);
    assert_eq!(
        name(&nodes, "about-preview-commit").unwrap(),
        "Commit: Not recorded"
    );
    assert_eq!(
        name(&nodes, "about-engine-status").unwrap(),
        "Status: Not connected"
    );

    let revision = "0123456789abcdef0123456789abcdef01234567";
    engine_with(
        &mut rt,
        json!({
            "runtime": "typescript", "pid": std::process::id(),
            "build": {"release": "0.1.3", "revision": revision},
            "protocol": {"version": 1, "audiences": ["app"], "upkeepFinishedOnly": true, "operations": [
                "portfolio", "board", "hosts.connections.read", "handoff.snapshot", "project.folders",
                "archived.report", "window.run.lookup"
            ]},
        }),
    );
    let process = format!("(process {})", std::process::id());
    pump(&mut rt, "the engine's own process", |n| {
        name(n, "about-engine-path").is_some_and(|path| path.contains(&process))
    });
    let nodes = tree(&rt);
    assert_eq!(
        name(&nodes, "about-engine-commit").unwrap(),
        format!("Commit: {revision}")
    );
    assert_eq!(
        name(&nodes, "about-engine-version").unwrap(),
        "Version: 0.1.3"
    );
    assert_eq!(
        name(&nodes, "about-engine-status").unwrap(),
        "Status: Has everything this preview uses"
    );
    assert!(node(&nodes, "local-owner-upgrade-needed").is_none());
}

#[test]
fn an_engine_too_old_for_the_preview_is_told_apart_from_one_to_restart() {
    let mut rt = window_sized((1280.0, 800.0));
    // What 0.1.4-rc.3 answers: no build, and none of the newer operations.
    engine_with(
        &mut rt,
        json!({
            "runtime": "typescript", "pid": std::process::id(),
            "protocol": {"version": 1, "operations": ["portfolio", "board"]},
        }),
    );
    let fix = "Install the Effort build from the same commit as this preview.";
    // The notice comes first without a fix, until this Mac says which Effort is installed.
    pump(&mut rt, "the notice", |n| {
        node(n, "local-owner-upgrade-needed").is_some()
    });
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    while read(&mut rt, |s| {
        s.live.as_ref().unwrap().client.owner_found().is_none()
    }) {
        assert!(std::time::Instant::now() < deadline, "never looked");
        rt.update(|s, tx| {
            s.poll(0.0, tx);
        });
        std::thread::yield_now();
    }
    rt.frame(0.0);
    let words = read(&mut rt, |s| {
        let client = &s.live.as_ref().unwrap().client;
        client.local_owner_upgrade().unwrap().message()
    });
    assert!(words.contains(fix), "{words}");
    assert!(!words.contains("estart"), "{words}");
    act(&mut rt, "settings", Action::Click);
    act(&mut rt, "settings-section-about", Action::Click);
    let nodes = tree(&rt);
    assert!(name(&nodes, "about-engine-status").unwrap().contains(fix));
    assert_eq!(
        name(&nodes, "about-engine-commit").unwrap(),
        "Commit: Not reported"
    );
}
