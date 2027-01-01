//! Host-scoped reads from the Effort engine. [`Reads`] is the pure protocol and selection
//! state (`docs/rune-installed-engine-contract.md`); [`transport::Client`] runs it over one
//! installed relay per host. Writes leave only through [`Reads::submit`], which journals them
//! first ([`recovery`]).

pub mod block_live;
mod board;
pub mod burst;
pub use burst::{BurstCheck, BurstSpec};
pub mod composer;
pub mod config;
pub mod connections;
pub mod conversation;
pub use conversation::Earlier;
pub mod identity;
mod installed;
pub mod recovery;
pub mod run_window;
mod timing;
pub mod transport;
mod writes;

use std::collections::{HashMap, HashSet};

use serde_json::{Value, json};

use crate::model::{InboxItem, Target, Tool};
use composer::Scope;

use board::{Board, Disconnect, Patch};

const ARCHIVE_REPORT_OP: &str = "archived.report";

/// The desktop-only relay's display data. The relay deliberately leaves credentials and
/// untrusted error strings on its side of the pipe.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ConnectionStatus {
    pub state: ConnectionState,
    pub url: Option<String>,
    pub version: Option<String>,
    pub efforts: Option<usize>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ConnectionState {
    #[default]
    Connecting,
    Up,
    Outdated,
    Down,
    Locked,
    Invalid,
    GatewayUnavailable,
}

impl ConnectionStatus {
    fn parse(frame: &Value) -> Option<Self> {
        let state = match frame["state"].as_str()? {
            "connecting" => ConnectionState::Connecting,
            "up" => ConnectionState::Up,
            "outdated" => ConnectionState::Outdated,
            "down" => ConnectionState::Down,
            "locked" => ConnectionState::Locked,
            "invalid" => ConnectionState::Invalid,
            _ => return None,
        };
        Some(Self {
            state,
            url: frame["url"].as_str().map(str::to_owned),
            version: frame["version"].as_str().map(str::to_owned),
            efforts: frame["efforts"].as_u64().and_then(|n| n.try_into().ok()),
        })
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum HostStatus {
    #[default]
    Disconnected,
    Ready,
    /// The owner answers, Rex does not: transcripts only.
    RexDown,
    Unsupported,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Read {
    Portfolio,
    ComposerCommands(Scope),
    ComposerModels(Scope),
    Board {
        session: String,
    },
    // An independently correlated full Board read after a reviewed exact close, using the same wire op.
    RetireBatchBoard {
        session: String,
        batch: u64,
        step: usize,
    },
    Transcript {
        session: String,
        block: String,
    },
    /// The page of the open conversation before message `before`.
    EarlierTranscript {
        session: String,
        block: String,
        before: u64,
    },
    /// One archived conversation, correlated separately from the live selection.
    ArchiveTranscript {
        target: Target,
        generation: u64,
    },
    /// A private peer-relay read for one admitted archived report.
    ArchiveReport {
        target: Target,
        path: String,
        generation: u64,
    },
    Session {
        session: String,
        block: String,
    },
    FileLookup {
        target: Target,
        paths: Vec<String>,
        generation: u64,
    },
    LiveFile {
        target: Target,
        path: String,
        generation: u64,
    },
    /// `screen`: the selected worker's terminal text, which the renderer's `BlockScreen` shows
    /// in place of a conversation that has none. Read-only.
    Screen {
        session: String,
        block: String,
    },
    /// `terminal.live`: what the selected worker's harness asks and writes now.
    Live {
        session: String,
        block: String,
    },
    /// `upkeep.preview`: a dry run of this exact action, read-only.
    Preview {
        session: String,
        block: Option<String>,
        action: &'static str,
        finished_only: bool,
    },
    Profiles {
        session: String,
    },
    BurstCheck {
        session: String,
        spec: BurstSpec,
    },
    /// `block.diff`: the selected worker's changes, live files or the recorded jj `@`.
    Diff {
        session: String,
        block: String,
        recorded: bool,
    },
    /// `archived`: the blocks an effort closed, for Settings → Archived. Read-only.
    Archived {
        session: String,
    },
}

impl Read {
    fn session(&self) -> Option<&str> {
        match self {
            Self::Portfolio => None,
            Self::Board { session }
            | Self::RetireBatchBoard { session, .. }
            | Self::Transcript { session, .. }
            | Self::EarlierTranscript { session, .. }
            | Self::Session { session, .. }
            | Self::Screen { session, .. }
            | Self::Live { session, .. }
            | Self::Preview { session, .. }
            | Self::Profiles { session }
            | Self::BurstCheck { session, .. }
            | Self::Diff { session, .. }
            | Self::Archived { session } => Some(session),
            Self::ArchiveTranscript { target, .. }
            | Self::ArchiveReport { target, .. }
            | Self::FileLookup { target, .. }
            | Self::LiveFile { target, .. } => Some(&target.session),
            Self::ComposerCommands(scope) | Self::ComposerModels(scope) => {
                Some(&scope.target.session)
            }
        }
    }

    pub(crate) fn op(&self) -> &'static str {
        match self {
            Self::Portfolio => "portfolio",
            Self::ComposerCommands(_) => "harness.commands",
            Self::ComposerModels(_) => "harness.models",
            Self::Board { .. } | Self::RetireBatchBoard { .. } => "board",
            Self::Transcript { .. }
            | Self::EarlierTranscript { .. }
            | Self::ArchiveTranscript { .. } => "transcript.slice",
            Self::Session { .. } => "transcript.session",
            Self::FileLookup { .. } => "file.find",
            Self::LiveFile { .. } => "file.read",
            Self::Screen { .. } => "screen",
            Self::Live { .. } => block_live::LIVE,
            Self::Preview {
                action: "doctor", ..
            } => "effort.diagnosis",
            Self::Preview { .. } => "upkeep.preview",
            Self::Profiles { .. } => "profiles",
            Self::BurstCheck { .. } => "burst.check",
            Self::Diff { .. } => "block.diff",
            Self::Archived { .. } => "archived",
            Self::ArchiveReport { .. } => ARCHIVE_REPORT_OP,
        }
    }
}

/// Project attention is projected from the owner's portfolio, including efforts whose Board
/// has not been opened. The Board and portfolio share the same inbox item identities.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ProjectSignals {
    pub archived: bool,
    pub problems: Vec<String>,
    pub ready: u64,
    pub needs_you: u64,
    pub inbox: Option<Vec<InboxItem>>,
}

impl ProjectSignals {
    pub fn from_portfolio(row: &Value) -> Self {
        Self {
            archived: row["archived"].as_bool() == Some(true)
                || row["archived"].as_str().is_some_and(|at| !at.is_empty()),
            problems: row["problems"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(string)
                .collect(),
            ready: row["merge_ready"].as_u64().unwrap_or_default(),
            needs_you: row["needs_you"].as_u64().unwrap_or_default(),
            inbox: row["inbox"]
                .is_array()
                .then(|| board::inbox(&row["inbox"]))
                .flatten(),
        }
    }

    pub fn actionable(&self) -> u64 {
        self.inbox.as_ref().map_or(self.needs_you, |items| {
            items
                .iter()
                .filter(|item| item.kind != crate::model::InboxKind::Done && item.actionable)
                .count() as u64
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionRow {
    /// The engine's effort selector.
    pub id: String,
    /// `session`: the Rex session's label, the effort's display name, when the host sends one.
    pub label: Option<String>,
    pub effort: bool,
    pub live: bool,
    /// `projectKey`: efforts with the same key on a host share a project's checkouts.
    pub project: Option<String>,
    /// `projectName` and `last_activity`, as the dashboard shows them.
    pub project_name: Option<String>,
    pub last_activity: Option<String>,
    pub project_lead: bool,
    pub project_lead_generation: u64,
    pub signals: ProjectSignals,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorkerRow {
    pub id: String,
    pub name: String,
    pub state: String,
    pub accepted: bool,
    pub unfinished: bool,
    pub reported_done: Option<bool>,
    /// When Rex last reported a change, as the engine's ISO string.
    pub since: Option<String>,
    /// The Board's `role` (`agent`, `shell`, …).
    pub role: Option<String>,
    pub harness: Option<String>,
    /// The Board names a transcript for it.
    pub transcript: bool,
    pub cwd: Option<String>,
}

/// One effort's Board, as far as the window shows it.
#[derive(Clone, Debug, PartialEq)]
pub struct Rows {
    pub workers: Vec<WorkerRow>,
    pub inbox: Vec<InboxItem>,
    /// The reconciled Board these rows came from, for the effort dashboard to read.
    pub board: Value,
}

/// One block an effort closed (`ArchivedBlock`), as Settings → Archived lists it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ArchivedBlock {
    /// The Rex block ID it had.
    pub id: String,
    pub name: String,
    pub role: String,
    pub profile: Option<String>,
    pub task: String,
    /// The report its burst wrote, as a path on its host.
    pub report: Option<String>,
    pub prs: Vec<ArchivedPr>,
    /// When it closed, as the engine's ISO string.
    pub closed_at: String,
    /// Whether the inventory records a transcript or saved scrollback. Paths stay on the owner.
    pub transcript: bool,
    pub screen: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ArchivedReport {
    pub path: String,
    pub text: String,
    pub truncated: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ArchivedPr {
    /// `owner/name`: two repositories' PRs can share a number.
    pub repo: String,
    pub n: u64,
    pub url: String,
    pub state: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Message {
    pub id: String,
    pub role: String,
    pub text: String,
    /// `ChatMessage.sender`: who typed a user turn when it was not the person. Null when absent.
    pub sender: Value,
    pub tool: Option<Tool>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TranscriptPage {
    pub records: Vec<Value>,
    /// Where `records` starts in the whole conversation (`TranscriptSlice.start`).
    pub start: usize,
    pub whole: bool,
}

/// What the view applies, in order. Stale replies never become one.
#[derive(Clone, Debug, PartialEq)]
pub enum Update {
    Connection {
        host: String,
        status: Option<ConnectionStatus>,
    },
    ConnectionInventory(connections::Inventory),
    /// What this Mac says about the local owner was read: [`transport::Client::owner_found`].
    OwnerFound,
    PeerSetupReply {
        host: String,
        selector: connections::Selector,
        id: u64,
        rows: Option<Vec<connections::setup::Item>>,
    },
    ConnectionReply {
        id: u64,
        outcome: connections::editing::Outcome,
    },
    /// The local owner added, removed, or changed a peer's exact committed generation.
    PeerTopology {
        host: String,
        status: Option<ConnectionStatus>,
    },
    Host {
        host: String,
        status: HostStatus,
    },
    Sessions {
        host: String,
        sessions: Vec<SessionRow>,
    },
    Workers {
        host: String,
        session: String,
        rows: Rows,
    },
    RetireBatchBoard {
        host: String,
        session: String,
        batch: u64,
        step: usize,
        epoch: Option<String>,
    },
    ComposerCommands {
        scope: Scope,
        commands: Vec<composer::Command>,
    },
    ComposerModels {
        scope: Scope,
        models: Option<composer::Models>,
    },
    Transcript {
        target: Target,
        messages: Vec<Message>,
        page: TranscriptPage,
    },
    ArchiveTranscript {
        target: Target,
        generation: u64,
        messages: Vec<Message>,
    },
    ArchiveReport {
        target: Target,
        path: String,
        generation: u64,
        /// The report preview supports text. A well-formed image answer has no text preview.
        report: Option<ArchivedReport>,
    },
    Session {
        target: Target,
        details: Value,
    },
    FileLookup {
        target: Target,
        generation: u64,
        paths: Vec<Option<String>>,
    },
    LiveFile {
        target: Target,
        generation: u64,
        path: String,
        content: Option<(String, bool)>,
    },
    /// The last [`SCREEN_LINES`] lines of the selected worker's terminal.
    Screen {
        target: Target,
        text: String,
    },
    /// What the selected worker asks and writes now.
    Live {
        target: Target,
        live: block_live::BlockLive,
    },
    Failed {
        host: String,
        read: Read,
        code: String,
    },
    /// The owner's own reason for the failed burst check just before it. For display only and
    /// never logged: it can quote private input.
    BurstCheckSaid {
        host: String,
        session: String,
        spec: BurstSpec,
        said: String,
    },
    /// A dry run bound to its original host, effort and action.
    Preview {
        host: String,
        session: String,
        block: Option<String>,
        action: &'static str,
        finished_only: bool,
        lines: Vec<String>,
        resources: Vec<PreviewResource>,
    },
    BurstProfiles {
        host: String,
        session: String,
        profiles: Vec<BurstProfile>,
    },
    BurstChecked {
        host: String,
        session: String,
        spec: BurstSpec,
        checked: BurstCheck,
    },
    /// The engine's `BlockDiff` for the selected worker, asked with `recorded`.
    Diff {
        target: Target,
        recorded: bool,
        diff: Value,
    },
    /// `session`'s closed blocks on `host`, newest first.
    Archived {
        host: String,
        session: String,
        blocks: Vec<ArchivedBlock>,
    },
    /// A write or receipt lookup was answered or lost: [`Reads::submissions`] changed.
    Submissions,
    /// A settings or project setup call for `session` was answered, refused or lost.
    /// `id` grows with each call on a host (0 for a call refused before it was sent), so the
    /// newer of two answers about the same thing can be told apart.
    Config {
        host: String,
        session: String,
        id: u64,
        reply: config::Reply,
    },
    /// Some client saved settings or a project's setup on `host`: read them again.
    ConfigChanged {
        host: String,
    },
}

#[derive(Default)]
struct Link {
    status: HostStatus,
    /// The id of the unanswered discovery ping.
    ping: Option<u64>,
    /// The process and build that answered it, for this Mac's own engine.
    owner: Option<identity::Owner>,
    /// Digest of the authenticated peer route. Only receipt reads may outlive its epoch.
    project_owner: Option<String>,
    /// 0 is the legacy flat dialect.
    version: u8,
    operations: Vec<String>,
    app_audience: bool,
    /// Negotiated owner-side conditional exact-retirement contract.
    upkeep_finished_only: bool,
    /// The host's upkeep takes one exact worker. A peer's bridge says so; an older one does not.
    exact_upkeep: bool,
    /// The owner's `sendRefusals`: a `block.send` it fails was not sent.
    send_refusals: bool,
    archive_transcript_scope: bool,
    peer_setup: Option<bool>,
    peer_setup_read: Option<(u64, connections::Selector)>,
    /// The discovery ping identifies the live peer for report, folder and project requests.
    epoch: u64,
    rex_up: bool,
    /// Invalidates a Run still waiting for its durable receipt when this link goes away.
    run_epoch: u64,
    /// Never reset, so a reply from an earlier connection matches nothing.
    last_id: u64,
    pending: HashMap<u64, (Read, u64)>,
    /// When [`Reads::tick`] first saw each pending read.
    since: HashMap<u64, f64>,
    /// The newest request for each thing: an older reply for it is dropped.
    latest: HashMap<Read, u64>,
    boards: HashMap<String, Board>,
    list: List,
    /// Owner selectors which cannot identify a single Board. Retained until a later inventory
    /// names a canonical selector again. No read or new write can route through one.
    ambiguous: HashSet<String>,
    /// Unanswered writes and receipt lookups.
    writes: HashMap<u64, writes::Flight>,
    /// Unanswered settings and project setup calls.
    config: HashMap<u64, config::Pending>,
    /// New refreshes supersede earlier local inventory reads.
    connection_inventory: Option<u64>,
    connection_edit: Option<(u64, connections::editing::Scope)>,
}

/// The host's list of efforts, kept current as `sharedLoad` keeps the renderer's: summaries
/// replace their own row, and at most one more read waits behind the one in flight.
#[derive(Default)]
struct List {
    /// The rows last answered, with later summaries applied. `None` until the first answer.
    rows: Option<Vec<Value>>,
    /// Summaries that arrived while a read runs: its answer may have been computed before them.
    during: Vec<Value>,
    /// Asked for again while a read runs.
    again: bool,
    /// Why the last read did not give a whole list. The rows stay what they were.
    error: Option<String>,
    /// The owner said its sessions changed (or a person asked), so plain Boards are read again too.
    plain: bool,
    /// A Rex session changed: [`Reads::take_unsettled`].
    unsettled: bool,
    /// The first read failed, so nothing is listed yet: [`Reads::tick`] asks again.
    retry: timing::Retry,
    /// Live sessions whose Board was asked for from this list.
    live: HashSet<String>,
}

/// `patchSummaries`: the row of the same name gives way to `summary`, else it is added.
fn patch_summary(rows: &mut Vec<Value>, summary: Value) {
    match rows.iter_mut().find(|row| row["name"] == summary["name"]) {
        Some(row) => *row = summary,
        None => rows.push(summary),
    }
}

/// A Rex block ID accepted by the desktop and the owner.
pub(crate) fn valid_block_id(id: &str) -> bool {
    id.strip_prefix("block:").is_some_and(|suffix| {
        (1..=64).contains(&suffix.len())
            && suffix
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    })
}

/// An upkeep resource ID or fingerprint (SHA-256 hex).
pub(crate) fn valid_fingerprint(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
}

/// The desktop keeps the last 400 lines of a screen.
pub const SCREEN_LINES: usize = 400;

/// Every host's link and the selection they read for.
#[derive(Default)]
pub struct Reads {
    links: HashMap<String, Link>,
    /// A replaced peer can have the same name. Its discovery ping must identify a
    /// new owner even if removal and reconnection happen within one UI poll.
    retired_request_id: u64,
    selection: Option<Target>,
    conversation: Option<conversation::Held>,
    composer_scope: Option<Scope>,
    inspected: Option<(Target, Read)>,
    /// Bumped on every selection, and captured by each request as it starts.
    generation: u64,
    tail: timing::Tail,
    /// A change `tail` told of was read: [`Reads::take_followed`].
    followed: bool,
    /// As `tail`, for what the open worker asks and writes now ([`block_live`]).
    live: timing::Tail,
    outgoing: Vec<(String, String)>,
    journal: Option<recovery::Journal>,
    held: Vec<writes::Held>,
    local_run_owner: Option<String>,
}

impl Reads {
    /// Reads the host's list again, and with it each plain session's Board, which no summary
    /// speaks for.
    pub fn refresh_portfolio(&mut self, host: &str) -> Vec<Update> {
        if let Some(link) = self.links.get_mut(host) {
            link.list.plain = true;
        }
        self.read_portfolio(host)
    }

    /// One list read at a time, and one more when asked meanwhile.
    fn read_portfolio(&mut self, host: &str) -> Vec<Update> {
        if let Some(link) = self.links.get_mut(host)
            && link
                .latest
                .get(&Read::Portfolio)
                .is_some_and(|id| link.pending.contains_key(id))
        {
            link.list.again = true;
            return vec![];
        }
        let refused = self.request(host, Read::Portfolio);
        if let (Some(Update::Failed { code, .. }), Some(link)) =
            (&refused, self.links.get_mut(host))
        {
            link.list.error = Some(code.clone());
        }
        refused.into_iter().collect()
    }

    /// Whether `session`'s Board, rather than its summary, says what it needs.
    pub fn has_board(&self, host: &str, session: &str) -> bool {
        self.links
            .get(host)
            .is_some_and(|link| link.has_board(session))
    }

    /// Why `host`'s list may be out of date: its last read failed, or left out efforts.
    pub fn list_error(&self, host: &str) -> Option<&str> {
        self.links.get(host)?.list.error.as_deref()
    }

    /// Whether [`Reads::tick`] read a change of the open conversation since the last call. That
    /// read's answer brings the next call, so what else follows the worker keeps its pace.
    pub fn take_followed(&mut self) -> bool {
        std::mem::take(&mut self.followed)
    }

    /// Hosts whose Rex sessions changed since the last call. Rex tells the client before the
    /// engine has listed its sessions again, so the caller lets that settle, then refreshes.
    pub fn take_unsettled(&mut self) -> Vec<String> {
        self.links
            .iter_mut()
            .filter_map(|(host, link)| {
                std::mem::take(&mut link.list.unsettled).then(|| host.clone())
            })
            .collect()
    }

    pub fn new(hosts: impl IntoIterator<Item = String>) -> Self {
        let links: HashMap<_, _> = hosts.into_iter().map(|h| (h, Link::default())).collect();
        let local_run_owner = links
            .contains_key("local")
            .then(run_window::local_owner)
            .flatten();
        Self {
            links,
            local_run_owner,
            ..Self::default()
        }
    }

    /// Lines to write, as `(host, json)`.
    pub fn take_outgoing(&mut self) -> Vec<(String, String)> {
        std::mem::take(&mut self.outgoing)
    }

    /// An unknown host, or one that cannot answer, is sent nothing: never another host's namesake.
    pub fn select(&mut self, target: Target) -> Vec<Update> {
        if self.selection.as_ref() != Some(&target) {
            self.inspect_session(None, false);
        }
        self.generation += 1;
        self.composer_scope = None;
        let mut updates: Vec<_> = self.leave_conversation(&target).into_iter().collect();
        self.selection = Some(target);
        updates.extend(self.load_selection());
        updates.extend(self.read_inspected());
        updates
    }

    /// Only the visible Session surface owns this read. Dropping it retires its pending ID,
    /// even if the same worker's inspector is reopened before the reply.
    pub fn inspect_session(&mut self, target: Option<&Target>, refresh: bool) -> Vec<Update> {
        let target = target.filter(|target| Some(*target) == self.selection.as_ref());
        if self.inspected.as_ref().map(|(target, _)| target) != target {
            if let Some((target, read)) = self.inspected.take()
                && let Some(link) = self.links.get_mut(&target.host)
                && let Some(id) = link.latest.remove(&read)
            {
                link.pending.remove(&id);
            }
            let Some(target) = target else { return vec![] };
            let Some(block) = target.worker.clone() else {
                return vec![];
            };
            self.inspected = Some((
                target.clone(),
                Read::Session {
                    session: target.session.clone(),
                    block,
                },
            ));
        } else if !refresh {
            return vec![];
        }
        self.read_inspected()
    }

    fn read_inspected(&mut self) -> Vec<Update> {
        let Some((target, read)) = self.inspected.clone() else {
            return vec![];
        };
        self.request(&target.host, read).into_iter().collect()
    }

    pub fn refresh_board(&mut self, target: &Target) -> Vec<Update> {
        let read = Read::Board {
            session: target.session.clone(),
        };
        if !self
            .links
            .get(&target.host)
            .is_some_and(|link| link.status == HostStatus::Ready)
        {
            return vec![failed(&target.host, read, "unavailable")];
        }
        self.request(&target.host, read).into_iter().collect()
    }

    fn read_connections(&mut self) {
        if !self.offers("local", connections::READ) {
            return;
        }
        let link = self
            .links
            .get_mut("local")
            .expect("offers found the local owner");
        link.last_id += 1;
        link.connection_inventory = Some(link.last_id);
        let frame = link.frame(link.last_id, connections::READ, &json!({}));
        self.outgoing.push(("local".into(), frame.to_string()));
    }

    pub fn retire_batch_board(&mut self, target: &Target, batch: u64, step: usize) -> Vec<Update> {
        let read = Read::RetireBatchBoard {
            session: target.session.clone(),
            batch,
            step,
        };
        if !self
            .links
            .get(&target.host)
            .is_some_and(|link| link.status == HostStatus::Ready)
        {
            return vec![failed(&target.host, read, "unavailable")];
        }
        self.request(&target.host, read).into_iter().collect()
    }

    pub fn board_epoch(&self, target: &Target) -> Option<&str> {
        self.links
            .get(&target.host)?
            .boards
            .get(&target.session)?
            .epoch()
    }

    pub fn line(&mut self, host: &str, line: &str) -> Vec<Update> {
        let Ok(mut frame) = serde_json::from_str::<Value>(line) else {
            return vec![];
        };
        if let Some(id) = frame["id"].as_u64() {
            if self.write_frame(host, id, &frame) {
                return vec![Update::Submissions];
            }
            if let Some(update) = self.config_frame(host, id, &frame) {
                return vec![update];
            }
        }
        let Some(link) = self.links.get_mut(host) else {
            return vec![];
        };
        if host == "local"
            && link
                .connection_edit
                .as_ref()
                .is_some_and(|(id, _)| frame["id"].as_u64() == Some(*id))
        {
            let (id, scope) = link.connection_edit.take().expect("matched request");
            return vec![Update::ConnectionReply {
                id,
                outcome: scope.outcome(&frame["result"]),
            }];
        }
        if host == "local"
            && link.connection_inventory.is_some()
            && frame["id"].as_u64() == link.connection_inventory
        {
            link.connection_inventory = None;
            return vec![Update::ConnectionInventory(
                connections::Inventory::parse(&frame["result"])
                    .unwrap_or(connections::Inventory::Unavailable),
            )];
        }
        if host != "local"
            && link
                .peer_setup_read
                .as_ref()
                .is_some_and(|(id, _)| frame["id"].as_u64() == Some(*id))
        {
            let (id, selector) = link
                .peer_setup_read
                .take()
                .expect("matched private setup read");
            return vec![Update::PeerSetupReply {
                host: host.into(),
                selector,
                id,
                rows: connections::setup::rows(&frame["result"]),
            }];
        }
        if host != "local"
            && let Some(status) = frame.get("connectionStatus")
        {
            return ConnectionStatus::parse(status)
                .map(|status| Update::Connection {
                    host: host.into(),
                    status: Some(status),
                })
                .into_iter()
                .collect();
        }
        if let Some(rex) = frame["link"].as_str() {
            return self.rex_link(host, &frame, rex == "up");
        }
        if let Some(event) = frame.get("event") {
            return self.event(host, event);
        }
        if let Some(patch) = frame.get("patch") {
            return self.patch(host, patch);
        }
        let Some(id) = frame["id"].as_u64() else {
            return vec![];
        };
        if link.ping == Some(id) {
            return self.negotiate(host, &frame["result"]);
        }
        let Some((read, generation)) = link.pending.remove(&id) else {
            return vec![];
        };
        if !link.current(&read, id, generation, self.generation) {
            return vec![];
        }
        if matches!(
            read,
            Read::ArchiveTranscript { .. }
                | Read::EarlierTranscript { .. }
                | Read::ArchiveReport { .. }
                | Read::FileLookup { .. }
                | Read::LiveFile { .. }
        ) {
            link.latest.remove(&read);
        }
        if let Read::RetireBatchBoard {
            session,
            batch,
            step,
        } = &read
        {
            link.latest.remove(&read);
            let board = link.boards.get_mut(session).expect("a Board was requested");
            if let Some(code) = frame["code"].as_str() {
                return vec![failed(host, read.clone(), code)];
            }
            let home = frame["result"].take();
            let unchanged = board.matches_snapshot(&home);
            let mut updates = match board.snapshot(session, home, link.version == 0) {
                Ok(Some(rows)) => vec![workers_update(host, session, rows)],
                Ok(None) if unchanged => vec![],
                _ => return vec![failed(host, read.clone(), "stale_or_invalid_board")],
            };
            updates.push(Update::RetireBatchBoard {
                host: host.into(),
                session: session.clone(),
                batch: *batch,
                step: *step,
                epoch: board.epoch().map(str::to_owned),
            });
            return updates;
        }
        if read == Read::Portfolio {
            return self.portfolio_reply(host, &mut frame);
        }
        if let Read::Board { session } = &read {
            let board = link.boards.get_mut(session).expect("a Board was requested");
            let update = if let Some(code) = frame["code"].as_str() {
                Some(failed(host, read.clone(), code))
            } else {
                match board.snapshot(session, frame["result"].take(), link.version == 0) {
                    Ok(rows) => rows.map(|rows| workers_update(host, session, rows)),
                    Err(()) => Some(failed(host, read.clone(), "invalid_result")),
                }
            };
            let mut updates: Vec<_> = update.into_iter().collect();
            if board.take_follow_up() {
                updates.extend(self.request(host, read));
            }
            return updates;
        }
        let target = match &read {
            Read::Session { session, block }
            | Read::Screen { session, block }
            | Read::Live { session, block }
            | Read::Diff { session, block, .. } => Some(Target::worker(host, session, block)),
            _ => None,
        };
        let tail = matches!(read, Read::Transcript { .. });
        if let Some(code) = frame["code"].as_str() {
            if tail {
                self.tail.failed();
            } else if matches!(read, Read::Live { .. }) {
                self.live.failed();
            }
            let said = match (&read, frame["error"].as_str().and_then(recovery::sentence)) {
                (Read::BurstCheck { session, spec }, Some(said)) => Some(Update::BurstCheckSaid {
                    host: host.into(),
                    session: session.clone(),
                    spec: spec.clone(),
                    said,
                }),
                _ => None,
            };
            return std::iter::once(failed(host, read, code))
                .chain(said)
                .collect();
        }
        if matches!(read, Read::Live { .. }) {
            self.live.answered();
        }
        if tail || matches!(read, Read::EarlierTranscript { .. }) {
            return self.conversation_reply(host, read, &frame["result"]);
        }
        if matches!(read, Read::ComposerCommands(_) | Read::ComposerModels(_))
            && frame.get("result").is_none()
        {
            return vec![failed(host, read, "invalid_result")];
        }
        let result = &frame["result"];
        // `diffActions.ts`: a block the effort does not have is a failure, not an empty diff.
        if matches!(read, Read::Diff { .. }) && result["reason"] == "block_unavailable" {
            return vec![failed(host, read, "block_unavailable")];
        }
        let update = match &read {
            Read::ComposerCommands(scope) => {
                composer::commands(result).map(|commands| Update::ComposerCommands {
                    scope: scope.clone(),
                    commands,
                })
            }
            Read::ComposerModels(scope) => {
                composer::models(result).map(|models| Update::ComposerModels {
                    scope: scope.clone(),
                    models,
                })
            }
            Read::Portfolio | Read::Board { .. } | Read::RetireBatchBoard { .. } => {
                unreachable!("list and Board replies are reconciled above")
            }
            Read::Preview {
                session,
                block,
                action,
                finished_only,
            } => {
                let dry = if *action == "doctor" {
                    diagnosis(result).map(|lines| (lines, vec![]))
                } else {
                    preview(result)
                };
                dry.map(|(lines, resources)| Update::Preview {
                    host: host.into(),
                    session: session.clone(),
                    block: block.clone(),
                    action,
                    finished_only: *finished_only,
                    lines,
                    resources,
                })
            }
            Read::Profiles { session } => {
                burst_profiles(result).map(|profiles| Update::BurstProfiles {
                    host: host.into(),
                    session: session.clone(),
                    profiles,
                })
            }
            Read::BurstCheck { session, spec } => {
                burst::parse(result).map(|checked| Update::BurstChecked {
                    host: host.into(),
                    session: session.clone(),
                    spec: spec.clone(),
                    checked,
                })
            }
            Read::Transcript { .. } | Read::EarlierTranscript { .. } => {
                unreachable!("conversation replies are joined above")
            }
            Read::ArchiveTranscript { target, generation } => {
                messages(result).map(|messages| Update::ArchiveTranscript {
                    target: target.clone(),
                    generation: *generation,
                    messages,
                })
            }
            Read::ArchiveReport {
                target,
                path,
                generation,
            } => {
                let canonical = result["path"]
                    .as_str()
                    .filter(|p| p.starts_with('/') && !p.contains('\0'));
                let report = match (result["kind"].as_str(), canonical) {
                    (Some("image"), Some(_)) => Some(None),
                    (Some("text"), Some(canonical)) => result["text"]
                        .as_str()
                        .filter(|text| text.len() <= 3 * (1 << 20))
                        .zip(result["truncated"].as_bool())
                        .map(|(text, truncated)| {
                            Some(ArchivedReport {
                                path: canonical.to_owned(),
                                text: text.to_owned(),
                                truncated,
                            })
                        }),
                    _ => None,
                };
                report.map(|report| Update::ArchiveReport {
                    target: target.clone(),
                    path: path.clone(),
                    generation: *generation,
                    report,
                })
            }
            Read::Session { .. } => frame
                .get("result")
                .filter(|result| {
                    result.is_null()
                        || (matches!(
                            result["harness"].as_str(),
                            Some("claude" | "codex" | "opencode")
                        ) && ["tokens", "compactions", "subagents"]
                            .into_iter()
                            .all(|key| result[key].is_array()))
                })
                .zip(target)
                .map(|(details, target)| Update::Session {
                    target,
                    details: details.clone(),
                }),
            Read::FileLookup {
                target,
                paths,
                generation,
            } => result
                .as_array()
                .filter(|files| files.len() == paths.len())
                .and_then(|files| {
                    let paths = files
                        .iter()
                        .map(|item| {
                            if item.is_null() {
                                Some(None)
                            } else {
                                canonical_file_path(item).map(Some)
                            }
                        })
                        .collect::<Option<Vec<_>>>()?;
                    Some(Update::FileLookup {
                        target: target.clone(),
                        generation: *generation,
                        paths,
                    })
                }),
            Read::LiveFile {
                target,
                path,
                generation,
            } => {
                let canonical = canonical_file_path(&result["path"]);
                if canonical.as_deref() != Some(path) {
                    None
                } else {
                    match result["kind"].as_str() {
                        Some("text") => result["text"]
                            .as_str()
                            .filter(|text| text.len() <= 3 * (1 << 20))
                            .zip(result["truncated"].as_bool())
                            .map(|(text, truncated)| Update::LiveFile {
                                target: target.clone(),
                                generation: *generation,
                                path: path.clone(),
                                content: Some((text.to_owned(), truncated)),
                            }),
                        Some("image") => Some(Update::LiveFile {
                            target: target.clone(),
                            generation: *generation,
                            path: path.clone(),
                            content: None,
                        }),
                        _ => None,
                    }
                }
            }
            Read::Diff { recorded, .. } => {
                diff(result).zip(target).map(|(diff, target)| Update::Diff {
                    target,
                    recorded: *recorded,
                    diff,
                })
            }
            Read::Archived { session } => archived(result).map(|blocks| Update::Archived {
                host: host.into(),
                session: session.clone(),
                blocks,
            }),
            Read::Live { .. } => block_live::parse(result)
                .zip(target)
                .map(|(live, target)| Update::Live { target, live }),
            Read::Screen { .. } => result.as_str().zip(target).map(|(text, target)| {
                let lines: Vec<&str> = text.split('\n').collect();
                let tail = lines[lines.len().saturating_sub(SCREEN_LINES)..].join("\n");
                Update::Screen { target, text: tail }
            }),
        };
        let Some(update) = update else {
            return vec![failed(host, read, "invalid_result")];
        };
        vec![update]
    }

    fn portfolio_reply(&mut self, host: &str, frame: &mut Value) -> Vec<Update> {
        let list = &mut self
            .links
            .get_mut(host)
            .expect("caller found the host")
            .list;
        let again = std::mem::take(&mut list.again);
        let during = std::mem::take(&mut list.during);
        let mut updates = if let Some(code) = frame["code"].as_str() {
            list.error = Some(code.into());
            list.retry.failed(list.rows.is_none());
            vec![failed(host, Read::Portfolio, code)]
        } else if let Value::Array(mut rows) = frame["result"].take()
            && sessions(&rows).is_some()
        {
            for summary in during {
                patch_summary(&mut rows, summary);
            }
            list.rows = Some(rows);
            list.error = None;
            list.retry = timing::Retry::default();
            // A read still to come answers for the sessions that changed meanwhile.
            let plain = !again && std::mem::take(&mut list.plain);
            self.listed(host, true, plain)
        } else {
            list.error = Some("invalid_result".into());
            list.retry.failed(list.rows.is_none());
            vec![failed(host, Read::Portfolio, "invalid_result")]
        };
        if again {
            updates.extend(self.read_portfolio(host));
        }
        updates
    }

    /// Applies one effort's summary to the list. A name the list does not have is read as well:
    /// it can be another effort's new name, and only the owner's list drops the old one.
    fn summary(&mut self, host: &str, summary: &Value) -> Vec<Update> {
        let link = self.links.get_mut(host).expect("caller found the host");
        if sessions(std::slice::from_ref(summary)).is_none() {
            return self.read_portfolio(host);
        }
        if link
            .latest
            .get(&Read::Portfolio)
            .is_some_and(|id| link.pending.contains_key(id))
        {
            patch_summary(&mut link.list.during, summary.clone());
            if link.list.rows.is_none() {
                return vec![];
            }
        }
        let Some(rows) = &mut link.list.rows else {
            return self.read_portfolio(host); // The first read failed.
        };
        let known = rows.iter().any(|row| row["name"] == summary["name"]);
        patch_summary(rows, summary.clone());
        let mut updates = self.listed(host, false, false);
        if !known {
            updates.extend(self.read_portfolio(host));
        }
        updates
    }

    /// The host's list as it is now, with the Board reads it calls for: `answered` when the owner
    /// has just sent all of it, `plain` when each plain session's Board is to be read again.
    fn listed(&mut self, host: &str, answered: bool, plain: bool) -> Vec<Update> {
        let Some((sessions, ambiguous_inventory)) = self
            .links
            .get(host)
            .and_then(|link| sessions(link.list.rows.as_ref()?))
        else {
            return vec![];
        };
        let mut updates = vec![];
        let doubled = !ambiguous_inventory.is_empty();
        let recovered = self
            .selection
            .as_ref()
            .filter(|t| {
                t.host == host
                    && self.links[host].ambiguous.contains(&t.session)
                    && sessions.iter().any(|row| row.id == t.session && row.live)
            })
            .cloned();
        let blocked = {
            let link = self.links.get_mut(host).expect("caller found the host");
            // A selector is usable again only when an owner inventory actually lists its
            // canonical row. Merely omitting a previously ambiguous row is not evidence.
            let before = link.ambiguous.clone();
            link.ambiguous
                .retain(|id| !sessions.iter().any(|row| row.id == *id));
            link.ambiguous.extend(ambiguous_inventory);
            link.boards.retain(|id, _| !link.ambiguous.contains(id));
            let mut pending_ids = HashSet::new();
            link.pending.retain(|id, (read, _)| {
                if read.session().is_some_and(|s| link.ambiguous.contains(s)) {
                    pending_ids.insert(*id);
                    false
                } else {
                    true
                }
            });
            link.latest
                .retain(|read, _| !read.session().is_some_and(|s| link.ambiguous.contains(s)));
            // Replies to already dispatched reads cannot update the Board, and reads not
            // yet handed to the transport are no longer dispatched at all.
            self.outgoing.retain(|(on, line)| {
                on != host
                    || !serde_json::from_str::<Value>(line)
                        .ok()
                        .and_then(|frame| frame["id"].as_u64())
                        .is_some_and(|id| pending_ids.contains(&id))
            });
            // A selector stays blocked until the owner lists it again, but only a list that
            // repeats a name now is one a person can act on.
            if doubled {
                link.list.error = Some("ambiguous_session".into());
            } else if link.list.error.as_deref() == Some("ambiguous_session") {
                link.list.error = None;
            }
            if link.ambiguous.is_empty() || (!answered && link.ambiguous == before) {
                HashSet::new()
            } else {
                link.ambiguous.clone()
            }
        };
        if !blocked.is_empty() {
            if doubled {
                eprintln!(
                    "Effort owner {host} returned ambiguous session selectors; those rows were omitted."
                );
                updates.push(failed(host, Read::Portfolio, "ambiguous_session"));
            }
            let mut selectors: Vec<_> = blocked.iter().collect();
            selectors.sort();
            updates.extend(selectors.into_iter().map(|id| {
                failed(
                    host,
                    Read::Board {
                        session: id.clone(),
                    },
                    "ambiguous_session",
                )
            }));
            if self.refuse_ambiguous_held(host, &blocked) {
                updates.push(Update::Submissions);
            }
        }
        let live = sessions.iter().filter(|s| s.live);
        let link = self.links.get_mut(host).expect("caller found the host");
        let before = std::mem::replace(&mut link.list.live, live.map(|s| s.id.clone()).collect());
        for session in sessions.iter().filter(|s| s.live) {
            // The engine patches an effort's Board, but observes a plain session's only when it is
            // read; and one that could not be read has nothing to patch.
            let known = before.contains(&session.id);
            if known && !(answered && self.links[host].wants_board(session, plain)) {
                continue;
            }
            // A selection read can finish before the inventory mounts this session.
            if !known
                && let Some(rows) = self.links[host]
                    .boards
                    .get(&session.id)
                    .and_then(Board::workers)
            {
                updates.push(workers_update(host, &session.id, rows));
            }
            let board = Read::Board {
                session: session.id.clone(),
            };
            updates.extend(self.request(host, board));
        }
        if let Some(Target {
            session,
            worker: Some(block),
            ..
        }) = recovered
        {
            updates.extend(self.request(host, Read::Transcript { session, block }));
        }
        updates.insert(
            0,
            Update::Sessions {
                host: host.into(),
                sessions,
            },
        );
        updates
    }

    /// The host's relay ended. Its pending reads are lost and are not replayed; the next
    /// greeting negotiates again and reads afresh.
    pub fn closed(&mut self, host: &str) -> Vec<Update> {
        let Some(link) = self.links.get_mut(host) else {
            return vec![];
        };
        link.ping = None;
        link.owner = None;
        link.run_epoch = link.run_epoch.wrapping_add(1);
        link.connection_inventory = None;
        link.project_owner = None;
        link.operations.clear();
        link.archive_transcript_scope = false;
        let setup = link.peer_setup_read.take();
        for board in link.boards.values_mut() {
            board.disconnected(Disconnect::Relay);
        }
        let mut updates = link.fail(host, "disconnected", self.generation, |_| true);
        if let Some((id, _)) = link.connection_edit.take() {
            updates.push(Update::ConnectionReply {
                id,
                outcome: connections::editing::Outcome::Unconfirmed,
            });
        }
        if let Some((id, selector)) = setup {
            updates.push(Update::PeerSetupReply {
                host: host.into(),
                selector,
                id,
                rows: None,
            });
        }
        link.latest.clear();
        link.list = List::default();
        updates.extend(set_status(link, host, HostStatus::Disconnected));
        if self.lose_writes(host, false) {
            updates.push(Update::Submissions);
        }
        updates.extend(self.lose_config(host));
        updates
    }

    /// Retire the entire host link, including calls that are still waiting for the journal.
    fn retire_peer(&mut self, host: &str) -> Vec<Update> {
        let mut updates = self.closed(host);
        if let Some(link) = self.links.remove(host) {
            self.retired_request_id = self.retired_request_id.max(link.last_id);
        }
        self.outgoing.retain(|(owner, _)| owner != host);
        self.forget_conversation(host);
        if self.refuse_undispatched(host) {
            updates.push(Update::Submissions);
        }
        updates
    }

    fn rex_link(&mut self, host: &str, frame: &Value, up: bool) -> Vec<Update> {
        let link = self.links.get_mut(host).expect("caller found the host");
        if frame["engine"] != "typescript" || frame["version"].as_u64().is_some_and(|v| v != 1) {
            return set_status(link, host, HostStatus::Unsupported)
                .into_iter()
                .collect();
        }
        link.rex_up = up;
        match link.status {
            HostStatus::Disconnected if link.ping.is_none() => {
                link.last_id += 1;
                link.ping = Some(link.last_id);
                let ping = json!({"id": link.last_id, "op": "ping"}).to_string();
                self.outgoing.push((host.into(), ping));
                vec![]
            }
            HostStatus::Ready if !up => {
                link.run_epoch = link.run_epoch.wrapping_add(1);
                // Rex-dependent reads in flight can no longer be answered.
                for board in link.boards.values_mut() {
                    board.disconnected(Disconnect::Rex);
                }
                let mut updates = link.fail(host, "unavailable", self.generation, |read| {
                    !matches!(
                        read,
                        Read::Transcript { .. }
                            | Read::EarlierTranscript { .. }
                            | Read::ArchiveTranscript { .. }
                            | Read::ArchiveReport { .. }
                            | Read::Session { .. }
                            | Read::Live { .. }
                            | Read::Diff { .. }
                    )
                });
                link.list = List::default();
                updates.extend(set_status(link, host, HostStatus::RexDown));
                if self.lose_writes(host, true) {
                    updates.push(Update::Submissions);
                }
                updates
            }
            HostStatus::RexDown if up => self.ready(host),
            _ => vec![],
        }
    }

    fn negotiate(&mut self, host: &str, result: &Value) -> Vec<Update> {
        let link = self.links.get_mut(host).expect("caller found the host");
        link.project_owner = None;
        link.upkeep_finished_only = false;
        link.exact_upkeep = host == "local" || result["exactUpkeep"] == true;
        link.send_refusals = false;
        link.epoch = link.ping.take().expect("only a discovery ping negotiates");
        link.owner = (host == "local").then(|| identity::Owner::reported(result));
        let protocol = &result["protocol"];
        let operations = protocol["operations"].as_array().and_then(|ops| {
            ops.iter()
                .map(|op| op.as_str().map(str::to_owned))
                .collect::<Option<Vec<_>>>()
        });
        match (result["runtime"] == "typescript", protocol.is_null()) {
            (true, true) => {
                link.version = 0;
                link.operations = ["portfolio", "board"].map(str::to_owned).to_vec();
                link.app_audience = false;
                link.archive_transcript_scope = false;
                link.peer_setup = Some(false);
            }
            (true, false) if protocol["version"] == 1 && operations.is_some() => {
                link.version = 1;
                link.archive_transcript_scope =
                    host == "local" || result["archiveTranscriptScope"] == true;
                link.operations = operations.unwrap_or_default();
                link.upkeep_finished_only = protocol["upkeepFinishedOnly"] == true;
                link.send_refusals = protocol["sendRefusals"] == true;
                link.peer_setup = Some(host != "local" && result["peerSetupStatus"] == true);
                link.app_audience = protocol["audiences"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|v| v == "app"));
            }
            _ => {
                link.peer_setup = Some(false);
                return set_status(link, host, HostStatus::Unsupported)
                    .into_iter()
                    .collect();
            }
        }
        if host != "local" {
            // Never infer launch authority from the generic engine method list.
            const PROJECT: [&str; 3] = [
                "project.inspect",
                "project.lead.open",
                "provisioning.lookup",
            ];
            if link.version == 1
                && PROJECT
                    .iter()
                    .chain([&"desktop.folders"])
                    .all(|name| link.operations.iter().any(|op| op == name))
            {
                link.project_owner = result["projectOwner"]
                    .as_str()
                    .filter(|id| {
                        id.len() == 64
                            && id
                                .bytes()
                                .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
                    })
                    .map(str::to_owned);
            }
            if link.project_owner.is_none() {
                link.operations.retain(|op| !PROJECT.contains(&op.as_str()));
            }
        }
        if link.rex_up {
            self.ready(host)
        } else {
            let mut updates: Vec<_> = set_status(link, host, HostStatus::RexDown)
                .into_iter()
                .collect();
            updates.extend(self.load_selection_on(host));
            updates
        }
    }

    fn ready(&mut self, host: &str) -> Vec<Update> {
        let link = self.links.get_mut(host).expect("caller found the host");
        let mut updates: Vec<_> = set_status(link, host, HostStatus::Ready)
            .into_iter()
            .collect();
        updates.extend(self.refresh_portfolio(host));
        updates.extend(self.load_selection_on(host));
        updates
    }

    fn patch(&mut self, host: &str, frame: &Value) -> Vec<Update> {
        let link = self.links.get_mut(host).expect("caller found the host");
        if link.status != HostStatus::Ready {
            return vec![];
        }
        let Some(effort) = frame["effort"]
            .as_str()
            .or_else(|| frame["summary"]["name"].as_str())
        else {
            return vec![];
        };
        let mut updates = if frame["summary"].is_object() {
            self.summary(host, &frame["summary"])
        } else if link
            .list
            .rows
            .as_ref()
            .is_some_and(|rows| !rows.iter().any(|row| row["name"] == effort))
        {
            self.read_portfolio(host)
        } else {
            vec![]
        };
        let link = self.links.get_mut(host).expect("caller found the host");
        let Some(board) = link.boards.get_mut(effort) else {
            return updates; // Portfolio or selection will request the initial snapshot.
        };
        match board.patch(effort, frame) {
            Patch::Ignored | Patch::Applied(None) => {}
            Patch::Applied(Some(rows)) => updates.push(workers_update(host, effort, rows)),
            Patch::Refresh(watermark) => {
                let read = Read::Board {
                    session: effort.into(),
                };
                if link
                    .latest
                    .get(&read)
                    .is_some_and(|id| link.pending.contains_key(id))
                {
                    board.defer(watermark);
                } else {
                    updates.extend(self.request(host, read));
                }
            }
        }
        updates
    }

    fn event(&mut self, host: &str, event: &Value) -> Vec<Update> {
        if event["event"] == "effort.config_changed" {
            return vec![Update::ConfigChanged { host: host.into() }];
        }
        match event["event"].as_str() {
            // A peer relay's own signal: that host's desktop has already read its list again.
            Some("portfolio.changed") if host != "local" => return self.refresh_portfolio(host),
            Some("session_created" | "session_destroyed" | "session_label_changed") => {
                let link = self.links.get_mut(host).expect("caller found the host");
                link.list.unsettled = link.status == HostStatus::Ready;
                return vec![];
            }
            Some("transcript.changed") => {}
            // The owner names only the block; it reports the blocks this window asked it for.
            Some("effort.terminal_live_changed") => {
                if self.selection.as_ref().is_some_and(|t| {
                    t.host == host && t.worker.as_deref().is_some_and(|w| event["block"] == w)
                }) {
                    self.live.changed();
                }
                return vec![];
            }
            _ => return vec![],
        }
        let open = self.selection.as_ref().filter(|t| {
            t.host == host
                && event["effort"] == t.session.as_str()
                && t.worker.as_deref().is_some_and(|w| event["block"] == w)
        });
        if open.is_some() {
            self.tail.changed();
            // Its harness may have started a thread to watch, and another host's relay reports
            // a live change only this way.
            self.live.changed();
        }
        vec![]
    }

    fn load_selection_on(&mut self, host: &str) -> Vec<Update> {
        if self.selection.as_ref().is_some_and(|t| t.host == host) {
            let mut updates = self.load_selection();
            updates.extend(self.read_inspected());
            updates
        } else {
            vec![]
        }
    }

    fn load_selection(&mut self) -> Vec<Update> {
        let Some(target) = self.selection.clone() else {
            return vec![];
        };
        self.tail = timing::Tail::default(); // This read covers every change before it.
        let session = target.session.clone();
        let board = Read::Board {
            session: session.clone(),
        };
        let mut updates: Vec<_> = self.request(&target.host, board).into_iter().collect();
        if let Some(block) = target.worker {
            updates.extend(self.request(&target.host, Read::Transcript { session, block }));
        }
        updates.extend(self.load_live());
        updates
    }

    /// Reads the selected worker's screen again, unless this selection's last screen read is
    /// still in flight: one at a time, as `useLiveState`'s loads never overlap. The reply counts
    /// only for the host, session, block and selection it was asked for.
    pub fn read_screen(&mut self) -> Vec<Update> {
        let Some(Target {
            host,
            session,
            worker: Some(block),
        }) = self.selection.clone()
        else {
            return vec![];
        };
        let read = Read::Screen { session, block };
        if self.asking(&host, &read) {
            return vec![];
        }
        self.request(&host, read).into_iter().collect()
    }

    /// Reads the selected worker's changes, unless this selection already has that read in
    /// flight. False when nothing was asked, so the caller asks again later.
    pub fn read_diff(&mut self, recorded: bool) -> (bool, Vec<Update>) {
        let Some(Target {
            host,
            session,
            worker: Some(block),
        }) = self.selection.clone()
        else {
            return (false, vec![]);
        };
        let read = Read::Diff {
            session,
            block,
            recorded,
        };
        let Some(link) = self.links.get(&host) else {
            return (false, vec![]);
        };
        let busy = link
            .pending
            .values()
            .any(|(r, generation)| *r == read && *generation == self.generation);
        if busy || !matches!(link.status, HostStatus::Ready | HostStatus::RexDown) {
            return (false, vec![]);
        }
        (true, self.request(&host, read).into_iter().collect())
    }

    /// Discover only the exact selected block through its own owner, with the Board's harness hint.
    /// Selection generation rejects old replies even after A → B → A; no profile catalog substitutes
    /// for missing worker discovery.
    pub fn read_composer(&mut self, scope: &Scope, commands: bool, models: bool) -> Vec<Update> {
        if self.selection.as_ref() != Some(&scope.target) || scope.target.worker.is_none() {
            return vec![];
        }
        if self.composer_scope.as_ref() != Some(scope) {
            // A harness hint can change while the same block stays selected. Abandon reads
            // from the earlier hint so a later A → B → A does not reuse an old A request.
            self.composer_scope = Some(scope.clone());
            for link in self.links.values_mut() {
                link.pending.retain(|_, (read, _)| {
                    !matches!(read, Read::ComposerCommands(_) | Read::ComposerModels(_))
                });
                link.latest.retain(|read, _| {
                    !matches!(read, Read::ComposerCommands(_) | Read::ComposerModels(_))
                });
            }
        }
        let host = &scope.target.host;
        let mut updates = Vec::new();
        for (wanted, read) in [
            (commands, Read::ComposerCommands(scope.clone())),
            (models, Read::ComposerModels(scope.clone())),
        ] {
            if !wanted {
                continue;
            }
            let Some(link) = self.links.get(host) else {
                continue;
            };
            if link.status != HostStatus::Ready {
                continue;
            }
            if link
                .pending
                .values()
                .any(|(r, generation)| *r == read && *generation == self.generation)
            {
                continue;
            }
            updates.extend(self.request(host, read));
        }
        updates
    }

    /// Reads Archive's dry run for `session` on `host`, as the dashboard's dialog asks.
    pub fn read_preview(&mut self, target: &Target, action: &'static str) -> Vec<Update> {
        self.read_retire_preview(target, action, false)
    }

    /// Whether `host` can preview and close one exact worker, and not only the whole effort's.
    pub fn exact_upkeep(&self, host: &str) -> bool {
        self.links.get(host).is_some_and(|link| link.exact_upkeep)
    }

    pub fn finished_retire_epoch(&self, host: &str) -> Option<u64> {
        let link = self.links.get(host)?;
        (link.status == HostStatus::Ready
            && link.version == 1
            && link.upkeep_finished_only
            && ["upkeep.preview", "upkeep.apply"]
                .iter()
                .all(|op| link.operations.iter().any(|got| got == op)))
        .then_some(link.epoch)
    }

    pub fn read_finished_preview(&mut self, target: &Target) -> Vec<Update> {
        self.read_retire_preview(target, "retire", true)
    }

    fn read_retire_preview(
        &mut self,
        target: &Target,
        action: &'static str,
        finished_only: bool,
    ) -> Vec<Update> {
        let host = &target.host;
        let read = Read::Preview {
            session: target.session.clone(),
            block: target.worker.clone(),
            action,
            finished_only,
        };
        if finished_only {
            if target.worker.is_none() {
                return vec![failed(host, read, "invalid_params")];
            }
            if self.finished_retire_epoch(host).is_none() {
                return vec![failed(host, read, "unsupported_operation")];
            }
        }
        if target
            .worker
            .as_ref()
            .is_some_and(|block| action != "retire" || !valid_block_id(block))
        {
            return vec![failed(host, read, "invalid_params")];
        }
        if action == "doctor" && host != "local" {
            return vec![failed(host, read, "local_only")];
        }
        if !self
            .links
            .get(host)
            .is_some_and(|link| link.status == HostStatus::Ready)
        {
            return vec![failed(host, read, "unavailable")];
        }
        self.request(host, read).into_iter().collect()
    }

    pub fn burst_profiles(&mut self, host: &str, session: &str) -> Vec<Update> {
        self.request_burst_read(
            host,
            Read::Profiles {
                session: session.into(),
            },
        )
    }

    pub fn burst_check(&mut self, host: &str, session: &str, spec: BurstSpec) -> Vec<Update> {
        self.request_burst_read(
            host,
            Read::BurstCheck {
                session: session.into(),
                spec,
            },
        )
    }

    fn request_burst_read(&mut self, host: &str, read: Read) -> Vec<Update> {
        if !self
            .links
            .get(host)
            .is_some_and(|link| link.status == HostStatus::Ready)
        {
            return vec![failed(host, read, "unavailable")];
        }
        self.request(host, read).into_iter().collect()
    }

    /// Reads the blocks `session` closed on `host`. A host that cannot answer now (gone, or
    /// without Rex, which the read needs) fails it at once, so nothing waits on it.
    pub fn read_archived(&mut self, host: &str, session: &str) -> Vec<Update> {
        let read = Read::Archived {
            session: session.into(),
        };
        let ready = self
            .links
            .get(host)
            .is_some_and(|l| l.status == HostStatus::Ready);
        if !ready {
            return vec![failed(host, read, "unavailable")];
        }
        self.request(host, read).into_iter().collect()
    }

    /// The named link has negotiated the versioned effort-scoped transcript operation.
    pub fn archive_transcript_support(&self, host: &str) -> Option<(HostStatus, bool)> {
        let link = self.links.get(host)?;
        Some((
            link.status,
            link.archive_transcript_scope
                && link.operations.iter().any(|op| op == "transcript.slice"),
        ))
    }

    pub fn read_archive_transcript(&mut self, target: &Target, generation: u64) -> Vec<Update> {
        let read = Read::ArchiveTranscript {
            target: target.clone(),
            generation,
        };
        let host = &target.host;
        match self.archive_transcript_support(host) {
            Some((HostStatus::Ready | HostStatus::RexDown, true)) => {
                self.request(host, read).into_iter().collect()
            }
            Some((HostStatus::Ready | HostStatus::RexDown | HostStatus::Unsupported, _)) => {
                vec![failed(host, read, "unsupported_operation")]
            }
            _ => vec![failed(host, read, "unavailable")],
        }
    }

    /// The archive view ended; discard its pending tokens without changing live reads.
    pub fn cancel_archive_transcript(&mut self) {
        for link in self.links.values_mut() {
            link.pending
                .retain(|_, (read, _)| !matches!(read, Read::ArchiveTranscript { .. }));
            link.latest
                .retain(|read, _| !matches!(read, Read::ArchiveTranscript { .. }));
        }
    }

    /// Local must negotiate the app capability on its existing owner socket. Configured peers
    /// advertise it through their own relay, which checks the named desktop methods.
    pub fn archive_report_support(&self, host: &str) -> Option<(HostStatus, Option<u64>)> {
        let link = self.links.get(host)?;
        let epoch = ((host != "local" || link.app_audience)
            && link.operations.iter().any(|op| op == ARCHIVE_REPORT_OP))
        .then_some(link.epoch);
        Some((link.status, epoch))
    }

    pub fn read_archive_report(
        &mut self,
        target: &Target,
        path: &str,
        generation: u64,
    ) -> Vec<Update> {
        let read = Read::ArchiveReport {
            target: target.clone(),
            path: path.to_owned(),
            generation,
        };
        let host = &target.host;
        match self.archive_report_support(host) {
            Some((HostStatus::Ready | HostStatus::RexDown, Some(_))) if target.worker.is_some() => {
                self.request(host, read).into_iter().collect()
            }
            Some((HostStatus::Ready | HostStatus::RexDown | HostStatus::Unsupported, _)) => {
                vec![failed(host, read, "unsupported_operation")]
            }
            _ => vec![failed(host, read, "unavailable")],
        }
    }

    pub fn cancel_archive_report(&mut self) {
        for link in self.links.values_mut() {
            link.pending
                .retain(|_, (read, _)| !matches!(read, Read::ArchiveReport { .. }));
            link.latest
                .retain(|read, _| !matches!(read, Read::ArchiveReport { .. }));
        }
    }

    /// File discovery and content come from the same authorized configured desktop owner.
    pub fn live_file_owner(&self, target: &Target) -> (HostStatus, Option<u64>) {
        let Some(link) = self.links.get(&target.host) else {
            return (HostStatus::Disconnected, None);
        };
        let epoch = (link.status == HostStatus::Ready
            && self.selection.as_ref() == Some(target)
            && target.worker.is_some()
            && link.can_target(&target.session).is_ok()
            && ["file.find", "file.read"]
                .iter()
                .all(|op| link.operations.iter().any(|got| got == op)))
        .then_some(link.epoch);
        (link.status, epoch)
    }

    pub fn live_file(&mut self, read: Read, epoch: u64) -> Vec<Update> {
        let target = match &read {
            Read::FileLookup { target, .. } | Read::LiveFile { target, .. } => target,
            _ => return vec![],
        };
        let host = target.host.clone();
        if self.live_file_owner(target).1 != Some(epoch) {
            return vec![failed(&host, read, "unavailable")];
        }
        // A new lookup or File selection retires only the older read of that kind.
        let link = self.links.get_mut(&host).expect("checked File owner");
        let same_kind = |previous: &Read| {
            matches!(
                (&read, previous),
                (Read::FileLookup { .. }, Read::FileLookup { .. })
                    | (Read::LiveFile { .. }, Read::LiveFile { .. })
            )
        };
        link.pending.retain(|_, (pending, _)| !same_kind(pending));
        link.latest.retain(|pending, _| !same_kind(pending));
        self.request(&host, read).into_iter().collect()
    }

    /// Queues a read if the host can answer it. A missing capability is reported with no frame.
    fn request(&mut self, host: &str, read: Read) -> Option<Update> {
        let query = match &read {
            Read::Transcript { session, block }
            | Read::EarlierTranscript { session, block, .. } => self.transcript_query(
                &Target::worker(host, session, block),
                matches!(read, Read::EarlierTranscript { .. }),
            ),
            _ => Value::Null,
        };
        let link = self.links.get_mut(host)?;
        // The owner can serve these saved reads without Rex.
        let without_rex = matches!(
            read,
            Read::Transcript { .. }
                | Read::EarlierTranscript { .. }
                | Read::ArchiveTranscript { .. }
                | Read::ArchiveReport { .. }
                | Read::Session { .. }
                | Read::Live { .. }
                | Read::Diff { .. }
        );
        match link.status {
            HostStatus::Ready => {}
            HostStatus::RexDown if without_rex => {}
            _ => return None,
        }
        if let Some(session) = read.session()
            && let Err(code) = link.can_target(session)
        {
            return Some(failed(host, read, code));
        }
        if !link.operations.iter().any(|op| op == read.op()) {
            return Some(failed(host, read, "unsupported_operation"));
        }
        link.last_id += 1;
        let id = link.last_id;
        let params = match &read {
            Read::Portfolio => json!({}),
            Read::ComposerCommands(scope) | Read::ComposerModels(scope) => {
                json!({"block": scope.target.worker, "harness": scope.harness})
            }
            Read::Board { session } | Read::RetireBatchBoard { session, .. } => {
                link.boards.entry(session.clone()).or_default();
                json!({"effort": session})
            }
            Read::Transcript { session, block }
            | Read::EarlierTranscript { session, block, .. } => {
                json!({"effort": session, "block": block, "query": query})
            }
            Read::ArchiveTranscript { target, .. } => {
                json!({"effort": target.session, "block": target.worker, "query": {"limit": 100}})
            }
            Read::Session { session, block } => json!({"effort": session, "block": block}),
            Read::FileLookup { target, paths, .. } => {
                json!({"effort": target.session, "block": target.worker, "paths": paths})
            }
            Read::LiveFile { target, path, .. } => {
                json!({"effort": target.session, "block": target.worker, "path": path})
            }
            // The desktop's `screenTail`: 64 KiB of the block's screen.
            Read::Screen { block, .. } => json!({"block": block, "bytes": 65536}),
            Read::Live { block, .. } => json!({"block": block}),
            Read::Preview {
                session,
                action: "doctor",
                ..
            } => json!({"effort": session}),
            Read::Preview {
                session,
                block,
                action,
                finished_only,
            } => {
                let mut params = json!({"effort": session, "action": action});
                if let Some(block) = block {
                    params["block"] = json!(block);
                    params["exactBlock"] = json!(true);
                }
                if *finished_only {
                    params["finishedOnly"] = json!(true);
                }
                params
            }
            Read::Profiles { session } => json!({"effort": session}),
            Read::BurstCheck { session, spec } => spec.params(session),
            Read::Diff {
                session,
                block,
                recorded,
            } => json!({"effort": session, "block": block, "recorded": recorded}),
            Read::Archived { session } => json!({"effort": session}),
            Read::ArchiveReport { target, path, .. } => {
                json!({"effort": target.session, "block": target.worker.as_ref()?, "path": path})
            }
        };
        let mut frame = if link.version == 0 {
            let mut frame = params;
            frame["id"] = id.into();
            frame["op"] = read.op().into();
            frame
        } else {
            link.frame(id, read.op(), &params)
        };
        if host != "local" && matches!(read, Read::ArchiveTranscript { .. }) {
            frame["archiveTranscript"] = true.into();
        }
        link.pending.insert(id, (read.clone(), self.generation));
        link.latest.insert(read, id);
        self.outgoing.push((host.into(), frame.to_string()));
        None
    }
}

impl Link {
    fn can_target(&self, session: &str) -> Result<(), &'static str> {
        if self.ambiguous.contains(session) {
            Err("ambiguous_session")
        } else {
            Ok(())
        }
    }

    fn wants_board(&self, row: &SessionRow, plain: bool) -> bool {
        let read = Read::Board {
            session: row.id.clone(),
        };
        let asked = self.latest.get(&read);
        !asked.is_some_and(|id| self.pending.contains_key(id))
            && ((plain && !row.effort) || !self.has_board(&row.id))
    }

    /// Whether the session's Board is held and kept current: not one from before a disconnect.
    fn has_board(&self, session: &str) -> bool {
        self.boards
            .get(session)
            .is_some_and(|b| b.workers().is_some())
    }

    fn frame(&self, id: u64, op: &str, params: &Value) -> Value {
        let mut frame = json!({"version": 1, "id": id, "op": op, "params": params});
        if self.app_audience {
            frame["audience"] = "app".into();
        }
        frame
    }

    /// Whether a reply or failure for this request may still change the view: nothing newer
    /// asked for the same thing, and a conversation was asked for by the current selection.
    fn current(&self, read: &Read, id: u64, generation: u64, selected: u64) -> bool {
        self.latest.get(read) == Some(&id)
            && (!matches!(
                read,
                Read::Transcript { .. }
                    | Read::EarlierTranscript { .. }
                    | Read::Session { .. }
                    | Read::FileLookup { .. }
                    | Read::LiveFile { .. }
                    | Read::Screen { .. }
                    | Read::Live { .. }
                    | Read::Diff { .. }
                    | Read::ComposerCommands(_)
                    | Read::ComposerModels(_)
            ) || generation == selected)
    }

    /// Drops the matching reads in flight and reports only those that are still current.
    fn fail(
        &mut self,
        host: &str,
        code: &str,
        selected: u64,
        lost: impl Fn(&Read) -> bool,
    ) -> Vec<Update> {
        let ids: Vec<u64> = self
            .pending
            .iter()
            .filter(|(_, (read, _))| lost(read))
            .map(|(id, _)| *id)
            .collect();
        ids.into_iter()
            .filter_map(|id| {
                let (read, generation) = self.pending.remove(&id)?;
                self.current(&read, id, generation, selected)
                    .then(|| failed(host, read, code))
            })
            .collect()
    }
}

fn set_status(link: &mut Link, host: &str, status: HostStatus) -> Option<Update> {
    (std::mem::replace(&mut link.status, status) != status).then(|| Update::Host {
        host: host.into(),
        status,
    })
}

fn failed(host: &str, read: Read, code: &str) -> Update {
    Update::Failed {
        host: host.into(),
        read,
        code: code.into(),
    }
}

fn canonical_file_path(value: &Value) -> Option<String> {
    let path = value.as_str()?;
    (path.starts_with('/') && path.len() <= 4096 && !path.chars().any(char::is_control))
        .then(|| path.to_owned())
}

fn string(value: &Value) -> Option<String> {
    value.as_str().map(str::to_owned)
}

fn sessions(rows: &[Value]) -> Option<(Vec<SessionRow>, HashSet<String>)> {
    let rows = rows
        .iter()
        .map(|s| {
            let id = string(&s["name"])?;
            Some(SessionRow {
                id,
                label: string(&s["session"]),
                effort: s["effort"].as_bool()?,
                live: s["live"].as_bool()?,
                project: string(&s["projectKey"]),
                project_name: string(&s["projectName"]),
                last_activity: string(&s["last_activity"]),
                project_lead: s["isProjectLead"] == true,
                project_lead_generation: s["projectLeadGeneration"].as_u64().unwrap_or_default(),
                signals: ProjectSignals::from_portfolio(s),
            })
        })
        .collect::<Option<Vec<_>>>()?;
    // The owner's Board takes the selector (`name`); loadConfig resolves a named effort
    // before a plain session label. A plain alias cannot be addressed independently by
    // this inventory, and minting a different UI key would still route to the effort.
    let mut counts = HashMap::<String, (usize, usize)>::new();
    for row in &rows {
        let (efforts, plain) = counts.entry(row.id.clone()).or_default();
        if row.effort {
            *efforts += 1;
        } else {
            *plain += 1;
        }
    }
    let ambiguous = counts
        .iter()
        .filter(|(_, (efforts, plain))| *efforts > 1 || (*efforts == 0 && *plain > 1))
        .map(|(id, _)| id.clone())
        .collect();
    let canonical = rows
        .into_iter()
        .filter(|row| {
            let (efforts, plain) = counts[&row.id];
            if row.effort {
                efforts == 1
            } else {
                efforts == 0 && plain == 1
            }
        })
        .collect();
    Some((canonical, ambiguous))
}

/// The `BlockDiff` of a `block.diff` result. `diffActions.ts`: a PR that could not be read is
/// an unavailable note, not a source.
fn diff(result: &Value) -> Option<Value> {
    let unavailable = match result["status"].as_str()? {
        "ready" => false,
        "unavailable" => true,
        _ => return None,
    };
    let mut diff = result.get("diff")?.clone();
    diff["files"].as_array()?;
    if unavailable && diff["source"] == "pr" {
        diff["source"] = Value::Null;
    }
    Some(diff)
}

/// Read-only profile fields displayed by the launch dialog.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BurstProfile {
    pub name: String,
    pub agent: String,
    pub default: bool,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub until: Option<String>,
    pub place: Option<String>,
    pub model_warning: Option<String>,
}

fn burst_profiles(result: &Value) -> Option<Vec<BurstProfile>> {
    let profiles: Vec<_> = result
        .as_array()?
        .iter()
        .map(|row| {
            Some(BurstProfile {
                name: string(&row["name"])?,
                agent: string(&row["agent"])?,
                default: row["default"].as_bool()?,
                model: string(&row["model"]),
                effort: string(&row["effort"]),
                until: string(&row["until"]),
                place: string(&row["place"]),
                model_warning: string(&row["model_warning"]),
            })
        })
        .collect::<Option<_>>()?;
    let mut names = std::collections::HashSet::new();
    profiles
        .iter()
        .all(|p| !p.name.is_empty() && names.insert(&p.name))
        .then_some(profiles)
}

/// The resources and exact skip groups the owner returned for an upkeep dry run.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PreviewResource {
    pub id: String,
    pub fingerprint: String,
    pub label: String,
    pub skip_key: Option<String>,
}

type Dry = (Vec<String>, Vec<PreviewResource>);

fn diagnosis(result: &Value) -> Option<Vec<String>> {
    result["session"].as_str()?;
    result["problems"].as_array()?.iter().map(string).collect()
}

fn preview(result: &Value) -> Option<Dry> {
    let lines = result["lines"]
        .as_array()?
        .iter()
        .map(string)
        .collect::<Option<_>>()?;
    let resources = result["resources"]
        .as_array()?
        .iter()
        .map(|r| {
            Some(PreviewResource {
                id: string(&r["id"])?,
                fingerprint: string(&r["fingerprint"])?,
                label: string(&r["label"])?,
                skip_key: string(&r["skipKey"]),
            })
        })
        .collect::<Option<_>>()?;
    Some((lines, resources))
}

fn workers_update(host: &str, session: &str, rows: Rows) -> Update {
    Update::Workers {
        host: host.into(),
        session: session.into(),
        rows,
    }
}

/// `reads-v1.schema.json#/$defs/archived`, as far as Settings shows it.
fn archived(result: &Value) -> Option<Vec<ArchivedBlock>> {
    result
        .as_array()?
        .iter()
        .map(|b| {
            let prs = b["prs"]
                .as_array()?
                .iter()
                .map(|p| {
                    Some(ArchivedPr {
                        repo: string(&p["repo"])?,
                        n: p["n"].as_u64()?,
                        url: string(&p["url"])?,
                        state: string(&p["state"])?,
                    })
                })
                .collect::<Option<_>>()?;
            Some(ArchivedBlock {
                id: string(&b["id"])?,
                name: string(&b["name"])?,
                role: string(&b["role"])?,
                profile: string(&b["profile"]),
                task: string(&b["task"]).unwrap_or_default(),
                report: string(&b["report"]),
                prs,
                closed_at: string(&b["closed_at"])?,
                transcript: string(&b["transcript"]).is_some_and(|p| !p.is_empty()),
                screen: string(&b["screen"]).is_some_and(|p| !p.is_empty()),
            })
        })
        .collect()
}

pub(crate) fn transcript_message(m: &Value) -> Option<Message> {
    let role = string(&m["role"]).unwrap_or_else(|| "raw".to_owned());
    let text = string(&m["text"])?;
    Some(Message {
        id: string(&m["id"]).unwrap_or_default(),
        tool: Tool::from_message(&role, &text, &m["tool"], &m["at"]),
        role,
        text,
        sender: m["sender"].clone(),
    })
}

fn messages(result: &Value) -> Option<Vec<Message>> {
    Some(
        result["messages"]
            .as_array()?
            .iter()
            .filter_map(transcript_message)
            .collect(),
    )
}
