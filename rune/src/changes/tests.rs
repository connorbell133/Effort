use super::*;
use crate::Panel;
use crate::dashboard::Listing;
use crate::tests::{act, has_state, node, press, read, rect, tree, window_sized};
use rune::a11y::Action;
use rune::{Key, Runtime};
use serde_json::json;

const SHARED_PROJECT: &str = r#"["local","/shared/project"]"#;
const DIFFERENT_PROJECT: &str = r#"["local","/other/project"]"#;

fn jj_fixture(target: &Target, key: Option<&str>, studio_project: &str) -> Runtime<Shell> {
    let mut rt = window_sized((1440.0, 900.0));
    let member = |host: &str, project: &str| Listing {
        host: host.into(),
        name: "atlas".into(),
        label: "Atlas".into(),
        effort: true,
        project: Some(project.into()),
        project_name: Some("Project fixture".into()),
        last_activity: None,
        project_lead: false,
        live: true,
    };
    let mut jj = json!({"enabled": false, "colocated": false});
    if let Some(key) = key {
        jj["projectKey"] = json!(key);
    }
    let diff =
        json!({"source": null, "files": [], "jj": jj, "note": "Enable Jujutsu in Project setup."});
    rt.update(|s, tx| {
        s.dashboard.portfolio = vec![
            member("local", SHARED_PROJECT),
            member("studio", studio_project),
        ];
        s.open(target.clone(), tx);
        s.panel = Panel::Changes;
        s.changes.follow(target);
        s.changes.received(target, false, &diff);
        s.drafts
            .insert(target.clone(), TextEdit::new("Preserve this draft"));
    });
    rt.frame(0.0);
    rt
}

#[test]
fn jj_setup_return_activates_the_same_scoped_inline_link_as_click() {
    let target = Target::worker("studio", "atlas", "b");
    let mut rt = jj_fixture(&target, Some(SHARED_PROJECT), SHARED_PROJECT);
    let key = target.key("changes-jj-setup");
    let [x, y, width, height] = rect(&rt, &key);
    let [left, top, row_width, row_height] = rect(&rt, &target.key("changes-source"));
    assert_eq!(row_height, 32.0);
    assert_eq!(height, 16.0);
    assert!(width > 0.0 && x >= left + 12.0 && x + width <= left + row_width - 12.0);
    assert!((y + height / 2.0 - (top + row_height / 2.0)).abs() <= 0.5);
    act(&mut rt, &key, Action::Focus);
    assert!(has_state(&node(&tree(&rt), &key).unwrap(), "focused"));
    press(&mut rt, Key::Enter);
    let expected = ProjectRef::from_key("studio", SHARED_PROJECT).unwrap();
    assert_eq!(
        read(&mut rt, |s| s.nav.selection.clone()),
        Selection::Project(expected, false)
    );
}

#[test]
fn jj_setup_disables_a_retained_diff_after_owner_failure() {
    let target = Target::worker("studio", "atlas", "b");
    let mut rt = jj_fixture(&target, Some(SHARED_PROJECT), SHARED_PROJECT);
    rt.update(|s, _| s.changes.failed(&target, false, "unavailable"));
    rt.frame(0.0);
    let link = node(&tree(&rt), &target.key("changes-jj-setup")).unwrap();
    assert!(has_state(&link, "disabled"));
    assert!(link["description"].as_str().unwrap().contains("studio"));
    assert!(read(&mut rt, |s| s.changes.of(&target).0.is_some()));
}

#[test]
fn jj_setup_uses_exact_host_project_dashboard_and_authoritative_route() {
    let target = Target::worker("studio", "atlas", "b");
    let mut rt = jj_fixture(&target, Some(SHARED_PROJECT), SHARED_PROJECT);
    let key = target.key("changes-jj-setup");
    let link = node(&tree(&rt), &key).unwrap();
    assert_eq!(link["role"], "link");
    assert_eq!(link["name"], "Jujutsu setup");
    assert!(
        link["description"]
            .as_str()
            .unwrap()
            .contains("in atlas on host studio to review Jujutsu setup")
    );
    assert!(
        link["actions"]
            .as_array()
            .unwrap()
            .contains(&json!("click"))
    );
    assert!(!has_state(&link, "disabled"));

    act(&mut rt, &key, Action::Click);
    let project = ProjectRef::from_key("studio", SHARED_PROJECT).unwrap();
    let selection = Selection::Project(project.clone(), false);
    assert_eq!(read(&mut rt, |s| s.nav.selection.clone()), selection);
    let nodes = tree(&rt);
    assert!(node(&nodes, "project-dashboard-page").is_some());
    assert!(node(&nodes, "session:studio:atlas").is_some());
    assert!(node(&nodes, "session:local:atlas").is_none());
    rt.update(|s, tx| assert!(s.back(tx)));
    rt.frame(0.0);
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(target.clone())
    );
    assert_eq!(
        read(&mut rt, |s| s.drafts.get(&target).unwrap().text.clone()),
        "Preserve this draft"
    );

    // The existing project deep link resolves identically, including the direct relay's local key.
    let encoded = project
        .key()
        .as_bytes()
        .iter()
        .map(|byte| format!("%{byte:02X}"))
        .collect::<String>();
    rt.update(|s, tx| s.follow(&format!("/projects/{encoded}"), tx));
    rt.frame(0.0);
    assert_eq!(read(&mut rt, |s| s.nav.selection.clone()), selection);
}

#[test]
fn jj_setup_rejects_same_project_key_on_the_wrong_host_and_rechecks_on_activation() {
    let target = Target::worker("studio", "atlas", "b");
    let mut rt = jj_fixture(&target, Some(SHARED_PROJECT), DIFFERENT_PROJECT);
    let key = target.key("changes-jj-setup");
    let link = node(&tree(&rt), &key).unwrap();
    assert!(has_state(&link, "disabled"));
    assert!(
        link["actions"]
            .as_array()
            .is_none_or(|actions| !actions.contains(&json!("click")))
    );
    let shown = ProjectRef::from_key("studio", SHARED_PROJECT).unwrap();
    rt.update(|s, tx| s.open_jj_setup(&target, &shown, tx));
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(target.clone())
    );

    // A subsequently valid link can become stale during a portfolio update before activation.
    rt.update(|s, _| s.dashboard.portfolio[1].project = Some(SHARED_PROJECT.into()));
    rt.frame(0.0);
    assert!(!has_state(&node(&tree(&rt), &key).unwrap(), "disabled"));
    rt.update(|s, tx| {
        s.dashboard.portfolio[1].project = Some(DIFFERENT_PROJECT.into());
        s.open_jj_setup(&target, &shown, tx);
        // If a fresh diff agrees with the new portfolio, it still isn't the link activated.
        s.changes.received(
            &target,
            false,
            &json!({
                "source": null, "files": [],
                "jj": {"enabled": false, "projectKey": DIFFERENT_PROJECT}
            }),
        );
        assert_ne!(s.jj_setup_project(&target).unwrap(), shown);
        s.open_jj_setup(&target, &shown, tx);
    });
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(target)
    );
}

#[test]
fn jj_setup_keeps_an_older_diff_without_project_key_visible_but_disables_navigation() {
    let target = Target::worker("studio", "atlas", "b");
    let mut rt = jj_fixture(&target, None, SHARED_PROJECT);
    let link = node(&tree(&rt), &target.key("changes-jj-setup")).unwrap();
    assert!(has_state(&link, "disabled"));
    assert!(
        link["actions"]
            .as_array()
            .is_none_or(|actions| !actions.contains(&json!("click")))
    );
    assert!(read(&mut rt, |s| s.changes.of(&target).0.is_some()));
    assert!(node(&tree(&rt), &target.key("changes-state")).is_some());
    rt.update(|s, _| {
        s.changes.received(
            &target,
            false,
            &json!({
                "files": [], "jj": {"projectKey": SHARED_PROJECT}
            }),
        );
    });
    rt.frame(0.0);
    assert!(has_state(
        &node(&tree(&rt), &target.key("changes-jj-setup")).unwrap(),
        "disabled"
    ));
    let shown = ProjectRef::from_key("studio", SHARED_PROJECT).unwrap();
    rt.update(|s, tx| s.open_jj_setup(&target, &shown, tx));
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(target)
    );
}

fn filter_file(case: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "effort-changes-{case}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir(&dir).unwrap();
    dir.join("changes-filter.json")
}

#[test]
fn filter_edits_survive_worker_changes_and_relaunch_without_saving_worker_data() {
    use crate::tests::{act, node, open_by_keyboard, press, tree, window_sized};
    use rune::a11y::{Action, ActionData};
    use std::os::unix::fs::PermissionsExt;

    let path = filter_file("reload");
    let a = Target::worker("local", "atlas", "a");
    let b = Target::worker("local", "atlas", "b");
    let open = |target: &Target| {
        let mut rt = window_sized((1440.0, 900.0));
        open_by_keyboard(&mut rt, target);
        rt.update(|s, _| {
            s.changes.use_filter(path.clone());
            s.changes.follow(target);
            s.changes.received(
                target,
                false,
                &serde_json::json!({
                    "source": "checkout", "files": [], "branch": "private-branch"
                }),
            );
            s.panel = crate::Panel::Changes;
        });
        rt.frame(0.0);
        rt
    };
    let mut rt = open(&a);
    let expand = node(&tree(&rt), &a.key("changes-expand-all")).unwrap();
    assert!(
        expand["description"]
            .as_str()
            .unwrap()
            .contains("No changed files")
    );
    assert!(
        !expand["actions"]
            .as_array()
            .unwrap()
            .contains(&Value::from("click"))
    );
    act(&mut rt, &a.key("changes-filter-toggle"), Action::Focus);
    press(&mut rt, rune::Key::Enter);
    let set = |rt: &mut rune::Runtime<crate::Shell>, target: &Target, field, text: &str| {
        let key = target.key(field);
        let input = node(&tree(rt), &key).unwrap();
        assert_eq!(input["role"], "text-input");
        assert!(
            input["description"]
                .as_str()
                .unwrap()
                .contains("across workers")
        );
        assert!(
            input["description"]
                .as_str()
                .unwrap()
                .contains("atlas on host local")
        );
        assert!(rt.accessibility_action(
            &key,
            Action::SetValue,
            Some(ActionData::Value(text.into()))
        ));
        rt.frame(0.0);
    };
    set(&mut rt, &a, "changes-include", "first");
    set(&mut rt, &a, "changes-include", "*.rs, équipe/**");
    set(&mut rt, &a, "changes-exclude", "*.test.rs");
    act(&mut rt, &a.key("changes-exclude"), Action::Focus);
    press(&mut rt, rune::Key::Enter);
    assert_eq!(
        node(&tree(&rt), &a.key("changes-exclude")).unwrap()["value"],
        "*.test.rs"
    );
    act(&mut rt, &a.key("changes-filter-toggle"), Action::Click);
    drop(rt);
    let saved: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(
        saved,
        serde_json::json!({"include":"*.rs, équipe/**","exclude":"*.test.rs"})
    );
    assert_eq!(
        std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );

    let mut rt = open(&b);
    for (field, expected) in [
        ("changes-include", "*.rs, équipe/**"),
        ("changes-exclude", "*.test.rs"),
    ] {
        assert_eq!(node(&tree(&rt), &b.key(field)).unwrap()["value"], expected);
        assert!(node(&tree(&rt), &a.key(field)).is_none());
        set(&mut rt, &b, field, "");
    }
    // Clearing the last pattern keeps the current editor mounted until we leave this worker.
    assert!(node(&tree(&rt), &b.key("changes-exclude")).is_some());
    drop(rt);
    let rt = open(&a);
    assert!(node(&tree(&rt), &a.key("changes-include")).is_none());
    drop(rt);
    std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
}

#[test]
fn toolbar_and_file_headers_work_from_the_keyboard_and_keep_their_target() {
    use crate::tests::{act, has_state, node, open_by_keyboard, press, read, tree, window_sized};
    use rune::a11y::Action;
    let mut rt = window_sized((1440.0, 900.0));
    let target = Target::worker("local", "atlas", "a");
    open_by_keyboard(&mut rt, &target);
    rt.update(|s, _| {
        s.changes.follow(&target);
        s.changes.received(
            &target,
            false,
            &serde_json::json!({
                "source":"checkout", "jj":{"enabled":true,"colocated":true},
                "files":[{"path":"src/lib.rs","status":"added","binary":false,"truncated":false,
                          "additions":1,"deletions":0,"patch":"@@ -0,0 +1 @@\n+added\n"}]
            }),
        );
        s.panel = crate::Panel::Changes;
    });
    rt.frame(0.0);
    for key in ["changes-layout", "changes-comparison-source"] {
        let group = node(&tree(&rt), &target.key(key)).unwrap();
        assert_eq!(group["role"], "group");
        assert!(
            group["description"]
                .as_str()
                .unwrap()
                .contains("atlas on host local")
        );
    }
    let activate = |rt: &mut rune::Runtime<crate::Shell>, key: &str| {
        act(rt, key, Action::Focus);
        press(rt, rune::Key::Enter);
    };
    for field in [
        "changes-layout-split",
        "changes-layout-unified",
        "changes-wrap",
        "changes-expand-all",
    ] {
        let key = target.key(field);
        activate(&mut rt, &key);
        assert!(
            has_state(&node(&tree(&rt), &key).unwrap(), "checked"),
            "{key}"
        );
    }
    let file = crate::model::item_key("changes-file", &target, "src/lib.rs");
    assert!(has_state(&node(&tree(&rt), &file).unwrap(), "expanded"));
    activate(&mut rt, &file);
    assert!(!has_state(&node(&tree(&rt), &file).unwrap(), "expanded"));
    activate(&mut rt, &target.key("changes-source-recorded"));
    assert!(read(&mut rt, |s| s.changes.recorded));
    activate(&mut rt, &target.key("changes-source-live"));
    assert!(!read(&mut rt, |s| s.changes.recorded));
}

#[test]
fn malformed_filters_are_read_field_by_field_and_left_alone_until_an_edit() {
    let path = filter_file("malformed");
    for (raw, exclude) in [
        ("not json", ""),
        (r#"{"include":17,"exclude":"tests/**"}"#, "tests/**"),
    ] {
        std::fs::write(&path, raw).unwrap();
        let mut changes = Changes::default();
        changes.use_filter(path.clone());
        assert!(changes.filter.include.text.is_empty());
        assert_eq!(changes.filter.exclude.text, exclude);
        assert_eq!(changes.filter_shown(), !exclude.is_empty());
        drop(changes);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), raw);
    }
    std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
}

#[test]
fn the_file_filter_matches_as_the_renderers_does() {
    let patterns = split_patterns(" *.ts , ./src/**,*.{md,py} ,, ");
    assert_eq!(patterns, ["*.ts", "src/**", "*.{md,py}"]);
    let files = [
        "README.md",
        "mac-app/src/main/bridge.ts",
        "mac-app/src/main/bridge.test.ts",
        "mac-app/src/shared/fixtures.ts",
        "rex_effort/effort.py",
        "tests/test_logic.py",
        "mac-app/pnpm-lock.yaml",
    ];
    let matching = |pattern: &str| -> Vec<&str> {
        files
            .into_iter()
            .filter(|f| matches_pattern(f, pattern))
            .collect()
    };
    assert_eq!(matching("Bridge"), [files[1], files[2]]);
    assert_eq!(matching("src/main"), [files[1], files[2]]);
    assert_eq!(matching("*.py"), [files[4], files[5]]);
    assert_eq!(matching("*.{md,yaml}"), [files[0], files[6]]);
    assert!(matches_pattern(files[1], "ma?n"));
    assert!(!matches_pattern(files[1], "*.t"));
    assert_eq!(
        matching("mac-app/src/**/*.ts"),
        [files[1], files[2], files[3]]
    );
    assert!(matching("mac-app/*.ts").is_empty());
    assert_eq!(matching("src/*/fixtures.ts"), [files[3]]);
}

#[test]
fn a_patch_becomes_the_renderers_hunks_and_split_rows() {
    let patch = "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -2,3 +2,3 @@ fn x\n keep\n--- not a header\n+++ nor this\n end\n@@ -9 +9,2 @@\n last\n+more\n\\ No newline at end of file\n";
    let hunks = hunks(patch);
    assert_eq!(hunks.iter().map(|h| h.skipped).collect::<Vec<_>>(), [1, 4]);
    let shown: Vec<_> = hunks[0]
        .lines
        .iter()
        .map(|l| (l.kind, l.old, l.new, l.text.as_str()))
        .collect();
    assert_eq!(
        shown,
        [
            (Kind::Context, Some(2), Some(2), "keep"),
            (Kind::Deletion, Some(3), None, "-- not a header"),
            (Kind::Addition, None, Some(3), "++ nor this"),
            (Kind::Context, Some(4), Some(4), "end"),
        ]
    );
    assert_eq!(hunks[1].lines.len(), 2);
    let rows = split_rows(&hunks[0].lines);
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[1].0.unwrap().kind, Kind::Deletion);
    assert_eq!(rows[1].1.unwrap().kind, Kind::Addition);
    // A new file has no lines before it, so nothing is skipped.
    assert_eq!(super::hunks("@@ -0,0 +1 @@\n+notes\n")[0].skipped, 0);
}

/// `blockDiffPatch.ts` sends up to 3,000 lines of whole hunks per file; all of them are shown,
/// and only the engine's `truncated` says there was more.
#[test]
fn a_full_size_patch_is_drawn_whole_and_truncation_is_the_engines() {
    let patch = format!("@@ -0,0 +1,2999 @@\n{}", "+line\n".repeat(2999));
    assert_eq!(hunks(&patch)[0].lines.len(), 2999);
}
