use crate::model::Target;

use super::{Block, ExternalLink, Inline, InlineStyle, ListItem, Message, message, rich_text};

fn blocks(source: &str) -> Vec<Block<'_>> {
    let Message::Blocks(blocks) = message(source, true) else {
        panic!("expected formatted blocks");
    };
    blocks
}

fn text(value: &str) -> Inline<'_> {
    Inline::Text(value.to_owned())
}

fn paragraph_links<'a>(blocks: &'a [Block<'a>]) -> Vec<&'a ExternalLink> {
    blocks
        .iter()
        .flat_map(|block| match block {
            Block::Paragraph(inlines) => inlines
                .iter()
                .filter_map(|inline| match inline {
                    Inline::Link { target, .. } => Some(target),
                    _ => None,
                })
                .collect(),
            _ => Vec::new(),
        })
        .collect()
}

#[test]
fn renders_the_chat_markdown_fixture() {
    let body = include_str!("fixtures/chat-markdown.md");
    let blocks = blocks(body);
    assert_eq!(blocks.len(), 5);
    assert_eq!(
        blocks[0],
        Block::Heading {
            depth: 1,
            text: vec![text("Release notes")]
        }
    );
    assert_eq!(
        blocks[1],
        Block::Paragraph(vec![
            text("Overview with "),
            Inline::Emphasis(vec![text("emphasis")]),
            text(", "),
            Inline::Strong(vec![
                text("strong and "),
                Inline::Emphasis(vec![text("nested")])
            ]),
            text(", "),
            Inline::Strike(vec![text("removed")]),
            text(", "),
            Inline::Code("cargo fmt".into()),
            text(" and &. Soft break."),
            Inline::Break,
            text("Hard break."),
        ])
    );

    let Block::List {
        start,
        items,
        loose,
    } = &blocks[2]
    else {
        panic!("expected ordered list")
    };
    assert_eq!((*start, items.len(), *loose), (Some(3), 2, false));
    assert_eq!(
        paragraph_links(&items[0].blocks)[0].destination(),
        "https://example.com/docs"
    );
    let Block::List {
        start,
        items,
        loose,
    } = &items[0].blocks[1]
    else {
        panic!("expected nested list")
    };
    assert_eq!((*start, items.len(), *loose), (None, 2, false));
    assert_eq!(
        items[1],
        ListItem {
            blocks: vec![Block::Paragraph(vec![text("A read-only task.")])],
            checked: Some(true),
        }
    );
    assert_eq!(
        blocks[3],
        Block::Fence("  ```sh\n  printf 'fixture\\n'\n  ```\n")
    );
    assert_eq!(
        paragraph_links(&blocks)
            .iter()
            .map(|link| link.destination())
            .collect::<Vec<_>>(),
        [
            "https://example.com/a?view=1",
            "mailto:docs@example.com",
            "https://example.com/plain",
        ]
    );
}

#[test]
fn keeps_legacy_text_and_handles_incomplete_recorded_messages() {
    let partial = "  Run [the check](https://example.com";
    assert_eq!(message(partial, false), Message::Plain(partial));
    // The unfinished link's source stays visible. GFM may link the complete autolink inside it.
    let partial_blocks = blocks("Run [the check](http");
    assert_eq!(
        partial_blocks,
        vec![Block::Paragraph(vec![text("Run [the check](http")])]
    );
    let open = "Before\n\n~~~ rust\nlet pending =";
    assert_eq!(
        blocks(open),
        vec![
            Block::Paragraph(vec![text("Before")]),
            Block::Fence("~~~ rust\nlet pending =")
        ]
    );
    assert_eq!(message("\n\t", true), Message::Plain("\n\t"));
}

#[test]
fn preserves_fence_source_for_the_renderer_and_inert_unsupported_syntax() {
    let fenced = "  ~~~ rust\r\n  *literal*\r\n   value\r\n  ~~~~";
    assert_eq!(blocks(fenced), [Block::Fence(fenced)]);
    let open = "~~~ rust\r\ncode\r\n\r\n";
    assert_eq!(blocks(open), [Block::Fence(open)]);
    assert!(matches!(&blocks("    indented code")[0], Block::Literal(_)));
    let html = "<div>unchanged</div>";
    assert_eq!(blocks(html), [Block::Literal(html)]);
    let quote = "> Quoted\n>\n> ---";
    assert_eq!(
        blocks(quote),
        [Block::Quote(vec![
            Block::Paragraph(vec![text("Quoted")]),
            Block::Rule
        ])]
    );
}

#[test]
fn only_supported_absolute_links_have_actions() {
    let unsafe_links = "[js](javascript&#58;alert%281%29) [file](file:///test) [data](data:text/plain,x) \
        [relative](../test) [network](//example.com) [custom](effort:thing) [bad](https:///) \
        [bad-escape](https://example.com/%QF) [newlines](<https://example.com/&#10;x>)";
    let parsed = blocks(unsafe_links);
    assert!(paragraph_links(&parsed).is_empty());
    let Block::Paragraph(inlines) = &parsed[0] else {
        panic!("expected paragraph")
    };
    assert_eq!(inlines[0], Inline::Label(vec![text("js")]));
    let safe = blocks(
        "[docs](HTTPS://example.com/docs) [email](mailto:docs@example.com) [http](http://example.com)",
    );
    assert_eq!(
        paragraph_links(&safe)
            .iter()
            .map(|link| link.destination())
            .collect::<Vec<_>>(),
        [
            "https://example.com/docs",
            "mailto:docs@example.com",
            "http://example.com/",
        ]
    );
}

#[test]
fn controls_follow_message_identity_and_survive_appends() {
    let source =
        "🧭 [unresolved][r] [docs](https://example.com/?token=secret) [docs](https://example.com/)";
    let appended = format!("{source}\n\n[r]: https://example.com");
    let original = blocks(source);
    let updated = blocks(&appended);
    let first = paragraph_links(&original);
    let after = paragraph_links(&updated);
    let remote = Target::worker("mac:studio", "effort/a", "worker:1");
    let label = "Worker in Effort on mac:studio";
    let access = |link: &ExternalLink, target: &Target, message| {
        link.accessibility(target, message, " docs ", label, 1)
            .unwrap()
    };
    let initial = access(first[0], &remote, "msg:1");
    assert_eq!(initial, access(after[1], &remote, "msg:1"));
    assert_eq!(
        initial.id,
        format!(
            "transcript-link:mac%3Astudio:effort%2Fa:worker%3A1:msg%3A1:{}",
            source.find("[docs]").unwrap()
        )
    );
    assert_ne!(initial.id, access(first[1], &remote, "msg:1").id);
    assert_ne!(initial.id, access(first[0], &remote, "msg:2").id);
    for other in [
        Target::worker("local", "effort/a", "worker:1"),
        Target::worker("mac:studio", "effort/b", "worker:1"),
        Target::worker("mac:studio", "effort/a", "worker:2"),
    ] {
        assert_ne!(initial.id, access(first[0], &other, "msg:1").id);
    }
    assert!(
        first[0]
            .accessibility(
                &Target::session("local", "effort/a"),
                "msg:1",
                "docs",
                label,
                1
            )
            .is_none()
    );
    assert_eq!(initial.label, "docs");
    assert_eq!(
        initial.help,
        "Opens link 1 to example.com from Worker in Effort on mac:studio in the default browser."
    );
}

#[test]
fn formatting_and_controls_share_one_selectable_unicode_run() {
    let blocks = blocks(
        "Béfore [**bold _é_ and `x  y`**](https://example.com) [plain](file:///tmp)  \nNext",
    );
    let Block::Paragraph(inlines) = &blocks[0] else {
        panic!("expected paragraph")
    };
    let display = rich_text(inlines);
    assert_eq!(display.text, "Béfore bold é and x  y plain\nNext");
    assert_eq!(display.links.len(), 1);
    let link = &display.links[0];
    assert_eq!(&display.text[link.range.clone()], "bold é and x  y");
    assert_eq!(link.target.destination(), "https://example.com/");
    assert_eq!(
        display
            .styles
            .iter()
            .map(|span| (&display.text[span.range.clone()], span.style))
            .collect::<Vec<_>>(),
        [
            (
                "bold ",
                InlineStyle {
                    bold: true,
                    ..InlineStyle::default()
                }
            ),
            (
                "é",
                InlineStyle {
                    bold: true,
                    italic: true,
                    ..InlineStyle::default()
                }
            ),
            (
                " and ",
                InlineStyle {
                    bold: true,
                    ..InlineStyle::default()
                }
            ),
            (
                "x  y",
                InlineStyle {
                    bold: true,
                    code: true,
                    ..InlineStyle::default()
                }
            ),
        ]
    );
}

#[test]
fn loose_lists_retain_multiple_paragraphs_and_checkboxes() {
    let parsed = blocks(
        "- # Heading\n\n  Paragraph after heading.\n\n- [ ] First paragraph.\n\n  Second paragraph.",
    );
    let Block::List {
        start,
        items,
        loose,
    } = &parsed[0]
    else {
        panic!("expected list")
    };
    assert_eq!((*start, *loose), (None, true));
    assert_eq!(items.len(), 2);
    assert_eq!(items[0].blocks.len(), 2);
    assert_eq!(items[1].checked, Some(false));
    assert_eq!(
        items[1].blocks,
        [
            Block::Paragraph(vec![text("First paragraph.")]),
            Block::Paragraph(vec![text("Second paragraph.")])
        ]
    );
}
