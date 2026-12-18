//! Synthetic messages only. The window test copies into Rune's memory clipboard, never the Mac's.

use rune::a11y::Action;

use std::borrow::Cow;

use serde_json::Value;

use super::{Part, parts};
use crate::engine::Message;
use crate::model::{Line, Target};
use crate::tests::{act, has_state, node, rect, tree, window_sized};

fn code<'a>(language: &'a str, code: &'a str) -> Part<'a> {
    Part::Code {
        language,
        code: Cow::Borrowed(code),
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
        [Part::Prose("Here:"), code("rust", "fn main() {")]
    );
    assert_eq!(
        parts("Here:\n```"),
        [Part::Prose("Here:"), code("text", "")]
    );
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
