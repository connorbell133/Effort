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
pub struct Preview {
    pub host: String,
    pub effort: String,
    /// The Board's [`super::upkeep_inputs`] when this preview was read.
    pub inputs: String,
    pub lines: Vec<String>,
    pub resources: Vec<Resource>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// The page shows another effort or host than the preview was read for.
    OtherEffort,
    /// The effort's blocks, queue or checkouts changed since: read the preview again.
    Changed,
    /// The preview names nothing to archive.
    Empty,
}

impl Refusal {
    pub fn text(self) -> &'static str {
        match self {
            Self::OtherEffort => "This preview is of another effort. Open Archive effort again.",
            Self::Changed => {
                "The effort changed since this preview. Preview it again before archiving."
            }
            Self::Empty => "Nothing to archive.",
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
        let mut steps = vec![];
        let mut kept = vec![];
        for line in &self.lines {
            match line
                .strip_prefix("would keep ")
                .or_else(|| line.strip_prefix("kept "))
            {
                Some(rest) => kept.push(rest.to_owned()),
                None => steps.push(sentence(line)),
            }
        }
        (steps, kept)
    }
}

/// `upkeepSentence` for a planned step: `would close x` reads `Close x`.
fn sentence(line: &str) -> String {
    let step = line.strip_prefix("would ").unwrap_or(line);
    let mut chars = step.chars();
    chars
        .next()
        .map_or_else(String::new, |c| c.to_uppercase().chain(chars).collect())
}
