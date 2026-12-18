//! Component fixtures through Rune's actual layout, paint snapshot, AX and event routing.
use rune::a11y::Action;
use rune::{
    Cx, El, Env, Key, KeyEvent, Link, PaintCommand, Runtime, Span, TextStyle, col, rich, text,
};
use serde_json::Value;

use crate::model::{Target, item_key};
use crate::theme::Palette;

use super::view::render;

const MARKDOWN: &str = include_str!("fixtures/chat-markdown.md");
const REPEATED: &str = include_str!("fixtures/repeated-links.md");

struct Fixture {
    body: String,
    dark: bool,
    zoom: f32,
    code_size: f32,
    two_hosts: bool,
}

fn target(host: &str) -> Target {
    Target::worker(host, "effort:a", "worker/b")
}
const MESSAGE: &str = "message:1";

fn conversation(host: &str) -> String {
    format!("Worker in Effort on {host}")
}

fn root(host: &str) -> String {
    item_key("transcript-markdown", &target(host), MESSAGE)
}

fn fixture_view(s: &Fixture, cx: &mut Cx<Fixture>) -> El {
    cx.zoom(s.zoom);
    let palette = Palette::new(s.dark);
    let mut root = col().padding(12.0).gap(20.0).fill(palette.bg).w_full();
    let hosts = if s.two_hosts {
        &["local", "studio"][..]
    } else {
        &["local"][..]
    };
    for host in hosts {
        root = root.child(
            render::<Fixture>(
                &s.body,
                &target(host),
                Some(MESSAGE),
                &conversation(host),
                &palette,
                |ordinal, fence| {
                    text(fence)
                        .key(format!("fixture-fence:{host}:{ordinal}"))
                        .font(
                            TextStyle::new(s.code_size / s.zoom, 400.0)
                                .mono()
                                .lh(s.code_size / s.zoom * 1.375),
                        )
                        .selectable(true)
                        .wrap()
                },
            )
            .expect("recorded content"),
        );
    }
    root
}

fn runtime(body: &str, dark: bool, zoom: f32, code_size: f32, two_hosts: bool) -> Runtime<Fixture> {
    let mut rt = Runtime::new(
        Fixture {
            body: body.into(),
            dark,
            zoom,
            code_size,
            two_hosts,
        },
        fixture_view,
        (640.0, 700.0),
        Env::new(dark, 1.0),
    );
    rt.frame(0.0);
    rt
}

fn nodes(node: &Value) -> Vec<&Value> {
    let mut out = vec![node];
    for child in node["children"].as_array().into_iter().flatten() {
        out.extend(nodes(child));
    }
    out
}

fn element(rt: &Runtime<Fixture>, key: &str) -> rune::ElementInfo {
    let mut found = rt
        .elements()
        .into_iter()
        .filter(|e| e.key.as_deref() == Some(key));
    let result = found.next().unwrap_or_else(|| panic!("missing {key}"));
    assert!(found.next().is_none(), "duplicate {key}");
    result
}

fn near(actual: f32, expected: f32) {
    assert!(
        (actual - expected).abs() < 0.2,
        "{actual} differs from {expected}"
    );
}

#[test]
fn paragraphs_heading_list_and_fence_have_reference_geometry() {
    let rt = runtime(MARKDOWN, false, 1.0, 13.0, false);
    let key = root("local");
    let heading = element(&rt, &format!("{key}:0"));
    let paragraph = element(&rt, &format!("{key}:1"));
    let list = element(&rt, &format!("{key}:2"));
    let first = element(&rt, &format!("{key}:2:item:0:0"));
    let nested = element(&rt, &format!("{key}:2:item:0:1:item:0:0"));
    let task = element(&rt, &format!("{key}:2:item:0:1:item:1:0"));
    let second = element(&rt, &format!("{key}:2:item:1:0"));
    let fence = element(&rt, &format!("{key}:3"));
    let following = element(&rt, &format!("{key}:4"));
    near(heading.rect[1], 12.0);
    near(heading.text_style.as_ref().unwrap().size, 20.0);
    near(heading.text_style.as_ref().unwrap().weight, 600.0);
    near(heading.text_style.as_ref().unwrap().line_height, 26.0);
    near(paragraph.text_style.as_ref().unwrap().size, 14.0);
    near(paragraph.text_style.as_ref().unwrap().line_height, 22.75);
    near(paragraph.rect[1] - heading.rect[1] - heading.rect[3], 10.4);
    near(list.rect[1] - paragraph.rect[1] - paragraph.rect[3], 10.4);
    near(first.rect[0] - list.rect[0], 20.0);
    near(nested.rect[0] - first.rect[0], 20.0);
    near(task.rect[1] - nested.rect[1] - nested.rect[3], 4.0);
    near(second.rect[1] - task.rect[1] - task.rect[3], 4.0);
    near(fence.rect[1] - list.rect[1] - list.rect[3], 10.4);
    near(following.rect[1] - fence.rect[1] - fence.rect[3], 10.4);
    assert_eq!(
        element(&rt, "fixture-fence:local:0").text.as_deref(),
        Some("  ```sh\n  printf 'fixture\\n'\n  ```\n")
    );
    assert_eq!(
        element(&rt, &format!("{key}:2:item:0:marker"))
            .text
            .as_deref(),
        Some("3.")
    );
    assert_eq!(
        element(&rt, &format!("{key}:2:item:1:marker"))
            .text
            .as_deref(),
        Some("4.")
    );
    let tree = rt.accessibility_json();
    let all = nodes(&tree);
    let h = all
        .iter()
        .find(|node| node["key"] == format!("{key}:0"))
        .unwrap();
    assert_eq!(h["role"], "heading");
    assert_eq!(h["level"], 1);
    assert_eq!(all.iter().filter(|node| node["role"] == "list").count(), 2);
    assert_eq!(
        all.iter()
            .filter(|node| node["role"] == "list-item")
            .count(),
        4,
        "{tree}"
    );
    let completed = all
        .iter()
        .find(|node| node["key"] == format!("{key}:2:item:0:1:item:1"))
        .unwrap();
    assert_eq!(completed["description"], "Completed task");
}

#[test]
fn heading_margins_collapse_and_selection_flows_across_blocks() {
    let mut rt = runtime(
        "Intro.\n\n## Second\n\nThird paragraph.\n\n### Third\n\nLast.",
        true,
        1.0,
        13.0,
        false,
    );
    let root = root("local");
    let rect = |n| element(&rt, &format!("{root}:{n}")).rect;
    let y_gap = |a: usize, b: usize| rect(b)[1] - rect(a)[1] - rect(a)[3];
    near(y_gap(0, 1), 20.0);
    near(y_gap(1, 2), 10.4);
    near(y_gap(2, 3), 20.0);
    near(y_gap(3, 4), 10.4);
    for (n, size) in [(1, 18.0), (3, 16.0)] {
        let style = element(&rt, &format!("{root}:{n}")).text_style.unwrap();
        near(style.size, size);
        near(style.line_height, size * 1.3);
        near(style.weight, 600.0);
    }
    rt.update(|_, tx| tx.select_all_text(root.clone()));
    rt.frame(0.0);
    assert_eq!(
        rt.selected_text().as_deref(),
        Some("Intro.\nSecond\nThird paragraph.\nThird\nLast.")
    );
}

#[test]
fn rich_paint_preserves_styles_and_selectable_text_with_zoomed_typography() {
    for (dark, zoom, code_size) in [(false, 1.0, 13.0), (true, 1.25, 18.0)] {
        let mut rt = runtime(MARKDOWN, dark, zoom, code_size, false);
        let key = format!("{}:1", root("local"));
        let snapshot = rt.frame_snapshot(0.0).snapshot;
        let runs: Vec<_> = snapshot
            .commands
            .iter()
            .filter_map(|command| match command {
                PaintCommand::Text(run) if run.key.as_deref() == Some(key.as_str()) => Some(run),
                _ => None,
            })
            .collect();
        assert!(
            runs.iter()
                .any(|r| r.style.italic && r.display[r.bytes.clone()].contains("emphasis"))
        );
        assert!(
            runs.iter()
                .any(|r| r.style.weight == 700.0 && r.display[r.bytes.clone()].contains("strong"))
        );
        assert!(
            runs.iter().any(
                |r| r.strikethrough.is_some() && r.display[r.bytes.clone()].contains("removed")
            )
        );
        let code = runs
            .iter()
            .find(|r| r.display[r.bytes.clone()].contains("cargo fmt"))
            .unwrap();
        near(code.style.size, 14.0 * 0.85);
        assert_eq!(code.style.family, rune::tok::Family::Mono);
        near(rt.zoom(), zoom);
        let fence = element(&rt, "fixture-fence:local:0");
        near(fence.text_style.unwrap().size * zoom, code_size);
        let prose = element(&rt, &key).text.unwrap();
        rt.update(|_, tx| tx.select_text(key.clone(), 0..prose.len()));
        rt.frame(0.0);
        assert_eq!(rt.selected_text().as_deref(), Some(prose.as_str()));
    }
}

#[test]
fn inline_code_reserves_chip_padding_without_changing_text_or_link_ids() {
    const SOURCE: &str =
        "left `inline` [docs](https://example.com/one) and [docs](https://example.com/two).";
    const VISIBLE: &str = "left inline docs and docs.";
    let mut control = Runtime::new(
        (),
        |_, _| {
            let p = Palette::new(true);
            col().padding(12.0).w_full().child(
                rich(
                    VISIBLE,
                    vec![
                        Span::new(5, 11).mono().size(14.0 * 0.85).color(p.fg),
                        Span::new(12, 16).color(p.info),
                        Span::new(21, 25).color(p.info),
                    ],
                )
                .font(crate::theme::MESSAGE)
                .color(p.fg)
                .wrap()
                .link(Link::new(12..16, "first").href("https://example.com/one"))
                .link(Link::new(21..25, "second").href("https://example.com/two")),
            )
        },
        (640.0, 700.0),
        Env::new(true, 1.0),
    );
    control.frame(0.0);
    let mut rt = runtime(SOURCE, true, 1.0, 13.0, false);
    let padded = rt.accessibility_json();
    let unpadded = control.accessibility_json();
    let link_bounds = |tree: &Value, key: &str| {
        let node = nodes(tree).into_iter().find(|n| n["key"] == key).unwrap();
        assert_eq!(node["role"], "link");
        let bounds = node["bounds"].as_array().unwrap();
        [0, 1, 2, 3].map(|n| bounds[n].as_f64().unwrap() as f32)
    };
    let link_root = item_key("transcript-link", &target("local"), MESSAGE);
    let offsets = SOURCE.match_indices("[docs]").map(|(offset, _)| offset);
    for (offset, control_key) in offsets.zip(["first", "second"]) {
        let actual = link_bounds(&padded, &format!("{link_root}:{offset}"));
        let prior = link_bounds(&unpadded, control_key);
        // Two sides of 0.35em padding plus the transparent 1pt border on each side.
        // Rune quantizes the layout advance to device pixels at this fixture's scale.
        let padding = 2.0 * (14.0 * 0.85 * 0.35 + 1.0);
        assert!((actual[0] - prior[0] - padding).abs() <= 0.5);
        near(actual[1], prior[1]);
        near(actual[2], prior[2]);
    }
    let key = format!("{}:0", root("local"));
    assert_eq!(element(&rt, &key).text.as_deref(), Some(VISIBLE));
    rt.update(|_, tx| tx.select_all_text(key.clone()));
    rt.frame(0.0);
    assert_eq!(rt.selected_text().as_deref(), Some(VISIBLE));
}

#[test]
fn repeated_link_labels_have_distinct_ids_help_and_safe_activation() {
    let mut rt = runtime(REPEATED, true, 1.0, 13.0, true);
    let mut receipt = Vec::new();
    let tree = rt.accessibility_json();
    let all = nodes(&tree);
    let links: Vec<_> = all.iter().filter(|node| node["role"] == "link").collect();
    assert_eq!(links.len(), 6, "{tree}");
    let offsets = REPEATED
        .match_indices("[docs]")
        .map(|(offset, _)| offset)
        .collect::<Vec<_>>();
    for host in ["local", "studio"] {
        for (index, offset) in offsets.iter().enumerate() {
            let key = format!(
                "{}:{offset}",
                item_key("transcript-link", &target(host), MESSAGE)
            );
            let matches: Vec<_> = links.iter().filter(|node| node["key"] == key).collect();
            assert_eq!(matches.len(), 1, "{key}: {tree}");
            // Hover each separate link's actual accessibility box. Rune's inline link help
            // uses the existing pointer tooltip with the application's default HelpLook.
            let bounds = matches[0]["bounds"].as_array().unwrap();
            let at = |i: usize| bounds[i].as_f64().unwrap() as f32;
            rt.pointer_move(at(0) + at(2) / 2.0, at(1) + at(3) / 2.0);
            rt.frame(1.0 / 60.0);
            rt.frame(1.0);
            let ordinal = index + 1;
            let help = if index == 2 {
                format!(
                    "Opens link {ordinal} from {} in the default mail app.",
                    conversation(host)
                )
            } else {
                format!(
                    "Opens link {ordinal} to example.com from {} in the default browser.",
                    conversation(host)
                )
            };
            let name = format!("docs — {help}");
            assert_eq!(matches[0]["name"], name, "{key}");
            let paragraph = element(&rt, &format!("{}:0", root(host)));
            assert_eq!(
                paragraph.text.as_deref(),
                Some("docs and docs or docs. unsafe")
            );
            // The pinned Rune inline Link supplies help through its own focused/hover tooltip.
            let tip = rt.help_tooltip().map(|(text, _)| text.to_owned());
            assert_eq!(tip.as_deref(), Some(help.as_str()), "{key}");
            assert!(rt.take_url_requests().is_empty(), "hover {key}");
            let destination = [
                "https://example.com/one",
                "https://example.com/two",
                "mailto:help@example.com",
            ][index];

            // Every repeated-label child must independently own focus before keyboard activation.
            assert!(rt.accessibility_action(&key, Action::Focus, None), "{key}");
            rt.frame(0.0);
            let focused_tree = rt.accessibility_json();
            let focused: Vec<_> = nodes(&focused_tree)
                .into_iter()
                .filter(|node| {
                    node["states"]
                        .as_array()
                        .is_some_and(|states| states.iter().any(|state| state == "focused"))
                })
                .collect();
            assert_eq!(focused.len(), 1, "{key}: {focused_tree}");
            assert_eq!(focused[0]["key"], key, "{focused_tree}");
            assert_eq!(focused[0]["name"], name, "{key}");
            assert!(rt.take_url_requests().is_empty(), "focus {key}");
            rt.key(KeyEvent {
                key: Key::Enter,
                mods: Default::default(),
            });
            rt.frame(0.0);
            let keyboard_requests = rt.take_url_requests();
            assert_eq!(keyboard_requests, [destination], "Enter {key}");

            // AX Press/Click is a separate route and must produce exactly the same one request.
            assert!(rt.accessibility_action(&key, Action::Click, None), "{key}");
            rt.frame(0.0);
            let click_requests = rt.take_url_requests();
            assert_eq!(click_requests, [destination], "Click {key}");
            receipt.push(serde_json::json!({
                "id": key,
                "name": matches[0]["name"],
                "tooltip": tip,
                "focusedId": focused[0]["key"],
                "keyboardEnterRequests": keyboard_requests,
                "accessibilityClickRequests": click_requests,
            }));
        }
        let key = format!("{}:0", root(host));
        let paint = rt.frame_snapshot(0.0).snapshot;
        let visible_links: Vec<_> = paint
            .commands
            .iter()
            .filter_map(|command| match command {
                PaintCommand::Text(run)
                    if run.key.as_deref() == Some(key.as_str()) && run.link_url.is_some() =>
                {
                    Some(&run.display[run.bytes.clone()])
                }
                _ => None,
            })
            .collect();
        assert_eq!(visible_links, ["docs", "docs", "docs"]);
        rt.update(|_, tx| tx.select_all_text(key.clone()));
        rt.frame(0.0);
        assert_eq!(
            rt.selected_text().as_deref(),
            Some("docs and docs or docs. unsafe")
        );
    }
    assert_eq!(receipt.len(), 6);
    if let Some(path) = std::env::var_os("EFFORT_TRANSCRIPT_LINK_RECEIPT") {
        std::fs::write(path, serde_json::to_string_pretty(&receipt).unwrap()).unwrap();
    }
}

#[test]
fn legacy_fallback_and_open_stream_fence_keep_the_existing_render_contract() {
    let p = Palette::new(false);
    let target = target("local");
    assert!(
        render::<Fixture>("**pending**", &target, None, "Worker", &p, |_, _| panic!(
            "no callback"
        ))
        .is_none()
    );
    let mut rt = runtime("# Stream\n\n```sh\npartial\n\n", false, 1.0, 13.0, false);
    assert_eq!(
        element(&rt, "fixture-fence:local:0").text.as_deref(),
        Some("```sh\npartial\n\n")
    );
    rt.update(|s, _| s.body.push_str("done\n```\n\nAfter."));
    rt.frame(0.0);
    assert_eq!(
        element(&rt, "fixture-fence:local:0").text.as_deref(),
        Some("```sh\npartial\n\ndone\n```\n")
    );
    assert_eq!(
        element(&rt, &format!("{}:2", root("local")))
            .text
            .as_deref(),
        Some("After.")
    );
}
