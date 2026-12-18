//! Read-only display projection from one committed desktop peer's existing Setup check.

use std::collections::HashSet;

use serde_json::Value;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Item {
    pub id: String,
    pub label: String,
    pub required: bool,
    pub detail: String,
    pub evidence: Option<String>,
}

pub(crate) fn rows(result: &Value) -> Option<Vec<Item>> {
    let items = result["items"].as_array()?;
    if result.as_object()?.len() != 1 || items.len() > 64 {
        return None;
    }
    let mut seen = HashSet::new();
    let bounded = |value: &str, size: usize| !value.is_empty() && value.len() <= size;
    items
        .iter()
        .map(|item| {
            let id = item["id"].as_str()?;
            let label = item["label"].as_str()?;
            let detail = item["detail"].as_str()?;
            let state = item["state"].as_str()?;
            let required = item["required"].as_bool()?;
            let evidence = match item.get("evidence") {
                Some(value) => Some(value.as_str()?),
                None => None,
            };
            if item.as_object()?.len() != 5 + usize::from(evidence.is_some())
                || !bounded(id, 64)
                || !id
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                || !seen.insert(id)
                || !bounded(label, 1024)
                || !bounded(detail, 8192)
                || !matches!(
                    state,
                    "ready" | "missing" | "attention" | "unknown" | "optional"
                )
                || evidence.is_some_and(|value| !bounded(value, 2048))
            {
                return None;
            }
            Some(Item {
                id: id.into(),
                label: label.into(),
                required,
                detail: detail.into(),
                evidence: evidence.filter(|_| state == "ready").map(str::to_owned),
            })
        })
        .collect()
}
