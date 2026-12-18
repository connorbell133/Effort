use url::{Position, Url};

use crate::model::{Target, item_key};

#[derive(Debug, PartialEq, Eq)]
pub struct ExternalLink {
    /// The link's byte offset in the full message, independent of preceding rows, destination,
    /// and whether an earlier reference link has resolved yet.
    source_offset: usize,
    destination: Url,
}

#[derive(Debug, PartialEq, Eq)]
pub struct LinkAccessibility {
    pub id: String,
    pub label: String,
    pub help: String,
}

impl ExternalLink {
    pub(super) fn new(source_offset: usize, destination: &str) -> Option<Self> {
        // Match the Desktop shell allowlist. Reject characters and malformed escapes Rune's
        // native opener refuses before handing it the canonical URL on activation.
        let body = destination.split_once(':')?.1;
        if destination.chars().any(|c| c.is_control() || c == '\\')
            || destination
                .as_bytes()
                .split(|byte| *byte == b'%')
                .skip(1)
                .any(|escape| escape.len() < 2 || !escape[..2].iter().all(u8::is_ascii_hexdigit))
        {
            return None;
        }
        let destination = Url::parse(destination).ok()?;
        let supported = match destination.scheme() {
            "http" | "https" => {
                body.strip_prefix("//")?
                    .starts_with(|c: char| !c.is_whitespace() && c != '/')
                    && destination.host().is_some()
            }
            "mailto" => !body.is_empty() && !body.starts_with("//"),
            _ => false,
        };
        if !supported
            || destination.as_str().len() > 8192
            || destination.as_str().chars().any(|c| {
                c.is_whitespace() || matches!(c, '"' | '<' | '>' | '`' | '^' | '{' | '|' | '}')
            })
            || destination[Position::BeforePath..].contains(['[', ']'])
        {
            return None;
        }
        Some(Self {
            source_offset,
            destination,
        })
    }

    pub fn destination(&self) -> &str {
        self.destination.as_str()
    }

    /// `conversation` is the visible worker, effort and host description. The destination may
    /// contain credentials or tokens, so only the visible label is repeated in accessibility.
    pub fn accessibility(
        &self,
        target: &Target,
        message: &str,
        visible_label: &str,
        conversation: &str,
    ) -> Option<LinkAccessibility> {
        target.worker.as_ref()?;
        let key = item_key("transcript-link", target, message);
        let label = visible_label
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let label = if label.is_empty() {
            "Open link".to_owned()
        } else {
            label
        };
        let app = if self.destination.scheme() == "mailto" {
            "mail app"
        } else {
            "browser"
        };
        Some(LinkAccessibility {
            id: format!("{key}:{}", self.source_offset),
            label,
            help: format!("Opens the link from {conversation} in the default {app}."),
        })
    }
}
