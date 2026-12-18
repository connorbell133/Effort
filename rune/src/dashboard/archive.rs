//! Archive effort's preview and what confirming it may send (`UpkeepDialog`, `archive.logic.ts`).
//! The engine's dry run lists what Archive does and the resources it acts on, each with a
//! fingerprint; confirming sends exactly those back as `expected`, for the effort and host the
//! preview was read for. A preview of another effort, or one the Board has changed under since,
//! confirms nothing. The engine excludes other efforts' worktrees and refuses stale resources.

use super::Upkeep;
pub use crate::engine::PreviewResource as Resource;
use serde_json::{Value, json};
use std::collections::HashSet;

/// One `upkeep.preview` answer for `close`, bound to what the page showed when it was read.
#[derive(Clone, Debug, PartialEq)]
/// Read-only outside the dashboard: what Confirm sends is bound to exactly what was read.
pub struct Preview {
    pub(super) action: Upkeep,
    pub(super) host: String,
    pub(super) effort: String,
    pub(super) block: Option<String>,
    /// The Board's [`super::upkeep_inputs`] when this preview was read.
    pub(super) inputs: String,
    pub(super) lines: Vec<String>,
    pub(super) resources: Vec<Resource>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// The page shows another effort or host than the preview was read for.
    OtherEffort,
    OtherAction,
    OtherBlock,
    InvalidResource,
    Busy,
    /// The effort's blocks, queue or checkouts changed since: read the preview again.
    Changed,
    /// The preview names nothing to archive.
    Empty,
    /// The preview is being read again: the one shown may already be stale.
    Reading,
    /// The effort's Board is not read, so nothing proves the preview still holds.
    NoBoard,
}

impl Refusal {
    pub fn text(self) -> &'static str {
        match self {
            Self::OtherEffort => "This preview is of another effort. Open the action again.",
            Self::OtherAction => {
                "This preview is for another action. Read the correct preview first."
            }
            Self::OtherBlock => {
                "This Rex block’s identity or role changed. Open the exact worker action again."
            }
            Self::InvalidResource => {
                "The exact block preview did not return one valid resource. Read it again."
            }
            Self::Busy => "An upkeep of this effort is still unsettled. Inspect its result first.",
            Self::Changed => {
                "The effort changed since this preview. Read it again before confirming."
            }
            Self::Empty => "No selected resources to apply.",
            Self::Reading => "The preview is being read again. Confirm it once it shows.",
            Self::NoBoard => "This effort's Board is not read, so the preview cannot be confirmed.",
        }
    }
}

impl Preview {
    /// The `upkeep.apply` params confirming this preview on the page now showing `effort` on
    /// `host` with Board `inputs`; never more than the preview listed, never another effort.
    pub fn confirm(
        &self,
        host: &str,
        effort: &str,
        block: Option<&str>,
        action: Upkeep,
        inputs: &str,
        skip: &HashSet<String>,
    ) -> Result<Value, Refusal> {
        if self.host != host || self.effort != effort {
            return Err(Refusal::OtherEffort);
        }
        if self.action != action || action == Upkeep::Doctor {
            return Err(Refusal::OtherAction);
        }
        if self.block.as_deref() != block
            || block
                .is_some_and(|id| action != Upkeep::Retire || !crate::engine::valid_block_id(id))
        {
            return Err(Refusal::OtherBlock);
        }
        if self.inputs != inputs {
            return Err(Refusal::Changed);
        }
        let mut skipped: Vec<_> = self
            .resources
            .iter()
            .filter_map(|r| r.skip_key.as_ref())
            .filter(|key| action == Upkeep::Sweep && skip.contains(*key))
            .cloned()
            .collect();
        skipped.sort();
        skipped.dedup();
        let expected: Vec<Value> = self
            .resources
            .iter()
            .filter(|r| !r.skip_key.as_ref().is_some_and(|key| skipped.contains(key)))
            .map(|r| json!({ "id": r.id, "fingerprint": r.fingerprint }))
            .collect();
        if expected.is_empty() {
            return Err(Refusal::Empty);
        }
        let mut params =
            json!({ "effort": self.effort, "action": action.op(), "expected": expected });
        if let Some(block) = block {
            let resource = &self.resources[0];
            if self.resources.len() != 1
                || !crate::engine::valid_fingerprint(&resource.id)
                || !crate::engine::valid_fingerprint(&resource.fingerprint)
            {
                return Err(Refusal::InvalidResource);
            }
            params["block"] = json!(block);
            params["exactBlock"] = json!(true);
        }
        if action == Upkeep::Sweep {
            params["skip"] = json!(skipped);
        }
        Ok(params)
    }

    /// `archivePreview`: what Archive will do, in the app's words, then what it leaves on disk.
    pub fn sentences(&self) -> (Vec<String>, Vec<String>) {
        sentences(&self.lines)
    }
}

/// `archivePreview` / `archiveSummary`: a preview's or a result's lines, split into the steps and
/// what stays on disk (`would keep …` in a preview, `kept …` in a result).
pub fn sentences(lines: &[String]) -> (Vec<String>, Vec<String>) {
    let mut steps = vec![];
    let mut kept = vec![];
    for line in lines {
        match line
            .strip_prefix("would keep ")
            .or_else(|| line.strip_prefix("kept "))
        {
            Some(rest) => kept.push(sentence(rest)),
            None => steps.push(sentence(line)),
        }
    }
    (steps, kept)
}

/// `upkeepSentence` for a planned step: `would close x` reads `Close x`.
pub(super) fn sentence(line: &str) -> String {
    let step = line.strip_prefix("would ").unwrap_or(line);
    let mut chars = step.chars();
    chars
        .next()
        .map_or_else(String::new, |c| c.to_uppercase().chain(chars).collect())
}
