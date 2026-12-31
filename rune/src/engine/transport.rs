//! One installed relay process per host, all feeding one queue that [`Client`] drains, so view
//! updates are applied one at a time on the owner's thread.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::Child;
use std::process::{ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::Duration;

use serde_json::Value;

use super::connections::{
    self,
    editing::{self, Scope},
};
use super::connections::{Inventory, Selector};
use super::identity::{Found, Owner, Upgrade};
use super::recovery::{self, Rejected, Store, Submission};
use super::{ConnectionState, ConnectionStatus, HostStatus, Reads, Update};
use crate::model::Target;

/// How often the installed Effort is looked at again while the running engine needs an upgrade.
pub const OWNER_AGAIN: Duration = Duration::from_secs(10);

/// The wait before a relay is started again: doubled, up to 8 s, until one reaches its engine.
struct Reconnect(Duration);

impl Reconnect {
    const FIRST: Duration = Duration::from_millis(500);
    const LONGEST: Duration = Duration::from_secs(8);

    /// Its greeting says the relay reached the engine; its own status lines do not.
    fn heard(&mut self, line: &str) {
        if self.0 > Self::FIRST
            && serde_json::from_str::<Value>(line).is_ok_and(|frame| frame["link"].is_string())
        {
            self.0 = Self::FIRST;
        }
    }

    fn wait(&mut self) -> Duration {
        let next = (self.0 * 2).min(Self::LONGEST);
        std::mem::replace(&mut self.0, next)
    }
}

enum Incoming {
    Relay {
        host: String,
        connection: Arc<Connection>,
        event: RelayEvent,
    },
    /// What this Mac says about the owner with this process.
    Found(Option<u32>, Found),
    /// The journal writer made this generation durable, or failed to.
    Saved(u64, bool),
}

enum RelayEvent {
    /// The queue of lines for this relay's writer thread.
    Opened(Sender<String>),
    Line(String),
    /// The relay ended, with its exit code when it left by itself. One that could not be started
    /// ends as a shell says it: [`NOT_FOUND`].
    Closed(Option<i32>),
}

/// The shell's and [`run_relay`]'s exit code for a command that is not there.
const NOT_FOUND: i32 = 127;
/// `relayExit.ts`: an engine that never listens holds the lock and could not be stopped, or one
/// that listens never answered a ping.
const STUCK_OWNER: i32 = 75;
/// `relayExit.ts`: an older rex-effort service owns the socket, or the engine is damaged.
const FOREIGN_OWNER: i32 = 78;

/// Why this Mac's engine is not answering. Nothing while it does, with or without Rex.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LocalEngine {
    /// Its relay is on its way, for the first time or after it was last connected.
    Starting,
    /// No engine is installed where this window looks for one.
    Missing,
    /// It speaks a protocol this window does not, or is an older service altogether.
    Incompatible,
    /// An earlier engine process holds the lock without answering.
    Stuck,
    /// It was started and ended without a greeting.
    Failed,
}

// The protocol tests build this module without the app.
#[allow(unused_imports)]
pub use super::installed::{
    HostRelay, RELAY_FLAG, bundled, desktop_folders, host_relay, installed_relay, is_desktop,
    legacy_host_names, run_relay, staged_hosts, terminal_helper, worker_actions_helper,
};

pub struct Client {
    reads: Reads,
    writers: HashMap<String, Sender<String>>,
    incoming: Receiver<Incoming>,
    connections: HashMap<String, Arc<Connection>>,
    peers: Option<Peers>,
    /// What this Mac says about the local owner, once read for this connection.
    found: Option<Found>,
    /// When it was last asked for, on the clock [`Client::watch_owner`] is given.
    found_asked: Option<f64>,
    /// Where the installed Effort is, for [`Found::read`].
    desktop: fn() -> Option<PathBuf>,
    /// How the local relay is started, for [`Client::reconnect_local`].
    local: Vec<String>,
    /// Why the local relay last ended without reaching its engine; kept until one greets.
    local_failure: Option<LocalEngine>,
    /// For the journal writer's reports: the same queue and wake the relays use.
    report: Sender<Incoming>,
    wake: Arc<dyn Fn() + Send + Sync>,
}

struct Peers {
    launcher: HostRelay,
    /// Legacy peers are present with no committed selector until the first ready snapshot.
    active: BTreeMap<String, Option<Selector>>,
    staged: HashSet<String>,
    committed: bool,
    owner_id: Option<String>,
}

/// The relay process one host currently runs. Shutting it down is final.
#[derive(Default)]
struct Connection(Mutex<Process>);

#[derive(Default)]
struct Process {
    child: Option<Child>,
    shut_down: bool,
}

impl Connection {
    fn shutdown(&self) {
        let mut process = self.lock();
        process.shut_down = true;
        Self::stop(&mut process);
    }

    fn lock(&self) -> MutexGuard<'_, Process> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The exit code of a relay that has closed its output, given a moment to leave by itself.
    fn ended(&self) -> Option<i32> {
        for _ in 0..20 {
            let mut process = self.lock();
            let status = process.child.as_mut()?.try_wait().ok()?;
            if let Some(status) = status {
                process.child = None;
                return status.code();
            }
            drop(process);
            thread::sleep(Duration::from_millis(25));
        }
        None
    }

    /// Kills and reaps the relay. A stalled one would never notice its stdin closing.
    fn stop(process: &mut Process) {
        if let Some(mut child) = process.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        for connection in self.connections.values() {
            connection.shutdown();
        }
    }
}

impl Client {
    /// `hosts` are `(host, relay argv)`. `wake` runs on a reader thread when something arrived.
    pub fn connect(
        hosts: Vec<(String, Vec<String>)>,
        wake: impl Fn() + Send + Sync + 'static,
    ) -> Self {
        let (send, incoming) = channel();
        let wake: Arc<dyn Fn() + Send + Sync> = Arc::new(wake);
        let reads = Reads::new(hosts.iter().map(|(host, _)| host.clone()));
        let local = hosts.iter().find(|(host, _)| host == "local");
        let local = local.map(|(_, argv)| argv.clone()).unwrap_or_default();
        let mut client = Self {
            reads,
            writers: HashMap::new(),
            incoming,
            connections: HashMap::new(),
            peers: None,
            found: None,
            found_asked: None,
            desktop: super::installed::desktop_app,
            local,
            local_failure: None,
            report: send,
            wake,
        };
        for (host, argv) in hosts {
            client.start_relay(host, argv);
        }
        client
    }

    pub fn manage_peers(
        &mut self,
        launcher: HostRelay,
        legacy: impl IntoIterator<Item = String>,
        staged: impl IntoIterator<Item = String>,
    ) {
        self.peers = Some(Peers {
            launcher,
            active: legacy.into_iter().map(|name| (name, None)).collect(),
            staged: staged.into_iter().collect(),
            committed: false,
            owner_id: None,
        });
    }

    pub fn uses_committed_connections(&self) -> bool {
        self.peers.as_ref().is_some_and(|peers| peers.committed)
    }

    /// Refresh after a confirmation's known receipt or a local config event.
    pub fn refresh_connections(&mut self) {
        if self.peers.is_some() {
            self.reads.read_connections();
            self.flush();
        }
    }

    #[cfg(test)]
    pub fn enable_fixture_editor(&mut self) {
        self.manage_peers(HostRelay::fixture(true), [], []);
        self.refresh_connections();
    }

    #[cfg(test)]
    pub fn fixture_peer_pid(&self, name: &str) -> Option<u32> {
        self.connections
            .get(name)?
            .lock()
            .child
            .as_ref()
            .map(Child::id)
    }

    #[cfg(test)]
    pub fn fixture_peer_setup_capability(&mut self, host: &str, supported: bool) {
        self.reads
            .links
            .get_mut(host)
            .expect("fixture peer link")
            .peer_setup = Some(supported);
    }

    pub fn connection_editing_available(&self) -> bool {
        self.peers
            .as_ref()
            .is_some_and(|peers| peers.owner_id.is_some() && peers.launcher.supports_committed())
            && self.writers.contains_key("local")
            && [connections::READ, editing::EDIT, editing::LOOKUP]
                .iter()
                .all(|op| self.reads.offers("local", op))
    }

    /// Only a committed selector can ask the desktop-peer subprocess for its own Setup check.
    /// Unknown capability (e.g. a host initially offline) is distinguished from an explicit refusal.
    pub fn peer_setup_capability(&self, host: &str, selector: &Selector) -> Option<Option<bool>> {
        let peers = self.peers.as_ref()?;
        if peers.owner_id.as_deref() != Some(selector.owner_id.as_str())
            || !peers.launcher.supports_committed()
            || peers.active.get(host)?.as_ref() != Some(selector)
        {
            return None;
        }
        Some(self.reads.links.get(host)?.peer_setup)
    }

    pub fn peer_setup_read(&mut self, host: &str, selector: &Selector) -> Option<u64> {
        if self.peer_setup_capability(host, selector) != Some(Some(true)) {
            return None;
        }
        let link = self.reads.links.get_mut(host)?;
        if link.status != HostStatus::Ready || link.peer_setup_read.is_some() {
            return None;
        }
        link.last_id += 1;
        let id = link.last_id;
        let frame = link.frame(id, "peer.setup.read", &serde_json::json!({}));
        self.writers.get(host)?.send(frame.to_string()).ok()?;
        link.peer_setup_read = Some((id, selector.clone()));
        Some(id)
    }

    pub fn end_peer_setup_read(&mut self, host: &str, selector: &Selector, id: u64) {
        if let Some(link) = self.reads.links.get_mut(host)
            && link
                .peer_setup_read
                .as_ref()
                .is_some_and(|(current, selected)| *current == id && selected == selector)
        {
            link.peer_setup_read = None;
        }
    }

    pub fn connection_edit(&mut self, scope: Scope, action: Value) -> Option<u64> {
        let params = scope.edit(action);
        self.send_connection_request(editing::EDIT, scope, params)
    }

    pub fn connection_lookup(&mut self, scope: Scope) -> Option<u64> {
        let params = scope.lookup();
        self.send_connection_request(editing::LOOKUP, scope, params)
    }

    pub fn end_connection_wait(&mut self, id: u64) {
        if let Some(link) = self.reads.links.get_mut("local")
            && link
                .connection_edit
                .as_ref()
                .is_some_and(|(current, _)| *current == id)
        {
            link.connection_edit = None;
        }
    }

    fn send_connection_request(
        &mut self,
        op: &'static str,
        scope: Scope,
        params: Value,
    ) -> Option<u64> {
        if !self.connection_editing_available()
            || self
                .peers
                .as_ref()
                .and_then(|peers| peers.owner_id.as_deref())
                != Some(scope.owner_id.as_str())
        {
            return None;
        }
        let link = self.reads.links.get_mut("local")?;
        if link.connection_edit.is_some() {
            return None;
        }
        link.last_id += 1;
        let id = link.last_id;
        // Credentials pass once through the local writer. The pending entry holds the public scope.
        let frame = link.frame(id, op, &params).to_string();
        self.writers.get("local")?.send(frame).ok()?;
        link.connection_edit = Some((id, scope));
        Some(id)
    }

    fn start_relay(&mut self, host: String, argv: Vec<String>) {
        let connection = Arc::new(Connection::default());
        if let Some(old) = self.connections.insert(host.clone(), connection.clone()) {
            old.shutdown();
        }
        let (send, wake) = (self.report.clone(), self.wake.clone());
        thread::spawn(move || relay(host, argv, &connection, send, &*wake));
    }

    /// What keeps this Mac's engine from answering; `None` while it answers or is not one of the
    /// window's hosts.
    pub fn local_engine(&self) -> Option<LocalEngine> {
        match self.reads.links.get("local")?.status {
            HostStatus::Ready | HostStatus::RexDown => None,
            HostStatus::Unsupported => Some(LocalEngine::Incompatible),
            HostStatus::Disconnected => Some(self.local_failure.unwrap_or(LocalEngine::Starting)),
        }
    }

    /// Whether `host` has answered with its list of efforts and sessions.
    pub fn listed(&self, host: &str) -> bool {
        self.reads
            .links
            .get(host)
            .is_some_and(|link| link.list.rows.is_some())
    }

    /// Retry: ends the local relay and starts another at once, as `argv` when the installed
    /// Effort may have changed. An engine that is answering is left alone.
    pub fn reconnect_local(&mut self, argv: Option<Vec<String>>) -> Vec<Update> {
        if !self.connections.contains_key("local")
            || self
                .reads
                .links
                .get("local")
                .is_none_or(|link| link.status == HostStatus::Ready)
        {
            return vec![];
        }
        if let Some(argv) = argv {
            self.local = argv;
        }
        // The old relay's events no longer count, its end included.
        self.start_relay("local".into(), self.local.clone());
        self.local_failure = None;
        let updates = self.relay_closed("local");
        self.flush();
        updates
    }

    /// The host's relay is gone: what it was asked is lost, and its engine is not known again.
    fn relay_closed(&mut self, host: &str) -> Vec<Update> {
        self.writers.remove(host);
        if host == "local" {
            self.found = None;
            if let Some(peers) = &mut self.peers {
                peers.owner_id = None;
            }
        }
        self.reads.closed(host)
    }

    fn retire_peer(&mut self, host: &str) -> Vec<Update> {
        if let Some(connection) = self.connections.remove(host) {
            connection.shutdown();
        }
        self.writers.remove(host);
        self.reads.retire_peer(host)
    }

    fn reconcile_peers(&mut self, inventory: &Inventory) -> Vec<Update> {
        let Some(peers) = &mut self.peers else {
            return vec![];
        };
        let desired: BTreeMap<_, _> = match inventory {
            Inventory::Ready(snapshot) => {
                peers.committed = true;
                peers.owner_id = Some(snapshot.owner_id.clone());
                snapshot
                    .rows
                    .iter()
                    .filter_map(|(name, row)| {
                        let url = row.url.as_ref()?;
                        if peers.staged.contains(name) {
                            return None;
                        }
                        Some((
                            name.clone(),
                            (
                                Selector {
                                    owner_id: snapshot.owner_id.clone(),
                                    revision: row.revision,
                                },
                                url,
                            ),
                        ))
                    })
                    .collect()
            }
            Inventory::Disabled if peers.committed => {
                peers.owner_id = None;
                BTreeMap::new()
            }
            Inventory::Disabled | Inventory::Unavailable => {
                peers.owner_id = None;
                return vec![];
            }
        };

        let mut retired = Vec::new();
        peers.active.retain(|name, old| {
            let same = desired
                .get(name)
                .is_some_and(|(selector, _)| old.as_ref() == Some(selector));
            if !same {
                retired.push(name.clone());
            }
            same
        });
        let additions: BTreeMap<_, _> = desired
            .into_iter()
            .filter(|(name, _)| !peers.active.contains_key(name))
            .map(|(name, (selector, url))| {
                let argv = peers.launcher.committed_argv(&name, &selector);
                (name, (selector, url, argv))
            })
            .collect();
        peers.active.extend(
            additions
                .iter()
                .map(|(name, (selector, _, _))| (name.clone(), Some(selector.clone()))),
        );

        let mut updates = Vec::new();
        for host in retired {
            updates.extend(self.retire_peer(&host));
            if !additions.contains_key(&host) {
                updates.push(Update::PeerTopology { host, status: None });
            }
        }
        for (host, (_, url, argv)) in additions {
            let state = if let Some(argv) = argv {
                self.reads.links.insert(
                    host.clone(),
                    super::Link {
                        last_id: self.reads.retired_request_id,
                        ..Default::default()
                    },
                );
                self.start_relay(host.clone(), argv);
                ConnectionState::Connecting
            } else {
                ConnectionState::GatewayUnavailable
            };
            updates.push(Update::PeerTopology {
                host,
                status: Some(ConnectionStatus {
                    state,
                    url: Some(url.clone()),
                    ..Default::default()
                }),
            });
        }
        updates
    }

    pub fn select(&mut self, target: Target) -> Vec<Update> {
        let updates = self.reads.select(target);
        self.flush();
        updates
    }

    pub fn inspect_session(&mut self, target: Option<&Target>, refresh: bool) -> Vec<Update> {
        let updates = self.reads.inspect_session(target, refresh);
        self.flush();
        updates
    }

    pub fn refresh_board(&mut self, target: &Target) -> Vec<Update> {
        let updates = self.reads.refresh_board(target);
        self.flush();
        updates
    }

    pub(crate) fn retire_batch_board(
        &mut self,
        target: &Target,
        batch: u64,
        step: usize,
    ) -> Vec<Update> {
        let updates = self.reads.retire_batch_board(target, batch, step);
        self.flush();
        updates
    }

    pub(crate) fn board_epoch(&self, target: &Target) -> Option<&str> {
        self.reads.board_epoch(target)
    }

    /// See [`Reads::earlier`].
    pub fn earlier(&self, target: &Target) -> Option<super::Earlier> {
        self.reads.earlier(target)
    }

    /// See [`Reads::read_earlier`].
    pub fn read_earlier(&mut self) -> Vec<Update> {
        let updates = self.reads.read_earlier();
        self.flush();
        updates
    }

    /// See [`Reads::read_screen`].
    pub fn read_screen(&mut self) -> Vec<Update> {
        let updates = self.reads.read_screen();
        self.flush();
        updates
    }

    /// See [`Reads::live_unread`].
    pub fn live_unread(&self) -> bool {
        self.reads.live_unread()
    }

    /// See [`Reads::read_diff`].
    pub fn read_diff(&mut self, recorded: bool) -> (bool, Vec<Update>) {
        let read = self.reads.read_diff(recorded);
        self.flush();
        read
    }

    pub fn read_composer(
        &mut self,
        scope: &super::composer::Scope,
        commands: bool,
        models: bool,
    ) -> Vec<Update> {
        let updates = self.reads.read_composer(scope, commands, models);
        self.flush();
        updates
    }

    /// See [`Reads::exact_upkeep`].
    pub fn exact_upkeep(&self, host: &str) -> bool {
        self.reads.exact_upkeep(host)
    }

    /// See [`Reads::read_preview`].
    pub fn finished_retire_epoch(&self, host: &str) -> Option<u64> {
        self.reads.finished_retire_epoch(host)
    }

    pub fn read_finished_preview(&mut self, target: &Target) -> Vec<Update> {
        let updates = self.reads.read_finished_preview(target);
        self.flush();
        updates
    }

    pub fn read_preview(&mut self, target: &Target, action: &'static str) -> Vec<Update> {
        let updates = self.reads.read_preview(target, action);
        self.flush();
        updates
    }

    pub fn burst_profiles(&mut self, host: &str, session: &str) -> Vec<Update> {
        let updates = self.reads.burst_profiles(host, session);
        self.flush();
        updates
    }

    pub fn burst_check(
        &mut self,
        host: &str,
        session: &str,
        spec: super::BurstSpec,
    ) -> Vec<Update> {
        let updates = self.reads.burst_check(host, session, spec);
        self.flush();
        updates
    }

    pub fn live_file_owner(&self, target: &Target) -> (super::HostStatus, Option<u64>) {
        self.reads.live_file_owner(target)
    }

    pub fn live_file(&mut self, read: super::Read, epoch: u64) -> Vec<Update> {
        let updates = self.reads.live_file(read, epoch);
        self.flush();
        updates
    }

    pub fn archive_transcript_support(&self, host: &str) -> Option<(super::HostStatus, bool)> {
        self.reads.archive_transcript_support(host)
    }

    pub fn read_archive_transcript(&mut self, target: &Target, generation: u64) -> Vec<Update> {
        let updates = self.reads.read_archive_transcript(target, generation);
        self.flush();
        updates
    }

    pub fn cancel_archive_transcript(&mut self) {
        self.reads.cancel_archive_transcript();
    }

    pub fn archive_report_support(&self, host: &str) -> Option<(super::HostStatus, Option<u64>)> {
        self.reads.archive_report_support(host)
    }

    pub fn read_archive_report(
        &mut self,
        target: &Target,
        path: &str,
        generation: u64,
    ) -> Vec<Update> {
        let updates = self.reads.read_archive_report(target, path, generation);
        self.flush();
        updates
    }

    pub fn cancel_archive_report(&mut self) {
        self.reads.cancel_archive_report();
    }

    /// See [`Reads::read_archived`].
    pub fn read_archived(&mut self, host: &str, session: &str) -> Vec<Update> {
        let updates = self.reads.read_archived(host, session);
        self.flush();
        updates
    }

    /// See [`Reads::use_journal`] and its neighbours. The journal is written on its own thread,
    /// so no UI callback waits on the disk; a write is dispatched once its record is durable.
    pub fn use_journal(&mut self, path: PathBuf) -> Result<(), String> {
        self.use_journal_writer(path, Box::new(recovery::write_atomic))
    }

    /// As [`Client::use_journal`], with `write` doing the disk work (a check can hold it).
    pub fn use_journal_writer(
        &mut self,
        path: PathBuf,
        write: recovery::Write,
    ) -> Result<(), String> {
        let (report, wake) = (self.report.clone(), self.wake.clone());
        let store = Store::background(path.clone(), write, move |generation, written| {
            if report.send(Incoming::Saved(generation, written)).is_ok() {
                wake();
            }
        });
        self.reads.use_store(path, store)
    }

    pub fn writable(&self, host: &str, op: &str) -> Result<(), &'static str> {
        self.reads.writable(host, op)
    }

    pub fn submit(&mut self, host: &str, op: &str, params: Value) -> Result<String, Rejected> {
        let submitted = self.reads.submit(host, op, params);
        self.flush();
        submitted
    }

    pub fn run_writable(&self, target: &Target) -> Result<(), &'static str> {
        self.reads.run_writable(target)
    }

    pub fn submit_run(
        &mut self,
        target: &Target,
        fence: &str,
        command: &str,
        require_cwd: bool,
    ) -> Result<String, Rejected> {
        let submitted = self.reads.submit_run(target, fence, command, require_cwd);
        self.flush();
        submitted
    }

    #[allow(dead_code)]
    pub fn can_check_receipt(&self, id: &str) -> bool {
        self.reads.can_check_receipt(id)
    }

    pub fn check_receipt(&mut self, id: &str) -> Result<(), &'static str> {
        let checked = self.reads.check_receipt(id);
        self.flush();
        checked
    }

    #[allow(dead_code)]
    pub fn confirm_repeat(&mut self, id: &str, params: Value) -> Result<(), &'static str> {
        let repeated = self.reads.confirm_repeat(id, params);
        self.flush();
        repeated
    }

    pub fn dismiss(&mut self, id: &str) -> Result<(), &'static str> {
        self.reads.dismiss(id)
    }

    pub fn submissions(&self) -> &[Submission] {
        self.reads.submissions()
    }

    /// See [`Reads::refresh_portfolio`].
    pub fn refresh_portfolio(&mut self, host: &str) -> Vec<Update> {
        let updates = self.reads.refresh_portfolio(host);
        self.flush();
        updates
    }

    /// See [`Reads::has_board`].
    pub fn has_board(&self, host: &str, session: &str) -> bool {
        self.reads.has_board(host, session)
    }

    /// See [`Reads::list_error`].
    pub fn list_error(&self, host: &str) -> Option<&str> {
        self.reads.list_error(host)
    }

    /// See [`Reads::tick`].
    pub fn tick(&mut self, now: f64) -> (Vec<Update>, Option<f64>) {
        let ticked = self.reads.tick(now);
        self.flush();
        ticked
    }

    /// See [`Reads::take_followed`].
    pub fn take_followed(&mut self) -> bool {
        self.reads.take_followed()
    }

    /// See [`Reads::take_unsettled`].
    pub fn take_unsettled(&mut self) -> Vec<String> {
        self.reads.take_unsettled()
    }

    pub fn usable(&self, host: &str, op: &str, needs_rex: bool) -> Result<(), &'static str> {
        self.reads.usable(host, op, needs_rex)
    }

    /// Local port features require the owner to advertise their private capability contracts.
    /// A connected older owner can still serve the Board, so link health alone cannot establish compatibility.
    fn local_owner_needs_upgrade(&self) -> bool {
        const PORT_CAPABILITIES: [&str; 5] = [
            "hosts.connections.read",
            "handoff.snapshot",
            "project.folders",
            "archived.report",
            "window.run.lookup",
        ];
        self.reads.links.get("local").is_some_and(|link| {
            matches!(
                link.status,
                super::HostStatus::Ready | super::HostStatus::RexDown
            ) && (!link.app_audience
                || !link.upkeep_finished_only
                || PORT_CAPABILITIES
                    .iter()
                    .any(|op| !link.operations.iter().any(|item| item == op)))
        })
    }

    /// What fixes a connected engine that is too old for this preview.
    pub fn local_owner_upgrade(&self) -> Option<Upgrade> {
        self.local_owner_needs_upgrade().then(|| {
            Upgrade::new(
                self.owner().unwrap_or(&Owner::default()),
                self.found.as_ref(),
            )
        })
    }

    /// The local engine this window is connected to.
    pub fn owner(&self) -> Option<&Owner> {
        self.reads.links.get("local")?.owner.as_ref()
    }

    pub fn owner_found(&self) -> Option<&Found> {
        self.found.as_ref()
    }

    /// Asks this Mac about the owner that just answered. Reading a process and a file may be slow.
    fn find_owner(&self) {
        let pid = self.owner().and_then(|owner| owner.pid);
        let (report, wake, desktop) = (self.report.clone(), self.wake.clone(), self.desktop);
        thread::spawn(move || {
            let found = Found::read(pid, desktop());
            if report.send(Incoming::Found(pid, found)).is_ok() {
                wake();
            }
        });
    }

    /// While the running engine needs an upgrade, looks again at which Effort is installed: installing it
    /// leaves the old engine connected, and the fix is then to stop that. True while it wants another call
    /// after [`OWNER_AGAIN`].
    pub fn watch_owner(&mut self, now: f64) -> bool {
        if !self.local_owner_needs_upgrade() {
            self.found_asked = None;
            return false;
        }
        let asked = *self.found_asked.get_or_insert(now);
        if now - asked >= OWNER_AGAIN.as_secs_f64() {
            self.found_asked = Some(now);
            self.find_owner();
        }
        true
    }

    pub fn offers(&self, host: &str, op: &str) -> bool {
        self.reads.offers(host, op)
    }

    pub fn config_epoch(&self, host: &str, op: &str) -> Option<u64> {
        self.reads.config_epoch(host, op)
    }

    /// Makes one settings or project setup call ([`super::config`]) and sends it at once.
    pub fn config<T>(&mut self, call: impl FnOnce(&mut Reads) -> T) -> T {
        let result = call(&mut self.reads);
        self.flush();
        result
    }

    /// Applies everything that has arrived, without blocking.
    pub fn poll(&mut self) -> Vec<Update> {
        let mut updates = vec![];
        while let Ok(incoming) = self.incoming.try_recv() {
            updates.extend(self.apply(incoming));
        }
        updates
    }

    /// Read the current observation from the exact peer relay for this device's saved route.
    pub fn check_connection(&self, host: &str) {
        if let Some(writer) = self.writers.get(host) {
            let _ = writer.send(r#"{"connectionCheck":true}"#.into());
        }
    }

    /// Blocks for the next arrival, for headless checks. `None` when nothing came in time.
    #[allow(dead_code)]
    pub fn wait(&mut self, timeout: Duration) -> Option<Vec<Update>> {
        let incoming = self.incoming.recv_timeout(timeout).ok()?;
        Some(self.apply(incoming))
    }

    fn apply(&mut self, incoming: Incoming) -> Vec<Update> {
        let mut updates = match incoming {
            Incoming::Relay {
                host,
                connection,
                event,
            } => {
                if !self
                    .connections
                    .get(&host)
                    .is_some_and(|current| Arc::ptr_eq(current, &connection))
                {
                    return vec![];
                }
                match event {
                    RelayEvent::Opened(writer) => {
                        self.writers.insert(host, writer);
                        vec![]
                    }
                    RelayEvent::Line(line) => self.reads.line(&host, &line),
                    RelayEvent::Closed(code) => {
                        if host == "local" {
                            self.local_failure = match (self.local_engine(), code) {
                                // One that had reached its engine is only on its way back.
                                (None, _) => None,
                                (_, Some(NOT_FOUND)) => Some(LocalEngine::Missing),
                                (_, Some(STUCK_OWNER)) => Some(LocalEngine::Stuck),
                                (_, Some(FOREIGN_OWNER)) => Some(LocalEngine::Incompatible),
                                // This relay greeted as another version, not an earlier one.
                                _ if self.reads.links["local"].status
                                    == HostStatus::Unsupported =>
                                {
                                    Some(LocalEngine::Incompatible)
                                }
                                _ => Some(LocalEngine::Failed),
                            };
                        }
                        // Why it is away may have changed with nothing else.
                        let mut updates = self.relay_closed(&host);
                        updates.extend((host == "local").then_some(Update::OwnerFound));
                        if host != "local" {
                            updates.push(Update::Connection { host, status: None });
                        }
                        updates
                    }
                }
            }
            Incoming::Saved(generation, written) => self.reads.saved(generation, written),
            Incoming::Found(pid, found) => {
                // Only for the owner still connected: a replaced one has another process.
                if self.owner().is_none_or(|owner| owner.pid != pid) {
                    return vec![];
                }
                if self.found.as_ref() == Some(&found) {
                    return vec![];
                }
                self.found = Some(found);
                return vec![Update::OwnerFound];
            }
        };
        if self.found.is_none()
            && updates.iter().any(|update| matches!(update, Update::Host { host, status: HostStatus::Ready | HostStatus::RexDown } if host == "local"))
        {
            self.find_owner();
        }
        if updates.iter().any(|update| match update {
            Update::Host {
                host,
                status: HostStatus::Ready | HostStatus::RexDown,
            }
            | Update::ConfigChanged { host } => host == "local",
            _ => false,
        }) {
            self.refresh_connections();
        }
        if updates.iter().any(
            |update| matches!(update, Update::ConnectionReply { outcome, .. } if outcome.known()),
        ) {
            self.refresh_connections();
        }
        let peers = updates.iter().find_map(|update| match update {
            Update::ConnectionInventory(inventory) => Some(self.reconcile_peers(inventory)),
            _ => None,
        });
        updates.extend(peers.into_iter().flatten());
        self.flush();
        updates
    }

    /// Never blocks: a full pipe stalls only that host's writer thread.
    fn flush(&mut self) {
        for (host, line) in self.reads.take_outgoing() {
            // A missing writer means the relay is gone; its `Closed` is already on the way.
            // shortcut: no request timeout, so a silent owner leaves a view loading until reselected.
            if let Some(writer) = self.writers.get(&host) {
                let _ = writer.send(line);
            }
        }
    }
}

fn write_lines(mut stdin: ChildStdin) -> Sender<String> {
    let (send, lines) = channel::<String>();
    thread::spawn(move || {
        for line in lines {
            if writeln!(stdin, "{line}").is_err() {
                break;
            }
        }
    });
    send
}

/// Runs the relay, and runs it again after it ends, until its connection is shut down.
fn relay(
    host: String,
    argv: Vec<String>,
    connection: &Arc<Connection>,
    send: Sender<Incoming>,
    wake: &dyn Fn(),
) {
    let deliver = |event| {
        let delivered = send
            .send(Incoming::Relay {
                host: host.clone(),
                connection: connection.clone(),
                event,
            })
            .is_ok();
        wake();
        delivered
    };
    let mut reconnect = Reconnect(Reconnect::FIRST);
    loop {
        // Spawned under the lock, so a shutdown can never miss a new child.
        let pipes = {
            let mut process = connection.lock();
            if process.shut_down {
                return;
            }
            Command::new(&argv[0])
                .args(&argv[1..])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .map(|mut child| {
                    let stdin = child.stdin.take().expect("stdin is piped");
                    let stdout = child.stdout.take().expect("stdout is piped");
                    process.child = Some(child);
                    (stdin, stdout)
                })
        };
        let code = match pipes {
            Ok((stdin, stdout)) => {
                if deliver(RelayEvent::Opened(write_lines(stdin))) {
                    for line in BufReader::new(stdout).lines() {
                        let Ok(line) = line else { break };
                        reconnect.heard(&line);
                        if !deliver(RelayEvent::Line(line)) {
                            break;
                        }
                    }
                }
                let code = connection.ended();
                Connection::stop(&mut connection.lock());
                code
            }
            Err(error) => {
                // Never its path or arguments: they name this person's folders and hosts.
                eprintln!("could not start an engine relay: {error}");
                use std::io::ErrorKind::{NotFound, PermissionDenied};
                matches!(error.kind(), NotFound | PermissionDenied).then_some(NOT_FOUND)
            }
        };
        if !deliver(RelayEvent::Closed(code)) {
            return;
        }
        thread::sleep(reconnect.wait());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn an_old_engine_replaced_by_one_that_crashes_is_no_longer_called_another_version() {
        let mut client = Client::connect(vec![], || {});
        client.reads = Reads::new(["local".to_owned()]);
        let local = Arc::new(Connection::default());
        client.connections.insert("local".into(), local.clone());
        let mut after = |event| {
            client.apply(Incoming::Relay {
                host: "local".into(),
                connection: local.clone(),
                event,
            });
            client.local_engine()
        };
        let old = r#"{"version":2,"engine":"python","link":"up"}"#;
        assert_eq!(
            after(RelayEvent::Line(old.into())),
            Some(LocalEngine::Incompatible)
        );
        assert_eq!(
            after(RelayEvent::Closed(None)),
            Some(LocalEngine::Incompatible)
        );
        assert_eq!(
            after(RelayEvent::Closed(Some(1))),
            Some(LocalEngine::Failed)
        );
    }

    #[test]
    fn a_relay_that_never_reaches_its_engine_is_started_ever_less_often() {
        let mut reconnect = Reconnect(Reconnect::FIRST);
        let mut waits = |line: &str, times: usize| -> Vec<u128> {
            let next = |_| {
                reconnect.heard(line);
                reconnect.wait().as_millis()
            };
            (0..times).map(next).collect()
        };
        let status = r#"{"connectionStatus":{"state":"offline"}}"#;
        assert_eq!(waits("", 3), [500, 1000, 2000]);
        assert_eq!(waits(status, 3), [4000, 8000, 8000]);
        let up = r#"{"version":1,"engine":"typescript","link":"up"}"#;
        assert_eq!(waits(up, 2), [500, 500]);
        assert_eq!(waits("", 2), [1000, 2000]);
    }

    const OWNER: &str = "11111111-1111-4111-8111-111111111111";
    const OTHER: &str = "22222222-2222-4222-8222-222222222222";

    fn snapshot(owner: &str, studio: u64, removed: bool) -> Inventory {
        Inventory::parse(&json!({
            "status": "ready", "ownerId": owner, "rows": [
                { "name": "studio", "url": if removed { None } else { Some("http://127.0.0.1:4110") },
                  "revision": studio, "passwordPresent": false },
                { "name": "loft", "url": "http://127.0.0.1:4111",
                  "revision": 1, "passwordPresent": false },
                { "name": "staged", "url": "http://127.0.0.1:4112",
                  "revision": 1, "passwordPresent": true },
            ],
        })).unwrap()
    }

    fn running(client: &mut Client, host: &str) -> u32 {
        let stop = std::time::Instant::now() + Duration::from_secs(3);
        loop {
            if let Some(pid) = client.connections[host]
                .lock()
                .child
                .as_ref()
                .map(Child::id)
            {
                return pid;
            }
            assert!(std::time::Instant::now() < stop, "did not start {host}");
            let _ = client.wait(Duration::from_millis(20));
        }
    }

    #[test]
    fn older_local_owner_is_distinct_from_disconnection_and_clears_after_upgrade() {
        let mut client = Client::connect(vec![], || {});
        client
            .reads
            .links
            .insert("local".into(), Default::default());
        let negotiate = |client: &mut Client, complete: bool| {
            let reads = &mut client.reads;
            reads.line(
                "local",
                r#"{"link":"up","engine":"typescript","version":1}"#,
            );
            let ping: Value = serde_json::from_str(&reads.take_outgoing()[0].1).unwrap();
            assert_eq!(ping["op"], "ping");
            let operations = if complete {
                json!([
                    "portfolio",
                    "board",
                    "hosts.connections.read",
                    "handoff.snapshot",
                    "project.folders",
                    "archived.report",
                    "window.run.lookup"
                ])
            } else {
                json!(["portfolio", "board", "upkeep.preview"])
            };
            reads.line("local", &json!({"id":ping["id"],"result":{"runtime":"typescript","protocol":{
                "version":1,"audiences":["app"],"operations":operations,"upkeepFinishedOnly":complete
            }}}).to_string());
            reads.take_outgoing();
        };
        assert!(!client.local_owner_needs_upgrade());
        negotiate(&mut client, false);
        assert!(client.offers("local", "board"));
        assert!(client.local_owner_needs_upgrade());
        client.reads.closed("local");
        assert!(!client.local_owner_needs_upgrade());
        negotiate(&mut client, true);
        assert!(!client.local_owner_needs_upgrade());
    }

    #[test]
    fn installing_the_named_effort_under_an_old_engine_changes_the_fix() {
        fn app() -> PathBuf {
            std::env::temp_dir().join(format!("rune-upgrade-{}/Effort.app", std::process::id()))
        }
        const COMMIT: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        const RELAY: &str = r#"
import json, sys
print(json.dumps({"link": "up", "engine": "typescript", "version": 1}), flush=True)
for line in sys.stdin:
    frame = json.loads(line)
    if frame.get("op") == "ping":
        print(json.dumps({"id": frame["id"], "result": {"runtime": "typescript", "pid": int(sys.argv[1]),
            "protocol": {"version": 1, "operations": ["portfolio", "board"]}}}), flush=True)
"#;
        let engine = app().join("Contents/Resources/engine/node");
        std::fs::create_dir_all(&engine).unwrap();
        let install = |manifest: Value| {
            std::fs::write(engine.join("engine-artifact.json"), manifest.to_string()).unwrap();
        };
        install(json!({"desktopRelease": "0.1.4-rc.3"}));
        let pid = std::process::id();
        let argv = ["python3", "-c", RELAY, &pid.to_string()].map(String::from);
        let mut client = Client::connect(vec![("local".into(), argv.to_vec())], || {});
        client.desktop = || Some(app().join("Contents"));
        let next = |client: &mut Client, what: &str, done: &dyn Fn(&Client) -> bool| {
            let stop = std::time::Instant::now() + Duration::from_secs(20);
            while !done(client) {
                assert!(std::time::Instant::now() < stop, "never saw {what}");
                let _ = client.wait(Duration::from_millis(20));
            }
        };
        assert!(!client.watch_owner(0.0), "nothing to watch before a link");
        next(&mut client, "an old engine", &|c| {
            c.local_owner_upgrade().is_some()
        });
        next(&mut client, "what is installed", &|c| c.found.is_some());
        assert_eq!(client.local_owner_upgrade(), Some(Upgrade::Install));

        assert!(client.watch_owner(100.0));
        install(json!({"desktopRelease": "0.1.3", "sourceRevision": COMMIT}));
        // Not before the interval, and an unchanged answer is no news.
        assert!(client.watch_owner(109.0));
        assert_eq!(client.found_asked, Some(100.0));
        assert!(client.watch_owner(110.0));
        next(&mut client, "the new Effort", &|c| {
            c.local_owner_upgrade() == Some(Upgrade::StopOld(Some(pid)))
        });
        let same = client.found.clone().unwrap();
        assert!(client.apply(Incoming::Found(Some(pid), same)).is_empty());
        std::fs::remove_dir_all(app().parent().unwrap()).unwrap();
    }

    #[test]
    fn replacing_or_readding_a_peer_never_reuses_its_reader_epoch() {
        let mut client = Client::connect(vec![], || {});
        client.manage_peers(HostRelay::fixture(true), [], []);
        let discover = |client: &mut Client| {
            let reads = &mut client.reads;
            reads.line(
                "studio",
                r#"{"link":"down","engine":"typescript","version":1}"#,
            );
            let requests = reads.take_outgoing();
            let ping: Value = serde_json::from_str(&requests[0].1).unwrap();
            assert_eq!(ping["op"], "ping");
            reads.line(
                "studio",
                &json!({"id":ping["id"], "result":{"runtime":"typescript",
                    "protocol":{"version":1, "operations":["archived.report"]}}})
                .to_string(),
            );
            reads.archive_report_support("studio").unwrap().1.unwrap()
        };
        client.reconcile_peers(&snapshot(OWNER, 1, false));
        let first = discover(&mut client);
        client.reconcile_peers(&snapshot(OWNER, 2, false));
        let edited = discover(&mut client);
        assert_ne!(first, edited);
        client.reconcile_peers(&snapshot(OWNER, 3, true));
        assert!(client.reads.archive_report_support("studio").is_none());
        client.reconcile_peers(&snapshot(OTHER, 1, false));
        let replaced = discover(&mut client);
        assert_ne!(replaced, first);
        assert_ne!(replaced, edited);
    }

    #[test]
    fn changes_only_the_selected_peer_and_ignores_events_from_retired_children() {
        let launcher = HostRelay::fixture(true);
        let fixture = |name: &str| (name.to_owned(), launcher.legacy_argv(name));
        let mut client = Client::connect(
            vec![fixture("studio"), fixture("staged"), fixture("local")],
            || {},
        );
        let old = client.connections["studio"].clone();
        let old_pid = running(&mut client, "studio");
        let staged_pid = running(&mut client, "staged");
        let local_pid = running(&mut client, "local");
        client.manage_peers(launcher, ["studio".to_owned()], ["staged".to_owned()]);
        assert!(client.reconcile_peers(&Inventory::Disabled).is_empty());
        let first = snapshot(OWNER, 1, false);
        client.reconcile_peers(&first);
        assert!(old.lock().child.is_none());
        assert!(old.lock().shut_down);
        assert_ne!(running(&mut client, "studio"), old_pid);
        let studio = client.connections["studio"].clone();
        let studio_pid = running(&mut client, "studio");
        let loft_pid = running(&mut client, "loft");

        assert!(client.reconcile_peers(&first).is_empty());
        assert_eq!(running(&mut client, "studio"), studio_pid);
        let changed = client.reconcile_peers(&snapshot(OWNER, 2, false));
        assert!(
            matches!(&changed[..], [Update::PeerTopology { host, status: Some(_) }] if host == "studio")
        );
        assert_ne!(running(&mut client, "studio"), studio_pid);
        assert_eq!(running(&mut client, "loft"), loft_pid);
        assert_eq!(running(&mut client, "local"), local_pid);
        assert_eq!(running(&mut client, "staged"), staged_pid);

        for event in [
            RelayEvent::Line(r#"{"connectionStatus":{"state":"up"}}"#.into()),
            RelayEvent::Opened(channel().0),
            RelayEvent::Closed(None),
        ] {
            assert!(
                client
                    .apply(Incoming::Relay {
                        host: "studio".into(),
                        connection: studio.clone(),
                        event,
                    })
                    .is_empty()
            );
        }

        let changed = client.reconcile_peers(&snapshot(OWNER, 3, true));
        assert!(
            matches!(&changed[..], [Update::PeerTopology { host, status: None }] if host == "studio")
        );
        assert_eq!(running(&mut client, "loft"), loft_pid);
        assert!(!client.connections.contains_key("studio"));
        client.reconcile_peers(&snapshot(OTHER, 3, true));
        assert_ne!(running(&mut client, "loft"), loft_pid);
        client.reconcile_peers(&Inventory::Disabled);
        assert!(!client.connections.contains_key("loft"));
        assert_eq!(running(&mut client, "staged"), staged_pid);
    }

    #[test]
    fn provisioned_owner_with_an_older_gateway_retires_legacy_and_starts_nothing() {
        let launcher = HostRelay::fixture(false);
        let mut client = Client::connect(
            vec![("studio".into(), launcher.legacy_argv("studio"))],
            || {},
        );
        let legacy = client.connections["studio"].clone();
        running(&mut client, "studio");
        client.manage_peers(launcher, ["studio".to_owned()], []);
        let updates = client.reconcile_peers(&snapshot(OWNER, 1, false));
        assert!(legacy.lock().child.is_none());
        assert!(client.connections.is_empty());
        assert_eq!(
            updates
                .iter()
                .filter(|update| matches!(
                    update,
                    Update::PeerTopology {
                        status: Some(ConnectionStatus {
                            state: ConnectionState::GatewayUnavailable,
                            ..
                        }),
                        ..
                    }
                ))
                .count(),
            3
        );
        client.reconcile_peers(&Inventory::Disabled);
        assert!(client.connections.is_empty());
    }

    #[test]
    fn local_config_events_refresh_the_inventory_and_supersede_earlier_reads() {
        let local = Arc::new(Connection::default());
        let remote = Arc::new(Connection::default());
        let mut client = Client::connect(vec![], || {});
        client.reads = Reads::new(["local".to_owned(), "remote".to_owned()]);
        client.connections.insert("local".into(), local.clone());
        client.connections.insert("remote".into(), remote.clone());
        let (writer, sent) = channel();
        client.apply(Incoming::Relay {
            host: "local".into(),
            connection: local.clone(),
            event: RelayEvent::Opened(writer),
        });
        client.manage_peers(HostRelay::fixture(true), [], []);
        let line = |host: &str, connection: &Arc<Connection>, frame: Value| Incoming::Relay {
            host: host.into(),
            connection: connection.clone(),
            event: RelayEvent::Line(frame.to_string()),
        };
        let next = || -> Value { serde_json::from_str(&sent.try_recv().unwrap()).unwrap() };
        client.apply(line(
            "local",
            &local,
            json!({ "version": 1, "link": "down", "engine": "typescript" }),
        ));
        let ping = next();
        client.apply(line(
            "local",
            &local,
            json!({
                "id": ping["id"], "result": { "runtime": "typescript", "protocol": {
                    "version": 1, "operations": [connections::READ, editing::EDIT, editing::LOOKUP],
                }},
            }),
        ));
        let first = next();
        assert!(!client.connection_editing_available());
        assert_eq!(first["op"], "hosts.connections.read");
        assert_eq!(first["params"], json!({}));
        let config = json!({ "event": { "event": "effort.config_changed" } });
        client.apply(line("remote", &remote, config.clone()));
        assert!(sent.try_recv().is_err());
        client.apply(line("local", &local, config));
        let newest = next();
        assert_eq!(newest["op"], first["op"]);
        assert_ne!(newest["id"], first["id"]);
        let ready = json!({ "status": "ready", "ownerId": OWNER, "rows": [
            { "name": "loft", "url": "http://127.0.0.1:4110", "revision": 1, "passwordPresent": false },
        ] });
        assert!(
            client
                .apply(line(
                    "local",
                    &local,
                    json!({
                        "id": first["id"], "result": ready,
                    })
                ))
                .is_empty()
        );
        assert!(!client.connections.contains_key("loft"));
        client.apply(line(
            "local",
            &local,
            json!({ "id": newest["id"], "result": ready }),
        ));
        let loft = client.connections["loft"].clone();
        assert!(client.connection_editing_available());

        let mut scope = Scope {
            owner_id: OTHER.into(),
            request_id: OTHER.into(),
            name: "loft".into(),
            expected_revision: 1,
        };
        let action = json!({ "kind": "edit", "url": "http://127.0.0.1:4110", "credential": { "kind": "forget" } });
        assert!(
            client
                .connection_edit(scope.clone(), action.clone())
                .is_none()
        );
        assert!(sent.try_recv().is_err());
        scope.owner_id = OWNER.into();
        let id = client
            .connection_edit(scope.clone(), action.clone())
            .unwrap();
        let request = next();
        assert_eq!(request["op"], editing::EDIT);
        assert_eq!(request["params"], scope.edit(action));
        let reply = json!({ "id": id, "version": 1, "result": { "status": "known", "receipt": {
            "ownerId": OWNER, "requestId": OTHER, "name": "loft", "revision": 2,
            "version": 1, "outcome": "committed",
        } } });
        assert_eq!(
            client.apply(line("local", &local, reply)),
            [Update::ConnectionReply {
                id,
                outcome: editing::Outcome::Committed(2),
            }]
        );
        assert!(Arc::ptr_eq(&loft, &client.connections["loft"]));
        let refresh = next();
        assert_eq!(refresh["op"], connections::READ);
        let updates = client.apply(line(
            "local",
            &local,
            json!({ "id": refresh["id"], "version": 1, "code": "operation_failed" }),
        ));
        assert_eq!(
            updates,
            [Update::ConnectionInventory(Inventory::Unavailable)]
        );
        assert!(Arc::ptr_eq(&loft, &client.connections["loft"]));
        assert!(!client.connection_editing_available());
        assert!(client.connection_lookup(scope).is_none());
        assert!(sent.try_recv().is_err());
    }
}
