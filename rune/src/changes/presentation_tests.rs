//! ChangesSurface file header and Pierre-style patch rows, using only recorded
//! synthetic patches. These cases exercise the ordinary native window entry.

use crate::model::{Target, item_key};
use crate::tests::{act, has_state, node, press, tree, window_sized};
use crate::{Panel, Shell};
use rune::a11y::Action;
use rune::{Key, KeyEvent, Mods, PaintCommand, Runtime};
use serde_json::{Value, json};

fn target() -> Target {
    Target::worker("local", "atlas", "a")
}

fn file(path: &str, status: &str, additions: u64, deletions: u64, patch: &str) -> Value {
    json!({"path": path, "old_path": null, "status": status,
        "additions": additions, "deletions": deletions, "binary": false,
        "truncated": false, "patch": patch})
}

fn fixture(files: Vec<Value>) -> Runtime<Shell> {
    let mut rt = window_sized((1440.0, 900.0));
    let target = target();
    let diff = json!({"source": "checkout", "base": "main", "files": files});
    rt.update(|s, tx| {
        s.open(target.clone(), tx);
        s.panel = Panel::Changes;
        s.changes.follow(&target);
        s.changes.received(&target, false, &diff);
    });
    rt.frame(0.0);
    rt
}

fn key(purpose: &str, path: &str) -> String {
    item_key(purpose, &target(), path)
}

fn open(rt: &mut Runtime<Shell>, path: &str) {
    let header = key("changes-file", path);
    act(rt, &header, Action::Focus);
    press(rt, Key::Enter);
    rt.settle_all();
    rt.frame(0.0);
    assert!(has_state(
        &node(&tree(rt), &header).expect("file header"),
        "expanded"
    ));
}

#[test]
fn deleted_filename_is_struck_and_split_files_use_only_the_existing_side() {
    let deleted = "src/obsolete.rs";
    let added = "src/new.rs";
    let mut rt = fixture(vec![
        file(deleted, "deleted", 0, 1, "@@ -1 +0,0 @@\n-fn old() {}\n"),
        file(added, "added", 1, 0, "@@ -0,0 +1 @@\n+fn new() {}\n"),
    ]);
    let snapshot = rt.frame_snapshot(0.0).snapshot;
    let struck = |path: &str| {
        snapshot.commands.iter().any(|command| matches!(command,
        PaintCommand::Text(run) if run.key.as_deref() == Some(key("changes-filename", path).as_str()) && run.strikethrough.is_some()))
    };
    assert!(
        struck(deleted),
        "deleted basename has the React strike decoration"
    );
    assert!(!struck(added));
    for path in [deleted, added] {
        let header = node(&tree(&rt), &key("changes-file", path))
            .unwrap()
            .clone();
        assert_eq!(header["name"], path);
        assert!(
            header["description"]
                .as_str()
                .unwrap()
                .contains("host local")
        );
        open(&mut rt, path);
    }
    act(
        &mut rt,
        &target().key("changes-layout-split"),
        Action::Click,
    );
    rt.settle_all();
    rt.frame(0.0);
    let nodes = tree(&rt);
    for (path, present, absent) in [(deleted, "old", "new"), (added, "new", "old")] {
        let base = key("diff-line", path);
        assert!(node(&nodes, &format!("{base}:column:{present}")).is_some());
        assert!(
            node(&nodes, &format!("{base}:column:{absent}")).is_none(),
            "Pierre omits the absent file side"
        );
        let line = format!("{base}:0:{present}:0");
        assert!(
            node(&nodes, &line).is_some(),
            "side-qualified line ID survives"
        );
        let code = rt
            .elements()
            .into_iter()
            .find(|e| e.key.as_deref() == Some(format!("{line}:code").as_str()))
            .unwrap();
        let column = rt
            .elements()
            .into_iter()
            .find(|e| e.key.as_deref() == Some(format!("{base}:viewport:{present}").as_str()))
            .unwrap();
        let patch = rt
            .elements()
            .into_iter()
            .find(|e| e.key.as_deref() == Some(key("changes-patch", path).as_str()))
            .unwrap();
        assert!(
            column.rect[2] >= patch.rect[2] - 2.0,
            "single side uses full patch width"
        );
        assert!(code.text.is_some());
    }
}

#[test]
fn patch_word_emphasis_and_syntax_are_paint_only_and_copy_preserves_source() {
    let path = "src/revision.rs";
    let old = "\tlet count = 42; // blue";
    let new = "\tlet count = 43; // green";
    let patch = format!(
        "@@ -1,3 +1,3 @@\n fn example() {{\n-{old}\n+{new}\n }}\n@@ -9 +9 @@\n-let café = \"🌙\";\n+let café = \"⭐\";\n"
    );
    let mut rt = fixture(vec![file(path, "modified", 2, 2, &patch)]);
    open(&mut rt, path);
    let base = key("diff-line", path);
    let row_key = format!("{base}:0:all:2");
    let code_key = format!("{row_key}:code");
    let caret = node(&tree(&rt), &row_key).unwrap().clone();
    assert_eq!(caret["name"], format!("Added line 2: {new}"));
    let snapshot = rt.frame_snapshot(0.0).snapshot;
    let colors: Vec<_> = snapshot
        .commands
        .iter()
        .filter_map(|command| match command {
            PaintCommand::Text(run) if run.key.as_deref() == Some(code_key.as_str()) => {
                Some(run.color)
            }
            _ => None,
        })
        .collect();
    assert!(
        colors.windows(2).any(|pair| pair[0] != pair[1]),
        "Rust keywords and comments have source syntax ink"
    );
    let display = snapshot
        .commands
        .iter()
        .find_map(|command| match command {
            PaintCommand::Text(run) if run.key.as_deref() == Some(code_key.as_str()) => {
                Some(run.display.clone())
            }
            _ => None,
        })
        .expect("recorded code paint");
    let marked: Vec<_> = snapshot
        .commands
        .iter()
        .filter_map(|command| match command {
            PaintCommand::Fill {
                key: Some(key),
                role: "highlight",
                text_bytes: Some(range),
                ..
            } if key.as_ref() == code_key => Some(&display[range.clone()]),
            _ => None,
        })
        .collect();
    assert_eq!(
        marked,
        ["43", "green"],
        "word ranges match recorded Pierre word diff"
    );
    let unicode_key = format!("{base}:1:all:1:code");
    let unicode_display = snapshot
        .commands
        .iter()
        .find_map(|command| match command {
            PaintCommand::Text(run) if run.key.as_deref() == Some(unicode_key.as_str()) => {
                Some(run.display.clone())
            }
            _ => None,
        })
        .expect("UTF-8 code paint");
    let marked_unicode: Vec<_> = snapshot
        .commands
        .iter()
        .filter_map(|command| match command {
            PaintCommand::Fill {
                key: Some(key),
                role: "highlight",
                text_bytes: Some(range),
                ..
            } if key.as_ref() == unicode_key => Some(&unicode_display[range.clone()]),
            _ => None,
        })
        .collect();
    assert_eq!(
        marked_unicode,
        ["⭐"],
        "UTF-8 offsets remain source byte ranges"
    );
    let clipboard = rune::clipboard::memory();
    rt.use_clipboard(&clipboard);
    rt.update(|_, tx| tx.select_all_text(code_key.clone()));
    rt.frame(0.0);
    assert_eq!(rt.selected_text().as_deref(), Some(new));
    rt.key(KeyEvent {
        key: Key::Command('c'),
        mods: Mods {
            cmd: true,
            ..Default::default()
        },
    });
    rt.frame(0.0);
    assert_eq!(
        clipboard.text().map(|text| text.to_string()).as_deref(),
        Some(new)
    );

    // The existing file/hunk/side IDs and keyboard navigation survive paint and layout toggles.
    act(&mut rt, &format!("{base}:0:all:0"), Action::Focus);
    press(&mut rt, Key::PageDown);
    assert!(has_state(
        &node(&tree(&rt), &format!("{base}:1:all:0")).unwrap(),
        "focused"
    ));
    act(
        &mut rt,
        &target().key("changes-layout-split"),
        Action::Click,
    );
    act(&mut rt, &target().key("changes-wrap"), Action::Click);
    let split_code = format!("{base}:0:new:1:code");
    rt.update(|_, tx| tx.select_all_text(split_code.clone()));
    rt.frame(0.0);
    assert_eq!(rt.selected_text().as_deref(), Some(new));
}
