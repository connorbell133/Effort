//! Settings → Appearance: the renderer's rules (saved values, the font verdict), then the page in
//! the window, driven by accessibility ID as an agent would, with what it does to the window.

use rune::a11y::{Action, ActionData};
use rune::{Key, Runtime};
use serde_json::{Value, json};

use super::*;
use crate::settings::{HEADING, MODAL};
use crate::tests::{act, has_state, node, press, read, rect, tree, window_sized};

/// `fontFamily.logic.test.ts`'s device: Helvetica Neue, Arial, Menlo and a Japanese family;
/// only Menlo is monospaced.
fn fake<R>(f: impl FnOnce(&Probes) -> R) -> R {
    let installed = [
        "helvetica neue",
        "arial",
        "menlo",
        "ヒラギノ角ゴシック",
        "my font",
    ];
    let available = |family: &str| {
        family.split(',').any(|n| {
            let n = n.trim().trim_matches(['"', '\'']).to_lowercase();
            installed.contains(&n.as_str())
        })
    };
    let monospace = |family: &str| family.to_lowercase().contains("menlo");
    f(&Probes {
        available: &available,
        monospace: &monospace,
    })
}

#[test]
fn a_typed_family_is_the_default_applied_or_refused_with_its_reason() {
    let v = |text: &str, mono: bool| fake(|p| verdict(text, mono, p));
    assert_eq!(v("   ", false), Verdict::Default);
    assert_eq!(v("", false), Verdict::Default);
    assert_eq!(
        v(" Helvetica Neue, Arial ", false),
        Verdict::Apply("Helvetica Neue, Arial".into())
    );
    assert_eq!(
        v("\"My Font\"", false),
        Verdict::Apply("\"My Font\"".into())
    );
    assert_eq!(
        v("ヒラギノ角ゴシック", false),
        Verdict::Apply("ヒラギノ角ゴシック".into())
    );
    assert_eq!(v("Menlo", true), Verdict::Apply("Menlo".into()));
    let reason = |text: &str, mono: bool| match v(text, mono) {
        Verdict::Refused(r) => r,
        other => panic!("{text:?} was {other:?}"),
    };
    assert_eq!(reason("a;b", false), "Font names can't contain “;”.");
    assert_eq!(reason("}{", false), "Font names can't contain “}” or “{”.");
    assert_eq!(
        reason("qa-s1-\"}; body{display:none}", false),
        "Font names can't contain “}” or “;” or “{”."
    );
    assert_eq!(
        reason("\"My Font", false),
        "Quotes may only wrap a whole font name, as in \"My Font\"."
    );
    assert_eq!(
        reason("Arial,,Menlo", false),
        "A name is missing between two commas."
    );
    assert_eq!(reason(&"x".repeat(5000), false), "200 characters at most.");
    assert_eq!(
        reason("Nope Sans", false),
        "Nope Sans is not installed on this device."
    );
    assert_eq!(
        reason("ノーフォント", false),
        "ノーフォント is not installed on this device."
    );
    assert_eq!(reason("Arial", true), "Arial is not a monospaced font.");
    assert!(
        reason(&"x".repeat(120), false)
            .starts_with(&format!("{}… is not installed", "x".repeat(40)))
    );
}

#[test]
fn a_typed_family_goes_ahead_of_the_default_stack() {
    assert_eq!(stack("", "-apple-system"), "-apple-system");
    assert_eq!(stack(" , ", "Menlo"), "Menlo");
    assert_eq!(
        stack("Helvetica Neue, Arial", "-apple-system"),
        "\"Helvetica Neue\", Arial, -apple-system"
    );
    assert_eq!(stack("'My Font'", "Menlo"), "'My Font', Menlo");
}

/// The file holds `localStorage`'s keys and values as Electron writes them; values of the wrong
/// kind read as the default, sizes are clamped, and a save keeps what this page does not own.
#[test]
fn saved_values_read_and_write_as_the_renderers_local_storage() {
    let saved = json!({
        "rex-effort:theme-appearance-mode": "dark",
        "rex-effort:client-settings": {
            "chatWidth": "wide", "fontFamilySans": "Arial", "fontFamilyCode": "",
            "fontSizeInterface": 40, "fontSizeCode": 12.6, "fontSmoothing": false,
            "notifications": false, "notifyAsk": true
        },
        "other": 1
    });
    let prefs = Prefs::read(&saved);
    assert_eq!(
        prefs,
        Prefs {
            mode: Mode::Dark,
            chat_width: ChatWidth::Wide,
            font_sans: "Arial".into(),
            font_code: String::new(),
            size_interface: 20,
            size_code: 13,
            smoothing: false,
        }
    );
    let junk = json!({"rex-effort:theme-appearance-mode": "sepia", "rex-effort:client-settings": {"chatWidth": 3, "fontSmoothing": "yes"}});
    assert_eq!(Prefs::read(&junk), Prefs::default());

    let mut next = saved.clone();
    let light = Prefs {
        mode: Mode::Light,
        ..prefs
    };
    light.write_mode(&mut next);
    light.write_client(&mut next);
    assert_eq!(next["rex-effort:theme-appearance-mode"], "light");
    assert_eq!(next["rex-effort:client-settings"]["notifications"], false);
    assert_eq!(next["rex-effort:client-settings"]["fontSizeInterface"], 20);
    assert_eq!(next["other"], 1);
}

fn opened(size: (f32, f32), file: Option<&std::path::Path>) -> Runtime<Shell> {
    let mut rt = window_sized(size);
    if let Some(file) = file {
        let file = file.to_owned();
        rt.update(move |s, _| s.appearance.use_saved(file));
    }
    act(&mut rt, "settings", Action::Click);
    rt
}

fn resize_settings(rt: &mut Runtime<Shell>, width: f32) {
    rt.set_viewport((width, 800.0), 1.0);
    for _ in 0..60 {
        rt.frame(1.0 / 60.0);
    }
}

#[test]
fn settings_rows_reflow_inside_the_actual_modal_and_keep_control_focus() {
    let mut rt = opened((1280.0, 800.0), None);
    let key = Menu::ChatWidth.key();
    let row_key = "appearance-chat-width-row";
    let wide_row = rect(&rt, row_key);
    let wide = rect(&rt, key);
    assert!(wide_row[2] - 32.0 >= 512.0);
    assert_eq!(wide_row[0] + wide_row[2] - wide[0] - wide[2], 16.0);
    act(&mut rt, key, Action::Focus);
    // At 800pt the full 240pt Settings navigation remains, leaving a narrow content row even
    // though the viewport is desktop-sized. The control stacks under its description.
    resize_settings(&mut rt, 800.0);
    let narrow_row = rect(&rt, row_key);
    let narrow = rect(&rt, key);
    assert!(narrow_row[2] - 32.0 < 512.0);
    assert_eq!(narrow[0] - narrow_row[0], 16.0);
    assert!(narrow[1] - narrow_row[1] > wide[1] - wide_row[1]);
    assert!(has_state(&node(&tree(&rt), key).unwrap(), "focused"));
    // Crossing Settings' own md breakpoint shrinks its navigation to icons. At 720pt the
    // actual content container is now wide enough to lay out horizontally again.
    resize_settings(&mut rt, 720.0);
    let rail_row = rect(&rt, row_key);
    let rail_control = rect(&rt, key);
    assert!(rail_row[2] - 32.0 >= 512.0);
    assert_eq!(
        rail_row[0] + rail_row[2] - rail_control[0] - rail_control[2],
        16.0
    );
    assert!(has_state(&node(&tree(&rt), key).unwrap(), "focused"));
    resize_settings(&mut rt, 800.0);
    let repeated_row = rect(&rt, row_key);
    let repeated = rect(&rt, key);
    assert_eq!(repeated_row[2..], narrow_row[2..]);
    assert_eq!(
        [repeated[0] - repeated_row[0], repeated[1] - repeated_row[1]],
        [narrow[0] - narrow_row[0], narrow[1] - narrow_row[1]]
    );
    assert!(has_state(&node(&tree(&rt), key).unwrap(), "focused"));
    resize_settings(&mut rt, 1280.0);
    let restored_row = rect(&rt, row_key);
    let restored = rect(&rt, key);
    assert_eq!(restored_row[2..], wide_row[2..]);
    assert_eq!(
        [
            restored[0] - restored_row[0],
            restored[1] - restored_row[1],
            restored[2],
            restored[3]
        ],
        [
            wide[0] - wide_row[0],
            wide[1] - wide_row[1],
            wide[2],
            wide[3]
        ]
    );
    assert!(has_state(&node(&tree(&rt), key).unwrap(), "focused"));
    // Each normal activation toggles exactly once. Both keyboard paths remain available
    // on the same control after repeated reflows and focus preservation.
    press(&mut rt, Key::Enter);
    assert!(node(&tree(&rt), &format!("{key}-option:wide")).is_some());
    press(&mut rt, Key::Escape);
    assert!(node(&tree(&rt), &format!("{key}-option:wide")).is_none());
    act(&mut rt, key, Action::Focus);
    press(&mut rt, Key::Text(" ".into()));
    assert!(node(&tree(&rt), &format!("{key}-option:wide")).is_some());
}

#[test]
fn responsive_select_and_font_widths_match_the_containing_row() {
    let mut rt = opened((1280.0, 800.0), None);
    let size_key = Menu::Size(Font::Sans).key();
    act(&mut rt, size_key, Action::Focus);
    // Measured real renderer viewports. The narrower icon navigation at 720 makes its row
    // horizontal again; the select is min-w-40 there, min-w-36 on stacked rows. Below 640
    // the actual outer font field grows (DOM input lies inside its 1pt border).
    for (width, row_w, chat_w, family_w, size_w, height) in [
        (1280.0, 846.0, 160.0, 176.0, 160.0, 28.0),
        (800.0, 448.0, 160.0, 176.0, 144.0, 28.0),
        (720.0, 552.0, 160.0, 176.0, 160.0, 28.0),
        (640.0, 472.0, 160.0, 176.0, 144.0, 28.0),
        (639.0, 529.0, 505.0, 353.0, 144.0, 32.0),
        (600.0, 490.0, 466.0, 314.0, 144.0, 32.0),
        (535.0, 425.0, 401.0, 249.0, 144.0, 32.0),
        (480.0, 370.0, 346.0, 194.0, 144.0, 32.0),
        (1280.0, 846.0, 160.0, 176.0, 160.0, 28.0),
    ] {
        resize_settings(&mut rt, width);
        assert_eq!(rect(&rt, "appearance-chat-width-row")[2], row_w, "{width}");
        assert_eq!(
            rect(&rt, Menu::ChatWidth.key())[2..],
            [chat_w, height],
            "{width}"
        );
        for font in [Font::Sans, Font::Code] {
            let family = rect(&rt, super::view::family_key(font));
            let size = rect(&rt, Menu::Size(font).key());
            assert_eq!(family[2..], [family_w, height], "{width} {:?}", font.id());
            assert_eq!(size[2..], [size_w, height], "{width} {:?}", font.id());
            assert_eq!(size[0] - family[0] - family[2], 8.0, "{width}");
            assert_eq!(size[1], family[1], "{width}");
        }
        assert!(has_state(&node(&tree(&rt), size_key).unwrap(), "focused"));
        press(&mut rt, Key::Enter);
        assert!(node(&tree(&rt), &format!("{size_key}-option:16")).is_some());
        let popup = rect(&rt, &format!("{size_key}-options"));
        assert_eq!(popup[2], size_w, "popup at {width}");
        assert_eq!(
            rect(&rt, &format!("{size_key}-option:16"))[3],
            height,
            "option at {width}"
        );
        press(&mut rt, Key::Escape);
        assert!(node(&tree(&rt), &format!("{size_key}-options")).is_none());
        assert!(has_state(&node(&tree(&rt), size_key).unwrap(), "focused"));
    }
}

fn private_file(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("rune-appearance-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir.join("client-settings.json")
}

fn saved(file: &std::path::Path) -> Value {
    serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap()
}

/// Settings opens on Appearance, its controls named, described and in their state; a tile sets
/// the mode for the window and saves it beside what Electron keeps there.
#[test]
fn appearance_is_the_first_page_and_its_mode_is_applied_and_saved() {
    let file = private_file("mode");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(
        &file,
        r#"{"rex-effort:client-settings":{"notifications":false}}"#,
    )
    .unwrap();
    let mut rt = opened((1280.0, 800.0), Some(&file));
    let nodes = tree(&rt);
    assert_eq!(node(&nodes, HEADING).unwrap()["name"], "Appearance");
    let current = node(&nodes, "settings-section-appearance").unwrap();
    assert!(!has_state(&current, "disabled"));
    assert!(!has_state(
        &node(&nodes, "settings-section-connections").unwrap(),
        "disabled"
    ));
    assert_eq!(
        node(&nodes, "appearance-mode").unwrap()["name"],
        "Appearance mode"
    );
    for (id, name, on) in [
        ("system", "Follow the system appearance", true),
        ("light", "Use light mode", false),
        ("dark", "Use dark mode", false),
    ] {
        let tile = node(&nodes, &format!("appearance-mode-{id}")).unwrap();
        assert_eq!(tile["role"], "button");
        assert_eq!(tile["name"], name);
        assert!(
            tile["description"]
                .as_str()
                .unwrap()
                .contains("saved on this device")
        );
        assert_eq!(has_state(&tile, "checked"), on, "{id}");
    }

    // Dark is dark whatever the Mac is set to; System follows it (`resolve`).
    act(&mut rt, "appearance-mode-dark", Action::Click);
    assert!(has_state(
        &node(&tree(&rt), "appearance-mode-dark").unwrap(),
        "checked"
    ));
    assert_eq!(read(&mut rt, |s| s.appearance.prefs.mode), Mode::Dark);
    assert_eq!(saved(&file)["rex-effort:theme-appearance-mode"], "dark");
    assert_eq!(
        saved(&file)["rex-effort:client-settings"]["notifications"],
        false
    );
    for system in [false, true] {
        assert!(Mode::Dark.dark(system) && !Mode::Light.dark(system));
        assert_eq!(Mode::System.dark(system), system);
    }

    // A later window reads it back.
    act(&mut rt, "appearance-mode-light", Action::Click);
    let rt2 = opened((1280.0, 800.0), Some(&file));
    assert!(has_state(
        &node(&tree(&rt2), "appearance-mode-light").unwrap(),
        "checked"
    ));
}

/// `setAppearanceMode` applies nothing it could not save, and says so.
#[test]
fn a_mode_that_cannot_be_saved_is_not_applied() {
    let blocker = private_file("blocked");
    std::fs::create_dir_all(blocker.parent().unwrap()).unwrap();
    std::fs::write(blocker.parent().unwrap().join("file"), "").unwrap();
    // Its folder is a file, so nothing can be written there.
    let file = blocker.parent().unwrap().join("file/client-settings.json");
    let mut rt = opened((1280.0, 800.0), Some(&file));
    act(&mut rt, "appearance-mode-dark", Action::Click);
    let nodes = tree(&rt);
    assert!(has_state(
        &node(&nodes, "appearance-mode-system").unwrap(),
        "checked"
    ));
    let alert = node(&nodes, "appearance-mode-error").unwrap();
    assert_eq!(alert["role"], "alert");
    assert_eq!(alert["name"], "Could not save the appearance mode.");
}

/// The chat width select: its options, the chosen one, the lane it widens, and its reset.
#[test]
fn chat_width_widens_the_lane_and_resets() {
    let mut rt = opened((1600.0, 1000.0), None);
    let trigger = Menu::ChatWidth.key();
    let t = node(&tree(&rt), trigger).unwrap();
    assert_eq!(
        (t["role"].as_str(), t["name"].as_str()),
        (Some("button"), Some("Chat width"))
    );
    assert!(node(&tree(&rt), "appearance-chat-width-reset").is_none());
    act(&mut rt, trigger, Action::Click);
    let nodes = tree(&rt);
    let names: Vec<_> = ["comfortable", "wide", "full"]
        .iter()
        .map(|v| node(&nodes, &format!("{trigger}-option:{v}")).unwrap())
        .map(|n| {
            let on = has_state(&n, "selected") || has_state(&n, "checked");
            (n["name"].as_str().unwrap().to_owned(), on)
        })
        .collect();
    assert_eq!(
        names,
        [
            ("Comfortable (default)".to_owned(), true),
            ("Wide".to_owned(), false),
            ("Full".to_owned(), false)
        ]
    );
    act(&mut rt, &format!("{trigger}-option:wide"), Action::Click);
    let nodes = tree(&rt);
    assert!(node(&nodes, &format!("{trigger}-options")).is_none());
    assert!(has_state(&node(&nodes, trigger).unwrap(), "focused"));
    assert_eq!(
        read(&mut rt, |s| s.appearance.prefs.chat_width),
        ChatWidth::Wide
    );
    assert_eq!(ChatWidth::Wide.max_w(), 1152.0);
    let reset = node(&nodes, "appearance-chat-width-reset").unwrap();
    assert_eq!(reset["name"], "Reset chat width to default");
    act(&mut rt, "appearance-chat-width-reset", Action::Click);
    assert_eq!(
        read(&mut rt, |s| s.appearance.prefs.chat_width),
        ChatWidth::Comfortable
    );
    // Escape closes an open select first, and Settings stays.
    act(&mut rt, trigger, Action::Click);
    press(&mut rt, Key::Escape);
    assert!(node(&tree(&rt), &format!("{trigger}-options")).is_none());
    assert!(read(&mut rt, |s| s.settings.is_some()));
}

/// The interface font size is the root font size: the window lays out in fewer points.
#[test]
fn the_interface_font_size_scales_the_window() {
    let mut rt = opened((1280.0, 800.0), None);
    assert_eq!(rect(&rt, MODAL), [40.0, 40.0, 1200.0, 720.0]);
    let trigger = Menu::Size(Font::Sans).key();
    act(&mut rt, trigger, Action::Click);
    act(&mut rt, &format!("{trigger}-option:20"), Action::Click);
    assert_eq!(read(&mut rt, |s| s.appearance.prefs.size_interface), 20);
    // 1280 × 800 at 20/16 lays out as 1024 × 640.
    assert_eq!(rect(&rt, MODAL), [40.0, 40.0, 944.0, 560.0]);
    act(&mut rt, "appearance-interface-font-reset", Action::Click);
    assert_eq!(read(&mut rt, |s| s.appearance.prefs.size_interface), 16);
}

fn type_in(rt: &mut Runtime<Shell>, key: &str, text: &str) {
    assert!(rt.accessibility_action(key, Action::SetValue, Some(ActionData::Value(text.into()))));
    rt.frame(0.0);
}

/// `FontFamilySettingsRow`: a usable family applies 400 ms after typing; a refused one says why
/// and keeps the font in use; Escape discards typing first; an empty field is the default only
/// when the edit ends.
#[test]
fn a_typed_family_applies_after_typing_and_a_refusal_keeps_the_font() {
    let mut rt = opened((1280.0, 800.0), None);
    let field = view::family_key(Font::Sans);
    let problem = "appearance-interface-font-problem";
    let f = node(&tree(&rt), field).unwrap();
    assert_eq!(f["name"], "Interface font family");
    act(&mut rt, field, Action::Focus);
    type_in(&mut rt, field, "serif");
    assert_eq!(read(&mut rt, |s| s.appearance.prefs.font_sans.clone()), "");
    rt.frame(0.3);
    assert_eq!(read(&mut rt, |s| s.appearance.prefs.font_sans.clone()), "");
    rt.frame(0.11);
    assert_eq!(
        read(&mut rt, |s| s.appearance.prefs.font_sans.clone()),
        "serif"
    );

    // Refused: nothing applies, and the row says what is still used.
    type_in(&mut rt, field, "Nope Sans Xyzzy");
    rt.frame(0.5);
    let nodes = tree(&rt);
    let status = node(&nodes, problem).expect("the refusal");
    assert_eq!(status["role"], "status");
    assert_eq!(
        status["name"],
        "Not applied: Nope Sans Xyzzy is not installed on this device. Still using serif."
    );
    assert_eq!(
        read(&mut rt, |s| s.appearance.prefs.font_sans.clone()),
        "serif"
    );

    // Escape discards the typing and leaves Settings open; a second Escape closes it.
    press(&mut rt, Key::Escape);
    let nodes = tree(&rt);
    assert_eq!(node(&nodes, field).unwrap()["value"], "serif");
    assert!(node(&nodes, problem).is_none());
    assert!(read(&mut rt, |s| s.settings.is_some()));

    // Cleared: the default font only once the edit ends.
    type_in(&mut rt, field, "");
    rt.frame(0.5);
    assert_eq!(
        read(&mut rt, |s| s.appearance.prefs.font_sans.clone()),
        "serif"
    );
    press(&mut rt, Key::Enter);
    assert_eq!(read(&mut rt, |s| s.appearance.prefs.font_sans.clone()), "");

    // The monospace field takes only a monospaced family.
    let code = view::family_key(Font::Code);
    act(&mut rt, code, Action::Focus);
    type_in(&mut rt, code, "serif");
    rt.frame(0.5);
    assert_eq!(
        node(&tree(&rt), "appearance-code-font-problem").unwrap()["name"],
        "Not applied: serif is not a monospaced font. Still using the default font (Menlo)."
    );
    type_in(&mut rt, code, "monospace");
    act(&mut rt, field, Action::Focus);
    assert_eq!(
        read(&mut rt, |s| s.appearance.prefs.font_code.clone()),
        "monospace"
    );
    press(&mut rt, Key::Escape);
    assert!(
        read(&mut rt, |s| s.settings.is_none()),
        "nothing left to discard"
    );
}

/// Font smoothing waits under Advanced, as a switch.
#[test]
fn font_smoothing_is_an_advanced_switch() {
    let mut rt = opened((1280.0, 800.0), None);
    let adv = node(&tree(&rt), "appearance-advanced").unwrap();
    assert!(!has_state(&adv, "expanded"));
    assert!(node(&tree(&rt), "appearance-font-smoothing").is_none());
    act(&mut rt, "appearance-advanced", Action::Click);
    let nodes = tree(&rt);
    assert!(has_state(
        &node(&nodes, "appearance-advanced").unwrap(),
        "expanded"
    ));
    let switch = node(&nodes, "appearance-font-smoothing").unwrap();
    assert_eq!(switch["role"], "switch");
    assert_eq!(switch["name"], "Font smoothing");
    assert!(has_state(&switch, "checked"));
    act(&mut rt, "appearance-font-smoothing", Action::Click);
    assert!(!has_state(
        &node(&tree(&rt), "appearance-font-smoothing").unwrap(),
        "checked"
    ));
    assert!(!read(&mut rt, |s| s.appearance.prefs.smoothing));
    act(&mut rt, "appearance-font-smoothing-reset", Action::Click);
    assert!(read(&mut rt, |s| s.appearance.prefs.smoothing));
}

/// The page against `AppearanceSettingsPanel`'s classes in a 1280 × 800 window: the page column
/// (`max-w-4xl px-6 pt-6`), three tiles (`grid-cols-3 gap-3`, `p-2 gap-1.5`, a `h-[8.75rem]`
/// wireframe over a `text-xs` name), then Interface (`gap-8` below, a `min-h-7` heading and
/// `space-y-2.5`) and its `py-3` row with a 160 × 28 select.
#[test]
fn the_appearance_page_has_the_renderers_geometry() {
    let rt = opened((1280.0, 800.0), None);
    // The popup [40, 40, 1200, 720] less its border and the 240-point nav: main from x 281, 958
    // wide; the 896 column centred in it, 24 in, under the 48-point header.
    let (x, y, w) = (
        281.0 + (958.0 - 896.0) / 2.0 + 24.0,
        41.0 + 48.0 + 24.0,
        848.0,
    );
    let tile = (w - 24.0) / 3.0;
    // Grid tracks land on Rune's layout grid, within a hundredth of a point.
    let near = |key: &str, want: [f32; 4]| {
        let got = rect(&rt, key);
        assert!(
            got.iter().zip(want).all(|(g, w)| (g - w).abs() < 0.01),
            "{key}: {got:?} vs {want:?}"
        );
    };
    near("appearance-mode", [x, y, w, 180.0]);
    near("appearance-mode-system", [x, y, tile, 180.0]);
    near(
        "appearance-mode-dark",
        [x + 2.0 * (tile + 12.0), y, tile, 180.0],
    );
    let section = y + 180.0 + 32.0;
    assert_eq!(rect(&rt, "appearance-interface")[1], section);
    let card = rect(&rt, "appearance-interface-group");
    assert_eq!(card, [x, section + 28.0 + 10.0, w, 1.0 + 66.0 + 1.0]);
    let [tx, ty, tw, th] = rect(&rt, Menu::ChatWidth.key());
    assert_eq!([tw, th], [160.0, 28.0]);
    assert_eq!(tx + tw, x + w - 1.0 - 16.0);
    assert_eq!(ty, card[1] + 1.0 + (66.0 - 28.0) / 2.0);
    let [_, _, fw, fh] = rect(&rt, view::family_key(Font::Sans));
    assert_eq!([fw, fh], [176.0, 28.0]);
}

/// A state folder from before Appearance (the write journal's and Inbox's files, and #344's
/// `sidebar.json`) opens with the default appearance and writes nothing until something
/// changes; then only `client-settings.json` is written, and the sidebar's file is untouched.
/// An unreadable `client-settings.json` reads as the defaults and is replaced only by a change.
#[test]
fn an_older_state_folder_keeps_its_files_and_starts_at_the_defaults() {
    let file = private_file("old-state");
    let dir = file.parent().unwrap().to_owned();
    std::fs::create_dir_all(&dir).unwrap();
    let sidebar = br#"{"chat_thread_sidebar_open":true,"chat_thread_sidebar_width":360.0}"#;
    std::fs::write(dir.join("sidebar.json"), sidebar).unwrap();
    std::fs::write(dir.join("inbox.json"), br#"{"read":[],"archived":[]}"#).unwrap();
    let listing = |dir: &std::path::Path| {
        let mut names: Vec<_> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    };
    let mut rt = window_sized((1280.0, 800.0));
    let (d, s) = (dir.clone(), dir.join("sidebar.json"));
    rt.update(move |sh, _| {
        sh.sidebar.use_saved(s);
        sh.appearance.use_saved(d.join("client-settings.json"));
    });
    rt.frame(0.0);
    assert_eq!(
        read(&mut rt, |s| s.appearance.prefs.clone()),
        Prefs::default()
    );
    assert_eq!(read(&mut rt, |s| s.sidebar.width), Some(360.0));
    act(&mut rt, "settings", Action::Click);
    assert_eq!(
        listing(&dir),
        ["inbox.json", "sidebar.json"],
        "opening writes nothing"
    );

    act(&mut rt, "appearance-mode-dark", Action::Click);
    act(&mut rt, "appearance-advanced", Action::Click);
    act(&mut rt, "appearance-font-smoothing", Action::Click);
    assert_eq!(
        listing(&dir),
        ["client-settings.json", "inbox.json", "sidebar.json"]
    );
    assert_eq!(std::fs::read(dir.join("sidebar.json")).unwrap(), sidebar);
    let written = saved(&file);
    assert_eq!(written["rex-effort:theme-appearance-mode"], "dark");
    assert_eq!(
        written["rex-effort:client-settings"]["fontSmoothing"],
        false
    );

    // Unreadable: the defaults, and the file stays as it was until a change replaces it.
    std::fs::write(&file, b"{not json").unwrap();
    let mut rt = window_sized((1280.0, 800.0));
    let f = file.clone();
    rt.update(move |s, _| s.appearance.use_saved(f));
    rt.frame(0.0);
    assert_eq!(
        read(&mut rt, |s| s.appearance.prefs.clone()),
        Prefs::default()
    );
    assert_eq!(std::fs::read(&file).unwrap(), b"{not json");
    act(&mut rt, "settings", Action::Click);
    act(&mut rt, "appearance-mode-light", Action::Click);
    assert_eq!(
        saved(&file),
        json!({"rex-effort:theme-appearance-mode": "light"})
    );
}

/// The typed family sits at the field's middle, as `leading-6.5` centres it in the `h-6.5`
/// input inside its 1-point border: the caret's centre is the field's, at the default size.
#[test]
fn a_family_field_centres_its_text() {
    for font in [Font::Sans, Font::Code] {
        let mut rt = opened((1280.0, 800.0), None);
        let key = super::view::family_key(font);
        type_in(&mut rt, key, "Menlo");
        act(&mut rt, key, Action::Focus);
        rt.frame(0.0);
        let caret = rt.input_caret(key).expect("the field's caret");
        let field = rect(&rt, key);
        let middle = |r: [f32; 4]| r[1] + r[3] / 2.0;
        assert!(
            (middle(caret) - middle(field)).abs() <= 0.5,
            "{key}: caret {caret:?} in {field:?}"
        );
    }
}
