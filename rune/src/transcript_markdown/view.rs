//! Native message content, with margins and typography from `.chat-markdown` in
//! packages/ui/src/index.css. The surrounding transcript owns appearance, streaming fallback
//! and the existing fenced-code component. All dimensions are in Rune's unzoomed rem units.

use std::cell::Cell;

use rune::tok::TextStyle;
use rune::{Color, El, Link, LinkPaint, Span, SpanBox, Tx, col, el, rich, row, text};

use crate::model::{Target, item_key};
use crate::theme::{MESSAGE, Palette};

use super::{Block, Inline, ListItem, Message, message, rich_text};

const BLOCK_MARGIN: f32 = 0.65 * 16.0;
const LIST_GUTTER: f32 = 1.25 * 16.0;
const ITEM_GAP: f32 = 0.25 * 16.0;

/// `None` means retain the caller's current renderer (legacy rows, transient previews,
/// or empty Markdown trees). The callback receives the original fence source and its
/// ordinal among fences in this message, independent of the surrounding prose.
pub fn render<S: 'static>(
    body: &str,
    target: &Target,
    message_id: Option<&str>,
    conversation: &str,
    palette: &Palette,
    mut fence: impl FnMut(usize, &str) -> El,
) -> Option<El> {
    let id = message_id?;
    let Message::Blocks(blocks) = message(body, true) else {
        return None;
    };
    // A straightforward single paragraph can retain its existing message key and text node.
    // Blocks with breaks, escaping, or markup use the stable formatted message subtree.
    if let [Block::Paragraph(inlines)] = blocks.as_slice()
        && let [Inline::Text(text)] = inlines.as_slice()
        && text == body
    {
        return None;
    }
    let key = item_key("transcript-markdown", target, id);
    let ctx = Context {
        target,
        id,
        conversation,
        palette,
        link_ordinal: Cell::new(0),
    };
    let mut ordinal = 0;
    let mut render_fence = |source: &str| {
        let out = fence(ordinal, source);
        ordinal += 1;
        out
    };
    Some(
        ctx.flow::<S>(&blocks, &key, false, 0, &mut render_fence)
            .key(key)
            .selection_group(true),
    )
}

struct Context<'a> {
    target: &'a Target,
    id: &'a str,
    conversation: &'a str,
    palette: &'a Palette,
    link_ordinal: Cell<usize>,
}

fn margins(block: &Block<'_>, tight: bool) -> (f32, f32) {
    match block {
        Block::Heading { .. } => (20.0, 8.0),
        Block::Paragraph(_) if tight => (0.0, 0.0),
        _ => (BLOCK_MARGIN, BLOCK_MARGIN),
    }
}

fn heading_font(depth: u8) -> TextStyle {
    let size = match depth {
        1 => 20.0,
        2 => 18.0,
        3 => 16.0,
        _ => 14.0,
    };
    TextStyle::new(size, 600.0).lh(size * 1.3)
}

impl Context<'_> {
    /// Collapse adjacent vertical margins as CSS does, skipping the outermost top and bottom.
    fn flow<S: 'static>(
        &self,
        blocks: &[Block<'_>],
        key: &str,
        tight: bool,
        depth: usize,
        fence: &mut impl FnMut(&str) -> El,
    ) -> El {
        let mut out = col().w_full().min_w(0.0);
        let mut previous_bottom = 0.0_f32;
        for (index, block) in blocks.iter().enumerate() {
            let (top, bottom) = margins(block, tight);
            let key = format!("{key}:{index}");
            let gap = if index == 0 {
                0.0
            } else {
                previous_bottom.max(top)
            };
            let content = self.block::<S>(block, &key, depth, fence);
            out = out.child(content.mt(gap));
            previous_bottom = bottom;
        }
        out
    }

    fn block<S: 'static>(
        &self,
        block: &Block<'_>,
        key: &str,
        depth: usize,
        fence: &mut impl FnMut(&str) -> El,
    ) -> El {
        let p = self.palette;
        let element = match block {
            Block::Paragraph(inlines) => self.inline::<S>(inlines, MESSAGE, p.fg),
            Block::Heading { depth, text } => self
                .inline::<S>(
                    text,
                    heading_font(*depth),
                    if *depth == 6 { p.muted } else { p.fg },
                )
                .role("heading")
                .level(u32::from(*depth)),
            Block::List {
                start,
                items,
                loose,
            } => self.list::<S>(*start, items, *loose, key, depth, fence),
            Block::Quote(blocks) => row()
                .w_full()
                .min_w(0.0)
                .gap(12.8)
                .child(el().w(2.0).fill(p.fg.alpha(0.35)))
                .child(
                    self.flow::<S>(blocks, key, false, depth, fence)
                        .grow(1.0)
                        .min_w(0.0),
                ),
            Block::Rule => el()
                .w_full()
                .h(1.0)
                .fill(if p.dark { p.muted } else { p.border })
                .role("separator"),
            // Keep the callback's own original code-block key and action handlers intact.
            Block::Fence(source) => col().w_full().child(fence(source)),
            Block::Literal(source) => text(*source)
                .font(MESSAGE)
                .color(p.fg)
                .wrap_anywhere()
                .selectable(true),
        };
        element.key(key.to_owned()).min_w(0.0)
    }

    fn list<S: 'static>(
        &self,
        start: Option<u64>,
        items: &[ListItem<'_>],
        loose: bool,
        key: &str,
        depth: usize,
        fence: &mut impl FnMut(&str) -> El,
    ) -> El {
        // Allow the decimal marker to grow beyond the base gutter for multi-digit lists.
        let last_number = start.map(|n| n.saturating_add(items.len().saturating_sub(1) as u64));
        let gutter = last_number.map_or(LIST_GUTTER, |n| {
            LIST_GUTTER.max(n.to_string().len() as f32 * 9.0 + 8.0)
        });
        let mut list = col()
            .w_full()
            .role("list")
            .gap(if loose { BLOCK_MARGIN } else { ITEM_GAP });
        for (index, item) in items.iter().enumerate() {
            let item_key = format!("{key}:item:{index}");
            let marker = match item.checked {
                Some(true) => "☑".to_owned(),
                Some(false) => "☐".to_owned(),
                None => match start {
                    Some(n) => format!("{}.", n.saturating_add(index as u64)),
                    None => ["•", "◦", "▪"][depth.min(2)].to_owned(),
                },
            };
            let mut entry = row()
                .key(item_key.clone())
                .role("listitem")
                .min_w(0.0)
                .w_full()
                .child(
                    text(marker)
                        .key(format!("{item_key}:marker"))
                        .font(MESSAGE)
                        .color(self.palette.fg)
                        .w(gutter)
                        .h(MESSAGE.line_height)
                        .a11y_hidden(),
                )
                .child(
                    self.flow::<S>(&item.blocks, &item_key, !loose, depth + 1, fence)
                        .grow(1.0)
                        .min_w(0.0),
                );
            if let Some(checked) = item.checked {
                entry = entry.description(if checked {
                    "Completed task"
                } else {
                    "Incomplete task"
                });
            }
            list = list.child(entry);
        }
        list
    }

    fn inline<S: 'static>(&self, inlines: &[Inline<'_>], font: TextStyle, foreground: Color) -> El {
        let content = rich_text(inlines);
        let p = self.palette;
        let mut spans = Vec::new();
        for styled in &content.styles {
            let mut span = Span::new(styled.range.start, styled.range.end);
            if styled.style.bold {
                span = span.weight(700.0);
            }
            if styled.style.italic {
                span = span.italic();
            }
            if styled.style.code {
                // Inline code is relative to the surrounding sentence; the saved absolute code
                // size belongs to the fenced-code callback. Rune uses the saved global Mono slot.
                span = span.mono().size(font.size * 0.85).color(foreground);
            }
            spans.push(span);
        }
        let mut actions = Vec::new();
        let mut links = Vec::new();
        for link in &content.links {
            let ordinal = self.link_ordinal.get() + 1;
            let Some(access) = link.target.accessibility(
                self.target,
                self.id,
                &content.text[link.range.clone()],
                self.conversation,
                ordinal,
            ) else {
                continue;
            };
            self.link_ordinal.set(ordinal);
            spans.push(Span::new(link.range.start, link.range.end).color(p.info));
            let destination = link.target.destination().to_owned();
            links.push(
                Link::new(link.range.clone(), access.id.clone())
                    .href(destination.clone())
                    // The pinned native Rune bridge omits Link.help from inline AX nodes.
                    // Expose the context on each individually targetable AX name. Link.label
                    // does not change the selectable authored text or laid-out glyphs.
                    .label(format!("{} — {}", access.label, access.help))
                    .help(access.help)
                    .hover(LinkPaint::new().underline(p.info))
                    .focused(LinkPaint::new().underline(p.info)),
            );
            actions.push((access.id, destination));
        }
        // ChatMarkdown's inline code uses 0.1em / 0.35em padding, a transparent
        // 1pt border and a 0.25rem radius. SpanBox reserves this space in the
        // shaped line while keeping the original byte ranges and selection.
        let code_size = font.size * 0.85;
        let code_box = SpanBox::new()
            .bg(foreground.alpha(0.10))
            .pad(code_size * 0.35 + 1.0)
            .vpad(code_size * 0.10 + 1.0)
            .radius(4.0);
        let mut view = rich(content.text, spans)
            .font(font)
            .color(foreground)
            // `.chat-markdown`'s `overflow-wrap: anywhere`.
            .wrap_anywhere()
            .selectable(true)
            .span_boxes(
                content
                    .styles
                    .iter()
                    .filter(|span| span.style.code)
                    .map(|span| (span.range.clone(), code_box)),
            )
            .strikes(
                content
                    .styles
                    .iter()
                    .filter(|span| span.style.strike)
                    .map(|span| (span.range.start, span.range.end, None)),
            );
        for link in links {
            view = view.link(link);
        }
        if !actions.is_empty() {
            view = view
                .link_menu(false)
                .on_link(move |_: &mut S, id, tx: &mut Tx| {
                    if let Some((_, url)) = actions.iter().find(|(key, _)| key == id) {
                        let _ = tx.open_url_redacted(url);
                    }
                });
        }
        view
    }
}
