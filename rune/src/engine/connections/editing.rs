//! Correlation for the fixture-registered private editor. Only public data survives dispatch.

use serde_json::{Value, json};

use super::revision;

pub const EDIT: &str = "hosts.connections.edit";
pub const LOOKUP: &str = "hosts.connections.lookup";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Scope {
    pub owner_id: String,
    pub request_id: String,
    pub name: String,
    pub expected_revision: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Committed(u64),
    Conflict(u64),
    PasswordRejected,
    LimitReached,
    OwnerUnavailable,
    Unknown,
    Unconfirmed,
}

impl Outcome {
    pub(crate) fn known(self) -> bool {
        matches!(
            self,
            Self::Committed(_) | Self::Conflict(_) | Self::PasswordRejected | Self::LimitReached
        )
    }
}

impl Scope {
    pub fn edit(&self, action: Value) -> Value {
        json!({
            "ownerId": self.owner_id, "requestId": self.request_id, "name": self.name,
            "expectedRevision": self.expected_revision, "action": action,
        })
    }

    pub fn lookup(&self) -> Value {
        json!({ "ownerId": self.owner_id, "requestId": self.request_id })
    }

    pub fn outcome(&self, reply: &Value) -> Outcome {
        match (
            reply["status"].as_str(),
            reply.as_object().map(|fields| fields.len()),
        ) {
            (Some("disabled" | "wrong_owner"), Some(1)) => Outcome::OwnerUnavailable,
            (Some("unknown"), Some(1)) => Outcome::Unknown,
            (Some("known"), Some(2)) => self
                .known_outcome(&reply["receipt"])
                .unwrap_or(Outcome::Unconfirmed),
            _ => Outcome::Unconfirmed,
        }
    }

    fn known_outcome(&self, receipt: &Value) -> Option<Outcome> {
        if receipt.as_object()?.len() != 6
            || receipt["version"] != 1
            || receipt["ownerId"] != self.owner_id
            || receipt["requestId"] != self.request_id
            || receipt["name"] != self.name
        {
            return None;
        }
        let revision = revision(&receipt["revision"])?;
        match receipt["outcome"].as_str()? {
            "committed" if self.expected_revision.checked_add(1) == Some(revision) => {
                Some(Outcome::Committed(revision))
            }
            "conflict" => Some(Outcome::Conflict(revision)),
            "password_rejected" => Some(Outcome::PasswordRejected),
            "limit_reached" => Some(Outcome::LimitReached),
            _ => None,
        }
    }
}
