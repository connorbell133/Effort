use std::ops::Range;

use super::{ExternalLink, Inline};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct InlineStyle {
    pub bold: bool,
    pub italic: bool,
    pub strike: bool,
    pub code: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub struct TextSpan {
    pub range: Range<usize>,
    pub style: InlineStyle,
}

#[derive(Debug, PartialEq, Eq)]
pub struct LinkSpan<'a> {
    pub range: Range<usize>,
    pub target: &'a ExternalLink,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct RichText<'a> {
    pub text: String,
    pub styles: Vec<TextSpan>,
    pub links: Vec<LinkSpan<'a>>,
}

/// One text run for a paragraph or heading. Styles and links index the same UTF-8 string
/// displayed and selected by Rune, so nested formatting never splits the selection surface.
pub fn rich_text<'a>(inlines: &'a [Inline<'_>]) -> RichText<'a> {
    let mut output = RichText::default();
    output.extend(inlines, InlineStyle::default());
    output
}

impl<'a> RichText<'a> {
    fn extend(&mut self, inlines: &'a [Inline<'_>], style: InlineStyle) {
        for inline in inlines {
            match inline {
                Inline::Text(text) => self.push(text, style),
                Inline::Literal(text) => self.push(text, style),
                Inline::Break => self.push("\n", style),
                Inline::Code(text) => self.push(
                    text,
                    InlineStyle {
                        code: true,
                        ..style
                    },
                ),
                Inline::Emphasis(text) => self.extend(
                    text,
                    InlineStyle {
                        italic: true,
                        ..style
                    },
                ),
                Inline::Strong(text) => self.extend(
                    text,
                    InlineStyle {
                        bold: true,
                        ..style
                    },
                ),
                Inline::Strike(text) => self.extend(
                    text,
                    InlineStyle {
                        strike: true,
                        ..style
                    },
                ),
                Inline::Label(text) => self.extend(text, style),
                Inline::Link { text, target } => {
                    let start = self.text.len();
                    self.extend(text, style);
                    let range = start..self.text.len();
                    if !self.text[range.clone()].trim().is_empty() {
                        self.links.push(LinkSpan { range, target });
                    }
                }
            }
        }
    }

    fn push(&mut self, text: &str, style: InlineStyle) {
        let start = self.text.len();
        self.text.push_str(text);
        let end = self.text.len();
        if start == end || style == InlineStyle::default() {
            return;
        }
        if let Some(previous) = self.styles.last_mut()
            && previous.range.end == start
            && previous.style == style
        {
            previous.range.end = end;
        } else {
            self.styles.push(TextSpan {
                range: start..end,
                style,
            });
        }
    }
}
