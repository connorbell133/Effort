//! Settings → Effort: its rules as `effortSettings.logic.ts` and `EffortSettingsPanel.tsx` have
//! them, then the page in the window against two stand-in hosts with a namesake effort each
//! (`tests/fixtures/rune/settings/settings-relay.py`), driven by accessibility ID.

use rune::Runtime;
use rune::a11y::Action;
use serde_json::Value;

use super::*;
use crate::engine::Update;
use crate::engine::config::Reply;
use crate::model::{Session, SessionKind};
use crate::settings::{CAP_KEY as CAP, HEADING, MODAL, Page as SettingsPage, State};
use crate::tests::{act, has_state, node, pump, read, rect, tree, window_sized};

fn row(area: &str, key: &str) -> SettingRow {
    SettingRow {
        key: key.into(),
        value: Value::Null,
        source: String::new(),
        problem: String::new(),
        area: area.into(),
    }
}

#[test]
fn the_page_leaves_out_what_the_dashboard_and_agents_own() {
    for owned in [
        "project",
        "project_lead",
        "checkout",
        "repos",
        "tickets_dir",
        "linear_projects",
        "burst",
        "burst.checkout_policy.mode",
        "project.name",
    ] {
        assert!(!shown(owned), "{owned}");
    }
    for own in ["interval", "projects", "bursting", "checkouts", "theme"] {
        assert!(shown(own), "{own}");
    }
}

#[test]
fn rows_group_by_area_in_the_order_the_engine_sent_them() {
    let rows = [
        row("Effort", "interval"),
        row("Burst", "burst.default"),
        row("Wording", "texts.kickoff"),
        row("Effort", "theme"),
        row("Wording", "texts.done"),
    ];
    let grouped: Vec<(&str, Vec<&str>)> = areas(&rows)
        .into_iter()
        .map(|(area, rows)| (area, rows.iter().map(|r| r.key.as_str()).collect()))
        .collect();
    assert_eq!(
        grouped,
        [
            ("Effort", vec!["interval", "theme"]),
            ("Wording", vec!["texts.kickoff", "texts.done"]),
        ]
    );
}

#[test]
fn a_key_reads_as_its_copy_or_as_words() {
    assert_eq!(
        copy("nudge_after"),
        (
            "Nudge after (seconds)".into(),
            "How long a burst can sit idle and unfinished before it is reminded what is left."
        )
    );
    assert_eq!(copy("texts.pr_ready-note"), ("Pr ready note".into(), ""));
    assert_eq!(copy("session"), ("Session".into(), ""));
    assert_eq!(copy("_"), ("_".into(), ""));
}

#[test]
fn sources_say_where_a_value_comes_from() {
    assert_eq!(source(""), None);
    assert_eq!(
        source("effort"),
        Some(("This effort", "Overridden for this effort"))
    );
    assert_eq!(
        source("global"),
        Some((
            "Global (burst.json)",
            "Inherited from the global burst.json"
        ))
    );
    assert_eq!(
        source("project"),
        Some(("This project", "Shared by this project's efforts"))
    );
    assert_eq!(source("built-in"), Some(("Built-in", "Built-in default")));
}

#[test]
fn a_missing_effort_and_the_command_name_it_by_host() {
    let gone = Target::session("studio", "Atlas");
    let local = Target::session("local", "Atlas");
    assert_eq!(
        missing_text(&gone, Some(&local)),
        "No effort named “Atlas · studio”. Showing Atlas instead."
    );
    assert_eq!(missing_text(&local, None), "No effort named “Atlas”.");
    assert_eq!(
        set_command("Atlas"),
        "rex-effort -e Atlas config set KEY VALUE"
    );
    assert_eq!(
        set_command("Atlas 2"),
        "rex-effort -e \"Atlas 2\" config set KEY VALUE"
    );
}

// ---- The window --------------------------------------------------------------------------

const RELAY: &str = include_str!("../../../../tests/fixtures/rune/settings/settings-relay.py");

fn text_of(nodes: &[Value], key: &str, field: &str) -> String {
    node(nodes, key).unwrap_or_else(|| panic!("no {key}"))[field]
        .as_str()
        .unwrap_or_default()
        .to_owned()
}

/// Three hosts each run an effort named Atlas with its own settings: `local` takes writes,
/// `studio` only reads, and `mini` offers no `settings` read. The page shows each one's own rows,
/// read from its own host, and never writes.
#[test]
fn the_effort_page_shows_each_namesakes_own_settings_and_never_writes() {
    let log = std::env::temp_dir().join(format!("rune-effort-settings-{}", std::process::id()));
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
                ("mini".into(), relay("mini", "bare")),
            ],
            std::sync::Arc::new(|| {}),
        );
        s.sidebar.scope = Some(crate::sidebar::Scope::Other);
    });
    let [local, studio, mini] = ["local", "studio", "mini"].map(|h| Target::session(h, "Atlas"));
    pump(&mut rt, "three namesakes", |n| {
        [&local, &studio, &mini]
            .iter()
            .all(|t| node(n, &t.key("session")).is_some())
    });

    act(&mut rt, "settings", Action::Click);
    act(&mut rt, "settings-section-effort", Action::Click);
    assert!(has_state(
        &node(&tree(&rt), "settings-section-effort").unwrap(),
        "focused"
    ));
    // Which namesake shows first follows which host answered first: pick local's.
    act(&mut rt, PICKER, Action::Click);
    act(&mut rt, &local.key("settings-effort-option"), Action::Click);
    pump(&mut rt, "local's rows", |n| {
        node(n, &local.key("value-interval")).is_some()
    });
    let nodes = tree(&rt);
    assert_eq!(node(&nodes, HEADING).unwrap()["name"], "Effort");
    assert!(!has_state(
        &node(&nodes, "settings-section-effort").unwrap(),
        "disabled"
    ));

    // Values, sources and the key under each label, by host, effort and config key.
    assert_eq!(
        text_of(&nodes, &local.key("value-interval"), "name"),
        "Refresh (seconds) (read-only)"
    );
    assert_eq!(
        text_of(&nodes, &local.key("value-interval"), "description"),
        "Refresh (seconds): 5"
    );
    assert_eq!(
        text_of(&nodes, &local.key("key-interval"), "name"),
        "interval"
    );
    assert_eq!(
        text_of(&nodes, &local.key("source-interval"), "name"),
        "Overridden for this effort. Show where this value comes from"
    );
    assert_eq!(
        text_of(&nodes, &local.key("value-merge_ready"), "description"),
        "Merge-ready checks: ready, green"
    );
    assert_eq!(
        text_of(&nodes, &local.key("value-tickets"), "description"),
        "Extra tickets is not set."
    );
    assert_eq!(
        text_of(&nodes, &local.key("value-texts_greeting"), "description"),
        r#"Texts greeting: {"to":"orchestrator"}"#
    );
    assert!(
        node(&nodes, &local.key("source-texts_greeting")).is_none(),
        "no source, no marker"
    );
    // A Boolean is a switch that shows its value and takes no action.
    let switch = node(&nodes, &local.key("value-notify_orchestrator")).unwrap();
    assert_eq!(switch["role"], "switch");
    assert_eq!(
        switch["name"],
        "Tell the orchestrator about signals (read-only)"
    );
    assert!(has_state(&switch, "checked") && has_state(&switch, "disabled"));
    assert!(!rt.accessibility_action(&local.key("value-notify_orchestrator"), Action::Click, None));
    // What the dashboard and Agents own is not here.
    for key in ["project", "burst.checkout_policy.mode", CAP] {
        assert!(
            node(&nodes, &local.key(&format!("setting-{key}"))).is_none(),
            "{key}"
        );
    }
    assert!(node(&nodes, &local.key("area-Effort")).is_some());
    assert!(node(&nodes, &local.key("area-Checkout policy")).is_none());
    assert!(node(&nodes, &local.key("effort-settings-problems")).is_none());
    assert!(text_of(&nodes, &local.key("effort-settings"), "name") == "Effort execution settings");

    // The picker lists every namesake by host; picking studio reads studio's own rows.
    let picker = node(&nodes, PICKER).unwrap();
    assert_eq!(picker["name"], "Effort");
    assert!(!has_state(&picker, "expanded"));
    act(&mut rt, PICKER, Action::Click);
    let nodes = tree(&rt);
    assert!(has_state(&node(&nodes, PICKER).unwrap(), "expanded"));
    let options: Vec<_> = [&local, &studio, &mini]
        .iter()
        .map(|t| node(&nodes, &t.key("settings-effort-option")).expect("an option per namesake"))
        .collect();
    let mut names: Vec<_> = options
        .iter()
        .map(|o| o["name"].as_str().unwrap())
        .collect();
    names.sort_unstable();
    // Another host's effort shows its portfolio `session` label; local's sends none, so its ID.
    assert_eq!(names, ["Atlas", "Atlas lead · mini", "Atlas lead · studio"]);
    assert!(has_state(&options[0], "focused"), "the shown one has focus");
    act(
        &mut rt,
        &studio.key("settings-effort-option"),
        Action::Click,
    );
    assert!(has_state(&node(&tree(&rt), PICKER).unwrap(), "focused"));
    pump(&mut rt, "studio's rows", |n| {
        node(n, &studio.key("value-interval")).is_some()
    });
    let nodes = tree(&rt);
    assert!(node(&nodes, &local.key("value-interval")).is_none());
    assert_eq!(
        text_of(&nodes, &studio.key("value-interval"), "description"),
        "Refresh (seconds): 9"
    );
    assert_eq!(
        text_of(&nodes, &studio.key("source-interval"), "name"),
        "Inherited from the global burst.json. Show where this value comes from"
    );
    let switch = node(&nodes, &studio.key("value-notify_orchestrator")).unwrap();
    assert!(!has_state(&switch, "checked") && has_state(&switch, "disabled"));
    assert_eq!(
        text_of(&nodes, &studio.key("problem-merge_ready"), "name"),
        "no check named lint: never merge-ready"
    );
    assert_eq!(
        text_of(&nodes, &studio.key("effort-settings-problems"), "name"),
        "1 setting has a problem."
    );
    assert!(
        text_of(&nodes, PICKER, "description")
            .starts_with("Shows the settings of Atlas lead (Atlas) on host studio.")
    );

    // `SettingInheritance`: each row's button opens every layer, the effective one marked with
    // its value, for this host's effort and key only. It reads; it never writes.
    let button = studio.key("source-interval");
    let b = node(&nodes, &button).unwrap();
    assert_eq!(b["role"], "button");
    assert_eq!(
        b["name"],
        "Inherited from the global burst.json. Show where this value comes from"
    );
    assert!(text_of(&nodes, &button, "description").starts_with(
        "Opens where Refresh (seconds) (interval) of Atlas lead on host studio comes from"
    ));
    assert!(!has_state(&b, "expanded"));
    assert!(
        node(&nodes, &studio.key("source-tickets")).is_some(),
        "a built-in one too"
    );
    act(&mut rt, &button, Action::Click);
    let nodes = tree(&rt);
    let popover = node(&nodes, &studio.key("sources-interval")).expect("the popover");
    assert_eq!(popover["role"], "dialog");
    assert_eq!(popover["name"], "Where Refresh (seconds) comes from");
    assert!(has_state(&popover, "focused"));
    // As the picker's options, it is modal: the page behind leaves the tree until it closes.
    assert!(node(&nodes, &button).is_none());
    let layers: Vec<String> = ["project", "effort", "global", "built-in"]
        .iter()
        .map(|id| {
            text_of(
                &nodes,
                &studio.key(&format!("source-layer-interval-{id}")),
                "name",
            )
        })
        .collect();
    assert_eq!(
        layers,
        [
            "This project",
            "This effort",
            "Global (burst.json): 9 (in effect)",
            "Built-in"
        ]
    );
    assert!(node(&nodes, &local.key("sources-interval")).is_none());
    // Escape closes it and gives the button focus; Settings stays.
    crate::tests::press(&mut rt, rune::Key::Escape);
    let nodes = tree(&rt);
    assert!(node(&nodes, &studio.key("sources-interval")).is_none());
    assert!(has_state(&node(&nodes, &button).unwrap(), "focused"));
    assert!(node(&nodes, MODAL).is_some());
    // Closed, another row's opens the same way, with its own layer in effect.
    act(
        &mut rt,
        &studio.key("source-notify_orchestrator"),
        Action::Click,
    );
    let nodes = tree(&rt);
    assert!(node(&nodes, &studio.key("sources-interval")).is_none());
    assert_eq!(
        text_of(
            &nodes,
            &studio.key("source-layer-notify_orchestrator-effort"),
            "name"
        ),
        "This effort: false (in effect)"
    );
    crate::tests::press(&mut rt, rune::Key::Escape);

    // A host without the `settings` read is sent nothing and says so.
    act(&mut rt, PICKER, Action::Click);
    act(&mut rt, &mini.key("settings-effort-option"), Action::Click);
    let nodes = tree(&rt);
    let error = node(&nodes, &mini.key("effort-settings-error")).expect("the refusal");
    assert_eq!(error["role"], "alert");
    assert_eq!(error["name"], "Host mini does not offer settings.");

    // Escape closes the options, then Settings.
    act(&mut rt, PICKER, Action::Click);
    crate::tests::press(&mut rt, rune::Key::Escape);
    let nodes = tree(&rt);
    assert!(node(&nodes, &format!("{PICKER}-options")).is_none());
    assert!(node(&nodes, MODAL).is_some());

    let sent = std::fs::read_to_string(&log).unwrap_or_default();
    let settings_reads: Vec<_> = sent
        .lines()
        .filter(|l| l.split(' ').nth(1) == Some("settings"))
        .collect();
    assert!(settings_reads.iter().any(|l| l.starts_with("local ")));
    assert!(settings_reads.iter().any(|l| l.starts_with("studio ")));
    assert!(!sent.lines().any(|l| l.starts_with("mini settings")));
    assert!(
        !sent
            .lines()
            .any(|l| l.contains("settings.") || l.contains("project.config.update")),
        "the page wrote: {sent}"
    );
    let _ = std::fs::remove_file(&log);
}

fn effort(host: &str) -> Session {
    Session {
        host: host.into(),
        id: "Atlas".into(),
        name: "Atlas".into(),
        label: None,
        kind: SessionKind::Effort,
        workers: vec![],
        inbox: vec![],
    }
}

fn rows_at(host: &str, id: u64, interval: i64) -> Update {
    Update::Config {
        host: host.into(),
        session: "Atlas".into(),
        id,
        reply: Reply::Settings(vec![SettingRow {
            key: "interval".into(),
            value: interval.into(),
            source: "effort".into(),
            problem: String::new(),
            area: "Effort".into(),
        }]),
    }
}

fn shown_interval(rt: &mut Runtime<Shell>) -> Option<(String, Value)> {
    read(rt, |s| {
        let state = s.settings.as_ref()?;
        let row = state.row("interval")?;
        Some((state.target.as_ref()?.host.clone(), row.value.clone()))
    })
}

/// A read still in flight for the effort shown before is never shown for its namesake, and an
/// older answer for the same effort never replaces a newer one.
#[test]
fn a_namesakes_late_read_never_lands_on_the_effort_shown() {
    let mut rt = window_sized((1280.0, 800.0));
    let page = || SettingsPage::Effort(Page::default());
    rt.update(|s, _| {
        s.settings = Some(State::new(
            "settings".into(),
            Some(Target::session("local", "Atlas")),
            page(),
        ));
    });
    assert_eq!(shown_interval(&mut rt), None, "loading");
    // Studio is picked while local's read is in flight; local's answer then arrives.
    rt.update(|s, tx| {
        s.pick_effort(Target::session("studio", "Atlas"), tx);
        s.settings_update(rows_at("local", 4, 5));
    });
    assert_eq!(
        shown_interval(&mut rt),
        None,
        "local's rows are not studio's"
    );
    rt.update(|s, _| {
        s.settings_update(rows_at("studio", 7, 9));
        s.settings_update(rows_at("studio", 3, 1));
    });
    assert_eq!(shown_interval(&mut rt), Some(("studio".into(), 9.into())));
    let studio = Target::session("studio", "Atlas");
    assert_eq!(
        text_of(&tree(&rt), &studio.key("value-interval"), "description"),
        "Refresh (seconds): 9"
    );
}

/// `settingsEffortFor`: an effort that stops being live is said to be missing, by host, and the
/// first effort shows in its place; picking one clears the notice.
#[test]
fn an_effort_that_goes_away_is_missing_and_the_first_shows_instead() {
    let mut rt = window_sized((1280.0, 800.0));
    let studio = Target::session("studio", "Atlas");
    let local = Target::session("local", "Atlas");
    rt.update(|s, _| {
        s.nav.sessions = vec![effort("local"), effort("studio")];
        s.settings = Some(State::new(
            "settings".into(),
            Some(studio.clone()),
            SettingsPage::Effort(Page::default()),
        ));
        s.settings_follow_efforts();
    });
    rt.frame(0.0);
    assert!(
        node(&tree(&rt), "effort-settings-missing").is_none(),
        "studio is live"
    );

    rt.update(|s, _| {
        s.nav.sessions.retain(|e| e.host != "studio");
        s.settings_follow_efforts();
    });
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert_eq!(
        text_of(&nodes, "effort-settings-missing", "name"),
        "No effort named “Atlas · studio”. Showing Atlas instead."
    );
    assert_eq!(
        read(&mut rt, |s| s.settings.as_ref().unwrap().target.clone()),
        Some(local.clone())
    );
    assert!(node(&nodes, &local.key("effort-settings")).is_some());

    // The last effort goes too: nothing shows, and the page says which one went.
    rt.update(|s, _| {
        s.nav.sessions.clear();
        s.settings_follow_efforts();
    });
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert_eq!(
        text_of(&nodes, "effort-settings-missing", "name"),
        "No effort named “Atlas”."
    );
    assert_eq!(
        text_of(&nodes, "settings-empty", "name"),
        "No live effort to show settings for."
    );

    // One comes back: it shows; picking it clears the notice.
    rt.update(|s, tx| {
        s.nav.sessions = vec![effort("studio")];
        s.settings_follow_efforts();
        s.pick_effort(studio.clone(), tx);
    });
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert!(node(&nodes, "effort-settings-missing").is_none());
    assert!(node(&nodes, &studio.key("effort-settings")).is_some());
}

/// `EffortSettingsPanel`'s geometry from its classes at 1280 × 800: the `w-48 h-7` picker at the
/// header's `px-4` edge, `gap-8` to the first area's `SettingsGroup`, a row's `px-4` beside its
/// `42 × 24` switch, the `size-6` source marker, and a value chip that wraps at `max-w-72`.
#[test]
fn the_effort_page_keeps_the_renderers_geometry() {
    let mut rt = window_sized((1280.0, 800.0));
    let local = Target::session("local", "Atlas");
    let long = "x".repeat(120);
    rt.update(|s, _| {
        s.nav.sessions = vec![effort("local")];
        let mut state = State::new(
            "settings".into(),
            Some(local.clone()),
            SettingsPage::Effort(Page::default()),
        );
        let row = |key: &str, value: Value, source: &str| SettingRow {
            key: key.into(),
            value,
            source: source.into(),
            problem: String::new(),
            area: "Effort".into(),
        };
        state.rows = Some(Ok(vec![
            row("auto_detach", true.into(), "effort"),
            row("ask_marker", long.clone().into(), "built-in"),
        ]));
        s.settings = Some(state);
    });
    rt.frame(0.0);
    let header = rect(&rt, &local.key("effort-settings"));
    let picker = rect(&rt, PICKER);
    assert_eq!((picker[2], picker[3]), (192.0, 28.0));
    assert_eq!(picker[0] + picker[2], header[0] + header[2] - 16.0);
    let group = rect(&rt, &format!("{}-group", local.key("area-Effort")));
    let area = rect(&rt, &local.key("area-Effort"));
    assert_eq!(area[1], header[1] + header[3] + 32.0);
    assert_eq!(group[2], header[2]);

    let row = rect(&rt, &local.key("setting-auto_detach"));
    let switch = rect(&rt, &local.key("value-auto_detach"));
    assert_eq!((switch[2], switch[3]), (42.0, 24.0));
    assert_eq!(switch[0] + switch[2], row[0] + row[2] - 16.0);
    let marker = rect(&rt, &local.key("source-auto_detach"));
    assert_eq!((marker[2], marker[3]), (24.0, 24.0));

    let chip = rect(&rt, &local.key("value-ask_marker"));
    assert!(chip[2] <= 288.0 + 0.5, "{chip:?}");
    assert!(chip[3] > 24.0 + 16.0, "the long value wraps: {chip:?}");
    let key = rect(&rt, &local.key("key-ask_marker"));
    assert_eq!(
        key[3], 18.0,
        "the key sits on its own `leading-normal` line"
    );

    // `PopoverPopup align="start" width="md"` 4 points under its `size-6` button, its layers
    // `px-2 py-1` rows inside `px-3 py-2.5`.
    rt.update(|s, _| s.toggle_source("auto_detach"));
    rt.frame(0.0);
    let pop = rect(&rt, &local.key("sources-auto_detach"));
    assert_eq!(pop[2], 320.0);
    // `anchored_round` snaps the popup to whole pixels.
    assert!((pop[0] - marker[0]).abs() <= 0.5, "{pop:?} {marker:?}");
    assert!(
        (pop[1] - (marker[1] + marker[3] + 4.0)).abs() <= 0.5,
        "{pop:?} {marker:?}"
    );
    let first = rect(&rt, &local.key("source-layer-auto_detach-project"));
    let effective = rect(&rt, &local.key("source-layer-auto_detach-effort"));
    assert_eq!(first[0], pop[0] + 1.0 + 12.0, "border and px-3");
    assert_eq!(first[1], pop[1] + 1.0 + 10.0, "border and py-2.5");
    assert_eq!((first[2], first[3]), (320.0 - 2.0 - 24.0, 28.0));
    assert_eq!(effective[1], first[1] + 28.0);
}
