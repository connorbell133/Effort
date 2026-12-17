//! Tool activity from the transcript. Grouping follows MessagesTimeline.logic.ts and disclosure
//! state uses engine message IDs so a result can replace its pending call in place.

mod icons;
pub mod view;

#[cfg(test)]
mod tests;

use std::collections::HashSet;
use std::fmt;

use serde::de::{Deserializer, MapAccess, Visitor};
use serde_json::Value;

use crate::model::{Target, item_key};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Tool {
    name: String,
    input: String,
    output: Option<String>,
    result: ResultState,
    at: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ResultState {
    Pending,
    Finished,
    Unknown,
}

impl Tool {
    /// Older transcript lines can supply just text. A malformed optional field must not discard
    /// this message or its neighbors.
    pub fn from_message(role: &str, text: &str, tool: &Value, at: &Value) -> Option<Self> {
        if role != "tool" {
            return None;
        }
        let output = tool["output"].as_str().map(str::to_owned);
        let result = if tool["done"].as_str().is_some_and(|time| !time.is_empty())
            || output.is_some()
        {
            ResultState::Finished
        } else if tool["name"].is_string() && tool["input"].is_string() && tool["done"].is_null() {
            ResultState::Pending
        } else {
            ResultState::Unknown
        };
        Some(Self {
            name: tool["name"]
                .as_str()
                .filter(|name| !name.trim().is_empty())
                .unwrap_or("Tool")
                .into(),
            input: tool["input"].as_str().unwrap_or(text).into(),
            output,
            result,
            at: at.as_str().filter(|at| !at.is_empty()).map(str::to_owned),
        })
    }

    fn can_expand(&self) -> bool {
        !self.input.trim().is_empty()
            || self
                .output
                .as_deref()
                .is_some_and(|output| !output.trim().is_empty())
    }

    fn detail(&self) -> String {
        match self.output.as_deref().filter(|output| !output.is_empty()) {
            Some(output) => format!("{}\n\n{output}", self.input),
            None => self.input.clone(),
        }
    }
}

#[derive(Debug)]
pub enum Row<'a> {
    Message(usize),
    Work(Group<'a>),
}

#[derive(Debug)]
pub struct Group<'a> {
    entries: Vec<(&'a str, &'a Tool)>,
    collapsible: bool,
}

pub fn timeline<'a>(
    messages: impl IntoIterator<Item = Option<(&'a str, &'a Tool)>>,
) -> Vec<Row<'a>> {
    let mut rows = Vec::new();
    let mut latest = None;
    for (index, entry) in messages.into_iter().enumerate() {
        match (entry, rows.last_mut()) {
            (Some(entry), Some(Row::Work(group))) => group.entries.push(entry),
            (Some(entry), _) => {
                if let Some(Row::Work(previous)) = latest.map(|i: usize| &mut rows[i]) {
                    previous.collapsible = previous.entries.len() > 1;
                }
                latest = Some(rows.len());
                rows.push(Row::Work(Group {
                    entries: vec![entry],
                    collapsible: false,
                }));
            }
            (None, _) => rows.push(Row::Message(index)),
        }
    }
    rows
}

impl Group<'_> {
    fn key(&self, target: &Target) -> String {
        item_key("work-group", target, self.entries[0].0)
    }

    fn summary(&self) -> String {
        // Keep the renderer's Map insertion order when it summarizes mixed kinds of work.
        let mut counts = Vec::<(Kind, usize)>::new();
        for (_, tool) in &self.entries {
            let kind = Kind::of(&tool.name);
            if let Some((_, count)) = counts.iter_mut().find(|(existing, _)| *existing == kind) {
                *count += 1;
            } else {
                counts.push((kind, 1));
            }
        }
        let mut summary = counts
            .into_iter()
            .map(|(kind, count)| kind.summary(count))
            .collect::<Vec<_>>()
            .join(", ");
        summary[..1].make_ascii_uppercase();
        summary
    }
}

#[derive(Default)]
pub struct Disclosures {
    open: HashSet<String>,
}

impl Disclosures {
    fn expanded(&self, key: &str) -> bool {
        self.open.contains(key)
    }

    fn toggle(&mut self, key: &str, children: &[String]) {
        if self.open.remove(key) {
            // Folding the group unmounts its rows, as in WorkGroupSection.
            self.open.retain(|key| !children.contains(key));
        } else {
            self.open.insert(key.to_owned());
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Command,
    Read,
    Edit,
    Search,
    Web,
    Agent,
    Skill,
    Todo,
    Other,
}

impl Kind {
    fn of(name: &str) -> Self {
        let name = name.to_ascii_lowercase();
        let families: &[(Self, &[&str])] = &[
            (Self::Command, &["bash", "shell", "exec", "command"]),
            (Self::Read, &["read", "view", "notebookread"]),
            (
                Self::Edit,
                &["edit", "multiedit", "write", "notebookedit", "apply_patch"],
            ),
            (Self::Search, &["grep", "glob", "search", "ls"]),
            (Self::Web, &["web"]),
            (Self::Agent, &["task", "agent"]),
            (Self::Skill, &["skill"]),
            (Self::Todo, &["todo"]),
        ];
        families
            .iter()
            .find(|(_, names)| names.iter().any(|prefix| name.starts_with(prefix)))
            .map_or(Self::Other, |(kind, _)| *kind)
    }

    fn summary(self, count: usize) -> String {
        let (singular, plural) = match self {
            Self::Command => ("ran a command", format!("ran {count} commands")),
            Self::Read => ("read a file", format!("read {count} files")),
            Self::Edit => ("edited a file", format!("edited {count} files")),
            Self::Search => ("searched once", format!("searched {count} times")),
            Self::Web => ("fetched a page", format!("fetched {count} pages")),
            Self::Agent => ("started an agent", format!("started {count} agents")),
            Self::Skill => ("used a skill", format!("used {count} skills")),
            Self::Todo => (
                "updated the todo list",
                format!("updated the todo list {count} times"),
            ),
            Self::Other => ("used a tool", format!("used {count} tools")),
        };
        if count == 1 { singular.into() } else { plural }
    }
}

const SUMMARY_KEYS: [&str; 9] = [
    "command",
    "file_path",
    "path",
    "pattern",
    "query",
    "url",
    "skill",
    "description",
    "prompt",
];

fn input_summary(input: &str) -> String {
    struct OrderedFields;
    impl<'de> Visitor<'de> for OrderedFields {
        type Value = Vec<(String, Value)>;

        fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str("a JSON object")
        }

        fn visit_map<M: MapAccess<'de>>(self, mut entries: M) -> Result<Self::Value, M::Error> {
            let mut fields = Vec::<(String, Value)>::new();
            while let Some((key, value)) = entries.next_entry()? {
                // JSON.parse keeps the first position and last value of a duplicate key.
                if let Some((_, old)) = fields.iter_mut().find(|(k, _)| *k == key) {
                    *old = value;
                } else {
                    fields.push((key, value));
                }
            }
            Ok(fields)
        }
    }

    let mut parser = serde_json::Deserializer::from_str(input);
    let Ok(fields) = parser.deserialize_map(OrderedFields) else {
        return input.into();
    };
    if parser.end().is_err() {
        return input.into();
    }
    let preferred = SUMMARY_KEYS.iter().find_map(|key| {
        fields
            .iter()
            .find(|(name, _)| name.as_str() == *key)?
            .1
            .as_str()
    });
    let first = || {
        // Object.keys lists array-index properties ahead of other keys.
        fields
            .iter()
            .enumerate()
            .filter_map(|(index, (key, value))| {
                let numeric = key
                    .parse::<u32>()
                    .ok()
                    .filter(|n| *n != u32::MAX && n.to_string() == *key);
                Some(((numeric.unwrap_or(u32::MAX), index), value.as_str()?))
            })
            .min_by_key(|(order, _)| *order)
            .map(|(_, value)| value)
    };
    preferred.or_else(first).map_or_else(
        || input.into(),
        |value| value.split_whitespace().collect::<Vec<_>>().join(" "),
    )
}
