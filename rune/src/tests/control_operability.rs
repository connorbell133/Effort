//! Focused Return parity and the reason a disabled action cannot run. These use the real
//! headless window and its exported control IDs, with the reference fixture only.

use super::*;
use crate::settings::Section;

fn settled(rt: &mut Runtime<Shell>) {
    rt.settle_all();
    rt.frame(0.0);
}

fn control(rt: &Runtime<Shell>, key: &str) -> Value {
    node(&tree(rt), key).unwrap_or_else(|| panic!("missing {key}"))
}

fn focused_return(rt: &mut Runtime<Shell>, key: &str) {
    let button = control(rt, key);
    assert_eq!(button["role"], "button", "{key}");
    assert!(!has_state(&button, "disabled"), "{key}");
    let actions = button["actions"].as_array().unwrap();
    assert!(actions.iter().any(|action| action == "click"), "{key}");
    assert!(actions.iter().any(|action| action == "focus"), "{key}");
    act(rt, key, Action::Focus);
    settled(rt);
    assert!(has_state(&control(rt, key), "focused"), "{key}");
    press(rt, Key::Enter);
    settled(rt);
}

fn disabled_reason(rt: &Runtime<Shell>, key: &str, reason: &str) {
    let button = control(rt, key);
    assert_eq!(button["role"], "button", "{key}");
    assert!(has_state(&button, "disabled"), "{key}: {button}");
    assert!(
        button["description"].as_str().unwrap().contains(reason),
        "{key}: expected {reason:?} in {button}"
    );
    assert!(
        !button["actions"]
            .as_array()
            .is_some_and(|actions| actions.iter().any(|action| action == "click")),
        "{key}: disabled action must not activate"
    );
}

#[test]
fn sidebar_and_drawer_toggle_activate_on_focused_return() {
    for width in [1280.0, 650.0] {
        let mut rt = observed((width, 600.0));
        let wide = width > 768.0;
        assert_eq!(node(&tree(&rt), "sidebar").is_some(), wide);
        focused_return(&mut rt, "sidebar-toggle");
        assert_ne!(node(&tree(&rt), "sidebar").is_some(), wide);
        assert_eq!(has_state(&control(&rt, "sidebar-toggle"), "checked"), !wide);
        focused_return(&mut rt, "sidebar-toggle");
        assert_eq!(node(&tree(&rt), "sidebar").is_some(), wide);
        act(&mut rt, "sidebar-toggle", Action::Focus);
        press(&mut rt, Key::Text(" ".into()));
        settled(&mut rt);
        assert_ne!(node(&tree(&rt), "sidebar").is_some(), wide);
        if !wide {
            press(&mut rt, Key::Escape);
            settled(&mut rt);
            assert!(node(&tree(&rt), "sidebar").is_none());
            assert!(has_state(&control(&rt, "sidebar-toggle"), "focused"));
        }
    }
}

#[test]
fn history_and_workspace_buttons_activate_the_exact_focused_route() {
    let mut rt = observed((1280.0, 800.0));
    let local = Target::worker("local", "atlas", "b");
    let studio = Target::worker("studio", "atlas", "b");
    open_by_keyboard(&mut rt, &local);
    open_by_keyboard(&mut rt, &studio);
    focused_return(&mut rt, "history-back");
    assert_eq!(selected_rows(&tree(&rt)), [local.key("worker")]);
    focused_return(&mut rt, "history-forward");
    assert_eq!(selected_rows(&tree(&rt)), [studio.key("worker")]);
    assert!(node(&tree(&rt), &studio.key("inspector")).is_some());
    focused_return(&mut rt, "right-panel-toggle");
    assert!(node(&tree(&rt), &studio.key("inspector")).is_none());
    focused_return(&mut rt, "right-panel-toggle");
    assert!(node(&tree(&rt), &studio.key("inspector")).is_some());
    let settings = control(&rt, "settings");
    let help = settings["description"].as_str().unwrap();
    assert!(help.contains("Appearance on this device"), "{help}");
    assert!(help.contains("effort's settings"), "{help}");
    focused_return(&mut rt, "settings");
    assert_eq!(
        read(&mut rt, |s| s.settings.as_ref().unwrap().section()),
        Section::Appearance
    );
    focused_return(&mut rt, "settings-back");
    assert!(read(&mut rt, |s| s.settings.is_none()));
    assert!(has_state(&control(&rt, "settings"), "focused"));
    assert_eq!(selected_rows(&tree(&rt)), [studio.key("worker")]);
}

#[test]
fn inbox_filters_open_on_return_and_restore_the_exact_trigger() {
    let mut rt = observed((1280.0, 800.0));
    open_by_keyboard(&mut rt, &Target::worker("local", "atlas", "b"));
    act(&mut rt, "inspector-tab:inbox", Action::Click);
    settled(&mut rt);
    for (id, option) in [("read", "all"), ("archive", "active"), ("kind", "all")] {
        let key = format!("inbox-filter:{id}");
        focused_return(&mut rt, &key);
        assert!(has_state(&control(&rt, &key), "expanded"), "{key}");
        assert!(has_state(
            &control(&rt, &format!("inbox-filter-option:{id}:{option}")),
            "focused"
        ));
        press(&mut rt, Key::Escape);
        settled(&mut rt);
        let trigger = control(&rt, &key);
        assert!(has_state(&trigger, "collapsed"));
        assert!(has_state(&trigger, "focused"));
    }
}

#[test]
fn settings_navigation_activates_each_enabled_destination_on_return() {
    let mut rt = observed((1280.0, 800.0));
    act(&mut rt, "settings", Action::Click);
    settled(&mut rt);
    // Start away from the initial Appearance page so every activation must change the page.
    for section in Section::ALL.iter().skip(1).chain(Section::ALL.first()) {
        let key = format!("settings-section-{}", section.id());
        focused_return(&mut rt, &key);
        assert_eq!(
            read(&mut rt, |s| s.settings.as_ref().unwrap().section()),
            *section,
            "{key}"
        );
        assert_eq!(control(&rt, &key)["current"], "page", "{key}");
        assert!(has_state(&control(&rt, &key), "focused"), "{key}");
    }
}

#[test]
fn appearance_buttons_open_on_return_without_changing_the_selected_option() {
    let mut rt = observed((1280.0, 800.0));
    act(&mut rt, "settings", Action::Click);
    settled(&mut rt);
    for (key, option) in [
        ("appearance-chat-width", "comfortable"),
        ("appearance-interface-font-size", "16"),
        ("appearance-code-font-size", "13"),
    ] {
        focused_return(&mut rt, key);
        assert!(has_state(&control(&rt, key), "expanded"), "{key}");
        let chosen = control(&rt, &format!("{key}-option:{option}"));
        assert!(has_state(&chosen, "selected"), "{chosen}");
        assert!(has_state(&chosen, "focused"), "{chosen}");
        press(&mut rt, Key::Escape);
        settled(&mut rt);
        assert!(has_state(&control(&rt, key), "collapsed"), "{key}");
        assert!(has_state(&control(&rt, key), "focused"), "{key}");
    }
    focused_return(&mut rt, "appearance-advanced");
    assert!(has_state(&control(&rt, "appearance-advanced"), "expanded"));
    assert!(node(&tree(&rt), "appearance-font-smoothing").is_some());
    focused_return(&mut rt, "appearance-advanced");
    assert!(has_state(&control(&rt, "appearance-advanced"), "collapsed"));
    assert!(node(&tree(&rt), "appearance-font-smoothing").is_none());
}

#[test]
fn disabled_buttons_describe_why_and_do_not_take_a_text_fields_return() {
    let mut rt = observed((1280.0, 800.0));
    disabled_reason(&rt, "history-back", "No previous view");
    disabled_reason(&rt, "history-forward", "No next view");
    disabled_reason(
        &rt,
        "make-effort:local:scratch",
        "No local Effort owner is connected",
    );
    act(&mut rt, "new-effort", Action::Click);
    settled(&mut rt);
    disabled_reason(
        &rt,
        "new-effort-start",
        "No local Effort owner is connected",
    );
    act(&mut rt, "new-effort-name", Action::Focus);
    press(&mut rt, Key::Text("Audit fixture".into()));
    press(&mut rt, Key::Enter);
    settled(&mut rt);
    assert!(has_state(&control(&rt, "new-effort-name"), "focused"));
    assert_eq!(control(&rt, "new-effort-name")["value"], "Audit fixture");
    disabled_reason(
        &rt,
        "new-effort-start",
        "No local Effort owner is connected",
    );

    let mut rt = observed((1280.0, 800.0));
    act(&mut rt, "setup-guide", Action::Click);
    settled(&mut rt);
    disabled_reason(
        &rt,
        "setup-guide-check-again",
        "Local setup checks are unavailable in this window",
    );
    act(&mut rt, "setup-guide-open-setup", Action::Click);
    settled(&mut rt);
    disabled_reason(
        &rt,
        "setup-check-again",
        "Local setup checks are unavailable in this window",
    );
}
