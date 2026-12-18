//! Synthetic messages only. The window test copies into Rune's memory clipboard, never the Mac's.

use rune::a11y::Action;

use std::borrow::Cow;

use serde_json::Value;

use super::{Part, parts};
use crate::engine::Message;
use crate::model::{Line, Target};
use crate::tests::{act, has_state, node, rect, tree, window_sized};

#[test]
fn mixed_recorded_markdown_preserves_tool_rows_fences_links_and_live_identity() {
    use crate::model::{Tool, item_key};
    use rune::{Key, KeyEvent, PaintCommand};

    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/rune/transcript-markdown-mixed.json"
    ))
    .unwrap();
    let to_line = |value: &Value| {
        let role = value["role"].as_str().unwrap();
        let text = value["text"].as_str().unwrap();
        crate::live::line(
            Message {
                id: value["id"].as_str().unwrap().into(),
                role: role.into(),
                text: text.into(),
                sender: Value::Null,
                tool: Tool::from_message(role, text, &value["tool"], &value["at"]),
            },
            None,
        )
    };
    let original: Vec<_> = fixture["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(to_line)
        .collect();
    let target = Target::worker("local", "atlas", "b");
    let mut rt = window_sized((1280.0, 1100.0));
    let clipboard = rune::clipboard::memory();
    rt.use_clipboard(&clipboard);
    let set = |rt: &mut rune::Runtime<crate::Shell>, lines: Vec<Line>| {
        rt.update(|s, _| {
            let worker = s
                .nav
                .sessions
                .iter_mut()
                .find(|session| session.host == target.host && session.id == target.session)
                .and_then(|session| {
                    session
                        .workers
                        .iter_mut()
                        .find(|w| Some(&w.id) == target.worker.as_ref())
                })
                .unwrap();
            worker.output = lines;
        });
        rt.frame(0.0);
    };
    set(&mut rt, original.clone());
    crate::tests::open_by_keyboard(&mut rt, &target);
    let formatted = item_key("transcript-markdown", &target, "formatted:1");
    let paragraph = format!("{formatted}:1");
    let first_fence = format!("{}:message:formatted%3A1:0", target.key("code-block"));
    let second_fence = format!("{}:message:formatted%3A1:1", target.key("code-block"));
    let folded = format!("{}:toggle", item_key("work-group", &target, "read:1"));
    let pending = format!("{}:toggle", item_key("work-entry", &target, "pending:3"));
    let nodes = tree(&rt);
    assert_eq!(
        node(&nodes, &format!("{formatted}:0")).unwrap()["role"],
        "heading"
    );
    assert_eq!(node(&nodes, &format!("{formatted}:0")).unwrap()["level"], 1);
    assert_eq!(
        node(&nodes, &format!("{formatted}:2")).unwrap()["role"],
        "list"
    );
    assert_eq!(
        node(&nodes, &format!("{first_fence}:code")).unwrap()["name"],
        "first synthetic line"
    );
    assert_eq!(
        node(&nodes, &format!("{second_fence}:code")).unwrap()["name"],
        "second synthetic line"
    );
    for (key, name) in [
        (&first_fence, "code block 1 (sh)"),
        (&second_fence, "code block 2 (text)"),
    ] {
        for action in ["wrap", "copy"] {
            let control = node(&nodes, &format!("{key}:{action}")).unwrap();
            let help = control["description"].as_str().unwrap();
            assert!(help.contains(name), "{help}");
            assert!(!help.contains("synthetic line"), "{help}");
        }
    }
    assert!(!has_state(&node(&nodes, &folded).unwrap(), "expanded"));

    let prose = &original[4].text;
    let link_keys: Vec<_> = prose
        .match_indices("[docs]")
        .map(|(at, _)| {
            format!(
                "{}:{at}",
                item_key("transcript-link", &target, "formatted:1")
            )
        })
        .collect();
    assert_eq!(
        node(&nodes, &paragraph).unwrap()["name"],
        "A bold and italic inline example. docs and docs."
    );
    for (index, link) in link_keys.iter().enumerate() {
        assert_eq!(
            node(&nodes, link).unwrap()["name"],
            format!(
                "docs — Opens link {} to example.com from Worker B in Atlas on host local in the default browser.",
                index + 1
            )
        );
        act(&mut rt, link, Action::Click);
        assert_eq!(
            rt.take_url_requests(),
            [["https://example.com/one", "https://example.com/two"][index]]
        );
    }
    let snapshot = rt.frame_snapshot(0.0).snapshot;
    let runs: Vec<_> = snapshot
        .commands
        .iter()
        .filter_map(|command| match command {
            PaintCommand::Text(run) if run.key.as_deref() == Some(paragraph.as_str()) => Some(run),
            _ => None,
        })
        .collect();
    assert!(runs.iter().any(|run| run.style.weight == 700.0 && run.display[run.bytes.clone()].contains("bold")));
    assert!(
        runs.iter()
            .any(|run| run.style.italic && run.display[run.bytes.clone()].contains("italic"))
    );
    assert!(
        runs.iter()
            .any(|run| run.style.family == rune::tok::Family::Mono
                && (run.style.size - 11.9).abs() < 0.1
                && run.display[run.bytes.clone()].contains("inline"))
    );

    let gap = |rt: &rune::Runtime<crate::Shell>, from: &str, to: &str| {
        let [_, y, _, h] = rect(rt, from);
        rect(rt, to)[1] - y - h
    };
    let next = format!("{}:5", target.key("message"));
    assert!((gap(&rt, &formatted, &next) - 8.0).abs() < 0.1);
    assert!((gap(&rt, &next, &pending) - 40.0).abs() < 0.1);
    act(&mut rt, &format!("{second_fence}:wrap"), Action::Click);
    act(&mut rt, &format!("{second_fence}:copy"), Action::Click);
    assert_eq!(
        clipboard.text().map(|t| t.to_string()).as_deref(),
        Some("second synthetic line")
    );
    act(&mut rt, &pending, Action::Click);
    let mut updated = original;
    updated[4].text.push_str("\n\nA new live paragraph.");
    updated[6] = to_line(&fixture["result"]);
    updated.insert(0, live("prepend", "An earlier recorded message."));
    set(&mut rt, updated);
    let nodes = tree(&rt);
    assert!(has_state(
        &node(&nodes, &format!("{first_fence}:wrap")).unwrap(),
        "checked"
    ));
    assert!(!has_state(
        &node(&nodes, &format!("{second_fence}:wrap")).unwrap(),
        "checked"
    ));
    assert!(has_state(&node(&nodes, &pending).unwrap(), "expanded"));
    assert_eq!(
        node(
            &nodes,
            &format!("{}:detail", item_key("work-entry", &target, "pending:3"))
        )
        .unwrap()["name"]
            .as_str()
            .unwrap()
            .split('\n')
            .next_back(),
        Some("Finished synthetic example.")
    );
    for (index, key) in link_keys.iter().enumerate() {
        assert_eq!(
            node(&nodes, key).unwrap()["name"],
            format!(
                "docs — Opens link {} to example.com from Worker B in Atlas on host local in the default browser.",
                index + 1
            )
        );
    }
    // Keyboard activation still targets the same source link after a prepend and append.
    act(&mut rt, &link_keys[1], Action::Focus);
    rt.key(KeyEvent {
        key: Key::Enter,
        mods: Default::default(),
    });
    rt.frame(0.0);
    assert_eq!(rt.take_url_requests(), ["https://example.com/two"]);
}

#[test]
fn legacy_fence_disagreement_keeps_original_ordinals_and_copy_source() {
    let mut rt = window_sized((960.0, 600.0));
    let target = Target::worker("local", "atlas", "b");
    let body = "- Item\n\n  ```private-synthetic-label\n  nested\n  ```\n\n```text\ntop-level\n```";
    rt.update(|s, _| {
        s.nav
            .sessions
            .iter_mut()
            .find(|session| session.host == "local" && session.id == "atlas")
            .and_then(|session| session.workers.iter_mut().find(|w| w.id == "b"))
            .unwrap()
            .output = vec![live("nested", body)];
    });
    rt.frame(0.0);
    crate::tests::open_by_keyboard(&mut rt, &target);
    let tree = tree(&rt);
    let base = format!("{}:message:nested", target.key("code-block"));
    assert_eq!(
        node(&tree, &format!("{base}:0:code")).unwrap()["name"],
        "nested"
    );
    assert_eq!(
        node(&tree, &format!("{base}:1:code")).unwrap()["name"],
        "top-level"
    );
    let help = node(&tree, &format!("{base}:0:copy")).unwrap()["description"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(help.contains("code block 1"));
    assert!(!help.contains("private-synthetic-label"));
}

fn code<'a>(language: &'a str, code: &'a str) -> Part<'a> {
    Part::Code {
        language,
        code: Cow::Borrowed(code),
        settled: true,
    }
}

#[test]
fn text_without_a_fence_stays_verbatim() {
    for text in [
        "",
        "plain",
        "\n\nleading and trailing breaks\n\n",
        "\r\nwindows\r\n",
        "a streaming fence not yet open ``",
        "inline ```code``` in a line",
        "    ```\n    indented four: code by indentation, not a fence\n    ```",
        "``` not` a fence\nstill text\n",
    ] {
        assert_eq!(parts(text), [Part::Prose(text)], "{text:?}");
    }
}

#[test]
fn fences_split_a_message() {
    assert_eq!(
        parts("Run this:\n\n```sh\nls -la\necho hi\n```\n\nThen check."),
        [
            Part::Prose("Run this:"),
            code("sh", "ls -la\necho hi"),
            Part::Prose("Then check.")
        ]
    );
    // No language names it `text`; tildes and a longer closing fence close it; a shorter one does not.
    assert_eq!(parts("```\nx\n```"), [code("text", "x")]);
    assert_eq!(
        parts("~~~~ rust title\na\n~~~\nb\n~~~~~\nafter"),
        [code("rust", "a\n~~~\nb"), Part::Prose("after")]
    );
    assert_eq!(
        parts("```js\n```\n``` py\n1\n```"),
        [code("js", ""), code("py", "1")]
    );
}

/// The code each block's Copy writes is remark's for the renderer (`MarkdownCodeBlock`'s
/// `handleCopy`), as `react-markdown` 10.1 gives it for these inputs: line endings kept as
/// written, the last one dropped, and up to the fence's indentation taken off each line.
#[test]
fn copied_code_matches_the_renderers_parser() {
    for (text, want) in [
        (
            "Run:\n\n```sh\nls -la\necho hi\n```\n\nDone.",
            "ls -la\necho hi",
        ),
        ("  ```txt\r\nx\r\ny\r\n  ```\r\n", "x\r\ny"),
        ("  ```\n  a\n    b\n c\n  ```", "a\n  b\nc"),
        ("Here:\n```rust\nfn main() {\n", "fn main() {"),
        ("```js\n```", ""),
        ("```\r\nopen with CRLF\r\n", "open with CRLF"),
    ] {
        let copied: Vec<_> = parts(text)
            .into_iter()
            .filter_map(|p| match p {
                Part::Code { code, .. } => Some(code.into_owned()),
                Part::Prose(_) => None,
            })
            .collect();
        assert_eq!(copied, [want], "{text:?}");
    }
}

#[test]
fn a_streaming_fence_runs_to_the_end() {
    assert_eq!(
        parts("Here:\n```rust\nfn main() {\n"),
        [
            Part::Prose("Here:"),
            Part::Code {
                language: "rust",
                code: Cow::Borrowed("fn main() {"),
                settled: false,
            },
        ]
    );
    assert_eq!(
        parts("Here:\n```"),
        [
            Part::Prose("Here:"),
            Part::Code {
                language: "text",
                code: Cow::Borrowed(""),
                settled: false,
            },
        ]
    );
}

#[test]
fn real_fences_paint_settled_source_without_changing_state_or_copy() {
    use crate::settings::appearance::Mode;
    use rune::{Color, PaintCommand};

    let mut rt = window_sized((1280.0, 1100.0));
    let clipboard = rune::clipboard::memory();
    rt.use_clipboard(&clipboard);
    let target = Target::worker("local", "atlas", "b");
    let rust = "fn main() { let answer = 42; }";
    let json = r#"{"answer": 42}"#;
    let body = format!(
        "```rust\n{rust}\n```\n\n```jsonl\n{json}\n```\n\n```text\n{rust}\n```\n\n```rust\n{rust}"
    );
    let set = |rt: &mut rune::Runtime<crate::Shell>, body: &str, mode: Mode| {
        rt.update(|s, _| {
            s.appearance.prefs.mode = mode;
            let worker = s
                .nav
                .sessions
                .iter_mut()
                .find(|session| session.host == "local" && session.id == "atlas")
                .and_then(|session| session.workers.iter_mut().find(|w| w.id == "b"))
                .unwrap();
            worker.output = vec![live("highlight-fixture", body)];
        });
        rt.frame(0.0);
    };
    let base = format!("{}:message:highlight-fixture", target.key("code-block"));
    let code_key = |ordinal| format!("{base}:{ordinal}:code");
    let paint = |rt: &mut rune::Runtime<crate::Shell>, ordinal| {
        let key = code_key(ordinal);
        rt.frame_snapshot(0.0)
            .snapshot
            .commands
            .into_iter()
            .filter_map(|command| match command {
                PaintCommand::Text(run) if run.key.as_deref() == Some(key.as_str()) => {
                    Some((run.display[run.bytes].to_owned(), run.color))
                }
                _ => None,
            })
            .collect::<Vec<_>>()
    };

    set(&mut rt, &body, Mode::Light);
    crate::tests::open_by_keyboard(&mut rt, &target);
    for (ordinal, expected) in [(0, rust), (1, json), (2, rust), (3, rust)] {
        let runs = paint(&mut rt, ordinal);
        assert_eq!(
            runs.iter()
                .map(|(text, _)| text.as_str())
                .collect::<String>(),
            expected
        );
        let fg = crate::theme::Palette::new(false).fg;
        assert_eq!(runs.iter().any(|(_, color)| *color != fg), ordinal < 2);
    }
    assert!(
        paint(&mut rt, 0)
            .iter()
            .any(|(text, color)| text == "fn" && *color == Color::srgb(0xd32a61))
    );
    assert!(
        node(&tree(&rt), &format!("{base}:1:copy")).unwrap()["description"]
            .as_str()
            .unwrap()
            .contains("code block 2 (jsonl)")
    );

    let open = code_key(3);
    let wrap = format!("{base}:3:wrap");
    let copy = format!("{base}:3:copy");
    act(&mut rt, &wrap, Action::Click);
    rt.frame(0.5);
    let previous = rect(&rt, &open);
    let closed = format!("{body}\n```");
    set(&mut rt, &closed, Mode::Light);
    rt.frame(0.5);
    assert_eq!(rect(&rt, &open), previous);
    assert!(!has_state(&node(&tree(&rt), &wrap).unwrap(), "checked"));
    assert_eq!(paint(&mut rt, 3), paint(&mut rt, 0));
    act(&mut rt, &copy, Action::Click);
    assert_eq!(
        clipboard.text().map(|t| t.to_string()).as_deref(),
        Some(rust)
    );

    set(&mut rt, &closed, Mode::Dark);
    rt.frame(0.5);
    assert_eq!(rect(&rt, &open), previous);
    assert!(
        paint(&mut rt, 3)
            .iter()
            .any(|(text, color)| text == "fn" && *color == Color::srgb(0xff678d))
    );
    assert_eq!(node(&tree(&rt), &open).unwrap()["name"], rust);
}

#[test]
fn code_blocks_are_keyed_per_host_wrap_and_copy() {
    let mut rt = window_sized((960.0, 600.0));
    let clipboard = rune::clipboard::memory();
    rt.use_clipboard(&clipboard);
    let local = Target::worker("local", "atlas", "b");
    let studio = Target::worker("studio", "atlas", "b");
    let message = "Run:\n```sh\necho one-very-long-line\n```\nDone.\n";
    rt.update(|s, _| {
        for target in [&local, &studio] {
            s.nav.append_output(target, message);
        }
    });
    rt.frame(0.0);
    let i = crate::tests::read(&mut rt, |s| {
        s.nav
            .session("local", "atlas")
            .and_then(|s| s.workers.iter().find(|w| w.id == "b"))
            .map(|w| w.output.len() - 1)
            .unwrap()
    });
    // A fixture line has no message ID: its blocks are keyed by row, then by fence.
    let block = |t: &Target| format!("{}:row:{i}:0", t.key("code-block"));
    crate::tests::open_by_keyboard(&mut rt, &local);

    let nodes = tree(&rt);
    let frame = node(&nodes, &block(&local)).expect("the block");
    assert_eq!(
        (frame["role"].as_str(), frame["name"].as_str()),
        (Some("group"), Some("Code block"))
    );
    assert_eq!(
        node(&nodes, &format!("{}:code", block(&local))).unwrap()["name"],
        "echo one-very-long-line"
    );
    // Its text around the block keeps the message's `message:` key.
    let prose = format!("{}:{i}", local.key("message"));
    assert_eq!(node(&nodes, &format!("{prose}:0")).unwrap()["name"], "Run:");
    assert_eq!(
        node(&nodes, &format!("{prose}:2")).unwrap()["name"],
        "Done."
    );
    assert!(
        node(&nodes, &block(&studio)).is_none(),
        "only the open worker's"
    );

    let wrap = format!("{}:wrap", block(&local));
    let w = node(&nodes, &wrap).unwrap();
    assert_eq!(
        (w["role"].as_str(), w["name"].as_str()),
        (Some("button"), Some("Disable line wrap"))
    );
    assert!(has_state(&w, "checked"), "{w}");
    assert!(
        w["description"]
            .as_str()
            .unwrap()
            .contains("Worker B in Atlas on host local"),
        "{w}"
    );
    let copy = format!("{}:copy", block(&local));
    let c = node(&nodes, &copy).unwrap();
    assert_eq!(c["name"], "Copy code");
    assert!(
        c["description"]
            .as_str()
            .unwrap()
            .ends_with("Runs nothing."),
        "{c}"
    );

    // The renderer's frame: the 24 pt buttons 6 pt in from the top right, 2 pt apart.
    let f = rect(&rt, &block(&local));
    let (w_at, c_at) = (rect(&rt, &wrap), rect(&rt, &copy));
    assert_eq!([c_at[2], c_at[3]], [24.0, 24.0]);
    // Measured in the renderer: 7 from the frame's edge, its 1 pt border (transparent in dark) and `pt-1.5 pr-1.5`.
    assert_eq!(c_at[1] - f[1], 7.0);
    assert_eq!(f[0] + f[2] - (c_at[0] + c_at[2]), 7.0);
    assert_eq!(c_at[0] - (w_at[0] + w_at[2]), 2.0);

    act(&mut rt, &wrap, Action::Click);
    let nodes = tree(&rt);
    let w = node(&nodes, &wrap).unwrap();
    assert_eq!(w["name"], "Wrap lines");
    assert!(!has_state(&w, "checked"));

    act(&mut rt, &copy, Action::Click);
    assert_eq!(
        clipboard.text().map(|t| t.to_string()).as_deref(),
        Some("echo one-very-long-line")
    );
    assert_eq!(node(&tree(&rt), &copy).unwrap()["name"], "Copied");
    rt.frame(1.3);
    assert_eq!(node(&tree(&rt), &copy).unwrap()["name"], "Copy code");

    // The same message on the namesake host keeps its own state: wrapped, nothing copied.
    crate::tests::open_by_keyboard(&mut rt, &studio);
    let nodes = tree(&rt);
    let w = node(&nodes, &format!("{}:wrap", block(&studio))).unwrap();
    assert!(has_state(&w, "checked"), "{w}");
    assert!(node(&nodes, &wrap).is_none());
    // As the renderer's component state does, reopening a worker shows its blocks wrapped again.
    crate::tests::open_by_keyboard(&mut rt, &local);
    assert!(has_state(&node(&tree(&rt), &wrap).unwrap(), "checked"));
}

fn live(id: &str, text: &str) -> Line {
    crate::live::line(
        Message {
            id: id.into(),
            role: "assistant".into(),
            text: text.into(),
            sender: Value::Null,
            tool: None,
        },
        None,
    )
}

/// A block's key and state follow its engine message ID, not its row, as earlier rows are
/// loaded above it or dropped; the second fence of a message keeps its own ordinal.
#[test]
fn block_state_follows_the_message_id_across_prepends_and_truncation() {
    let mut rt = window_sized((960.0, 600.0));
    let local = Target::worker("local", "atlas", "b");
    let two = "```sh\nfirst\n```\nbetween\n```sh\nsecond\n```";
    let set = |rt: &mut rune::Runtime<crate::Shell>, lines: Vec<Line>| {
        rt.update(|s, _| {
            let w = s
                .nav
                .sessions
                .iter_mut()
                .find(|s| s.host == "local" && s.id == "atlas")
                .and_then(|s| s.workers.iter_mut().find(|w| w.id == "b"))
                .unwrap();
            w.output = lines;
        });
        rt.frame(0.0);
    };
    set(&mut rt, vec![live("msg-7", two)]);
    crate::tests::open_by_keyboard(&mut rt, &local);
    let key = |k: usize| format!("{}:message:msg-7:{k}", local.key("code-block"));
    act(&mut rt, &format!("{}:wrap", key(1)), Action::Click);

    let checked = |rt: &rune::Runtime<crate::Shell>, k: usize| {
        has_state(
            &node(&tree(rt), &format!("{}:wrap", key(k))).expect("the block"),
            "checked",
        )
    };
    assert!(checked(&rt, 0) && !checked(&rt, 1));
    // Earlier messages loaded above it, one with its own block; then everything before it dropped.
    set(
        &mut rt,
        vec![
            live("msg-5", "```sh\nolder\n```"),
            live("msg-6", "plain"),
            live("msg-7", two),
        ],
    );
    assert!(checked(&rt, 0) && !checked(&rt, 1), "kept across a prepend");
    let older = format!("{}:message:msg-5:0:wrap", local.key("code-block"));
    assert!(has_state(&node(&tree(&rt), &older).unwrap(), "checked"));
    set(&mut rt, vec![live("msg-7", two)]);
    assert!(
        checked(&rt, 0) && !checked(&rt, 1),
        "kept across truncation"
    );
    // An ID with the key's separators stays one segment, and never meets the row namespace.
    set(&mut rt, vec![live("a:b/c", two)]);
    let nodes = tree(&rt);
    assert!(
        node(
            &nodes,
            &format!("{}:message:a%3Ab%2Fc:0", local.key("code-block"))
        )
        .is_some()
    );
    assert!(
        nodes
            .iter()
            .all(|n| !n["key"].as_str().unwrap_or("").contains(":row:"))
    );
}

/// Settings → Appearance's code size reaches code blocks only, at its pixel size: the message
/// around a block, the block's language and its buttons keep theirs, and the interface size (a
/// zoom of the whole window in Rune) does not grow code twice.
#[test]
fn the_saved_code_size_sets_code_only() {
    let mut rt = window_sized((960.0, 600.0));
    let local = Target::worker("local", "atlas", "b");
    rt.update(|s, _| {
        s.nav
            .append_output(&local, "Run:\n```sh\necho one\n```\nDone.")
    });
    rt.frame(0.0);
    crate::tests::open_by_keyboard(&mut rt, &local);
    let i = crate::tests::read(&mut rt, |s| {
        s.nav
            .session("local", "atlas")
            .unwrap()
            .workers
            .iter()
            .find(|w| w.id == "b")
            .unwrap()
            .output
            .len()
            - 1
    });
    let block = format!("{}:row:{i}:0", local.key("code-block"));
    let prose = format!("{}:{i}:0", local.key("message"));
    // Laid-out heights of one line of code and of the message's text, and the Copy button.
    let measure = |rt: &mut rune::Runtime<crate::Shell>, code: u8, interface: u8| {
        rt.update(|s, _| {
            s.appearance.prefs.size_code = code;
            s.appearance.prefs.size_interface = interface;
        });
        rt.frame(0.0);
        [
            rect(rt, &format!("{block}:code"))[3],
            rect(rt, &prose)[3],
            rect(rt, &format!("{block}:copy"))[3],
        ]
    };
    let near =
        |got: [f32; 3], want: [f32; 3]| got.iter().zip(want).all(|(g, w)| (g - w).abs() < 0.5);
    let default = measure(&mut rt, 13, 16);
    assert!(near(default, [13.0 * 1.375, 22.75, 24.0]), "{default:?}");
    let larger = measure(&mut rt, 18, 16);
    assert!(near(larger, [18.0 * 1.375, 22.75, 24.0]), "{larger:?}");
    // At interface 20 the window draws 20/16 larger: 16 px code lays out at 16 / 1.25 points.
    let zoomed = measure(&mut rt, 16, 20);
    assert!(
        near(zoomed, [16.0 / 1.25 * 1.375, 22.75, 24.0]),
        "{zoomed:?}"
    );
}

#[test]
fn run_controls_reuse_the_exact_electron_fence_oracle() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/rune/code-block-run.json"
    ))
    .unwrap();
    let fence = super::run::Fence {
        source: Target::worker("local", "fixture", "block:sample-a"),
        message: "fixture:message/1".into(),
        ordinal: 0,
    };
    for case in fixture["run"].as_array().unwrap() {
        let code = case["code"].as_str().unwrap();
        let lang = case["language"].as_str().unwrap();
        let ready = case["provider"].as_bool().unwrap();
        let eligible = case["eligible"].as_bool().unwrap();
        assert_eq!(super::run::eligible(code, lang), eligible, "{}", case["id"]);
        let control = fence.control("Fixture worker", ready, code, lang);
        assert_eq!(control.is_some(), ready && eligible);
        if let Some(control) = control {
            assert_eq!(control.id, fixture["actions"]["runControl"]["id"]);
            assert_eq!(control.name, fixture["actions"]["runControl"]["name"]);
            assert!(
                control
                    .help
                    .contains("Fixture worker in fixture on host local")
            );
            assert!(!control.help.contains("printf"));
        }
        if let Some(payload) = case["payload"].as_str() {
            assert_eq!(super::run::normalize(code), payload);
        }
    }
}

#[test]
fn run_help_disambiguates_same_language_fences_and_recovers_saved_metadata() {
    use super::run::Fence;

    let source = Target::worker("local", "Fixture effort", "block:fixture");
    let first = Fence {
        source: source.clone(),
        message: "message:%3A/雪".into(),
        ordinal: 0,
    };
    let second = Fence {
        ordinal: 1,
        ..first.clone()
    };
    let body = "$ fixture payload";
    for (number, fence) in [(1, first), (2, second)] {
        let control = fence.control("Fixture worker", true, body, "SH").unwrap();
        let scope = "in message \"message:%3A/雪\" from Fixture worker in Fixture effort on host local (worker \"block:fixture\")";
        assert!(
            control
                .help
                .contains(&format!("code block {number} (sh) {scope}"))
        );
        assert!(!control.help.contains(body));
        assert_eq!(control.id, format!("{}:run", fence.key()));

        let unknown = fence
            .control("Fixture worker", true, body, "private-fence-tag")
            .unwrap();
        assert!(
            unknown
                .help
                .contains(&format!("code block {number} {scope}"))
        );
        assert!(!unknown.help.contains("private-fence-tag"));

        let recovered = Fence::from_key(&source, &fence.key()).unwrap();
        assert_eq!(recovered, fence);
        assert_eq!(
            recovered.source_help(Some("Fixture worker"), None),
            format!("code block {number} {scope}")
        );
        assert!(
            Fence::from_key(
                &Target::worker("local", "Other effort", "block:fixture"),
                &fence.key()
            )
            .is_none()
        );
    }
}

#[test]
fn explicit_run_and_receipt_use_the_same_worker_in_the_real_window() {
    use crate::tests::{labelled, open_by_keyboard, press, pump, read};
    use rune::{Key, KeyEvent, Mods};
    use std::sync::Arc;
    use std::time::{SystemTime, UNIX_EPOCH};

    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("eft393-run-proof-{nonce}"));
    std::fs::create_dir(&dir).unwrap();
    let saved = dir.join("synthetic-run.json");
    let relay = [
        "node".into(),
        "--input-type=module".into(),
        "-e".into(),
        include_str!("../../../tests/fixtures/rune/code-block-run-relay.mjs").into(),
        dir.to_str().unwrap().into(),
    ];
    let mut rt = window_sized((1216.0, 800.0));
    let target = Target::worker("local", "Run fixture", "block:source");
    let opened = Target::worker("local", "Run fixture", "block:opened");
    let parent = Target::session("local", "Run fixture");
    rt.update(|s, _| {
        s.connect(vec![("local".into(), relay.to_vec())], Arc::new(|| {}));
        // The synthetic effort is unassigned; the live sidebar starts without a scope.
        s.sidebar.scope = Some(crate::sidebar::Scope::Other);
        s.history.set_folder(parent.key("session"), true);
    });
    pump(&mut rt, "synthetic board", |nodes| {
        node(nodes, &target.key("worker")).is_some()
    });
    open_by_keyboard(&mut rt, &target);
    let key = format!(
        "{}:message:fixture%3Amessage%2F1:0",
        target.key("code-block")
    );
    let button = format!("{key}:run");
    pump(&mut rt, "Run button", |nodes| {
        node(nodes, &button).is_some()
    });
    let assert_control = |action: &Value, name: &str, effect: &str| {
        assert_eq!(action["role"], "button");
        assert_eq!(action["name"], name);
        let help = action["description"].as_str().unwrap();
        assert!(help.contains(effect), "{help}");
        assert!(
            help.contains(
                "code block 1 (sh) in message \"fixture:message/1\" from Synthetic worker in Run fixture on host local (worker \"block:source\")"
            ),
            "{help}"
        );
        assert!(!help.contains("fixture only"));
        let actions = action["actions"].as_array().unwrap();
        assert!(actions.iter().any(|kind| kind == "click"));
        assert!(actions.iter().any(|kind| kind == "focus"));
    };
    let action = node(&tree(&rt), &button).unwrap();
    assert_control(&action, "Run in a new shell block", "working directory");
    assert!(!has_state(&action, "disabled"));
    // The native Mac host restricts Tab to fields and lists when Keyboard navigation is off.
    rt.set_full_keyboard_access(false);
    act(&mut rt, &button, Action::Focus);
    assert!(has_state(&node(&tree(&rt), &button).unwrap(), "focused"));
    let wrap = format!("{key}:wrap");
    let copy = format!("{key}:copy");
    for next in [&wrap, &copy] {
        press(&mut rt, Key::Tab);
        assert!(
            has_state(&node(&tree(&rt), next).unwrap(), "focused"),
            "Tab reaches {next}"
        );
    }
    for next in [&wrap, &button] {
        rt.key(KeyEvent {
            key: Key::Tab,
            mods: Mods {
                shift: true,
                ..Default::default()
            },
        });
        rt.frame(0.0);
        assert!(
            has_state(&node(&tree(&rt), next).unwrap(), "focused"),
            "Shift+Tab reaches {next}"
        );
    }
    assert!(!saved.exists(), "render and focus cannot dispatch Run");
    press(&mut rt, Key::Enter);

    let status = format!("{key}:run-status");
    let check = format!("{key}:run-receipt");
    pump(&mut rt, "explicit receipt after reconnect", |nodes| {
        labelled(
            nodes,
            &status,
            "Run is unconfirmed. Check the original owner for its receipt.",
        ) && node(nodes, &check).is_some_and(|node| !has_state(&node, "disabled"))
    });
    assert!(saved.exists());
    let rejected = node(&tree(&rt), &button).unwrap();
    assert!(has_state(&rejected, "disabled"));
    let before = std::fs::read(&saved).unwrap();
    assert_control(
        &node(&tree(&rt), &check).unwrap(),
        "Check receipt",
        "Sends no command.",
    );
    act(&mut rt, &copy, Action::Focus);
    press(&mut rt, Key::Tab);
    assert!(
        has_state(&node(&tree(&rt), &check).unwrap(), "focused"),
        "Tab reaches check"
    );
    press(&mut rt, Key::Enter);
    let open = format!("{key}:run-open");
    pump(&mut rt, "correlated synthetic Run receipt", |nodes| {
        labelled(nodes, &open, "Open")
    });
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(target)
    );
    assert_eq!(std::fs::read(&saved).unwrap(), before);
    assert_control(
        &node(&tree(&rt), &open).unwrap(),
        "Open",
        "verified shell block \"block:opened\" in the original effort.",
    );
    act(&mut rt, &copy, Action::Focus);
    press(&mut rt, Key::Tab);
    assert!(
        has_state(&node(&tree(&rt), &open).unwrap(), "focused"),
        "Tab reaches open"
    );
    press(&mut rt, Key::Enter);
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(opened)
    );
    drop(rt);
    std::fs::remove_dir_all(dir).unwrap();
}
