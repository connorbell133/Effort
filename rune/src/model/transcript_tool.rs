//! The tool fields already projected by the engine's ChatMessage.

use serde_json::Value;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Tool {
    pub(crate) name: String,
    pub(crate) input: String,
    output: Option<String>,
    pub(crate) result: ResultState,
    pub(crate) at: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ResultState {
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

    pub(crate) fn can_expand(&self) -> bool {
        !self.input.trim().is_empty()
            || self
                .output
                .as_deref()
                .is_some_and(|output| !output.trim().is_empty())
    }

    pub(crate) fn detail(&self) -> String {
        match self.output.as_deref().filter(|output| !output.is_empty()) {
            Some(output) => format!("{}\n\n{output}", self.input),
            None => self.input.clone(),
        }
    }
}
