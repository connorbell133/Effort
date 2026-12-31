//! What the open worker's harness asks and writes now (`terminal.live`): its open approval requests
//! and the reply it is still writing. Live state only: the transcript has the reply once it lands.

use serde_json::Value;

use super::timing::Tail;
use super::{Read, Reads, Update};
use crate::model::Target;

pub const LIVE: &str = "terminal.live";
pub const APPROVE: &str = "terminal.approve";

#[derive(Clone, Debug, Default, PartialEq)]
pub struct BlockLive {
    /// `terminal-liveResult`'s approvals, whole: an ID can be used again once its harness
    /// restarts, so two are the same request only when every field is.
    pub approvals: Vec<Value>,
    pub text: Option<String>,
}

pub(super) fn parse(result: &Value) -> Option<BlockLive> {
    let optional = |value: &Value| value.is_null() || value.is_string();
    let approvals = result["approvals"].as_array()?;
    let valid = optional(&result["text"])
        && approvals.iter().all(|a| {
            (a["id"].is_i64() || a["id"].is_string())
                && matches!(a["kind"].as_str(), Some("command" | "file"))
                && ["command", "cwd", "reason", "at"]
                    .iter()
                    .all(|field| optional(&a[field]))
                && a["files"]
                    .as_array()
                    .is_some_and(|files| files.iter().all(Value::is_string))
        });
    valid.then(|| BlockLive {
        approvals: approvals.clone(),
        text: super::string(&result["text"]),
    })
}

impl Reads {
    /// Reads the selected worker's live state, which also has its owner report the changes. A
    /// host that does not offer it is sent nothing.
    pub(super) fn load_live(&mut self) -> Vec<Update> {
        self.live = Tail::default(); // This read covers every change before it.
        let Some((host, read)) = self.live_read() else {
            return vec![];
        };
        self.request(&host, read).into_iter().collect()
    }

    fn live_read(&self) -> Option<(String, Read)> {
        let Target {
            host,
            session,
            worker,
        } = self.selection.clone()?;
        let block = worker?;
        self.offers(&host, LIVE)
            .then_some((host, Read::Live { session, block }))
    }

    /// Whether the selected worker's live state may have changed since it was last read.
    pub fn live_unread(&self) -> bool {
        self.live_read()
            .is_some_and(|(host, read)| self.live.unread() || self.asking(&host, &read))
    }

    /// As [`Reads::follow_tail`], for the live state: each piece of a reply written is a change.
    pub(super) fn follow_live(&mut self, now: f64) -> Result<Vec<Update>, f64> {
        let Some((host, read)) = self.live_read() else {
            return Ok(vec![]);
        };
        if self.asking(&host, &read) || !self.live.due(now)? {
            return Ok(vec![]);
        }
        Ok(self.request(&host, read).into_iter().collect())
    }
}
