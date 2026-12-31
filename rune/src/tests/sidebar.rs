//! `SidebarRail` (EFT-380): its drag within `threadSidebarWidth.ts`'s bounds, the collapse drag,
//! the double-click reset, the keyboard and assistive paths, and the state saved for the next
//! launch, driven through the window and read back from its accessibility tree.

use rune::Mods;
use rune::a11y::ActionData;

use super::*;

const MID: f32 = 300.0;

fn rail(rt: &Runtime<Shell>) -> Value {
    node(&tree(rt), "sidebar-rail").expect("the rail shows beside a docked sidebar")
}

fn width(rt: &Runtime<Shell>) -> f32 {
    rect(rt, "sidebar")[2]
}

/// A press at `from`, a move to `to` and a release there, as a mouse drag is.
fn drag(rt: &mut Runtime<Shell>, from: f32, to: f32) {
    rt.pointer_down(from, MID);
    rt.frame(0.0);
    rt.pointer_move((from + to) / 2.0, MID);
    rt.pointer_move(to, MID);
    rt.frame(0.0);
    rt.pointer_up(to, MID);
    rt.frame(0.0);
}

fn chosen(rt: &mut Runtime<Shell>) -> Option<f32> {
    read(rt, |s| s.sidebar.width)
}

fn reset_action(rt: &mut Runtime<Shell>) {
    let id = rail(rt)["customActions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|a| a["description"] == "Reset sidebar width")
        .and_then(|a| a["id"].as_i64())
        .expect("the rail offers Reset sidebar width") as i32;
    assert!(rt.accessibility_action(
        "sidebar-rail",
        Action::CustomAction,
        Some(ActionData::CustomAction(id))
    ));
    rt.frame(0.0);
}

fn state_file(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("rune-sidebar-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir.join("sidebar.json")
}

/// A window whose sidebar state is kept at `path`, as a connected window keeps it in its state
/// folder: what a launch restores.
fn launched(size: (f32, f32), path: &std::path::Path) -> Runtime<Shell> {
    let mut rt = observed(size);
    let path = path.to_owned();
    rt.update(move |s, _| s.sidebar.use_saved(path));
    rt.frame(0.0);
    rt
}

/// At 1216 points the rail straddles the sidebar's 272-point edge as Electron's `-right-2 w-4`
/// rail does from the container's padding edge. A drag follows the pointer between the 272-point
/// minimum and what leaves the conversation 640; the half of the rail over the conversation takes
/// the pointer too. Past 384 the row beside the sidebar is under 760 and the panel becomes a sheet.
#[test]
fn the_rail_drags_the_width_within_electrons_bounds() {
    let studio = Target::worker("studio", "atlas", "b");
    let mut rt = observed((1216.0, 600.0));
    open_by_keyboard(&mut rt, &studio);
    let r = rail(&rt);
    assert_eq!(r["role"], "splitter", "{r}");
    assert_eq!(r["name"], "Resize main sidebar");
    assert_eq!(r["orientation"], "vertical");
    assert_eq!(r["range"], serde_json::json!([272.0, 272.0, 576.0, 16.0]));
    assert!(
        r["description"]
            .as_str()
            .is_some_and(|d| d.contains("from 272 to 576 points") && d.contains("640")),
        "{r}"
    );
    for action in [
        "focus",
        "increment",
        "decrement",
        "set-value",
        "custom-action",
    ] {
        assert!(
            r["actions"].as_array().unwrap().iter().any(|a| a == action),
            "{action}: {r}"
        );
    }
    assert_eq!(rect(&rt, "sidebar-rail"), [263.0, 0.0, 16.0, 600.0]);

    // Grabbed on its conversation side, 6 points past the edge.
    drag(&mut rt, 278.0, 378.0);
    assert_eq!(width(&rt), 372.0);
    assert_eq!(chosen(&mut rt), Some(372.0));
    assert_eq!(rect(&rt, "conversation"), [372.0, 0.0, 464.0, 600.0]);
    assert_eq!(
        rect(&rt, &studio.key("inspector")),
        [836.0, 0.0, 380.0, 600.0]
    );
    assert_eq!(rail(&rt)["range"][0], 372.0);

    drag(&mut rt, 370.0, 2000.0);
    assert_eq!(width(&rt), 576.0, "640 is left for the conversation");
    assert_eq!(rect(&rt, "conversation"), [576.0, 0.0, 640.0, 600.0]);
    assert!(
        node(&tree(&rt), &studio.key("inspector")).is_none(),
        "the panel is a sheet"
    );

    drag(&mut rt, 574.0, 200.0);
    assert_eq!(width(&rt), 272.0, "never under the minimum");
    assert!(!read(&mut rt, |s| s.sidebar.closed));
    assert_eq!(rect(&rt, &studio.key("inspector"))[2], 380.0);
}

/// A drag left of a quarter of the minimum draws the sidebar out of the row while the pointer is
/// down, as Electron slides it off, and collapses it on release with the width at its minimum;
/// focus on the rail moves to the toggle. ⌘B brings it back at that width.
#[test]
fn dragging_past_the_collapse_point_collapses_the_sidebar() {
    let mut rt = observed((1216.0, 600.0));
    drag(&mut rt, 272.0, 400.0);
    act(&mut rt, "sidebar-rail", Action::Focus);
    rt.pointer_down(398.0, MID);
    rt.frame(0.0);
    rt.pointer_move(60.0, MID);
    rt.frame(0.0);
    assert_eq!(rect(&rt, "conversation")[0], 0.0, "drawn out of the row");
    assert_eq!(rect(&rt, "sidebar")[0], -272.0);
    assert!(
        has_state(&node(&tree(&rt), "sidebar-toggle").unwrap(), "checked"),
        "still open until release"
    );
    rt.pointer_move(80.0, MID);
    rt.frame(0.0);
    assert_eq!(
        rect(&rt, "sidebar"),
        [0.0, 0.0, 272.0, 600.0],
        "back over the point"
    );
    rt.pointer_move(40.0, MID);
    rt.pointer_up(40.0, MID);
    rt.frame(0.0);
    assert!(node(&tree(&rt), "sidebar").is_none());
    assert!(read(&mut rt, |s| s.sidebar.closed));
    assert_eq!(chosen(&mut rt), Some(272.0));
    assert_eq!(
        rt.elements()
            .into_iter()
            .find(|e| e.focused)
            .and_then(|e| e.key)
            .as_deref(),
        Some("sidebar-toggle")
    );
    assert_eq!(rect(&rt, "conversation")[0], 0.0);

    rt.key(KeyEvent {
        key: Key::Command('b'),
        mods: Mods {
            cmd: true,
            ..Default::default()
        },
    });
    rt.settle_all();
    rt.frame(0.0);
    assert_eq!(rect(&rt, "sidebar"), [0.0, 0.0, 272.0, 600.0]);
}

/// Escape during a drag cancels it: the width goes back to what it was, and nothing collapses.
#[test]
fn a_cancelled_drag_restores_the_width() {
    let mut rt = observed((1216.0, 600.0));
    drag(&mut rt, 272.0, 330.0);
    rt.pointer_down(328.0, MID);
    rt.frame(0.0);
    rt.pointer_move(20.0, MID);
    rt.frame(0.0);
    press(&mut rt, Key::Escape);
    rt.pointer_up(20.0, MID);
    rt.frame(0.0);
    assert_eq!(width(&rt), 330.0);
    assert!(!read(&mut rt, |s| s.sidebar.closed));
}

/// A double-click on the rail forgets the chosen width (`resetSidebarWidth`), as Return on the
/// focused rail and its Reset sidebar width action do. On macOS the default draws at 272.
#[test]
fn double_click_return_and_the_action_reset_the_width() {
    let mut rt = observed((1216.0, 600.0));
    drag(&mut rt, 272.0, 450.0);
    assert_eq!(width(&rt), 450.0);
    for _ in 0..2 {
        rt.pointer_down(449.0, MID);
        rt.pointer_up(449.0, MID);
    }
    rt.frame(0.0);
    assert_eq!(chosen(&mut rt), None);
    assert_eq!(width(&rt), 272.0);

    drag(&mut rt, 272.0, 450.0);
    act(&mut rt, "sidebar-rail", Action::Focus);
    press(&mut rt, Key::Enter);
    assert_eq!(chosen(&mut rt), None);

    drag(&mut rt, 272.0, 450.0);
    reset_action(&mut rt);
    assert_eq!(chosen(&mut rt), None);
    assert_eq!(width(&rt), 272.0);
}

/// The focused rail is a window splitter: Right and Left step 16 points, Home and End go to the
/// bounds, and assistive technology's increment, decrement and set value do the same, clamped.
#[test]
fn the_keyboard_and_assistive_technology_resize_it() {
    let mut rt = observed((1216.0, 600.0));
    act(&mut rt, "sidebar-rail", Action::Focus);
    press(&mut rt, Key::Right);
    assert_eq!(width(&rt), 288.0);
    press(&mut rt, Key::End);
    assert_eq!(width(&rt), 576.0);
    press(&mut rt, Key::Right);
    assert_eq!(width(&rt), 576.0);
    press(&mut rt, Key::Home);
    assert_eq!(width(&rt), 272.0);
    press(&mut rt, Key::Left);
    assert_eq!(width(&rt), 272.0);

    act(&mut rt, "sidebar-rail", Action::Increment);
    assert_eq!(width(&rt), 288.0);
    act(&mut rt, "sidebar-rail", Action::Decrement);
    assert_eq!(width(&rt), 272.0);
    assert!(rt.accessibility_action(
        "sidebar-rail",
        Action::SetValue,
        Some(ActionData::NumericValue(400.0))
    ));
    rt.frame(0.0);
    assert_eq!(width(&rt), 400.0);
    assert!(rt.accessibility_action(
        "sidebar-rail",
        Action::SetValue,
        Some(ActionData::NumericValue(9000.0))
    ));
    rt.frame(0.0);
    assert_eq!(width(&rt), 576.0);
}

/// The chosen width is kept as chosen and drawn within each window's bounds: a narrower wide
/// window clamps it without forgetting it, and a narrow window's drawer is its own width with no
/// rail, its open state never saved.
#[test]
fn the_width_follows_the_window_and_the_drawer_keeps_its_own() {
    let path = state_file("window");
    let mut rt = launched((1600.0, 600.0), &path);
    drag(&mut rt, 272.0, 500.0);
    assert_eq!(width(&rt), 500.0);
    let saved = std::fs::read_to_string(&path).unwrap();

    let mut rt = launched((1000.0, 600.0), &path);
    assert_eq!(width(&rt), 360.0, "1000 less 640");
    assert_eq!(chosen(&mut rt), Some(500.0));
    assert_eq!(
        rail(&rt)["range"],
        serde_json::json!([360.0, 272.0, 360.0, 16.0])
    );

    let mut rt = launched((767.0, 600.0), &path);
    assert!(node(&tree(&rt), "sidebar").is_none());
    act(&mut rt, "sidebar-toggle", Action::Click);
    assert_eq!(rect(&rt, "sidebar"), [0.0, 0.0, 755.0, 600.0]);
    assert!(
        node(&tree(&rt), "sidebar-rail").is_none(),
        "the drawer has no rail"
    );
    press(&mut rt, Key::Escape);
    assert_eq!(std::fs::read_to_string(&path).unwrap(), saved);

    let mut rt = launched((1600.0, 600.0), &path);
    assert_eq!(width(&rt), 500.0);
    assert!(!read(&mut rt, |s| s.sidebar.drawer_open));
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

/// What a relaunch restores: the width and the wide window's collapsed state as last saved
/// (`chat_thread_sidebar_open`, `chat_thread_sidebar_width`). No file, an unreadable one, or a
/// width that is not a positive number keeps the defaults, and a width under `13rem` reads as it.
#[test]
fn a_relaunch_restores_the_saved_width_and_open_state() {
    let path = state_file("relaunch");
    let mut rt = launched((1216.0, 600.0), &path);
    assert_eq!(width(&rt), 272.0, "no file: the default");
    assert!(!path.exists(), "nothing is written until something changes");
    drag(&mut rt, 272.0, 420.0);
    act(&mut rt, "sidebar-toggle", Action::Click);
    assert!(node(&tree(&rt), "sidebar").is_none());
    let saved: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(
        saved,
        serde_json::json!({"chat_thread_sidebar_open": false, "chat_thread_sidebar_width": 420.0})
    );

    let mut rt = launched((1216.0, 600.0), &path);
    assert!(
        node(&tree(&rt), "sidebar").is_none(),
        "relaunched collapsed"
    );
    act(&mut rt, "sidebar-toggle", Action::Click);
    assert_eq!(width(&rt), 420.0);
    reset_action(&mut rt);
    let saved: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(
        saved,
        serde_json::json!({"chat_thread_sidebar_open": true, "chat_thread_sidebar_width": null})
    );
    let left: Vec<_> = std::fs::read_dir(path.parent().unwrap())
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(
        left,
        ["sidebar.json"],
        "each save replaced the file, no temporary left"
    );

    for (written, open, chosen_width) in [
        ("not json", true, None),
        (r#"{"chat_thread_sidebar_width": -4}"#, true, None),
        (r#"{"chat_thread_sidebar_width": "wide"}"#, true, None),
        (
            r#"{"chat_thread_sidebar_open": false, "chat_thread_sidebar_width": 100}"#,
            false,
            Some(100.0),
        ),
    ] {
        std::fs::write(&path, written).unwrap();
        let mut rt = launched((1216.0, 600.0), &path);
        assert_eq!(read(&mut rt, |s| s.sidebar.closed), !open, "{written}");
        assert_eq!(chosen(&mut rt), chosen_width, "{written}");
        assert_eq!(
            theme::sidebar_width(1216.0, chosen_width),
            272.0,
            "{written}"
        );
    }
    assert_eq!(theme::sidebar_width(1600.0, Some(100.0)), 272.0);
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

/// Without a state folder (the fixture, a test) nothing is written, and each window starts open
/// at the default, as before.
#[test]
fn a_window_without_a_state_folder_saves_nothing() {
    let mut rt = observed((1216.0, 600.0));
    drag(&mut rt, 272.0, 400.0);
    assert_eq!(width(&rt), 400.0);
    let rt = observed((1216.0, 600.0));
    assert_eq!(width(&rt), 272.0);
}

/// ⌘B as macOS sends it, with `logo` set beside `cmd`, collapses and restores the sidebar and saves
/// it, as the toggle does; `isSidebarToggleShortcut` refuses it only with Shift or Option.
#[test]
fn the_native_command_b_toggles_and_saves_the_sidebar() {
    let path = state_file("shortcut");
    let mut rt = launched((1216.0, 600.0), &path);
    let chord = |rt: &mut Runtime<Shell>, mods: Mods| {
        rt.key(KeyEvent {
            key: Key::Command('b'),
            mods,
        });
        rt.settle_all();
        rt.frame(0.0);
    };
    let native = Mods {
        cmd: true,
        logo: true,
        ..Default::default()
    };
    for refused in [
        Mods {
            shift: true,
            ..native
        },
        Mods {
            alt: true,
            ..native
        },
    ] {
        chord(&mut rt, refused);
        assert!(node(&tree(&rt), "sidebar").is_some(), "{refused:?}");
    }
    chord(&mut rt, native);
    assert!(
        node(&tree(&rt), "sidebar").is_none(),
        "native ⌘B collapses it"
    );
    let saved: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(saved["chat_thread_sidebar_open"], false);
    chord(&mut rt, native);
    assert_eq!(width(&rt), 272.0, "and restores it");

    act(&mut rt, "sidebar-toggle", Action::Click);
    assert!(
        node(&tree(&rt), "sidebar").is_none(),
        "the toggle collapses it too"
    );
    let rt = launched((1216.0, 600.0), &path);
    assert!(
        node(&tree(&rt), "sidebar").is_none(),
        "and a relaunch keeps it collapsed"
    );
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

/// Settings over a resized sidebar (EFT-381's modal): opened from the sidebar's button, the modal
/// holds focus and the rail behind it is inert, out of the tree, refusing focus, skipped by Tab
/// and deaf to a drag. Escape gives focus back to the button, with the rail at the same width.
#[test]
fn settings_opens_over_the_rail_and_returns_to_it_at_its_width() {
    let mut rt = observed((1280.0, 800.0));
    drag(&mut rt, 272.0, 400.0);
    assert_eq!(width(&rt), 400.0);

    act(&mut rt, "settings", Action::Click);
    let nodes = tree(&rt);
    assert!(has_state(
        &node(&nodes, settings::MODAL).expect("Settings opens"),
        "focused"
    ));
    assert!(
        node(&nodes, "sidebar-rail").is_none(),
        "inert behind the modal"
    );
    assert!(!rt.accessibility_action("sidebar-rail", Action::Focus, None));
    for _ in 0..10 {
        press(&mut rt, Key::Tab);
        assert!(!has_state(&rail_or_null(&rt), "focused"));
    }
    drag(&mut rt, 401.0, 600.0);
    assert!(
        read(&mut rt, |s| s.settings.is_some()),
        "a press there stays in Settings"
    );
    assert_eq!(chosen(&mut rt), Some(400.0));

    press(&mut rt, Key::Escape);
    assert!(read(&mut rt, |s| s.settings.is_none()));
    assert_eq!(
        rt.elements()
            .into_iter()
            .find(|e| e.focused)
            .and_then(|e| e.key)
            .as_deref(),
        Some("settings")
    );
    assert_eq!(width(&rt), 400.0);
    assert_eq!(rail(&rt)["range"][0], 400.0);
}

fn rail_or_null(rt: &Runtime<Shell>) -> Value {
    node(&tree(rt), "sidebar-rail").unwrap_or_default()
}

fn relaunched(path: &std::path::Path) -> Runtime<Shell> {
    let mut rt = observed((1280.0, 800.0));
    let path = path.to_owned();
    rt.update(move |s, _| s.use_saved_sidebar(path));
    rt.frame(0.0);
    rt
}

fn expanded(rt: &Runtime<Shell>, key: &str) -> bool {
    let node = node(&tree(rt), key).unwrap_or_else(|| panic!("{key} is not drawn"));
    has_state(&node, "expanded")
}

/// A relaunch draws the sidebar as it was left: Show, Sort, and each host's own folds.
#[test]
fn folds_show_and_sort_come_back_after_a_relaunch_for_each_host() {
    let path = state_file("folds");
    let (local, studio) = (
        Target::session("local", "atlas"),
        Target::session("studio", "atlas"),
    );
    let mut rt = relaunched(&path);
    let bursts = local.key("bursts");
    assert!(expanded(&rt, &bursts) && expanded(&rt, &studio.key("bursts")));
    act(&mut rt, &bursts, Action::Click);
    act(&mut rt, &local.key("bursts-menu"), Action::Click);
    act(&mut rt, &local.key("bursts-show-Working"), Action::Click);
    act(&mut rt, &local.key("bursts-menu"), Action::Click);
    act(&mut rt, &local.key("bursts-sort-Name"), Action::Click);
    let mut folded = relaunched(&path);
    assert!(
        !expanded(&folded, &bursts),
        "the local session's fold came back"
    );
    assert!(
        expanded(&folded, &studio.key("bursts")),
        "the same session ID on another host keeps its own fold"
    );
    assert_eq!(
        read(&mut folded, |s| (s.sidebar.show, s.sidebar.sort)),
        (
            Some(crate::sidebar::Show::Working),
            Some(crate::sidebar::Sort::Name)
        )
    );

    // A session's row, a host's shelf, the Completed fold and a block group.
    let shelf = crate::model::host_key("shelf", "studio");
    act(&mut folded, &shelf, Action::Click);
    let row = local.key("session");
    folded.update({
        let (row, local) = (row.clone(), local.clone());
        move |s, _| {
            s.history.set_folder(row, false);
            s.sidebar
                .expanded_rest
                .insert((local.clone(), crate::sidebar::Show::Working));
            s.sidebar.block_groups_open.insert((local, "shell"), true);
        }
    });
    folded.frame(0.0);
    let mut rt = relaunched(&path);
    assert!(!expanded(&rt, &shelf));
    assert!(node(&tree(&rt), &bursts).is_none(), "its row is folded");
    assert!(read(&mut rt, move |s| {
        !s.history.folder_open(&row, false)
            && s.sidebar
                .expanded_rest
                .contains(&(local.clone(), crate::sidebar::Show::Working))
            && s.sidebar.block_groups_open.get(&(local, "shell")) == Some(&true)
            && s.sidebar.folded_hosts.len() == 1
    }));
    std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
}

/// An older file has no folds, and a damaged or newer one loses only what cannot be read.
#[test]
fn an_older_or_damaged_sidebar_file_keeps_what_it_can() {
    let path = state_file("folds-damaged");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    for (view, show, hosts) in [
        ("", None, 0),
        (r#", "view": "gone""#, None, 0),
        (r#", "view": [1, {}]"#, None, 0),
        (
            r#", "view": {"show": "later", "sort": 7, "foldedHosts": {"a": 1}}"#,
            None,
            0,
        ),
        (
            r#", "view": {"show": "all", "foldedHosts": [null, "studio"], "foldedBursts": [["local"], 3],
                "openRest": [["local", "atlas", "later"]], "groups": [["local", "atlas", "other", true],
                ["local", "atlas", "shell"]], "sessions": {"session:local:atlas": "yes"}}"#,
            Some(crate::sidebar::Show::All),
            1,
        ),
    ] {
        std::fs::write(
            &path,
            format!(r#"{{"chat_thread_sidebar_width": 300.0{view}}}"#),
        )
        .unwrap();
        let mut rt = relaunched(&path);
        assert_eq!(
            read(&mut rt, |s| (
                s.sidebar.width,
                s.sidebar.show,
                s.sidebar.sort,
                s.sidebar.folded_hosts.len()
            )),
            (Some(300.0), show, None, hosts),
            "{view}"
        );
        assert!(read(&mut rt, |s| s.sidebar.folded_bursts.is_empty()
            && s.sidebar.expanded_rest.is_empty()
            && s.sidebar.block_groups_open.is_empty()
            && s.history.folders.is_empty()));
    }
    std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
}
