//! Projection of existing ChatMessage fields and read-only recorded action cards.

use std::collections::HashSet;

use serde_json::Value;

use crate::model::{Target, encode_key};

use super::{ControlTarget, Kind, Message, Timeline, Width};

pub struct Projected<'a> {
    pub message: Message<'a>,
    actions: Vec<Action<'a>>,
}

impl<'a> Projected<'a> {
    /// The caller opts in only for typed actions from the owner projection or Board placement.
    /// Ordinary transcript text and tool input are never a source of action cards.
    pub fn read(row: &'a Value, typed_actions_available: bool) -> Option<Self> {
        let id = row["id"].as_str();
        let actions: Vec<_> = if typed_actions_available {
            row["tool"]["actions"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Action::read)
                .collect()
        } else {
            Vec::new()
        };
        let kind = if !actions.is_empty() {
            Kind::Actions
        } else {
            match row["role"].as_str() {
                Some("user") if row["sender"].is_null() => Kind::User,
                Some("user") => Kind::Sent,
                Some("assistant") => Kind::Assistant,
                Some("tool") => Kind::Tool,
                Some("system") => Kind::System,
                Some("output") => Kind::Output,
                Some("thinking") => Kind::Thinking,
                _ => Kind::Raw,
            }
        };
        Some(Self {
            message: Message {
                kind,
                id,
                text: row["text"].as_str()?,
                at: row["at"].as_str(),
            },
            actions,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ActionKind {
    Burst,
    Send,
    Retire,
    Key,
    Sweep,
    Archive,
    Note,
    New,
    Done,
    Ask,
}

#[derive(Clone)]
pub struct Action<'a> {
    pub kind: ActionKind,
    pub fields: &'a Value,
    effort: &'a str,
    at: &'a str,
    block: Option<&'a str>,
    by: Option<&'a str>,
    text: Option<&'a str>,
    cut: bool,
}

impl<'a> Action<'a> {
    pub(super) fn read(fields: &'a Value) -> Option<Self> {
        let string = |key: &str| fields[key].as_str();
        let effort = string("effort").filter(|s| !s.is_empty())?;
        let at = string("at").filter(|s| !s.is_empty())?;
        let block = string("block");
        let named = block.is_some() && string("name").is_some();
        let text = string("text");
        let kind = match string("action")? {
            "burst" if named => ActionKind::Burst,
            "send" if named && text.is_some() => ActionKind::Send,
            "retire" if named => ActionKind::Retire,
            "key" if named => ActionKind::Key,
            "sweep" => ActionKind::Sweep,
            "archive" if string("session").is_some() => ActionKind::Archive,
            "note" if text.is_some() || fields["cleared"].is_number() => ActionKind::Note,
            "new" if string("session").is_some() && string("path").is_some() => ActionKind::New,
            "done" if named && text.is_some() => ActionKind::Done,
            "ask" if named && text.is_some() => ActionKind::Ask,
            _ => return None,
        };
        Some(Self {
            kind,
            fields,
            effort,
            at,
            block,
            by: string("by"),
            text,
            cut: fields["cut"] == true,
        })
    }

    // The projected action has no independent ID. Exclude freeform content and append only
    // receipt selectors to the stable, host-qualified parent. Exact duplicates stay static.
    fn key(&self, parent: &str) -> Option<String> {
        let kind = self.fields["action"].as_str()?;
        let parts = [
            kind,
            self.effort,
            self.at,
            self.block.unwrap_or(""),
            self.by.unwrap_or(""),
        ];
        if parts
            .iter()
            .any(|s| s.len() > 512 || s.chars().any(char::is_control))
        {
            return None;
        }
        let parts = parts.map(str::to_owned);
        Some(encode_key(&format!("{parent}:action"), &parts))
    }

    fn own_signal(&self, target: &Target) -> bool {
        self.effort == target.session
            && self.block.is_some()
            && self.block == target.worker.as_deref()
    }

    fn report_path(&self) -> Option<&'a str> {
        self.text.filter(|text| {
            self.kind == ActionKind::Done
                && text.starts_with(['~', '/'])
                && !text.chars().any(super::js_space)
        })
    }

    fn clamp_text(&self) -> Option<&'a str> {
        match self.kind {
            ActionKind::Send | ActionKind::Done | ActionKind::Ask
                if self.report_path().is_none() =>
            {
                self.text
            }
            _ => None,
        }
    }

    fn incoming(&self, viewer: &Target) -> bool {
        self.kind == ActionKind::Send && self.own_signal(viewer)
    }

    fn received(&self, viewer: &Target) -> bool {
        self.incoming(viewer) && self.sender(viewer).as_ref() != Some(viewer)
    }

    fn sender(&self, viewer: &Target) -> Option<Target> {
        let source = &self.fields["source"];
        if let (Some(host), Some(effort), Some(block)) = (
            source["host"].as_str(),
            source["effort"].as_str(),
            source["block"].as_str(),
        ) && !host.is_empty()
            && !effort.is_empty()
            && exact_block(block)
        {
            return Some(Target::worker(host, effort, block));
        }
        let block = self.by.filter(|id| exact_block(id))?;
        Some(Target::worker(&viewer.host, &viewer.session, block))
    }

    fn title(&self, viewer: &Target) -> String {
        let title = match self.kind {
            ActionKind::Burst => "Burst started",
            ActionKind::Send if self.received(viewer) => "Received",
            ActionKind::Send => "Sent",
            ActionKind::Retire => "Retired",
            ActionKind::Key => "Keys pressed",
            ActionKind::Sweep => "Swept",
            ActionKind::Archive => "Effort archived",
            ActionKind::Note if self.text.is_none() && self.fields["cleared"].is_number() => {
                return format!(
                    "Note {} removed{}",
                    self.fields["cleared"],
                    if self.cut { " (cut)" } else { "" }
                );
            }
            ActionKind::Note => "Note added",
            ActionKind::New => "New effort",
            ActionKind::Done if self.own_signal(viewer) => "Reported done",
            ActionKind::Done => "Done",
            ActionKind::Ask if self.own_signal(viewer) => "Asked the orchestrator",
            ActionKind::Ask => "Needs you",
        };
        format!("{title}{}", if self.cut { " (cut)" } else { "" })
    }

    fn destination(&self, viewer: &Target) -> Option<Target> {
        match self.kind {
            ActionKind::Send if self.incoming(viewer) => {
                self.sender(viewer).filter(|t| t != viewer)
            }
            ActionKind::Done | ActionKind::Ask if self.own_signal(viewer) => None,
            ActionKind::Burst
            | ActionKind::Send
            | ActionKind::Retire
            | ActionKind::Done
            | ActionKind::Ask => {
                let block = self.block.filter(|id| exact_block(id))?;
                Some(Target::worker(&viewer.host, self.effort, block))
            }
            ActionKind::Archive | ActionKind::Note | ActionKind::New => {
                Some(Target::session(&viewer.host, self.effort))
            }
            _ => None,
        }
    }
}

pub struct Card<'a> {
    pub title: String,
    pub received: bool,
    /// The recorded sender identity, independent of whether its conversation can be opened.
    pub sender: Option<Target>,
    pub action: &'a Action<'a>,
    pub text: Option<&'a str>,
    pub report_path: Option<&'a str>,
    /// Only owner-verified destinations supplied by the caller can become links.
    pub route: Option<Target>,
    key: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Disclosure {
    pub id: String,
    pub name: &'static str,
    pub help: String,
    pub expanded: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub struct LinkControl {
    pub id: String,
    pub name: &'static str,
    pub help: String,
}

impl Card<'_> {
    pub fn text_disclosure(&self, open: &HashSet<String>, context: &str) -> Option<Disclosure> {
        self.text?;
        let id = format!("{}:text", self.key.as_deref()?);
        Some(Disclosure {
            expanded: open.contains(&id),
            id,
            name: "Action text",
            help: format!("Expands or collapses the recorded action text in {context}."),
        })
    }

    pub fn link(&self) -> Option<LinkControl> {
        let route = self.route.as_ref()?;
        Some(LinkControl {
            id: format!("{}:open", self.key.as_deref()?),
            name: if route.worker.is_some() {
                "Open conversation"
            } else {
                "Open effort"
            },
            help: format!(
                "Opens the recorded destination in {} on host {}.",
                route.session, route.host
            ),
        })
    }
}

impl<'a> Timeline<'a> {
    pub fn from_projected(
        target: &'a Target,
        generation: u64,
        projected: &[Projected<'a>],
        width: Width,
    ) -> Self {
        let messages: Vec<_> = projected.iter().map(|p| p.message).collect();
        let mut timeline = Self::new(target, generation, &messages, width);
        for (row, projected) in timeline.rows.iter_mut().zip(projected) {
            row.actions.clone_from(&projected.actions);
            row.action_work_entry = projected.action_work_entry();
        }
        timeline
    }

    pub fn output_disclosure(
        &self,
        index: usize,
        context: &str,
        open: &HashSet<String>,
    ) -> Option<Disclosure> {
        let row = self.rows.get(index)?;
        if row.kind != Kind::Output {
            return None;
        }
        let id = format!("{}:output", row.key.as_deref()?);
        Some(Disclosure {
            expanded: open.contains(&id),
            id,
            name: "command output",
            help: format!(
                "Expands or collapses recorded command output from {context}, message {} in the displayed transcript.",
                index + 1
            ),
        })
    }

    pub fn cards(&self, index: usize, available: &HashSet<Target>) -> Vec<Card<'_>> {
        let Some(row) = self.rows.get(index).filter(|row| row.kind == Kind::Actions) else {
            return Vec::new();
        };
        let mut seen = HashSet::new();
        let mut duplicates = HashSet::new();
        let keys: Vec<_> = row
            .actions
            .iter()
            .map(|action| row.key.as_deref().and_then(|key| action.key(key)))
            .collect();
        for key in keys.iter().flatten() {
            if !seen.insert(key) {
                duplicates.insert(key);
            }
        }
        row.actions
            .iter()
            .zip(keys.iter())
            // Electron has no ActionCard renderer for recorded key actions.
            .filter(|(action, _)| action.kind != ActionKind::Key)
            .map(|(action, key)| {
                let key = key.as_ref().filter(|id| !duplicates.contains(id)).cloned();
                let route = key
                    .as_ref()
                    .and_then(|_| action.destination(self.target))
                    .filter(|t| available.contains(t));
                let received = action.received(self.target);
                Card {
                    title: action.title(self.target),
                    received,
                    sender: if received {
                        action.sender(self.target)
                    } else {
                        None
                    },
                    action,
                    key,
                    route,
                    text: action.clamp_text(),
                    report_path: action.report_path(),
                }
            })
            .collect()
    }

    pub fn activate_output(&self, event: &ControlTarget, open: &mut HashSet<String>) -> bool {
        if event.scope != *self.target || event.generation != self.generation {
            return false;
        }
        let Some(key) = event.control_id.strip_suffix(":output") else {
            return false;
        };
        if !self
            .rows
            .iter()
            .any(|row| row.kind == Kind::Output && row.key.as_deref() == Some(key))
        {
            return false;
        }
        toggle(open, &event.control_id);
        true
    }

    pub fn activate_card(
        &self,
        event: &ControlTarget,
        available: &HashSet<Target>,
        open: &mut HashSet<String>,
    ) -> Option<CardEffect> {
        if event.scope != *self.target || event.generation != self.generation {
            return None;
        }
        let index = self.rows.iter().position(|row| {
            row.kind == Kind::Actions
                && row.key.as_deref().is_some_and(|key| {
                    event
                        .control_id
                        .strip_prefix(key)
                        .is_some_and(|suffix| suffix.starts_with(":action:"))
                })
        })?;
        for card in self.cards(index, available) {
            if card
                .text_disclosure(open, "")
                .is_some_and(|d| d.id == event.control_id)
            {
                toggle(open, &event.control_id);
                return Some(CardEffect::TextChanged);
            }
            if card.link().is_some_and(|l| l.id == event.control_id) {
                return card.route.map(CardEffect::Open);
            }
        }
        None
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum CardEffect {
    TextChanged,
    Open(Target),
}

impl Projected<'_> {
    pub fn action_work_entry(&self) -> bool {
        self.message.kind == Kind::Actions
            && !self.message.id.is_some_and(|id| id.starts_with("action:"))
    }
}

fn toggle(open: &mut HashSet<String>, key: &str) {
    if !open.remove(key) {
        open.insert(key.to_owned());
    }
}

fn exact_block(block: &str) -> bool {
    block.strip_prefix("block:").is_some_and(|id| {
        (1..=64).contains(&id.len())
            && id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
    })
}
