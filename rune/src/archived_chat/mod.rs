//! Window-local read-only selection for a row from an effort's archive. Unlike live navigation,
//! an archive row itself establishes that a block existed. A closed effort need not be in the live
//! Navigator. All I/O is deferred to the caller: the only request this model can issue is a scoped
//! transcript read. It has no composer, write, terminal or file operation.

use serde_json::{Value, json};

use crate::model::{Line, Target};

/// The read-only content known from the selected archive row. Paths stay on the owning host.
/// A saved screen is deliberately gated: the existing archived.screen operation is block-only,
/// and the effort-scoped terminal.capture can fall through to live Rex capture.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArchivedContent {
    Transcript,
    SavedScreenOnly,
    MissingTranscript,
}

/// Metadata retained from the exact owner's archived read, including when that effort has closed.
/// Labels and names are for display only; the target is the authoritative identity.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ArchiveRow {
    pub target: Target,
    pub effort_label: String,
    pub block_name: String,
    pub closed_at: String,
    pub effort_live: bool,
    pub content: ArchivedContent,
}

/// Whether a named host can serve a scoped transcript. Rex staying down is fine when the
/// owner is still answering. A legacy block-only read never counts as scoped support.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TranscriptAccess {
    Ready,
    RexDown,
    Unavailable,
    Unsupported,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HostAccess {
    pub host: String,
    pub transcript: TranscriptAccess,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OpenError {
    InvalidTarget,
    NotArchived,
    AmbiguousArchive,
    NoSelection,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unavailable {
    UnknownHost,
    Disconnected,
    UnsupportedScopedTranscript,
    SavedScreenRequiresScopedRead,
    MissingTranscript,
}

/// Sanitized engine outcomes. Never include a server error's paths or raw exception text.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReadFailure {
    Unavailable,
    Unsupported,
    InvalidResponse,
    ReadFailed,
}

#[derive(Clone, Debug, PartialEq)]
pub enum LoadState {
    Loading,
    /// An empty result is a successful empty archived conversation, never a screen fallback.
    Ready(Vec<Line>),
    Unavailable(Unavailable),
    Failed(ReadFailure),
}

#[derive(Clone, Debug, PartialEq)]
pub struct ArchiveView {
    pub row: ArchiveRow,
    pub state: LoadState,
}

/// A token for the exact window selection and read generation. The wire request uses the
/// existing engine read; generation is a local correlation value and never sent over the wire.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TranscriptRequest {
    target: Target,
    generation: u64,
}

impl TranscriptRequest {
    pub fn target(&self) -> &Target {
        &self.target
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn op(&self) -> &'static str {
        "transcript.slice"
    }

    /// One owner, one configured effort, one Rex block. Use the same page limit as live chat.
    pub fn params(&self) -> Value {
        let block = self
            .target
            .worker
            .as_deref()
            .expect("an exact archived block");
        json!({"effort": self.target.session, "block": block, "query": {"limit": 100}})
    }

    /// The existing transcriptSlice({effort, block}, query) bridge overload, for a relay
    /// separately bound to target.host. The owner's IDs travel intact; no @host rewriting here.
    pub fn bridge_args(&self) -> [Value; 2] {
        let block = self
            .target
            .worker
            .as_deref()
            .expect("an exact archived block");
        [
            json!({"effort": self.target.session, "block": block}),
            json!({"limit": 100}),
        ]
    }
}

/// Owned separately from the live Navigator, drafts, composer, and transcript stream.
/// A new selection, retry, or invalidation makes all earlier requests stale, even A → B → A.
#[derive(Default)]
pub struct ArchivedChat {
    generation: u64,
    current: Option<ArchiveView>,
}

impl ArchivedChat {
    pub fn current(&self) -> Option<&ArchiveView> {
        self.current.as_ref()
    }

    /// Open only an exact, unambiguous row in the archive inventory. Each navigation attempt
    /// invalidates the previous archive view, including a rejected or unavailable target.
    pub fn open(
        &mut self,
        target: &Target,
        archive: &[ArchiveRow],
        hosts: &[HostAccess],
    ) -> Result<Option<TranscriptRequest>, OpenError> {
        self.invalidate();
        self.current = None;
        if !valid_block_target(target) {
            return Err(OpenError::InvalidTarget);
        }
        let mut matches = archive.iter().filter(|row| &row.target == target);
        let row = matches.next().ok_or(OpenError::NotArchived)?;
        if matches.next().is_some() {
            return Err(OpenError::AmbiguousArchive);
        }

        let state = initial_state(row, hosts);
        let request = matches!(state, LoadState::Loading).then(|| TranscriptRequest {
            target: target.clone(),
            generation: self.generation,
        });
        self.current = Some(ArchiveView {
            row: row.clone(),
            state,
        });
        Ok(request)
    }

    /// An explicit retry re-resolves the exact inventory row and capability before reading.
    /// If the row is gone, the model issues nothing and never substitutes a live worker.
    pub fn retry(
        &mut self,
        archive: &[ArchiveRow],
        hosts: &[HostAccess],
    ) -> Result<Option<TranscriptRequest>, OpenError> {
        let target = self
            .current
            .as_ref()
            .ok_or(OpenError::NoSelection)?
            .row
            .target
            .clone();
        self.open(&target, archive, hosts)
    }

    /// Apply only an outstanding response to the active exact target from its owning link.
    /// The transport must correlate the reply by that link's request ID and preserve its token.
    /// The bool says whether this reply changed the view.
    pub fn finish(
        &mut self,
        request: &TranscriptRequest,
        from_host: &str,
        answer: Result<Vec<Line>, ReadFailure>,
    ) -> bool {
        if request.generation != self.generation || request.target.host != from_host {
            return false;
        }
        let Some(current) = self.current.as_mut() else {
            return false;
        };
        if current.row.target != request.target || !matches!(current.state, LoadState::Loading) {
            return false;
        }
        current.state = match answer {
            Ok(lines) => LoadState::Ready(lines),
            Err(reason) => LoadState::Failed(reason),
        };
        true
    }

    /// A dropped owning link invalidates its in-flight read. An already completed archived
    /// transcript belongs to that exact target and remains readable. Other hosts cannot
    /// invalidate or replace the selected conversation.
    pub fn host_lost(&mut self, host: &str) {
        let Some(current) = self.current.as_mut() else {
            return;
        };
        if current.row.target.host == host && matches!(current.state, LoadState::Loading) {
            current.state = LoadState::Unavailable(Unavailable::Disconnected);
            self.invalidate();
        }
    }

    /// A caller closes the archival surface and returns to its unchanged live navigation/draft.
    pub fn close(&mut self) {
        self.invalidate();
        self.current = None;
    }

    fn invalidate(&mut self) {
        self.generation = self
            .generation
            .checked_add(1)
            .expect("archive generation exhausted");
    }
}

fn valid_block_target(target: &Target) -> bool {
    // Match the existing transcript.slice selector shape. Never trim or split an owner ID.
    let effort = &target.session;
    !target.host.is_empty()
        && !effort.is_empty()
        && !effort.starts_with("block:")
        && !effort.starts_with('-')
        && !effort.contains(['/', '\\', '\0'])
        && effort.encode_utf16().count() <= 8192
        && target
            .worker
            .as_deref()
            .and_then(|block| block.strip_prefix("block:"))
            .is_some_and(|id| {
                !id.is_empty()
                    && id.len() <= 64
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            })
}

fn initial_state(row: &ArchiveRow, hosts: &[HostAccess]) -> LoadState {
    match row.content {
        ArchivedContent::SavedScreenOnly => {
            return LoadState::Unavailable(Unavailable::SavedScreenRequiresScopedRead);
        }
        ArchivedContent::MissingTranscript => {
            return LoadState::Unavailable(Unavailable::MissingTranscript);
        }
        ArchivedContent::Transcript => {}
    }
    match hosts.iter().find(|host| host.host == row.target.host) {
        Some(host) => match host.transcript {
            TranscriptAccess::Ready | TranscriptAccess::RexDown => LoadState::Loading,
            TranscriptAccess::Unavailable => LoadState::Unavailable(Unavailable::Disconnected),
            TranscriptAccess::Unsupported => {
                LoadState::Unavailable(Unavailable::UnsupportedScopedTranscript)
            }
        },
        None => LoadState::Unavailable(Unavailable::UnknownHost),
    }
}

#[cfg(test)]
mod tests;
