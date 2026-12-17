//! Settings → Notifications: the switches' saved values, then the page in the window, driven by
//! accessibility ID as an agent would, with what each switch does to the notifications.

use rune::Runtime;
use rune::a11y::Action;
use serde_json::{Value, json};

use super::*;
use crate::settings::HEADING;
use crate::tests::{act, has_state, node, read, rect, tree, window_sized};

/// The file holds `localStorage`'s keys as Electron writes them: every switch on by default, a
/// value that is not a boolean read as the default, and a save keeps Appearance's values.
#[test]
fn saved_switches_read_and_write_as_the_renderers_local_storage() {
    let kinds = KINDS.map(|k| k.kind);
    assert_eq!(Prefs::read(&json!({})), Prefs::default());
    assert!(kinds.iter().all(|&k| Prefs::default().allows(k)));
    let saved = json!({
        "rex-effort:theme-appearance-mode": "dark",
        "rex-effort:client-settings": {
            "chatWidth": "wide", "notifications": false, "notifyAsk": true,
            "notifyDone": "no", "notifyMerge": false
        }
    });
    let prefs = Prefs::read(&saved);
    assert_eq!(
        prefs,
        Prefs {
            on: false,
            ask: true,
            done: true,
            merge: false
        }
    );
    assert!(kinds.iter().all(|&k| !prefs.allows(k)));
    let mut next = saved.clone();
    Prefs {
        on: true,
        done: false,
        ..prefs
    }
    .write(&mut next);
    let c = &next["rex-effort:client-settings"];
    assert_eq!(
        [
            &c["notifications"],
            &c["notifyAsk"],
            &c["notifyDone"],
            &c["notifyMerge"]
        ],
        [true, true, false, false]
    );
    assert_eq!(c["chatWidth"], "wide");
    assert_eq!(next["rex-effort:theme-appearance-mode"], "dark");
}

fn private_file(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("rune-notify-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir.join("client-settings.json")
}

/// A window on `file`, read as a connected window reads its state folder, with Settings open on
/// Notifications.
fn opened(file: Option<&std::path::Path>) -> Runtime<Shell> {
    let mut rt = window_sized((1280.0, 800.0));
    if let Some(file) = file {
        let file = file.to_owned();
        rt.update(move |s, _| {
            s.appearance.use_saved(file);
            let prefs = Prefs::read(s.appearance.saved());
            s.notes.set_prefs(prefs);
        });
    }
    act(&mut rt, "settings", Action::Click);
    act(&mut rt, "settings-section-notifications", Action::Click);
    rt
}

fn saved(file: &std::path::Path) -> Value {
    serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap()
}

const SWITCHES: [&str; 4] = [
    "notifications-enabled",
    "notifications-notifyAsk",
    "notifications-notifyDone",
    "notifications-notifyMerge",
];

/// The page's controls are keyed, named, described and in their state; System notifications
/// off leaves every kind's switch unavailable but showing its own value, and the test stays.
/// Each change is saved beside Appearance's values, and a later window reads it back.
#[test]
fn the_switches_are_saved_and_off_leaves_each_kind_unavailable() {
    let file = private_file("switches");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(
        &file,
        r#"{"rex-effort:theme-appearance-mode":"dark","rex-effort:client-settings":{"fontSmoothing":false}}"#,
    )
    .unwrap();
    let mut rt = opened(Some(&file));
    let nodes = tree(&rt);
    assert_eq!(node(&nodes, HEADING).unwrap()["name"], "Notifications");
    let nav = node(&nodes, "settings-section-notifications").unwrap();
    assert!(has_state(&nav, "focused") && !has_state(&nav, "disabled"));
    for (key, name) in SWITCHES.iter().zip([
        "System notifications",
        "Questions",
        "Done",
        "Ready to merge",
    ]) {
        let n = node(&nodes, key).unwrap();
        assert_eq!(
            (n["role"].as_str(), n["name"].as_str()),
            (Some("switch"), Some(name))
        );
        assert!(
            has_state(&n, "checked") && !has_state(&n, "disabled"),
            "{key}"
        );
        assert!(
            n["actions"]
                .as_array()
                .unwrap()
                .iter()
                .any(|a| a == "click"),
            "{key}"
        );
        let help = n["description"].as_str().unwrap();
        assert!(help.contains("Saved on this device"), "{key}: {help}");
    }
    let test = node(&nodes, "notifications-test").unwrap();
    assert_eq!(
        (test["role"].as_str(), test["name"].as_str()),
        (Some("button"), Some("Send a test"))
    );
    assert!(
        test["description"]
            .as_str()
            .unwrap()
            .contains("even with System notifications off")
    );

    // A kind off is saved and leaves the rest on.
    act(&mut rt, "notifications-notifyDone", Action::Click);
    assert!(!has_state(
        &node(&tree(&rt), "notifications-notifyDone").unwrap(),
        "checked"
    ));
    let c = saved(&file)["rex-effort:client-settings"].clone();
    assert_eq!(
        (c["notifyDone"].clone(), c["notifyAsk"].clone()),
        (json!(false), json!(true))
    );
    assert_eq!(c["fontSmoothing"], false);
    assert_eq!(saved(&file)["rex-effort:theme-appearance-mode"], "dark");

    // System notifications off: each kind keeps its value, dimmed and unavailable.
    act(&mut rt, "notifications-enabled", Action::Click);
    let nodes = tree(&rt);
    assert!(!has_state(
        &node(&nodes, "notifications-enabled").unwrap(),
        "checked"
    ));
    for (key, on) in [
        ("notifications-notifyAsk", true),
        ("notifications-notifyDone", false),
    ] {
        let n = node(&nodes, key).unwrap();
        assert!(has_state(&n, "disabled"), "{key}");
        assert_eq!(has_state(&n, "checked"), on, "{key}");
        assert!(
            n["description"]
                .as_str()
                .unwrap()
                .contains("Unavailable while System notifications is off")
        );
        assert!(has_state(
            &node(&nodes, &format!("{key}-row")).unwrap(),
            "disabled"
        ));
    }
    assert!(!has_state(
        &node(&nodes, "notifications-test").unwrap(),
        "disabled"
    ));
    // An unavailable switch changes nothing, however it is pressed.
    let _ = rt.accessibility_action("notifications-notifyAsk", Action::Click, None);
    assert!(read(&mut rt, |s| s.notes.prefs().ask));
    assert_eq!(
        saved(&file)["rex-effort:client-settings"]["notifications"],
        false
    );

    // A later window reads them back.
    let rt2 = opened(Some(&file));
    let nodes = tree(&rt2);
    assert!(!has_state(
        &node(&nodes, "notifications-enabled").unwrap(),
        "checked"
    ));
    assert!(!has_state(
        &node(&nodes, "notifications-notifyDone").unwrap(),
        "checked"
    ));
    assert!(has_state(
        &node(&nodes, "notifications-notifyAsk").unwrap(),
        "disabled"
    ));
}

/// `Send a test` queues the sample even with System notifications off; a refusal replaces the
/// System notifications description, and any switch clears it as the renderer's does.
#[test]
fn send_a_test_queues_it_and_a_refusal_is_said_until_a_switch_changes() {
    let mut rt = opened(None);
    act(&mut rt, "notifications-enabled", Action::Click);
    act(&mut rt, "notifications-test", Action::Click);
    // The headless test binary is no bundled app: macOS answers Unavailable.
    rt.frame(0.0);
    rt.frame(1.0);
    let why = read(&mut rt, |s| s.notes.test_failed.clone()).expect("the test was refused");
    assert!(why.starts_with("macOS did not show it ("), "{why}");
    let row = node(&tree(&rt), "notifications-enabled-row").unwrap();
    assert!(
        row.to_string().contains("macOS did not show it"),
        "the description says why: {row}"
    );
    act(&mut rt, "notifications-enabled", Action::Click);
    assert_eq!(read(&mut rt, |s| s.notes.test_failed.clone()), None);
}

/// The page against `NotificationsSettingsPanel` in a 1280 × 800 window: the section's column
/// (`max-w-4xl px-6 pt-6`), a `min-h-7` heading, its `text-xs` line and `space-y-2.5`, then a
/// group whose `py-3` rows are ruled apart, each with its `h-6 w-10.5` switch or `h-7` button
/// at the group's `px-4` inset.
#[test]
fn the_notifications_page_has_the_renderers_geometry() {
    let rt = opened(None);
    let (x, y, w) = (
        281.0 + (958.0 - 896.0) / 2.0 + 24.0,
        41.0 + 48.0 + 24.0,
        848.0,
    );
    let section = rect(&rt, "notifications");
    assert_eq!([section[0], section[1], section[2]], [x, y, w]);
    let card = rect(&rt, "notifications-group");
    assert_eq!([card[0], card[2]], [x, w]);
    assert_eq!(card[1] + card[3], section[1] + section[3]);
    // Rows are stacked in the card, each after the last; a one-line row is 66 points, 67 with
    // the rule above it.
    let mut top = card[1] + 1.0;
    for key in [
        "notifications-enabled-row",
        "notifications-notifyAsk-row",
        "notifications-notifyDone-row",
        "notifications-notifyMerge-row",
        "notifications-test-row",
    ] {
        let [rx, ry, rw, rh] = rect(&rt, key);
        assert_eq!([rx, ry, rw], [x + 1.0, top, w - 2.0], "{key}");
        if key != "notifications-enabled-row" {
            assert_eq!(rh, 67.0, "{key}");
        }
        top += rh;
    }
    assert_eq!(top + 1.0, card[1] + card[3]);
    let right = x + w - 1.0 - 16.0;
    for key in SWITCHES {
        let [sx, _, sw, sh] = rect(&rt, key);
        assert_eq!([sw, sh, sx + sw], [42.0, 24.0, right], "{key}");
    }
    let [bx, _, bw, bh] = rect(&rt, "notifications-test");
    assert_eq!([bh, bx + bw], [28.0, right]);
}
