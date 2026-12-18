//! Window-local read-only selection for a row from an effort's archive. Unlike live navigation,
//! an archive row itself establishes that a block existed. A closed effort need not be in the live
//! Navigator. All I/O is deferred to the caller: the only request this model can issue is a scoped
//! transcript read. The sibling report preview has its own selection and lifetime.

#[cfg(test)]
use serde_json::{Value, json};

pub(crate) mod report;
mod view;
pub(crate) use view::page;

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
    AmbiguousOwner,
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

    #[cfg(test)]
    pub fn op(&self) -> &'static str {
        "transcript.slice"
    }

    /// One owner, one configured effort, one Rex block. Use the same page limit as live chat.
    #[cfg(test)]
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
    #[cfg(test)]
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

    /// An ambiguous selector is no longer an exact archive identity. Revoke even a cached
    /// conversation and retire its read token, without disturbing a namesake on another host.
    pub fn owner_ambiguous(&mut self, host: &str, session: &str) {
        if let Some(view) = self.current.as_mut()
            && view.row.target.host == host
            && view.row.target.session == session
        {
            view.state = LoadState::Failed(ReadFailure::AmbiguousOwner);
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

impl crate::Shell {
    fn archive_rows(&self) -> Vec<ArchiveRow> {
        match self.settings.as_ref().map(|s| &s.page) {
            Some(crate::settings::Page::Archived(page)) => page.rows(&self.dashboard.portfolio),
            _ => vec![],
        }
    }

    fn archive_hosts(&self) -> Vec<HostAccess> {
        use crate::engine::HostStatus;
        self.nav
            .hosts
            .iter()
            .map(|(host, _)| {
                let transcript = match self
                    .live
                    .as_ref()
                    .and_then(|live| live.client.archive_transcript_support(host))
                {
                    Some((HostStatus::Ready, true)) => TranscriptAccess::Ready,
                    Some((HostStatus::RexDown, true)) => TranscriptAccess::RexDown,
                    Some((
                        HostStatus::Ready | HostStatus::RexDown | HostStatus::Unsupported,
                        _,
                    )) => TranscriptAccess::Unsupported,
                    _ => TranscriptAccess::Unavailable,
                };
                HostAccess {
                    host: host.clone(),
                    transcript,
                }
            })
            .collect()
    }

    pub(crate) fn open_archived_chat(&mut self, target: &Target, tx: &mut rune::Tx) {
        self.clear_archived_report();
        let rows = self.archive_rows();
        let hosts = self.archive_hosts();
        self.clear_archive_request();
        let Ok(request) = self.archived_chat.open(target, &rows, &hosts) else {
            return;
        };
        // Keep live code/tool disclosures and draft state independent of the archive's keys.
        self.archive_dispatch(request);
        tx.instant();
        tx.focus_when_shown(target.key("archived-back"), true);
    }

    pub(crate) fn can_retry_archived_chat(&self) -> bool {
        let Some(view) = self.archived_chat.current() else {
            return false;
        };
        view.row.content == ArchivedContent::Transcript
            && self
                .archive_rows()
                .iter()
                .filter(|row| row.target == view.row.target)
                .count()
                == 1
            && self.archive_hosts().iter().any(|host| {
                host.host == view.row.target.host
                    && matches!(
                        host.transcript,
                        TranscriptAccess::Ready | TranscriptAccess::RexDown
                    )
            })
    }

    pub(crate) fn retry_archived_chat(&mut self) {
        if !self.can_retry_archived_chat() {
            return;
        }
        let rows = self.archive_rows();
        let hosts = self.archive_hosts();
        self.clear_archive_request();
        if let Ok(request) = self.archived_chat.retry(&rows, &hosts) {
            self.archive_dispatch(request);
        }
    }

    fn archive_dispatch(&mut self, request: Option<TranscriptRequest>) {
        let Some(request) = request else { return };
        let Some(live) = &mut self.live else { return };
        for update in live
            .client
            .read_archive_transcript(request.target(), request.generation())
        {
            self.archived_chat_update(&update);
        }
    }

    fn clear_archive_request(&mut self) {
        if let Some(live) = &mut self.live {
            live.client.cancel_archive_transcript();
        }
    }

    pub(crate) fn dismiss_archived_chat(&mut self) -> Option<Target> {
        let target = self.archived_chat.current()?.row.target.clone();
        self.archived_chat.close();
        self.clear_archive_request();
        self.clear_archived_report();
        Some(target)
    }

    pub(crate) fn back_from_archive(&mut self, tx: &mut rune::Tx) -> bool {
        let entry = if self.archived_report.selection().is_some() {
            "archived-report"
        } else {
            "archived-open"
        };
        let Some(target) = self.dismiss_archived_chat() else {
            return false;
        };
        tx.instant();
        tx.focus_when_shown(target.key(entry), true);
        true
    }

    pub(crate) fn archived_chat_update(&mut self, update: &crate::engine::Update) {
        use crate::engine::{HostStatus, Read, Update};
        match update {
            Update::ArchiveTranscript {
                target,
                generation,
                messages,
            } => {
                let request = TranscriptRequest {
                    target: target.clone(),
                    generation: *generation,
                };
                let lines = messages
                    .iter()
                    .cloned()
                    .map(|m| crate::live::line(m, None))
                    .collect();
                self.archived_chat.finish(&request, &target.host, Ok(lines));
            }
            Update::Failed {
                host,
                read: Read::ArchiveTranscript { target, generation },
                code,
            } => {
                let reason = match code.as_str() {
                    "disconnected" | "unavailable" => ReadFailure::Unavailable,
                    "unsupported_operation" => ReadFailure::Unsupported,
                    "invalid_result" => ReadFailure::InvalidResponse,
                    "ambiguous_session" => ReadFailure::AmbiguousOwner,
                    _ => ReadFailure::ReadFailed,
                };
                let request = TranscriptRequest {
                    target: target.clone(),
                    generation: *generation,
                };
                self.archived_chat.finish(&request, host, Err(reason));
            }
            Update::Failed {
                host,
                read: Read::Board { session },
                code,
            } if code == "ambiguous_session" => self.archived_chat.owner_ambiguous(host, session),
            Update::Host {
                host,
                status: HostStatus::Disconnected | HostStatus::Unsupported,
            } => self.archived_chat.host_lost(host),
            _ => {}
        }
    }
}
