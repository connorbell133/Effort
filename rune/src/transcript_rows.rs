//! Pure layout and Copy intents for recorded user and assistant rows. The timeline owns scrolling,
//! body rendering and input dispatch. This module does not read files or write the clipboard.

use std::borrow::Cow;
use std::collections::HashSet;

use crate::model::{Author, Line, Target, item_key};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    User,
    Assistant,
    Boundary,
}

pub struct Message<'a> {
    pub kind: Kind,
    pub id: Option<&'a str>,
    pub text: &'a str,
    pub at: Option<&'a str>,
}

impl<'a> From<&'a Line> for Message<'a> {
    fn from(line: &'a Line) -> Self {
        let kind = match line.author {
            Author::You => Kind::User,
            Author::Assistant => Kind::Assistant,
            Author::Sent(_) | Author::Worker => Kind::Boundary,
        };
        Self {
            kind,
            id: line.id.as_deref(),
            text: &line.text,
            at: None, // The current Rust Line projection drops the ChatMessage timestamp.
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Width {
    Compact,
    Desktop,
}

impl Width {
    fn copy_height(self) -> u16 {
        match self {
            Self::Compact => 28,
            Self::Desktop => 24,
        }
    }

    pub fn thumbnail_size(self) -> u16 {
        match self {
            Self::Compact => 128,
            Self::Desktop => 160,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bubble {
    pub top_right: u16,
    pub bottom_right: u16,
}

impl Bubble {
    pub const RADIUS: u16 = 16;
    pub const PADDING: u16 = 12;
    pub const MAX_WIDTH_PERCENT: u16 = 80;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Geometry {
    pub top: u16,
    pub metadata_gap: u16,
    pub metadata_height: u16,
    pub bottom: u16,
}

impl Geometry {
    pub fn outside_body(self) -> u16 {
        self.top + self.metadata_gap + self.metadata_height + self.bottom
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Reveal {
    pub row_hovered: bool,
    pub metadata_focused: bool,
    pub coarse_pointer: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Upload<'a> {
    pub path: &'a str,
    pub name: &'a str,
    pub file_type: Option<String>,
    pub image_candidate: bool,
}

impl Upload<'_> {
    pub const GAP: u16 = 8;
    pub const FILE_WIDTH: u16 = 256;
}

pub struct Row<'a> {
    pub kind: Kind,
    pub grouped_previous: bool,
    pub grouped_next: bool,
    pub geometry: Geometry,
    pub bubble: Option<Bubble>,
    pub body: Cow<'a, str>,
    pub uploads: Vec<Upload<'a>>,
    pub at: Option<&'a str>,
    source: &'a str,
    copy_key: Option<String>,
}

impl Row<'_> {
    pub fn metadata_visible(&self, state: Reveal) -> bool {
        (self.copy_key.is_some() || self.at.is_some())
            && (state.row_hovered || state.metadata_focused || state.coarse_pointer)
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct CopyControl {
    pub id: String,
    pub name: &'static str,
    pub help: String,
}

#[derive(Clone)]
pub struct CopyTarget {
    pub scope: Target,
    pub generation: u64,
    pub control_id: String,
}

/// Execute only from explicit button activation. Keep focus on its existing owner.
pub struct CopyIntent<'a> {
    pub text: &'a str,
}

pub struct Timeline<'a> {
    target: &'a Target,
    generation: u64,
    pub rows: Vec<Row<'a>>,
}

impl<'a> Timeline<'a> {
    pub fn new(
        target: &'a Target,
        generation: u64,
        messages: &[Message<'a>],
        width: Width,
    ) -> Self {
        let mut seen = HashSet::new();
        let mut duplicates = HashSet::new();
        for id in messages.iter().filter_map(|m| m.id) {
            if !seen.insert(id) {
                duplicates.insert(id);
            }
        }
        let worker_scope = !target.host.is_empty()
            && !target.session.is_empty()
            && target.worker.as_deref().is_some_and(|id| !id.is_empty());
        let rows = messages
            .iter()
            .enumerate()
            .map(|(i, message)| {
                let kind = message.kind;
                let same = |other: &Message<'_>| kind != Kind::Boundary && other.kind == kind;
                let grouped_previous = i > 0 && same(&messages[i - 1]);
                let grouped_next = messages.get(i + 1).is_some_and(same);
                let at = message
                    .at
                    .filter(|at| !at.is_empty())
                    .filter(|_| kind == Kind::User || (kind == Kind::Assistant && !grouped_next));
                let has_copy_slot = kind == Kind::User
                    || (kind == Kind::Assistant && !grouped_next && !trim(message.text).is_empty());
                let copy_key = message
                    .id
                    .filter(|id| {
                        worker_scope
                            && has_copy_slot
                            && !trim(id).is_empty()
                            && !id.chars().any(char::is_control)
                            && !duplicates.contains(id)
                    })
                    .map(|id| format!("{}:copy", item_key("message", target, id)));
                let metadata_height = if has_copy_slot {
                    width.copy_height()
                } else if at.is_some() {
                    16
                } else {
                    0
                };
                let (body, uploads) = if kind == Kind::User {
                    split_uploads(message.text)
                } else if kind == Kind::Assistant && trim(message.text).is_empty() {
                    (Cow::Borrowed("(empty response)"), Vec::new())
                } else {
                    (Cow::Borrowed(message.text), Vec::new())
                };
                let bubble = (kind == Kind::User && !body.is_empty()).then_some(Bubble {
                    top_right: if grouped_previous { 6 } else { Bubble::RADIUS },
                    bottom_right: if grouped_next { 6 } else { Bubble::RADIUS },
                });
                let (top, metadata_gap, bottom) = match kind {
                    Kind::User => (
                        0,
                        4 * u16::from(bubble.is_some() || !uploads.is_empty()),
                        if grouped_next { 4 } else { 16 },
                    ),
                    Kind::Assistant => (
                        2,
                        if grouped_next { 0 } else { 6 },
                        2 + if grouped_next { 4 } else { 8 },
                    ),
                    Kind::Boundary => (0, 0, 0), // The work/sent/raw owners retain their existing layout.
                };
                Row {
                    kind,
                    grouped_previous,
                    grouped_next,
                    bubble,
                    body,
                    uploads,
                    at,
                    copy_key,
                    source: message.text,
                    geometry: Geometry {
                        top,
                        metadata_gap,
                        metadata_height,
                        bottom,
                    },
                }
            })
            .collect();
        Self {
            target,
            generation,
            rows,
        }
    }

    pub fn control(&self, index: usize, worker: &str, effort: &str) -> Option<CopyControl> {
        let row = self.rows.get(index)?;
        let source = match row.kind {
            Kind::User => "your message to",
            Kind::Assistant => "the recorded reply from",
            Kind::Boundary => return None,
        };
        Some(CopyControl {
            id: row.copy_key.clone()?,
            name: "Copy message",
            help: format!(
                "Copies {source} {worker} in {effort} on host {} to the clipboard.",
                self.target.host
            ),
        })
    }

    pub fn copy(&self, activation: &CopyTarget) -> Option<CopyIntent<'a>> {
        if activation.scope != *self.target || activation.generation != self.generation {
            return None;
        }
        let row = self
            .rows
            .iter()
            .find(|row| row.copy_key.as_deref() == Some(&activation.control_id))?;
        Some(CopyIntent { text: row.source })
    }
}

// JavaScript trim / \s, as used by splitUploads and the assistant text/copy eligibility tests.
fn js_space(c: char) -> bool {
    matches!(c, '\u{0009}'..='\u{000D}' | ' ' | '\u{00A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}'
        | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}')
}

fn trim(text: &str) -> &str {
    text.trim_matches(js_space)
}

fn upload(path: &str) -> Option<Upload<'_>> {
    if path.contains(js_space) {
        return None;
    }
    let (_, parts) = path.strip_prefix('/')?.rsplit_once("/rex-effort/")?;
    let mut parts = parts.split('/');
    let effort = parts.next()?;
    let category = parts.next()?;
    let worker = parts.next()?;
    let file = parts.next()?;
    if effort.is_empty()
        || category != "uploads"
        || worker.is_empty()
        || file.is_empty()
        || parts.next().is_some()
    {
        return None;
    }
    let name = file
        .split_once('-')
        .filter(|(ymd, _)| ymd.len() == 8 && ymd.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|(_, rest)| rest.split_once('-'))
        .filter(|(hms, _)| hms.len() == 6 && hms.bytes().all(|b| b.is_ascii_digit()))
        .map_or(file, |(_, name)| {
            name.split_once('-')
                .filter(|(n, _)| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
                .map_or(name, |(_, rest)| rest)
        });
    let file_type = name
        .rsplit_once('.')
        .map(|(_, ext)| ext)
        .filter(|ext| {
            (1..=8).contains(&ext.len()) && ext.bytes().all(|b| b.is_ascii_alphanumeric())
        })
        .map(str::to_ascii_uppercase);
    let image_candidate = ["png", "jpg", "jpeg", "gif", "webp"].iter().any(|image| {
        path.rsplit_once('.')
            .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case(image))
    });
    Some(Upload {
        path,
        name,
        file_type,
        image_candidate,
    })
}

fn split_uploads(text: &str) -> (Cow<'_, str>, Vec<Upload<'_>>) {
    let mut uploads = Vec::new();
    let mut body = Vec::new();
    for line in text.split('\n') {
        match upload(trim(line)) {
            Some(file) => uploads.push(file),
            None => body.push(line),
        }
    }
    let body = if uploads.is_empty() {
        Cow::Borrowed(trim(text))
    } else {
        Cow::Owned(trim(&body.join("\n")).to_owned())
    };
    (body, uploads)
}
