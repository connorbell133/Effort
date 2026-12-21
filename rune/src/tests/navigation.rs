//! Links, Back and Forward, panel tabs by keyboard, and large text (EFT-365), driven through the
//! real window's keys and read back from its accessibility tree.

use rune::Mods;

use super::*;
use model::{Session, SessionKind};

fn command(rt: &mut Runtime<Shell>, c: char) {
    rt.key(KeyEvent {
        key: Key::Command(c),
        mods: Mods {
            cmd: true,
            ..Default::default()
        },
    });
    rt.settle_all();
    rt.frame(0.0);
}

fn focused(rt: &Runtime<Shell>) -> Option<String> {
    rt.elements().into_iter().find(|e| e.focused)?.key
}

fn follow(rt: &mut Runtime<Shell>, link: &str) {
    rt.update(|s, tx| s.follow(link, tx));
    rt.frame(0.0);
}

fn sidebar_offset(rt: &Runtime<Shell>) -> f64 {
    rt.scroll_offset_f64("sidebar-list")
        .expect("sidebar mounted")
        .1
}

#[test]
fn back_returns_to_the_row_a_keyboard_opened_and_the_sidebars_scroll() {
    // Short enough that the sidebar scrolls to reach studio's worker.
    let mut rt = observed((960.0, 330.0));
    let local = Target::worker("local", "atlas", "a");
    let studio = Target::worker("studio", "atlas", "b");
    let nodes = tree(&rt);
    let back = node(&nodes, "history-back").expect("Go back");
    assert_eq!(back["name"], "Go back");
    assert!(
        has_state(&back, "disabled"),
        "nothing to go back to: {back}"
    );

    open_by_keyboard(&mut rt, &local);
    act(&mut rt, &studio.key("worker"), Action::Focus);
    rt.settle_all();
    rt.frame(0.0);
    let left = sidebar_offset(&rt);
    assert!(left > 0.0, "focusing the row scrolled the sidebar to it");
    press(&mut rt, Key::Enter);
    assert_eq!(selected_rows(&tree(&rt)), [studio.key("worker")]);
    assert!(!has_state(
        &node(&tree(&rt), "history-back").unwrap(),
        "disabled"
    ));

    // Somewhere else entirely, then Back.
    rt.update(|_, tx| tx.scroll_to_instant("sidebar-list", 0.0, 0.0));
    act(
        &mut rt,
        &local.session_target().key("session"),
        Action::Focus,
    );
    rt.settle_all();
    rt.frame(0.0);
    command(&mut rt, '[');
    assert_eq!(selected_rows(&tree(&rt)), [local.key("worker")]);
    assert_eq!(
        focused(&rt),
        Some(studio.key("worker")),
        "the row it left by"
    );
    assert!(
        (sidebar_offset(&rt) - left).abs() < 0.5,
        "sidebar at {} not {left}",
        sidebar_offset(&rt)
    );

    // Forward returns to studio, with the focus Back was pressed from.
    command(&mut rt, ']');
    assert_eq!(selected_rows(&tree(&rt)), [studio.key("worker")]);
    assert_eq!(focused(&rt), Some(local.session_target().key("session")));
    assert!(has_state(
        &node(&tree(&rt), "history-forward").unwrap(),
        "disabled"
    ));
    // The Go back button does what ⌘[ does.
    act(&mut rt, "history-back", Action::Click);
    rt.settle_all();
    rt.frame(0.0);
    assert_eq!(selected_rows(&tree(&rt)), [local.key("worker")]);
}

#[test]
fn new_effort_back_restores_worker_focus_and_draft() {
    let mut rt = observed((960.0, 640.0));
    let worker = Target::worker("local", "atlas", "a");
    open_by_keyboard(&mut rt, &worker);
    rt.update(|s, _| {
        s.drafts
            .entry(worker.clone())
            .or_default()
            .replace_text("Keep my draft");
    });
    act(&mut rt, "new-effort", Action::Focus);
    press(&mut rt, Key::Enter);
    assert!(node(&tree(&rt), "new-effort-page").is_some());
    command(&mut rt, '[');
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(worker.clone())
    );
    assert_eq!(focused(&rt).as_deref(), Some("new-effort"));
    assert_eq!(
        read(&mut rt, |s| s.drafts[&worker].text.clone()),
        "Keep my draft"
    );
    command(&mut rt, ']');
    assert!(node(&tree(&rt), "new-effort-page").is_some());
}

#[test]
fn links_open_only_what_they_name_on_the_host_they_name() {
    let mut rt = observed((1280.0, 800.0));
    let studio = Target::worker("studio", "atlas", "b");
    let status =
        |rt: &Runtime<Shell>| node(&tree(rt), "conversation-status").unwrap()["name"].clone();

    // An unknown host while This Mac has an `atlas` with a worker `a`: nothing is selected.
    for (link, code) in [
        ("/otherhost/atlas/a", "host-not-found"),
        ("/LOCAL/atlas/a", "host-not-found"),
        ("/local/atlas@studio/b@studio", "host-mismatch"),
        ("/studio/atlas/b", "host-mismatch"),
        ("/local/%ZZ", "page-not-found"),
        ("/offline/atlas@offline", "host-unavailable"),
    ] {
        follow(&mut rt, link);
        let nodes = tree(&rt);
        assert_eq!(status(&rt), code, "{link}");
        assert!(selected_rows(&nodes).is_empty(), "{link} selected a row");
        assert!(node(&nodes, "link-error").is_some(), "{link}");
        assert!(node(&nodes, &studio.key("composer")).is_none(), "{link}");
    }
    follow(&mut rt, "/studio/atlas%40studio/b%40studio");
    assert_eq!(selected_rows(&tree(&rt)), [studio.key("worker")]);

    // Back steps through the refusals as they were, each still refused.
    command(&mut rt, '[');
    assert_eq!(status(&rt), "host-unavailable");
    command(&mut rt, '[');
    assert_eq!(status(&rt), "page-not-found");
    command(&mut rt, ']');
    command(&mut rt, ']');
    assert_eq!(selected_rows(&tree(&rt)), [studio.key("worker")]);

    // A dotted effort name is a name, not a file.
    rt.update(|s, _| {
        s.nav.sessions.push(Session {
            host: "local".into(),
            id: "v1.2".into(),
            name: "v1.2".into(),
            label: None,
            kind: SessionKind::Effort,
            workers: vec![],
            inbox: vec![],
        })
    });
    follow(&mut rt, "/local/v1.2");
    assert_eq!(
        selected_rows(&tree(&rt)),
        [Target::session("local", "v1.2").key("session")]
    );
}

/// The engine's identity, not the name, holds a selection and its draft: a renamed session keeps
/// both, under the same keys.
#[test]
fn a_renamed_session_keeps_its_selection_draft_and_keys() {
    let mut rt = observed((1280.0, 800.0));
    let studio = Target::worker("studio", "atlas", "b");
    open_by_keyboard(&mut rt, &studio);
    act(&mut rt, &studio.key("composer"), Action::Focus);
    press(&mut rt, Key::Text("still mine".into()));
    rt.update(|s, _| {
        let session = s
            .nav
            .sessions
            .iter_mut()
            .find(|x| x.host == "studio")
            .unwrap();
        session.name = "Atlas renamed".into();
    });
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert_eq!(selected_rows(&nodes), [studio.key("worker")]);
    assert_eq!(
        node(&nodes, &studio.session_target().key("session")).unwrap()["name"],
        "Atlas renamed"
    );
    assert_eq!(
        read(&mut rt, |s| s.drafts[&studio].text.clone()),
        "still mine"
    );
}

/// Base UI's tabs: Tab reaches the open one, Left and Right (Home, End) move focus without opening,
/// Return or Space opens the focused tab.
#[test]
fn the_panel_tabs_work_from_the_keyboard() {
    let studio = Target::worker("studio", "atlas", "b");
    let mut rt = observed((1280.0, 800.0));
    open_by_keyboard(&mut rt, &studio);
    let panel = |rt: &mut Runtime<Shell>| read(rt, |s| s.panel);
    act(&mut rt, "inspector-tab:session", Action::Focus);
    press(&mut rt, Key::Right);
    assert_eq!(focused(&rt).as_deref(), Some("inspector-tab:inbox"));
    assert_eq!(panel(&mut rt), Panel::Session, "arrows move focus only");
    press(&mut rt, Key::Enter);
    assert_eq!(panel(&mut rt), Panel::Inbox);
    let nodes = tree(&rt);
    let inbox = node(&nodes, "inspector-tab:inbox").unwrap();
    assert!(
        has_state(&inbox, "selected") || has_state(&inbox, "checked"),
        "{inbox}"
    );
    assert_eq!(
        node(&nodes, "inspector-inbox").unwrap()["role"],
        "tab-panel"
    );
    press(&mut rt, Key::End);
    assert_eq!(focused(&rt).as_deref(), Some("inspector-tab:bursts"));
    press(&mut rt, Key::Text(" ".into()));
    assert_eq!(panel(&mut rt), Panel::Bursts);
    press(&mut rt, Key::Home);
    assert_eq!(focused(&rt).as_deref(), Some("inspector-tab:session"));
    press(&mut rt, Key::Left);
    assert_eq!(
        focused(&rt).as_deref(),
        Some("inspector-tab:bursts"),
        "wraps"
    );

    // Tab leaves the tab list from the open tab, not from each of them.
    act(&mut rt, &studio.key("composer"), Action::Focus);
    rt.key(KeyEvent {
        key: Key::Tab,
        mods: Default::default(),
    });
    rt.frame(0.0);
    let mut seen = vec![];
    for _ in 0..12 {
        if let Some(key) = focused(&rt) {
            seen.push(key);
        }
        press(&mut rt, Key::Tab);
    }
    let tabs: Vec<_> = seen
        .iter()
        .filter(|k| k.starts_with("inspector-tab:"))
        .collect();
    assert!(
        tabs.iter().all(|k| *k == "inspector-tab:bursts"),
        "only the open tab is a Tab stop: {seen:?}"
    );
}

fn assert_usable(rt: &mut Runtime<Shell>, target: &Target, window: f32) {
    // A narrow window's sidebar is a closed drawer: open it to read the selection, then close it.
    let drawer = node(&tree(rt), "sidebar").is_none();
    if drawer {
        act(rt, "sidebar-toggle", Action::Click);
    }
    let nodes = tree(rt);
    assert_eq!(selected_rows(&nodes), [target.key("worker")]);
    if drawer {
        press(rt, Key::Escape);
        assert!(node(&tree(rt), "sidebar").is_none());
    }
    // The whole name ("Worker b" is 60 points), clear of the header's buttons.
    let [x, _, w, _] = rect(rt, "conversation-title");
    let [rex, ..] = rect(rt, &target.key("open-in-rex"));
    assert!(
        w >= 60.0 && x + w <= rex - 12.0,
        "the block's title is shown ({x} + {w})"
    );
    let [cx, _, cw, _] = rect(rt, &target.key("composer"));
    assert!(
        cw >= 200.0 && cx + cw <= window,
        "composer {cx} + {cw} in {window}"
    );
    act(rt, &target.key("composer"), Action::Focus);
    press(rt, Key::Text("x".into()));
    assert!(read(rt, |s| s.drafts[target].text.ends_with('x')));
}

/// At 200 % text the window lays out in half the points, as the renderer's rem layout does: the
/// panel becomes a sheet, the block stays named and selected, and the composer takes text.
#[test]
fn large_text_and_intermediate_widths_keep_the_block_and_composer() {
    let studio = Target::worker("studio", "atlas", "b");
    // Under 768 points (1280 or 1440 at 200 %, 1024 at 200 % is 512) the sidebar is a drawer.
    // At 1024 the 272-point sidebar leaves a 752-point row: the panel is a sheet.
    for (size, text_scale, docked) in [
        ((1024.0, 768.0), 1.0, false),
        ((1100.0, 800.0), 1.0, true),
        ((1280.0, 800.0), 1.0, true),
        ((1024.0, 768.0), 2.0, false),
        ((1280.0, 800.0), 2.0, false),
        ((1440.0, 900.0), 2.0, false),
    ] {
        let mut rt = observed(size);
        rt.set_system_text_scale(text_scale);
        rt.frame(0.0);
        if theme::sidebar_is_drawer(size.0 / text_scale) {
            act(&mut rt, "sidebar-toggle", Action::Click);
        }
        open_by_keyboard(&mut rt, &studio);
        rt.settle_all();
        rt.frame(0.0);
        let window = size.0 / text_scale;
        let inspector = rt
            .elements()
            .into_iter()
            .any(|e| e.key.as_deref() == Some(&studio.key("inspector")));
        assert_eq!(inspector, docked, "{size:?} at {text_scale}");
        if docked {
            let [x, ..] = rect(&rt, &studio.key("inspector"));
            assert!(x - 272.0 >= 440.0, "the chat keeps 27.5rem at {size:?}");
        }
        assert_usable(&mut rt, &studio, window);
    }
}

/// ⌘= and ⌘− step Electron's zoom level by half, ⌘0 resets it; zoomed past the dock rule the panel
/// moves to the sheet.
#[test]
fn command_plus_zooms_as_electrons_view_menu() {
    let studio = Target::worker("studio", "atlas", "b");
    let mut rt = observed((1280.0, 800.0));
    open_by_keyboard(&mut rt, &studio);
    let docked = |rt: &Runtime<Shell>| {
        rt.elements()
            .into_iter()
            .any(|e| e.key.as_deref() == Some(&studio.key("inspector")))
    };
    assert!(docked(&rt));
    for _ in 0..4 {
        command(&mut rt, '=');
    }
    assert_eq!(read(&mut rt, |s| s.zoom_level), 2.0);
    assert!(!docked(&rt), "1.2² × 1280 leaves no room to dock");
    assert_usable(&mut rt, &studio, 1280.0 / 1.44);
    command(&mut rt, '-');
    assert_eq!(read(&mut rt, |s| s.zoom_level), 1.5);
    command(&mut rt, '0');
    assert_eq!(read(&mut rt, |s| s.zoom_level), 0.0);
    assert!(docked(&rt));
}

/// A report opens its own worker's conversation on its own host, never a namesake's.
#[test]
fn an_inbox_report_opens_its_workers_conversation_on_its_host() {
    let local = Target::worker("local", "atlas", "b");
    let studio = Target::worker("studio", "atlas", "b");
    let other = Target::worker("studio", "atlas", "c");
    let mut rt = observed((1280.0, 800.0));
    rt.update(|s, _| {
        let c = model::Worker {
            id: "c".into(),
            name: "Worker c".into(),
            state: "idle".into(),
            ..Default::default()
        };
        s.nav.insert_worker("studio", "atlas", None, c);
        for session in s.nav.sessions.iter_mut().filter(|x| x.id == "atlas") {
            session.inbox.push(InboxItem {
                id: "report-1".into(),
                kind: InboxKind::Done,
                block: Some("b".into()),
                title: "Finished".into(),
                text: "Done.".into(),
                generation: Some("1".into()),
                actionable: true,
            });
        }
    });
    rt.frame(0.0);
    open_by_keyboard(&mut rt, &local);
    open_by_keyboard(&mut rt, &other);
    rt.click("inspector-tab:inbox");
    rt.frame(0.0);
    let report = model::item_key("inbox-item", &other.session_target(), "report-1");
    act(&mut rt, &report, Action::Click);
    assert_eq!(selected_rows(&tree(&rt)), [studio.key("worker")]);
    // And Back returns to the worker the report was read from.
    command(&mut rt, '[');
    assert_eq!(selected_rows(&tree(&rt)), [other.key("worker")]);
}

#[test]
fn folders_fold_by_keyboard_and_a_link_opens_only_its_own() {
    let mut rt = observed((1280.0, 800.0));
    let local = Target::session("local", "atlas");
    let studio = Target::session("studio", "atlas");
    let worker = Target::worker("studio", "atlas", "b");
    let shown = |rt: &Runtime<Shell>, t: &Target| node(&tree(rt), &t.key("worker")).is_some();
    assert!(
        shown(&rt, &worker),
        "the fixture's scenes have every folder open"
    );

    for session in [&local, &studio] {
        act(&mut rt, &session.key("session"), Action::Focus);
        press(&mut rt, Key::Left);
    }
    assert!(!shown(&rt, &worker));
    let chevron = node(&tree(&rt), &studio.key("collapse")).unwrap();
    assert_eq!(chevron["name"], "Expand Atlas");
    assert!(!has_state(&chevron, "expanded"), "{chevron}");
    assert_eq!(
        focused(&rt).as_deref(),
        Some(studio.key("session").as_str())
    );

    // A route reveals its own folder; the other stays as the human left it.
    follow(&mut rt, &route::link(&worker));
    assert!(shown(&rt, &worker));
    assert!(
        node(
            &tree(&rt),
            &Target::worker("local", "atlas", "a").key("worker")
        )
        .is_none()
    );

    act(&mut rt, &local.key("session"), Action::Focus);
    press(&mut rt, Key::Right);
    assert!(has_state(
        &node(&tree(&rt), &local.key("collapse")).unwrap(),
        "expanded"
    ));
}

#[test]
fn a_live_windows_folders_start_closed() {
    let h = crate::navigation::History::default();
    assert!(!h.folder_open("session:local:x", true));
    assert!(h.folder_open("session:local:x", false));
}

/// `threadSidebarWidth.ts` with Electron's macOS brand row: its 272-point minimum is over the
/// 256 default, so the sidebar is 272 at every width, at 200 % text too, down to the drawer at
/// 767 points. The dock rule reads the row beside the sidebar it actually has.
#[test]
fn the_sidebar_keeps_electrons_width_at_200_percent() {
    assert_eq!(theme::sidebar_min_width(), 272.0);
    for window in [1600.0, 1216.0, 896.0, 880.0, 772.0, 768.0] {
        assert_eq!(theme::sidebar_width(window, None), 272.0, "{window}");
        assert!(!theme::sidebar_is_drawer(window), "{window}");
    }
    assert!(theme::sidebar_is_drawer(767.0));
    assert_eq!(theme::sidebar_drawer_width(608.0), 596.0);
    // Below 1032 points the row beside the sidebar is under the dock's 760: always a sheet.
    assert_eq!(crate::view::inspector_width(880.0, 272.0), None);

    let studio = Target::worker("studio", "atlas", "b");
    let mut rt = observed((1600.0, 1000.0));
    open_by_keyboard(&mut rt, &studio);
    assert_eq!(rect(&rt, "sidebar")[2], 272.0);
    for _ in 0..8 {
        command(&mut rt, '=');
    }
    let window = 1600.0 / 1.2f32.powi(4);
    let narrow = rect(&rt, "sidebar")[2];
    assert!(
        (narrow - 272.0).abs() < 0.01,
        "{narrow} at {window} points wide"
    );
    assert_usable(&mut rt, &studio, window);
    command(&mut rt, '0');
    assert_eq!(rect(&rt, "sidebar")[2], 272.0);
}

/// The paired replay's window (EFT-377): 1216 × 600, where Electron's sidebar is 272 and the
/// docked panel 380, so the conversation between them is 564 wide.
#[test]
fn the_main_pane_matches_electron_at_1216() {
    let studio = Target::worker("studio", "atlas", "b");
    let mut rt = observed((1216.0, 600.0));
    open_by_keyboard(&mut rt, &studio);
    rt.settle_all();
    rt.frame(0.0);
    assert_eq!(rect(&rt, "sidebar"), [0.0, 0.0, 272.0, 600.0]);
    assert_eq!(rect(&rt, "conversation"), [272.0, 0.0, 564.0, 600.0]);
    assert_eq!(
        rect(&rt, &studio.key("inspector")),
        [836.0, 0.0, 380.0, 600.0]
    );
}

fn toggle(rt: &Runtime<Shell>) -> Value {
    node(&tree(rt), "sidebar-toggle").expect("the sidebar toggle shows")
}

/// Under 768 points the sidebar is `Sidebar`'s mobile sheet: closed, with the toggle over the
/// window and the header clear of it; open, the same rows over a backdrop, 12 short of the
/// window, the toggle focused. Escape, a press outside, the toggle, ⌘B and opening a row close
/// it, and focus goes back to the toggle each time.
#[test]
fn a_narrow_window_opens_the_sidebar_as_a_drawer() {
    let studio = Target::worker("studio", "atlas", "b");
    let mut rt = observed((767.0, 600.0));
    assert!(node(&tree(&rt), "sidebar").is_none());
    assert_eq!(rect(&rt, "sidebar-toggle"), [10.0, 12.0, 28.0, 28.0]);
    assert!(!has_state(&toggle(&rt), "checked"));
    assert_eq!(rect(&rt, "conversation"), [0.0, 0.0, 767.0, 600.0]);

    act(&mut rt, "sidebar-toggle", Action::Click);
    let nodes = tree(&rt);
    let drawer = node(&nodes, "sidebar").expect("the drawer opens");
    assert_eq!(drawer["role"], "dialog", "{drawer}");
    assert_eq!(rect(&rt, "sidebar"), [0.0, 0.0, 755.0, 600.0]);
    assert_eq!(rect(&rt, "sidebar-toggle"), [10.0, 12.0, 28.0, 28.0]);
    assert_eq!(rect(&rt, "sheet-backdrop"), [0.0, 0.0, 767.0, 600.0]);
    assert_eq!(focused(&rt).as_deref(), Some("sidebar-toggle"));
    assert!(has_state(&toggle(&rt), "checked"));
    assert!(node(&nodes, "wordmark").is_none(), "the brand is `md:flex`");
    assert!(
        node(&nodes, &studio.key("worker")).is_some(),
        "the same rows and keys"
    );

    press(&mut rt, Key::Escape);
    assert!(node(&tree(&rt), "sidebar").is_none());
    assert_eq!(rect(&rt, "sidebar-toggle"), [10.0, 12.0, 28.0, 28.0]);
    assert_eq!(focused(&rt).as_deref(), Some("sidebar-toggle"));

    command(&mut rt, 'b');
    assert!(node(&tree(&rt), "sidebar").is_some(), "⌘B opens it");
    command(&mut rt, 'b');
    assert!(node(&tree(&rt), "sidebar").is_none(), "⌘B closes it");
    assert_eq!(focused(&rt).as_deref(), Some("sidebar-toggle"));

    // Opening a row navigates and closes the drawer; the header's breadcrumb clears the toggle.
    act(&mut rt, "sidebar-toggle", Action::Click);
    open_by_keyboard(&mut rt, &studio);
    assert!(node(&tree(&rt), "sidebar").is_none());
    assert_eq!(focused(&rt).as_deref(), Some("sidebar-toggle"));
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(studio.clone())
    );
    assert!(rect(&rt, "conversation-title")[0] >= theme::titlebar_content_left(767.0));

    // A press on the backdrop, outside the drawer, closes it too.
    act(&mut rt, "sidebar-toggle", Action::Click);
    rt.pointer_down(761.0, 300.0);
    rt.pointer_up(761.0, 300.0);
    rt.frame(0.0);
    assert!(node(&tree(&rt), "sidebar").is_none());
    assert_eq!(focused(&rt).as_deref(), Some("sidebar-toggle"));
}

/// At 768 points and wider the sidebar sits in the row; at 200 % text the 1216-point window lays
/// out in 608 and the sidebar is a drawer, as the renderer's rem layout and media query make it.
#[test]
fn the_drawer_breakpoint_follows_the_laid_out_width() {
    for (width, scale, drawer) in [
        (768.0, 1.0, false),
        (767.0, 1.0, true),
        (1216.0, 2.0, true),
        (1600.0, 2.0, false),
    ] {
        let mut rt = observed((width, 600.0));
        rt.set_system_text_scale(scale);
        rt.frame(0.0);
        assert_eq!(
            node(&tree(&rt), "sidebar").is_none(),
            drawer,
            "{width} at {scale}"
        );
        // `sm` (640 laid-out points) and up the toggle is 28 at x10, below it 32 at x8.
        // Native traffic lights occupy their own row outside the content viewport.
        let toggle = if width / scale >= 640.0 {
            [10.0, 12.0, 28.0, 28.0]
        } else {
            [8.0, 10.0, 32.0, 32.0]
        };
        assert_eq!(rect(&rt, "sidebar-toggle"), toggle, "{width} at {scale}");
    }
}

/// In a wide window the toggle and ⌘B collapse the sidebar out of the row (`offcanvas`) and bring
/// it back. Focus that was in it moves to the toggle, which stays where it was; the panel docks
/// in the row the sidebar left.
#[test]
fn a_wide_window_collapses_the_sidebar() {
    let studio = Target::worker("studio", "atlas", "b");
    let mut rt = observed((1216.0, 600.0));
    open_by_keyboard(&mut rt, &studio);
    assert!(has_state(&toggle(&rt), "checked"));
    assert_eq!(focused(&rt), Some(studio.key("worker")));

    command(&mut rt, 'b');
    assert!(node(&tree(&rt), "sidebar").is_none());
    assert_eq!(focused(&rt).as_deref(), Some("sidebar-toggle"));
    assert!(!has_state(&toggle(&rt), "checked"));
    assert_eq!(rect(&rt, "sidebar-toggle"), [10.0, 12.0, 28.0, 28.0]);
    assert_eq!(rect(&rt, "conversation")[0], 0.0);
    assert!(rect(&rt, "conversation-title")[0] >= theme::titlebar_content_left(1216.0));
    assert_eq!(rect(&rt, &studio.key("inspector"))[2], 380.0);

    act(&mut rt, "sidebar-toggle", Action::Click);
    assert_eq!(rect(&rt, "sidebar"), [0.0, 0.0, 272.0, 600.0]);
    assert!(has_state(&toggle(&rt), "checked"));
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(studio)
    );

    // Typing in the composer, ⌘B leaves focus where it is.
    act(
        &mut rt,
        &Target::worker("studio", "atlas", "b").key("composer"),
        Action::Focus,
    );
    command(&mut rt, 'b');
    assert_eq!(
        focused(&rt),
        Some(Target::worker("studio", "atlas", "b").key("composer"))
    );
}
