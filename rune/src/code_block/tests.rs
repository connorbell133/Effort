//! Synthetic messages only. The window test copies into Rune's memory clipboard, never the Mac's.

use rune::a11y::Action;

use super::{Part, parts};
use crate::model::Target;
use crate::tests::{act, has_state, node, rect, tree, window_sized};

fn code<'a>(language: &'a str, code: &'a str) -> Part<'a> {
    Part::Code { language, code }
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
    assert_eq!(parts("  ```txt\r\nx\r\n  ```\r\n"), [code("txt", "x\r")]);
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
    let block = |t: &Target| format!("{}:{i}:1", t.key("code-block"));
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
    assert_eq!(c_at[1] - f[1], 6.0);
    assert_eq!(f[0] + f[2] - (c_at[0] + c_at[2]), 6.0);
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
}
