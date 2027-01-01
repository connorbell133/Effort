//! Changes builds the diff rows near the viewport only; every line stays in reach.

use super::*;

/// Two seconds of frames: a scroll to a far row takes several.
fn glide(rt: &mut Runtime<Shell>) {
    for _ in 0..120 {
        rt.frame(1.0 / 60.0);
    }
}

fn open_files(files: &[(&str, String)]) -> (Runtime<Shell>, Target) {
    let mut rt = window_sized((1440.0, 900.0));
    let target = Target::worker("local", "atlas", "a");
    let listed: Vec<_> = files
        .iter()
        .map(|(path, patch)| {
            serde_json::json!({"path": path, "old_path": null, "status": "modified",
                "additions": 1, "deletions": 1, "binary": false, "truncated": false,
                "patch": patch})
        })
        .collect();
    let diff = serde_json::json!({"source": "checkout", "base": "main", "files": listed});
    rt.update(|s, tx| {
        s.open(target.clone(), tx);
        s.panel = Panel::Changes;
        s.changes.follow(&target);
        s.changes.received(&target, false, &diff);
        s.changes.open = files.iter().map(|(path, _)| (*path).to_owned()).collect();
    });
    rt.frame(0.0);
    glide(&mut rt);
    (rt, target)
}

/// One hunk of `n` numbered lines, each replaced.
fn replaced(n: usize) -> String {
    let line = |mark: char, i: usize| format!("{mark}line {i}\n");
    let body: String = (1..=n).map(|i| line('-', i) + &line('+', i)).collect();
    format!("@@ -1,{n} +1,{n} @@\n{body}")
}

fn built(rt: &Runtime<Shell>) -> usize {
    rt.elements()
        .iter()
        .filter(|e| {
            e.key
                .as_deref()
                .is_some_and(|k| k.starts_with("diff-line:") && k.ends_with(":code"))
        })
        .count()
}

#[test]
fn rows_built_follow_the_viewport_and_not_the_size_of_the_diff() {
    let paths: Vec<String> = (0..10).map(|n| format!("src/f{n}.rs")).collect();
    for split in [false, true] {
        for wrap in [false, true] {
            let rows = |lines: usize| {
                let files: Vec<_> = paths
                    .iter()
                    .map(|path| (path.as_str(), replaced(lines / 2)))
                    .collect();
                let (mut rt, _) = open_files(&files);
                rt.update(|s, _| {
                    s.changes.split = split;
                    s.changes.wrap = wrap;
                });
                glide(&mut rt);
                let mut most = built(&rt);
                for _ in 0..40 {
                    rt.wheel(1300.0, 500.0, -900.0);
                    rt.frame(1.0 / 60.0);
                    most = most.max(built(&rt));
                }
                most
            };
            let (small, large) = (rows(600), rows(2998));
            assert!(small > 0);
            assert!(
                large <= small * 5 / 4,
                "{large} rows built for 10 files of 2,998 lines, {small} for 600"
            );
        }
    }
}

#[test]
fn rows_out_of_view_are_reached_by_key_and_copied() {
    let path = "src/far.rs";
    let (mut rt, target) = open_files(&[(path, {
        let far = "@@ -5000,2 +5000,2 @@\n-far old\n+far new\n end\n";
        replaced(1400) + far
    })]);
    let base = model::item_key("diff-line", &target, path);
    let focused = |rt: &Runtime<Shell>, key: &str| {
        node(&tree(rt), key).is_some_and(|row| has_state(&row, "focused"))
    };
    let (first, last) = (format!("{base}:0:all:0"), format!("{base}:1:all:2"));
    let far = format!("{base}:1:all:0");
    assert!(
        node(&tree(&rt), &far).is_none(),
        "the far hunk is not built"
    );

    act(&mut rt, &first, Action::Focus);
    press(&mut rt, Key::PageDown);
    glide(&mut rt);
    assert!(focused(&rt, &far), "Page Down reaches a hunk not built");
    press(&mut rt, Key::PageUp);
    glide(&mut rt);
    assert!(focused(&rt, &first), "Page Up comes back");
    press(&mut rt, Key::End);
    glide(&mut rt);
    assert!(focused(&rt, &last));
    press(&mut rt, Key::Home);
    press(&mut rt, Key::Down);
    glide(&mut rt);
    assert!(focused(&rt, &format!("{base}:0:all:1")));

    // Keys go on from the focused row after the wheel has taken it out of view.
    for (key, reached) in [
        (Key::Down, format!("{base}:0:all:2")),
        (Key::Up, format!("{base}:0:all:1")),
        (Key::PageDown, far),
    ] {
        let away = if node(&tree(&rt), &last).is_some() {
            900.0
        } else {
            -900.0
        };
        for _ in 0..30 {
            rt.wheel(1300.0, 500.0, away);
            rt.frame(1.0 / 60.0);
        }
        glide(&mut rt);
        assert!(focused(&rt, &format!("{base}:column:all")));
        press(&mut rt, key);
        glide(&mut rt);
        assert!(focused(&rt, &reached), "{reached}");
    }
    // Focus the person moves themselves stays where they put it.
    let header = model::item_key("changes-file", &target, path);
    act(&mut rt, &header, Action::Focus);
    glide(&mut rt);
    assert!(focused(&rt, &header));

    // A selection keeps the rows between its ends, built or not.
    rt.update(|_, tx| tx.scroll_key_to(first.clone(), 0.0));
    rt.frame(0.0);
    act(&mut rt, &first, Action::Focus);
    rt.update(|_, tx| tx.select_all_text(format!("{first}:code")));
    rt.frame(0.0);
    rt.key(rune::KeyEvent {
        key: Key::Command('a'),
        mods: rune::Mods {
            cmd: true,
            ..Default::default()
        },
    });
    rt.frame(0.0);
    let text = rt.selected_text().unwrap_or_default();
    assert!(text.starts_with("line 1\n") && text.ends_with("\nend"));
    assert_eq!(text.lines().count(), 2803);
}

#[test]
fn split_view_keys_cross_the_rows_blank_on_one_side() {
    let path = "src/added.rs";
    let added: String = (0..100).map(|i| format!("+new {i}\n")).collect();
    let (mut rt, target) =
        open_files(&[(path, format!("@@ -1,2 +1,102 @@\n first\n{added} last\n"))]);
    rt.update(|s, _| s.changes.split = true);
    glide(&mut rt);
    let base = model::item_key("diff-line", &target, path);
    let focused = |rt: &Runtime<Shell>, key: &str| {
        node(&tree(rt), key).is_some_and(|row| has_state(&row, "focused"))
    };
    let (first, last) = (format!("{base}:0:old:0"), format!("{base}:0:old:101"));
    act(&mut rt, &first, Action::Focus);
    press(&mut rt, Key::Down);
    glide(&mut rt);
    assert!(focused(&rt, &last), "Down crosses the blank rows");
    press(&mut rt, Key::Up);
    glide(&mut rt);
    assert!(focused(&rt, &first), "and Up comes back");
}

#[test]
fn split_view_pages_to_the_nearest_line_on_its_side() {
    let path = "src/paged.rs";
    // The middle hunk has no old line, and the last starts with one that is new only.
    let patch = "@@ -1 +1 @@\n one\n@@ -50,0 +51,1 @@\n+mid\n@@ -90 +92,2 @@\n+top\n end\n";
    let (mut rt, target) = open_files(&[(path, patch.to_owned())]);
    rt.update(|s, _| s.changes.split = true);
    glide(&mut rt);
    let base = model::item_key("diff-line", &target, path);
    let focused = |rt: &Runtime<Shell>, key: &str| {
        node(&tree(rt), key).is_some_and(|row| has_state(&row, "focused"))
    };
    let (first, last) = (format!("{base}:0:old:0"), format!("{base}:2:old:1"));
    act(&mut rt, &first, Action::Focus);
    press(&mut rt, Key::PageDown);
    glide(&mut rt);
    assert!(focused(&rt, &last), "Page Down lands on a line");
    press(&mut rt, Key::PageUp);
    glide(&mut rt);
    assert!(focused(&rt, &first), "and so does Page Up");
}

/// Sideways, a line not built yet is already in range.
#[test]
fn the_widest_line_sets_the_sideways_range_before_it_is_built() {
    let path = "src/wide.rs";
    let wide = format!(
        "@@ -5000 +5000 @@\n-x\n+{}\n",
        "wide ".repeat(100).trim_end()
    );
    let (mut rt, target) = open_files(&[(path, replaced(1400) + &wide)]);
    let base = model::item_key("diff-line", &target, path);
    let width = |rt: &Runtime<Shell>| {
        let column = format!("{base}:column:all");
        let elements = rt.elements();
        let found = elements
            .iter()
            .find(|e| e.key.as_deref() == Some(column.as_str()));
        found.expect("the column").rect[2]
    };
    let before = width(&rt);
    act(&mut rt, &format!("{base}:0:all:0"), Action::Focus);
    press(&mut rt, Key::End);
    glide(&mut rt);
    assert!(node(&tree(&rt), &format!("{base}:1:all:1")).is_some());
    assert!(before > 2000.0, "{before}");
    assert!((width(&rt) - before).abs() < 1.0);
}
