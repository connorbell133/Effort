//! Archive effort's preview and what confirming it may send (`UpkeepDialog`, `archive.logic.ts`).
//! The engine's dry run lists what Archive does and the resources it acts on, each with a
//! fingerprint; confirming sends exactly those back as `expected`, for the effort and host the
//! preview was read for. A preview of another effort, or one the Board has changed under since,
//! confirms nothing. The engine excludes other efforts' worktrees and refuses stale resources.

use serde_json::{Value, json};

#[derive(Clone, Debug, PartialEq)]
pub struct Resource {
    pub id: String,
    pub fingerprint: String,
}

/// One `upkeep.preview` answer for `close`, bound to what the page showed when it was read.
#[derive(Clone, Debug, PartialEq)]
/// Read-only outside the dashboard: what Confirm sends is bound to exactly what was read.
pub struct Preview {
    pub(super) host: String,
    pub(super) effort: String,
    /// The Board's [`super::upkeep_inputs`] when this preview was read.
    pub(super) inputs: String,
    pub(super) lines: Vec<String>,
    pub(super) resources: Vec<Resource>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// The page shows another effort or host than the preview was read for.
    OtherEffort,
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
            Self::OtherEffort => "This preview is of another effort. Open Archive effort again.",
            Self::Changed => {
                "The effort changed since this preview. Preview it again before archiving."
            }
            Self::Empty => "Nothing to archive.",
            Self::Reading => "The preview is being read again. Confirm it once it shows.",
            Self::NoBoard => "This effort's Board is not read, so the preview cannot be confirmed.",
        }
    }
}

impl Preview {
    /// The `upkeep.apply` params confirming this preview on the page now showing `effort` on
    /// `host` with Board `inputs`; never more than the preview listed, never another effort.
    pub fn confirm(&self, host: &str, effort: &str, inputs: &str) -> Result<Value, Refusal> {
        if self.host != host || self.effort != effort {
            return Err(Refusal::OtherEffort);
        }
        if self.inputs != inputs {
            return Err(Refusal::Changed);
        }
        if self.resources.is_empty() {
            return Err(Refusal::Empty);
        }
        let expected: Vec<Value> = self
            .resources
            .iter()
            .map(|r| json!({ "id": r.id, "fingerprint": r.fingerprint }))
            .collect();
        Ok(json!({ "effort": self.effort, "action": "close", "expected": expected }))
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
fn sentence(line: &str) -> String {
    let step = line.strip_prefix("would ").unwrap_or(line);
    let mut chars = step.chars();
    chars
        .next()
        .map_or_else(String::new, |c| c.to_uppercase().chain(chars).collect())
}
