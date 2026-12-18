//! Typed harness discovery projections and validation for the existing scoped slash-line contract.
use crate::model::Target;
use serde_json::Value;
use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Scope {
    pub target: Target,
    pub harness: Option<String>,
}

impl Scope {
    pub fn new(target: Target, harness: Option<&str>) -> Self {
        let harness = harness
            .filter(|h| {
                !h.is_empty()
                    && h.len() <= 40
                    && h.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            })
            .map(str::to_owned);
        Self { target, harness }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Command {
    pub name: String,
    pub description: String,
    pub source: String,
    pub skill: bool,
}

impl Command {
    pub fn typed(&self) -> String {
        format!("{}{}", if self.skill { '$' } else { '/' }, self.name)
    }
}

pub fn commands(value: &Value) -> Option<Vec<Command>> {
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for row in value.as_array()? {
        let name = row["name"].as_str()?;
        let source = row["source"].as_str()?;
        let skill = match &row["sigil"] {
            Value::Null => false,
            Value::String(s) if s == "$" => true,
            _ => return None,
        };
        if name.is_empty()
            || name.chars().any(|c| c.is_whitespace() || c.is_control())
            || name.starts_with(['/', '$'])
            || !matches!(source, "built-in" | "personal" | "project" | "plugin")
        {
            continue;
        }
        let command = Command {
            name: name.into(),
            description: row["description"].as_str()?.into(),
            source: source.into(),
            skill,
        };
        if seen.insert(command.typed()) {
            result.push(command);
        }
    }
    Some(result)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Model {
    pub id: String,
    pub label: String,
    pub description: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Models {
    pub harness: String,
    pub models: Vec<Model>,
    pub efforts: Vec<String>,
    pub effort_line: Option<String>,
    pub fast: bool,
    pub current_model: Option<String>,
    pub current_effort: Option<String>,
    pub current_fast: Option<bool>,
}

fn token(s: &str) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:[]-".contains(&b))
}

pub fn models(value: &Value) -> Option<Option<Models>> {
    if value.is_null() {
        return Some(None);
    }
    let harness = value["harness"].as_str()?;
    if !matches!(harness, "claude" | "codex" | "opencode") {
        return None;
    }
    let mut seen = HashSet::new();
    let mut models = Vec::new();
    for row in value["models"].as_array()? {
        let id = row["id"].as_str()?;
        if !seen.insert(id) {
            return None;
        }
        models.push(Model {
            id: id.into(),
            label: row["label"].as_str()?.into(),
            description: row["description"].as_str()?.into(),
        });
    }
    let mut seen = HashSet::new();
    let efforts = value["efforts"]
        .as_array()?
        .iter()
        .map(|v| {
            let s = v.as_str()?;
            seen.insert(s).then(|| s.to_owned())
        })
        .collect::<Option<Vec<_>>>()?;
    let current = value["current"].as_object()?;
    let optional = |key: &str| -> Option<Option<String>> {
        match current.get(key) {
            None | Some(Value::Null) => Some(None),
            Some(v) => Some(Some(v.as_str()?.to_owned())),
        }
    };
    let current_fast = match current.get("fast") {
        None | Some(Value::Null) => None,
        Some(v) => Some(v.as_bool()?),
    };
    let effort_line = match &value["effortLine"] {
        Value::Null => None,
        v => Some(v.as_str()?.into()),
    };
    Some(Some(Models {
        harness: harness.into(),
        models,
        efforts,
        effort_line,
        fast: value["fast"].as_bool()?,
        current_model: optional("model")?,
        current_effort: optional("effort")?,
        current_fast,
    }))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Pick {
    Model(String),
    Effort(String),
    Fast(bool),
}

impl Models {
    pub fn current(&self) -> Option<&Model> {
        let name = self.current_model.as_deref()?;
        if let Some(id) = self
            .models
            .iter()
            .find(|m| m.id == name && m.id != "default")
        {
            return Some(id);
        }
        let mut hits = self
            .models
            .iter()
            .filter(|m| m.label == name && m.id != "default");
        let first = hits.next();
        if hits.next().is_some() {
            return None;
        }
        first.or_else(|| self.models.iter().find(|m| m.id == name || m.label == name))
    }
    pub fn label(&self) -> &str {
        self.current()
            .map(|m| m.label.as_str())
            .or(self.current_model.as_deref())
            .unwrap_or("Model")
    }
    /// Same explicit slash lines as Electron, limited to the currently supported owner templates.
    /// The existing block.send journal delivers slash commands to this worker's TUI.
    pub fn line(&self, pick: &Pick) -> Option<String> {
        match pick {
            Pick::Model(id) if token(id) && self.models.iter().any(|m| m.id == *id) => {
                Some(format!("/model {id}"))
            }
            Pick::Effort(level) if token(level) && self.efforts.contains(level) => {
                match self.effort_line.as_deref() {
                    None | Some("/effort {effort}") => Some(format!("/effort {level}")),
                    Some("/model {model} --reasoning={effort}") => {
                        let model = &self.current()?.id;
                        token(model).then(|| format!("/model {model} --reasoning={level}"))
                    }
                    _ => None,
                }
            }
            Pick::Fast(fast) if self.fast => {
                Some(format!("/fast {}", if *fast { "on" } else { "off" }))
            }
            _ => None,
        }
    }
}
