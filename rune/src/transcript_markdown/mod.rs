//! The formatted message body from Electron's `ChatMarkdown` (CommonMark with GFM).
//! The native view can keep one selectable text flow per paragraph and hand top-level fence
//! source to its existing code-block component. Parsing has no UI or I/O side effects.

mod links;
mod rich_text;
#[cfg(test)]
mod tests;
pub mod view;
#[cfg(test)]
mod view_tests;

use std::iter::Peekable;
use std::ops::Range;

use rune_markdown::{CodeBlockKind, Event, OffsetIter, Options, Parser, Tag, TagEnd};

pub use links::{ExternalLink, LinkAccessibility};
pub use rich_text::{InlineStyle, LinkSpan, RichText, TextSpan, rich_text};

#[derive(Debug, PartialEq, Eq)]
pub enum Message<'a> {
    /// Retain the caller's existing message renderer for legacy or transient rows and empty trees.
    Plain(&'a str),
    Blocks(Vec<Block<'a>>),
}

#[derive(Debug, PartialEq, Eq)]
pub enum Block<'a> {
    Paragraph(Vec<Inline<'a>>),
    Heading {
        depth: u8,
        text: Vec<Inline<'a>>,
    },
    List {
        start: Option<u64>,
        items: Vec<ListItem<'a>>,
        loose: bool,
    },
    Quote(Vec<Block<'a>>),
    Rule,
    Fence(&'a str),
    Literal(&'a str),
}

#[derive(Debug, PartialEq, Eq)]
pub struct ListItem<'a> {
    pub blocks: Vec<Block<'a>>,
    /// A GFM checkbox is display-only.
    pub checked: Option<bool>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Inline<'a> {
    Text(String),
    Emphasis(Vec<Inline<'a>>),
    Strong(Vec<Inline<'a>>),
    Strike(Vec<Inline<'a>>),
    Code(String),
    Break,
    Link {
        text: Vec<Inline<'a>>,
        target: ExternalLink,
    },
    /// Unsupported or inert syntax stays selectable in the text flow.
    Literal(&'a str),
    /// A link with an unsupported destination keeps its formatted label.
    Label(Vec<Inline<'a>>),
}

/// `recorded` indicates that this is an authoritative message with an engine ID.
/// Legacy and transient rows retain their verbatim text. A recorded message may grow between
/// reads: the parser keeps unfinished inline syntax as text and treats an open fence as code.
pub fn message(source: &str, recorded: bool) -> Message<'_> {
    if !recorded {
        return Message::Plain(source);
    }
    let options = Options::ENABLE_TABLES
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_FOOTNOTES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_AUTOLINKS;
    let mut parser = Format {
        source,
        events: Parser::new_ext(source, options)
            .into_offset_iter()
            .peekable(),
    };
    match parser.blocks(true).0 {
        blocks if blocks.is_empty() => Message::Plain(source),
        blocks => Message::Blocks(blocks),
    }
}

struct Format<'a> {
    source: &'a str,
    events: Peekable<OffsetIter<'a>>,
}

impl<'a> Format<'a> {
    /// Consumes the contents of a container, leaving the end event to its caller.
    fn blocks(&mut self, top_level: bool) -> (Vec<Block<'a>>, bool) {
        let mut blocks = Vec::new();
        let mut explicit_paragraph = false;
        while let Some((event, _)) = self.events.peek() {
            if matches!(event, Event::End(_)) {
                break;
            }
            explicit_paragraph |= matches!(event, Event::Start(Tag::Paragraph));
            let inlines = self.inlines();
            if !inlines.is_empty() {
                // Rune's parser omits paragraph tags directly inside tight list items.
                blocks.push(Block::Paragraph(inlines));
            } else if let Some(block) = self.block(top_level) {
                blocks.push(block);
            }
        }
        (blocks, explicit_paragraph)
    }

    fn block(&mut self, top_level: bool) -> Option<Block<'a>> {
        let (event, range) = self.events.next()?;
        let tag = match event {
            Event::Rule => return Some(Block::Rule),
            Event::Start(tag) => tag,
            _ => return Some(Block::Literal(&self.source[range])),
        };
        let end = tag.to_end();
        let block = match tag {
            Tag::Paragraph => Block::Paragraph(self.inlines()),
            Tag::Heading { level, .. } => Block::Heading {
                depth: level as u8,
                text: self.inlines(),
            },
            Tag::BlockQuote(_) => Block::Quote(self.blocks(false).0),
            Tag::List(start) => {
                let (items, loose) = self.list();
                Block::List {
                    start,
                    items,
                    loose,
                }
            }
            Tag::CodeBlock(CodeBlockKind::Fenced(_)) if top_level => {
                let range = self.container_range(range);
                let line_start = self.source[..range.start]
                    .rfind(['\n', '\r'])
                    .map_or(0, |i| i + 1);
                return Some(Block::Fence(&self.source[line_start..range.end]));
            }
            _ => {
                let range = self.container_range(range);
                return Some(Block::Literal(&self.source[range]));
            }
        };
        self.end(end);
        Some(block)
    }

    fn list(&mut self) -> (Vec<ListItem<'a>>, bool) {
        let mut items = Vec::new();
        let mut loose = false;
        while matches!(self.events.peek(), Some((Event::Start(Tag::Item), _))) {
            self.events.next();
            // A tagged paragraph in a list item marks a loose list. In a GFM task item
            // the checkbox can appear inside this first paragraph.
            let paragraph = matches!(self.events.peek(), Some((Event::Start(Tag::Paragraph), _)));
            loose |= paragraph;
            if paragraph {
                self.events.next();
            }
            let checked = match self.events.peek() {
                Some((Event::TaskListMarker(checked), _)) => {
                    let checked = *checked;
                    self.events.next();
                    Some(checked)
                }
                _ => None,
            };
            let (mut blocks, has_paragraph) = self.blocks(false);
            loose |= has_paragraph;
            if paragraph {
                self.end(TagEnd::Paragraph);
                blocks.extend(self.blocks(false).0);
            }
            self.end(TagEnd::Item);
            items.push(ListItem { blocks, checked });
        }
        (items, loose)
    }

    fn inlines(&mut self) -> Vec<Inline<'a>> {
        let mut inlines = Vec::new();
        while self.events.peek().is_some_and(|(event, _)| {
            matches!(
                event,
                Event::Text(_)
                    | Event::Code(_)
                    | Event::SoftBreak
                    | Event::HardBreak
                    | Event::InlineHtml(_)
                    | Event::FootnoteReference(_)
                    | Event::Start(
                        Tag::Emphasis
                            | Tag::Strong
                            | Tag::Strikethrough
                            | Tag::Link { .. }
                            | Tag::Image { .. }
                    )
            )
        }) {
            let Some((event, range)) = self.events.next() else {
                break;
            };
            let inline = match event {
                Event::Text(text) => Inline::Text(text.into_owned()),
                Event::SoftBreak => Inline::Text(" ".into()),
                Event::HardBreak => Inline::Break,
                Event::Code(code) => Inline::Code(code.into_owned()),
                Event::Start(Tag::Emphasis) => {
                    Inline::Emphasis(self.inline_container(TagEnd::Emphasis))
                }
                Event::Start(Tag::Strong) => Inline::Strong(self.inline_container(TagEnd::Strong)),
                Event::Start(Tag::Strikethrough) => {
                    Inline::Strike(self.inline_container(TagEnd::Strikethrough))
                }
                Event::Start(Tag::Link { dest_url, .. }) => {
                    let text = self.inline_container(TagEnd::Link);
                    match ExternalLink::new(range.start, &dest_url) {
                        Some(target) => Inline::Link { text, target },
                        None => Inline::Label(text),
                    }
                }
                Event::Start(Tag::Image { .. }) => {
                    Inline::Literal(&self.source[self.container_range(range)])
                }
                _ => Inline::Literal(&self.source[range]),
            };
            match (inlines.last_mut(), inline) {
                (Some(Inline::Text(previous)), Inline::Text(next)) => previous.push_str(&next),
                (_, inline) => inlines.push(inline),
            }
        }
        inlines
    }

    fn inline_container(&mut self, end: TagEnd) -> Vec<Inline<'a>> {
        let text = self.inlines();
        self.end(end);
        text
    }

    fn end(&mut self, expected: TagEnd) {
        if matches!(self.events.peek(), Some((Event::End(end), _)) if *end == expected) {
            self.events.next();
        }
    }

    /// Skip an unsupported container as one inert source span so content inside it can't
    /// become a control. Fence contents use the same offsets to preserve existing copy text.
    fn container_range(&mut self, opening: Range<usize>) -> Range<usize> {
        let mut depth = 1;
        let mut end = opening.end;
        for (event, range) in self.events.by_ref() {
            end = end.max(range.end);
            match event {
                Event::Start(_) => depth += 1,
                Event::End(_) => depth -= 1,
                _ => (),
            }
            if depth == 0 {
                break;
            }
        }
        opening.start..end
    }
}
