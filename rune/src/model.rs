//! Sidebar and conversation state: which host, session and worker the window shows.
//!
//! Pure and toolkit-free. The engine owns identity; this module only resolves a
//! host-qualified [`Target`] against what the board reported and never matches by name.

use std::collections::{HashMap, HashSet};
use std::fmt;

#[path = "model/transcript_tool.rs"]
pub(crate) mod transcript_tool;
pub(crate) use transcript_tool::Tool;

/// A session (`worker: None`) or a worker on one host. Names never identify anything.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Target {
    pub host: String,
    pub session: String,
    pub worker: Option<String>,
}

impl Target {
    pub fn session(host: &str, session: &str) -> Self {
        Self {
            host: host.into(),
            session: session.into(),
            worker: None,
        }
    }

    pub fn worker(host: &str, session: &str, worker: &str) -> Self {
        Self {
            worker: Some(worker.into()),
            ..Self::session(host, session)
        }
    }

    /// A window-unique accessibility key for the control or region `purpose` that acts on or
    /// shows this target. Derived from the stable IDs only, so it survives reordering and renames.
    /// Each ID is percent-encoded, so a `:` inside an engine ID can't shift the tuple and two
    /// different targets never share a key. `/` is encoded too: Rune reads it as a key path.
    pub fn key(&self, purpose: &str) -> String {
        encode_key(
            purpose,
            [Some(&self.host), Some(&self.session), self.worker.as_ref()]
                .into_iter()
                .flatten(),
        )
    }

    #[cfg(test)]
    pub fn session_target(&self) -> Self {
        Self::session(&self.host, &self.session)
    }
}

/// The key of a control or region for a whole host, encoded as [`Target::key`] encodes IDs.
pub fn host_key(purpose: &str, host: &str) -> String {
    encode_key(purpose, [&host.to_owned()])
}

/// The key of a control for one engine item (an inbox notification, a submission) in a session.
pub fn item_key(purpose: &str, target: &Target, item: &str) -> String {
    let mut ids = vec![target.host.clone(), target.session.clone()];
    ids.extend(target.worker.clone());
    ids.push(item.to_owned());
    encode_key(purpose, &ids)
}

pub(crate) fn encode_key(purpose: &str, ids: impl IntoIterator<Item = impl AsRef<str>>) -> String {
    let mut key = purpose.to_owned();
    for id in ids {
        key.push(':');
        for c in id.as_ref().chars() {
            match c {
                '%' => key.push_str("%25"),
                ':' => key.push_str("%3A"),
                '/' => key.push_str("%2F"),
                c => key.push(c),
            }
        }
    }
    key
}

/// `effortKey`: the engine treats effort names that differ only in case and separators as one.
pub fn effort_key(name: &str) -> String {
    name.split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("-")
        .to_ascii_lowercase()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HostState {
    Available,
    /// Configured, but its connection cannot answer.
    Unavailable,
}

/// Standard local harnesses with a fixed, read-only setup probe contract.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SetupHarnessKind {
    Claude,
    Codex,
}

impl SetupHarnessKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SessionKind {
    Effort,
    /// A plain Rex session: no effort upkeep, but it can become an effort.
    Plain,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Worker {
    pub id: String,
    pub name: String,
    /// Rex's state as the engine reports it. Views show [`Navigator::status_of`] instead.
    pub state: String,
    /// The orchestrator's acceptance still stands.
    pub accepted: bool,
    /// It stopped with checks of its finish mode unmet.
    pub unfinished: bool,
    /// The owner's current reported completion. Legacy owners omit this projection.
    pub reported_done: Option<bool>,
    /// When Rex last reported a change (ISO 8601), if the engine said.
    pub since: Option<String>,
    pub output: Vec<Line>,
    /// The Board's `role`; `None` where the engine named none (the fixture).
    pub role: Option<String>,
    /// The optional Board harness hint; older projections can omit it.
    pub harness: Option<String>,
    /// The Board names a transcript for it.
    pub transcript: bool,
    pub cwd: Option<String>,
}

impl Worker {
    /// `ChatView`'s choice of `BlockScreen` over the timeline: a block with no chat (`hasChat`),
    /// or a chat block with no transcript and no messages (`terminalChat`). A block whose role
    /// the engine did not say keeps its conversation: nothing is known to choose otherwise.
    pub fn shows_screen(&self) -> bool {
        match self.role.as_deref() {
            None => false,
            Some("agent" | "orchestrator") => !self.transcript && self.output.is_empty(),
            Some(_) => true,
        }
    }
}

/// One transcript line and who wrote it, as the engine recorded it (never guessed from text).
#[derive(Clone, Debug, PartialEq)]
pub struct Line {
    pub text: String,
    pub author: Author,
    /// The engine's `ChatMessage.id`; `None` for a fixture's lines.
    pub id: Option<String>,
    pub tool: Option<Tool>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Author {
    /// An assistant reply, which reserves metadata space at the end of a consecutive run.
    Assistant,
    /// Other worker output and fixture lines.
    Worker,
    /// The person, typing or sending from an app.
    You,
    /// A user turn Effort or another block typed: the heading that says so.
    Sent(String),
}

impl From<&str> for Line {
    fn from(text: &str) -> Self {
        Self {
            text: text.into(),
            author: Author::Worker,
            id: None,
            tool: None,
        }
    }
}

/// `shared/blockStatus.ts`'s `BlockStatus`: one status per worker for every view.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    NeedsYou,
    Working,
    Accepted,
    Unfinished,
    Done,
    Exited,
    Idle,
}

impl Status {
    /// The inbox is the only source of Needs you: Rex's `blocked` alone is not.
    pub fn of(worker: &Worker, asks: bool, reported: bool) -> Self {
        match worker.state.as_str() {
            _ if asks => Self::NeedsYou,
            "working" => Self::Working,
            _ if worker.accepted => Self::Accepted,
            _ if worker.unfinished => Self::Unfinished,
            "done" => Self::Done,
            _ if worker.reported_done.unwrap_or(reported) => Self::Done,
            "exited" => Self::Exited,
            _ => Self::Idle,
        }
    }

    /// `STATUS_LABEL`.
    pub fn label(self) -> &'static str {
        match self {
            Self::NeedsYou => "Needs you",
            Self::Working => "Working",
            Self::Accepted => "Accepted",
            Self::Unfinished => "Unfinished",
            Self::Done => "Done",
            Self::Exited => "Exited",
            Self::Idle => "Idle",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum InboxKind {
    Ask,
    Merge,
    Done,
}

/// `InboxItem`: an effort's question, merge decision or completion report.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InboxItem {
    pub id: String,
    pub kind: InboxKind,
    pub block: Option<String>,
    pub title: String,
    pub text: String,
    /// Its `generation`, else its recorded time: what makes a repeat a new notification.
    pub generation: Option<String>,
    /// False for a merge decision whose readiness could not be refreshed (`confirmed_at` set).
    pub actionable: bool,
}

impl InboxItem {
    /// `notificationKey`: scoped by host and effort, and by generation, never by block alone.
    /// `None` when the engine gave no identity to keep a mark against.
    pub fn key(&self, host: &str, effort: &str) -> Option<String> {
        let generation = self.generation.as_deref()?;
        if self.id.is_empty() {
            return None;
        }
        let kind = match self.kind {
            InboxKind::Ask => "ask",
            InboxKind::Merge => "merge",
            InboxKind::Done => "done",
        };
        Some(
            serde_json::json!([
                host, effort, kind, self.id, self.block, generation, self.text
            ])
            .to_string(),
        )
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Session {
    pub host: String,
    pub id: String,
    pub name: String,
    /// The portfolio's `session` label, as Settings' effort picker names it; `None` when the
    /// host sent none.
    pub label: Option<String>,
    pub kind: SessionKind,
    pub workers: Vec<Worker>,
    /// The effort's inbox as the engine last reported it.
    pub inbox: Vec<InboxItem>,
}

impl Session {
    /// `inboxFlags` then `blockStatus`: the status the sidebar, Inbox and panel all show.
    pub fn status_of(&self, worker: &Worker) -> Status {
        let mine = || {
            self.inbox
                .iter()
                .filter(|i| i.block.as_ref() == Some(&worker.id))
        };
        let asks = mine().any(|i| i.kind != InboxKind::Done && i.actionable);
        let reported = mine().any(|i| i.kind == InboxKind::Done);
        Status::of(worker, asks, reported)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LinkError {
    HostUnavailable,
    HostNotFound,
    SessionNotFound,
    WorkerNotFound,
    /// A link whose IDs belong to another host than the one it names (`linkHost`'s mismatch).
    HostMismatch,
    /// A link that is not `/$host/$effort[/$block]`, or whose encoding is broken.
    PageNotFound,
}

impl LinkError {
    /// Decided from the link alone, so no change in hosts or boards can resolve it.
    pub fn is_final(self) -> bool {
        matches!(self, Self::HostMismatch | Self::PageNotFound)
    }

    pub fn code(self) -> &'static str {
        match self {
            Self::HostUnavailable => "host-unavailable",
            Self::HostNotFound => "host-not-found",
            Self::SessionNotFound => "session-not-found",
            Self::WorkerNotFound => "worker-not-found",
            Self::HostMismatch => "host-mismatch",
            Self::PageNotFound => "page-not-found",
        }
    }
}

impl fmt::Display for LinkError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::HostUnavailable => "This host is configured but not answering.",
            Self::HostNotFound => "No connection with this host name is configured.",
            Self::SessionNotFound => "No session with this ID is on the host.",
            Self::WorkerNotFound => "No worker with this ID is in the session.",
            Self::HostMismatch => {
                "This link's IDs belong to another host than it names, so nothing was opened."
            }
            Self::PageNotFound => "This link names no page in Effort.",
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProjectRef {
    pub host: String,
    pub key: String,
    pub root: String,
}

impl ProjectRef {
    pub fn parse(route_key: &str) -> Option<Self> {
        let [host, key] = serde_json::from_str::<[String; 2]>(route_key).ok()?;
        Self::from_key(&host, &key)
    }

    pub(crate) fn from_key(host: &str, key: &str) -> Option<Self> {
        let root = serde_json::from_str::<[String; 2]>(key)
            .map(|[_, root]| root)
            .unwrap_or_else(|_| key.to_owned());
        (root.starts_with('/') && !root.contains('\0')).then(|| Self {
            host: host.into(),
            key: key.into(),
            root: if root.trim_end_matches('/').is_empty() {
                "/".into()
            } else {
                root.trim_end_matches('/').into()
            },
        })
    }

    pub(crate) fn key(&self) -> String {
        serde_json::json!([self.host, self.key]).to_string()
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Selection {
    None,
    Open(Target),
    Project(ProjectRef, bool),
    AddProject,
    NewEffort(Option<ProjectRef>),
    /// A link that named something the window cannot show. Nothing on any host is selected.
    Unresolved(Target, LinkError),
}

/// The configured hosts, the sessions in sidebar order and what the window has open.
#[derive(Clone, Debug, PartialEq)]
pub struct Navigator {
    pub hosts: Vec<(String, HostState)>,
    pub sessions: Vec<Session>,
    pub selection: Selection,
    /// Hosts whose engine answers but cannot reach Rex: their sessions are as last observed.
    pub rex_down: HashSet<String>,
    /// Workers that left their host's Board while open here, as they last were. Each is dropped
    /// when its ID is listed again.
    pub closed: HashMap<Target, Closed>,
}

/// A worker that closed while it was read, and its session as last listed (without workers).
#[derive(Clone, Debug, PartialEq)]
pub struct Closed {
    pub session: Session,
    pub worker: Worker,
}

impl Navigator {
    pub fn new(hosts: Vec<(String, HostState)>, sessions: Vec<Session>) -> Self {
        Self {
            hosts,
            sessions,
            selection: Selection::None,
            rex_down: HashSet::new(),
            closed: HashMap::new(),
        }
    }

    pub fn session(&self, host: &str, id: &str) -> Option<&Session> {
        self.sessions.iter().find(|s| s.host == host && s.id == id)
    }

    fn session_mut(&mut self, host: &str, id: &str) -> Option<&mut Session> {
        self.sessions
            .iter_mut()
            .find(|s| s.host == host && s.id == id)
    }

    pub fn worker(&self, target: &Target) -> Option<&Worker> {
        let id = target.worker.as_deref()?;
        self.session(&target.host, &target.session)?
            .workers
            .iter()
            .find(|w| w.id == id)
    }

    /// Checks a target against the host inventory first, so an unreachable host is never
    /// reported as a missing session. What the host reported before it went away still opens, as
    /// history ([`Navigator::away`]).
    pub fn resolve(&self, target: &Target) -> Result<(), LinkError> {
        let missing = match self.hosts.iter().find(|(id, _)| *id == target.host) {
            None => return Err(LinkError::HostNotFound),
            Some((_, HostState::Unavailable)) => Some(LinkError::HostUnavailable),
            Some((_, HostState::Available)) => None,
        };
        if self.session(&target.host, &target.session).is_none() {
            return Err(missing.unwrap_or(LinkError::SessionNotFound));
        }
        if target.worker.is_some() && self.worker(target).is_none() {
            return Err(missing.unwrap_or(LinkError::WorkerNotFound));
        }
        Ok(())
    }

    /// Whether `host` is configured but not answering.
    pub fn away(&self, host: &str) -> bool {
        self.hosts
            .iter()
            .any(|(id, state)| id == host && *state == HostState::Unavailable)
    }

    /// Why what `host` reported may be out of date, as the gateway words it; `None` while the
    /// host answers and reaches Rex.
    pub fn stale_reason(&self, host: &str) -> Option<String> {
        if self.away(host) {
            Some(format!(
                "Host {host} stopped answering. Nothing here is current until it is back."
            ))
        } else {
            self.rex_down.contains(host).then(|| {
                format!(
                    "The Effort engine on host {host} can't reach Rex. Open Rex there; this updates when it answers."
                )
            })
        }
    }

    pub fn open(&mut self, target: Target) {
        self.selection = match self.resolve(&target) {
            Ok(()) => Selection::Open(target),
            Err(error) => Selection::Unresolved(target, error),
        };
    }

    /// The open worker is about to leave `session`: keeps what is shown of it. Called before the
    /// rows that no longer name it replace those that do.
    pub fn keep_closing(&mut self, host: &str, session: &str, still: impl Fn(&str) -> bool) {
        let Some(target) = self
            .open_target()
            .filter(|t| t.host == host && t.session == session)
            .filter(|t| t.worker.as_deref().is_some_and(|id| !still(id)))
            .cloned()
        else {
            return;
        };
        let (Some(session), Some(worker)) =
            (self.session(host, session), self.worker(&target).cloned())
        else {
            return;
        };
        let session = Session {
            workers: vec![],
            inbox: vec![],
            host: session.host.clone(),
            id: session.id.clone(),
            name: session.name.clone(),
            label: session.label.clone(),
            kind: session.kind,
        };
        self.closed.insert(target, Closed { session, worker });
    }

    /// The selected worker, when it closed while it was open here.
    pub fn closed_selection(&self) -> Option<(&Target, &Closed)> {
        match &self.selection {
            Selection::Unresolved(target, _) => Some((target, self.closed.get(target)?)),
            _ => None,
        }
    }

    /// The worker whose conversation is on screen, closed or not.
    pub fn read_worker(&self, target: &Target) -> Option<&Worker> {
        match self.closed_selection() {
            Some((shown, closed)) if shown == target => Some(&closed.worker),
            _ => self
                .worker(target)
                .filter(|_| self.open_target() == Some(target)),
        }
    }

    pub fn open_target(&self) -> Option<&Target> {
        match &self.selection {
            Selection::Open(target) => Some(target),
            _ => None,
        }
    }

    /// The selected worker's state, or what keeps it from being current: the host's state, or
    /// the link error. A session alone has none. The effort's
    /// status (Needs you and the rest) shows on the worker's rows, as in the renderer.
    pub fn status(&self) -> Option<&str> {
        match &self.selection {
            Selection::None
            | Selection::Project(..)
            | Selection::NewEffort(_)
            | Selection::AddProject => None,
            Selection::Open(target) => self.worker(target).map(|w| {
                if self.away(&target.host) {
                    LinkError::HostUnavailable.code()
                } else if self.rex_down.contains(&target.host) {
                    "rex-down"
                } else {
                    w.state.as_str()
                }
            }),
            // Its host's state still comes first, as for an open worker.
            Selection::Unresolved(target, error) => Some(match error {
                LinkError::WorkerNotFound | LinkError::SessionNotFound
                    if self.closed.contains_key(target) =>
                {
                    "closed"
                }
                error => error.code(),
            }),
        }
    }

    pub fn open_session(&self) -> Option<&Session> {
        let target = self.open_target()?;
        self.session(&target.host, &target.session)
    }

    /// A new board observation: `worker` is inserted before `before`, or appended. Selection
    /// is by identity, so it is untouched.
    pub fn insert_worker(
        &mut self,
        host: &str,
        session: &str,
        before: Option<&str>,
        worker: Worker,
    ) {
        let Some(session) = self.session_mut(host, session) else {
            return;
        };
        let at = before
            .and_then(|id| session.workers.iter().position(|w| w.id == id))
            .unwrap_or(session.workers.len());
        session.workers.insert(at, worker);
    }

    pub fn append_output(&mut self, target: &Target, text: &str) {
        let Some(id) = target.worker.as_deref() else {
            return;
        };
        let Some(session) = self.session_mut(&target.host, &target.session) else {
            return;
        };
        if let Some(worker) = session.workers.iter_mut().find(|w| w.id == id) {
            worker.output.push(text.into());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `ChatView`: an agent with no transcript and nothing said shows its screen, as a shell
    /// always does; an agent with a conversation, and a block of unknown role, keep it.
    #[test]
    fn the_screen_replaces_only_a_conversation_that_has_nothing() {
        let block = |role: Option<&str>, transcript: bool, said: bool| Worker {
            role: role.map(str::to_owned),
            transcript,
            output: if said { vec!["Hello.".into()] } else { vec![] },
            ..Worker::default()
        };
        assert!(block(Some("shell"), false, false).shows_screen());
        assert!(block(Some("shell"), true, true).shows_screen());
        assert!(block(Some("agent"), false, false).shows_screen());
        assert!(block(Some("orchestrator"), false, false).shows_screen());
        assert!(!block(Some("agent"), true, false).shows_screen());
        assert!(!block(Some("agent"), false, true).shows_screen());
        assert!(!block(None, false, false).shows_screen(), "unknown role");
        assert!(!block(None, true, true).shows_screen());
    }

    fn worker(id: &str) -> Worker {
        Worker {
            id: id.into(),
            name: format!("Worker {id}"),
            state: "working".into(),
            accepted: false,
            unfinished: false,
            since: None,
            output: vec![],
            ..Default::default()
        }
    }

    fn navigator() -> Navigator {
        let session = |host: &str, ids: &[&str]| Session {
            host: host.into(),
            id: "atlas".into(),
            name: "Atlas".into(),
            label: None,
            kind: SessionKind::Effort,
            workers: ids.iter().map(|id| worker(id)).collect(),
            inbox: vec![],
        };
        Navigator::new(
            vec![
                ("local".into(), HostState::Available),
                ("studio".into(), HostState::Available),
                ("offline".into(), HostState::Unavailable),
            ],
            vec![session("local", &["a", "b"]), session("studio", &["b"])],
        )
    }

    #[test]
    fn keys_qualify_namesakes_by_host() {
        let local = Target::worker("local", "atlas", "b");
        let studio = Target::worker("studio", "atlas", "b");
        assert_eq!(local.key("worker"), "worker:local:atlas:b");
        assert_ne!(local.key("worker"), studio.key("worker"));
        assert_eq!(local.session_target().key("session"), "session:local:atlas");
    }

    #[test]
    fn keys_stay_unique_when_ids_contain_separators() {
        let keys = [
            Target::worker("a:b", "c", "d"),
            Target::worker("a", "b:c", "d"),
            Target::worker("a", "b", "c:d"),
            Target::session("a:b:c", "d"),
            Target::worker("a%3Ab", "c", "d"),
            Target::worker("main@studio", "x/y", "d"),
        ]
        .map(|t| t.key("worker"));
        assert_eq!(keys[0], "worker:a%3Ab:c:d");
        assert_eq!(keys[4], "worker:a%253Ab:c:d");
        assert_eq!(keys[5], "worker:main@studio:x%2Fy:d");
        for (i, key) in keys.iter().enumerate() {
            assert!(
                keys[i + 1..].iter().all(|other| other != key),
                "{key} collides"
            );
        }
    }

    #[test]
    fn links_resolve_host_before_session() {
        let mut nav = navigator();
        for (host, error) in [
            ("offline", LinkError::HostUnavailable),
            ("unknown", LinkError::HostNotFound),
        ] {
            nav.open(Target::worker(host, "atlas", "b"));
            assert_eq!(
                nav.selection,
                Selection::Unresolved(Target::worker(host, "atlas", "b"), error)
            );
            assert_eq!(nav.status(), Some(error.code()));
            assert!(nav.open_session().is_none());
        }
        nav.open(Target::worker("studio", "atlas", "a"));
        assert_eq!(nav.status(), Some("worker-not-found"));
        nav.open(Target::session("studio", "scratch"));
        assert_eq!(nav.status(), Some("session-not-found"));
    }

    #[test]
    fn insertion_and_output_keep_selection_on_identity() {
        let mut nav = navigator();
        let b = Target::worker("local", "atlas", "b");
        nav.open(b.clone());
        nav.insert_worker("local", "atlas", Some("b"), worker("inserted"));
        nav.append_output(&b, "more");
        assert_eq!(nav.open_target(), Some(&b));
        let ids: Vec<_> = nav
            .session("local", "atlas")
            .unwrap()
            .workers
            .iter()
            .map(|w| w.id.as_str())
            .collect();
        assert_eq!(ids, ["a", "inserted", "b"]);
        assert_eq!(nav.worker(&b).unwrap().output, [Line::from("more")]);
        assert!(
            nav.worker(&Target::worker("studio", "atlas", "b"))
                .unwrap()
                .output
                .is_empty()
        );
    }
}
