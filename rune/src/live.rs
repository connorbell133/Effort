//! Applies the engine client's updates to the window state. Selection stays a host-qualified
//! [`Target`](crate::model::Target): updates only change what it resolves to.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;

use rune::{Tx, Waker};
use serde_json::json;

use crate::engine::connections::Inventory;
use crate::engine::recovery::{Rejected, State};
use crate::engine::transport::Client;
use crate::engine::{ConnectionState, ConnectionStatus, HostStatus, Message, Read, Update};
use crate::integrations::{attachments, notes};
use crate::model::{
    Author, HostState, Line, Navigator, Selection, Session, SessionKind, Target, Worker,
};
use crate::operator::Sent;
use crate::wake::Wake;
use crate::{Panel, Shell};

pub struct Live {
    pub client: Client,
    /// Set when the local relay is the installed Effort's, looked for again on Retry.
    pub(crate) installed: Option<Waker>,
    pub(crate) connection_editor: Option<crate::settings::connection_editor::EditorState>,
    /// Only this device's configured peer relays. Staged overrides have no saved route here.
    pub connections: Option<BTreeMap<String, ConnectionStatus>>,
    /// The peers the local owner's latest inventory names, once it has listed them.
    pub(crate) saved_connections: Option<HashSet<String>>,
    /// The last conversation read per worker, which may arrive before its board row.
    transcripts: HashMap<Target, Vec<Line>>,
    pub(crate) transcript_pages: HashMap<Target, crate::engine::TranscriptPage>,
    pub(crate) action_boards: HashMap<Target, serde_json::Value>,
    /// Why the write journal could not be opened: then nothing can be sent.
    journal: Result<(), String>,
    /// The open worker's screen, kept for the target it was read for.
    screen: Option<Screen>,
    /// When the screen was last asked for (the poll clock), `None` to ask at once.
    pub(crate) screen_at: Option<f64>,
    /// Hosts whose Rex sessions changed, and when to read their list again (the poll clock).
    settling: HashMap<String, f64>,
}

/// Rex reports a new session before the engine has listed it, so the list is read this long after
/// the first report. The desktop waits as long, but after the last one (`changed`,
/// `rexConnection.ts`); counted from the first, steady changes cannot hold the read back.
const SETTLE_SECS: f64 = 0.3;

struct Screen {
    target: Target,
    text: Option<String>,
    error: Option<String>,
}

/// When a relay respawns, keep last-seen metadata for its original address until it reads
/// a new portfolio. A changed address can never inherit the former peer's metadata.
fn peer_status(old: &ConnectionStatus, next: Option<&ConnectionStatus>) -> ConnectionStatus {
    use ConnectionState::*;
    let Some(next) = next else {
        let state = match old.state {
            Locked | Invalid | GatewayUnavailable => old.state,
            _ => Down,
        };
        return ConnectionStatus {
            state,
            ..old.clone()
        };
    };
    let mut row = next.clone();
    if row.url.is_some() && row.url == old.url {
        if row.efforts.is_none() {
            row.efforts = old.efforts;
        }
        if row.version.is_none() && matches!(row.state, Connecting | Down | Locked) {
            row.version.clone_from(&old.version);
        }
        if row.state == Connecting && matches!(old.state, Down | Locked) {
            row.state = old.state;
        }
    }
    row
}

/// Where the write journal and the Inbox marks are kept: the preview's bundle identifier when
/// installed, `Effort Rune` from a checkout. Production uses `EFFORT_RUNE_STATE` directly;
/// unit windows use it as a private parent and always get separate journals.
fn state_dir() -> PathBuf {
    let override_dir = std::env::var_os("EFFORT_RUNE_STATE").filter(|d| !d.is_empty());
    #[cfg(test)]
    {
        test_state_dir(override_dir.map(PathBuf::from))
    }
    #[cfg(not(test))]
    {
        if let Some(dir) = override_dir {
            return dir.into();
        }
        // The installed preview keeps its state under its own bundle identifier.
        let folder = if crate::engine::transport::bundled() {
            "com.connorbell133.effort.rune-preview"
        } else {
            "Effort Rune"
        };
        let home = std::env::var_os("HOME").unwrap_or_default();
        PathBuf::from(home)
            .join("Library/Application Support")
            .join(folder)
    }
}

#[cfg(test)]
fn test_state_dir(parent: Option<PathBuf>) -> PathBuf {
    use std::sync::atomic::{AtomicU64, Ordering};
    static WINDOW: AtomicU64 = AtomicU64::new(0);
    let n = WINDOW.fetch_add(1, Ordering::Relaxed);
    parent
        .unwrap_or_else(std::env::temp_dir)
        .join(format!("rune-state-{}-{n}", std::process::id()))
}

#[cfg(test)]
#[test]
fn test_state_paths_are_unique_with_or_without_a_private_parent() {
    let base = std::env::temp_dir().join("synthetic-private-runner");
    // Inject the parent directly. Setting a process env var would race all other unit tests.
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let first = std::thread::spawn({
        let base = base.clone();
        let barrier = barrier.clone();
        move || {
            barrier.wait();
            test_state_dir(Some(base))
        }
    });
    barrier.wait();
    let second = test_state_dir(Some(base.clone()));
    let first = first.join().unwrap();
    assert_ne!(first, second);
    assert_eq!(first.parent(), Some(base.as_path()));
    assert_eq!(second.parent(), Some(base.as_path()));
    let default = test_state_dir(None);
    assert_eq!(default.parent(), Some(std::env::temp_dir().as_path()));
    assert_ne!(default, test_state_dir(None));
    // Exercise the real test entry point with whatever environment the runner supplied.
    let a = state_dir();
    let b = state_dir();
    assert_ne!(a, b);
    assert_eq!(a.parent(), b.parent());
    if let Some(parent) = std::env::var_os("EFFORT_RUNE_STATE").filter(|d| !d.is_empty()) {
        assert_eq!(a.parent(), Some(PathBuf::from(parent).as_path()));
    }
}

/// `SentMessageRow.logic`'s `PURPOSE`.
fn purpose(purpose: &str) -> &'static str {
    match purpose {
        "kickoff" => "Kickoff from Effort",
        "handoff" => "Handoff from Effort",
        "nudge" => "Nudge from Effort",
        "notice" => "Notice from Effort",
        "review" => "Review from Effort",
        _ => "Message from Effort",
    }
}

/// Who wrote a transcript message, from the sender the engine recorded (`sentLabel`). A sending
/// block is named as this effort's board names it now, else by its recorded name.
pub(crate) fn line(message: Message, session: Option<&Session>) -> Line {
    let sender = &message.sender;
    let author = match (message.role.as_str(), sender["kind"].as_str()) {
        ("user", None) => Author::You,
        ("user", Some("effort")) => {
            Author::Sent(purpose(sender["purpose"].as_str().unwrap_or("")).into())
        }
        ("user", Some(_)) => {
            let current = session
                .filter(|s| sender["effort"] == s.id.as_str())
                .and_then(|s| s.workers.iter().find(|w| sender["block"] == w.id.as_str()))
                .map(|w| w.name.as_str());
            let name = current
                .or(sender["name"].as_str())
                .filter(|n| !n.is_empty())
                .unwrap_or("another agent");
            Author::Sent(format!("Message from {name}"))
        }
        ("assistant", _) => Author::Assistant,
        _ => Author::Worker,
    };
    Line {
        text: message.text,
        author,
        id: (!message.id.trim().is_empty()).then_some(message.id),
        tool: message.tool,
    }
}

impl Shell {
    #[cfg(test)]
    pub(crate) fn fixture_transcript(&mut self, target: Target, records: Vec<serde_json::Value>) {
        let messages = records
            .iter()
            .filter_map(crate::engine::transcript_message)
            .collect();
        let live = self.live.get_or_insert_with(|| Live {
            client: Client::connect(Vec::new(), || {}),
            installed: None,
            connections: None,
            saved_connections: None,
            connection_editor: None,
            transcripts: HashMap::new(),
            transcript_pages: HashMap::new(),
            action_boards: HashMap::new(),
            journal: Ok(()),
            screen: None,
            screen_at: None,
            settling: HashMap::new(),
        });
        live.apply(
            &mut self.nav,
            vec![Update::Transcript {
                target,
                messages,
                page: crate::engine::TranscriptPage {
                    records,
                    start: 0,
                    whole: true,
                },
            }],
        );
    }

    /// Replaces the fixture with what each `(host, relay argv)` reports, and opens the write
    /// journal and Inbox marks. Without the journal every write is refused.
    pub fn connect(&mut self, hosts: Vec<(String, Vec<String>)>, wake: Waker) {
        self.connect_in(hosts, wake, state_dir());
    }

    #[cfg(test)]
    pub(crate) fn connect_editor_fixture(&mut self, argv: Vec<String>, state: PathBuf) {
        self.connect_in(
            vec![("local".into(), argv)],
            std::sync::Arc::new(|| {}),
            state,
        );
        let live = self
            .live
            .as_mut()
            .expect("connected to the synthetic owner");
        live.connection_editor = Some(Default::default());
        live.connections = Some(BTreeMap::new());
        live.client.enable_fixture_editor();
    }

    pub(crate) fn connect_in(
        &mut self,
        hosts: Vec<(String, Vec<String>)>,
        wake: Waker,
        dir: PathBuf,
    ) {
        let inventory = hosts
            .iter()
            .map(|(host, _)| (host.clone(), HostState::Unavailable))
            .collect();
        self.nav = Navigator::new(inventory, vec![]);
        self.presentation.clear();
        self.composer.leave();
        self.dashboard = crate::dashboard::Dashboard::default();
        self.dashboard.live = true;
        let mut client = Client::connect(hosts, move || wake());
        let journal = client.use_journal(dir.join("requests.json"));
        if let Err(e) = &journal {
            eprintln!("sending is off: {e}");
        }
        self.operator.use_marks(dir.join("inbox.json"));
        self.changes.use_filter(dir.join("changes-filter.json"));
        self.use_saved_sidebar(dir.join("sidebar.json"));
        self.appearance.use_saved(dir.join("client-settings.json"));
        self.global_setup.load_reminders(self.appearance.saved());
        let notify = crate::settings::notifications::Prefs::read(self.appearance.saved());
        self.notes.set_prefs(notify);
        self.live = Some(Live {
            client,
            installed: None,
            connections: None,
            saved_connections: None,
            connection_editor: None,
            transcripts: HashMap::new(),
            transcript_pages: HashMap::new(),
            action_boards: HashMap::new(),
            journal,
            screen: None,
            screen_at: None,
            settling: HashMap::new(),
        });
    }

    /// What would make the open worker's changes differ, as far as the window is told.
    fn open_worker_state(&self) -> Option<[Option<String>; 3]> {
        let worker = self.nav.worker(self.nav.open_target()?)?;
        Some([
            self.nav.status().map(str::to_owned),
            worker.since.clone(),
            worker.cwd.clone(),
        ])
    }

    /// Why the draft for `target` cannot be sent now, or `None` when it can.
    pub fn send_blocked(&self, target: &Target) -> Option<String> {
        let live = self.live.as_ref()?;
        if self.nav.worker(target).is_none() {
            return Some("This worker is not on the host's board.".into());
        }
        let why = match live.client.writable(&target.host, "block.send") {
            Ok(()) => return None,
            Err("no_journal") => match &live.journal {
                Err(e) => format!("Sending is off: {e}."),
                Ok(()) => "Sending is off.".into(),
            },
            Err("unavailable") => format!("Host {} is not connected to Rex.", target.host),
            Err("unsupported_operation") => format!(
                "The engine on host {} does not accept messages from this app.",
                target.host
            ),
            Err(code) => format!("Sending is unavailable ({code})."),
        };
        Some(why)
    }

    /// Sends the trimmed draft to exactly this worker on its own host, through the journal. The
    /// draft clears once the send is journaled and dispatched; a refusal before dispatch keeps it.
    pub fn send(&mut self, target: &Target) {
        if self.composer_bare(target) {
            return;
        }
        if self.send_blocked(target).is_some() {
            return;
        }
        let (Some(live), Some(worker)) = (&mut self.live, &target.worker) else {
            return;
        };
        let Some(draft) = self.drafts.get_mut(target) else {
            return;
        };
        let text = draft.text.trim().to_owned();
        let attached = self.attachments.get_mut(target).filter(|a| !a.is_empty());
        if text.is_empty() && attached.is_none() {
            return;
        }
        // Files go as paths after the text; one that cannot be copied keeps the draft as it is.
        let text = match attached.map(|a| attachments::message(a, &target.session, worker, &text)) {
            None => text,
            Some(Ok(message)) => message,
            Some(Err(why)) => {
                self.operator.refused.insert(target.clone(), why);
                return;
            }
        };
        let params = json!({"effort": target.session, "block": worker, "text": text});
        match live.client.submit(&target.host, "block.send", params) {
            Ok(id) => {
                // A new model would lose the field's focus identity; this keeps the caret there.
                draft.clear();
                self.attachments.remove(target);
                self.operator
                    .sent_at
                    .insert(target.clone(), std::time::SystemTime::now());
                self.operator.refused.remove(target);
                self.operator.last_send.insert(target.clone(), id.clone());
                // Its own line comes after what the conversation holds now.
                let after = live
                    .transcript_pages
                    .get(target)
                    .map_or(0, |page| page.start + page.records.len());
                self.operator.sent.push(Sent {
                    id,
                    target: target.clone(),
                    text,
                    after,
                    at: std::time::SystemTime::now(),
                    kept: false,
                });
            }
            Err(Rejected::Unconfirmed(_)) => {
                self.operator.refused.insert(
                    target.clone(),
                    "This message was already sent and its delivery is not confirmed. Check the conversation, then dismiss that notice before sending it again.".into(),
                );
            }
            Err(Rejected::NotSent(code)) => {
                self.operator
                    .refused
                    .insert(target.clone(), format!("Not sent ({code})."));
            }
        }
    }

    /// Marks a notification read or archived on this device. Resolves nothing.
    pub fn mark_inbox(
        &mut self,
        host: &str,
        effort: &str,
        id: &str,
        read: Option<bool>,
        archived: Option<bool>,
    ) {
        let Some(session) = self.nav.session(host, effort) else {
            return;
        };
        let Some(item) = session.inbox.iter().find(|i| i.id == id) else {
            return;
        };
        if let Some(on) = read {
            self.operator.set_read(session, item, on);
        }
        if let Some(on) = archived {
            self.operator.set_archived(session, item, on);
        }
    }

    /// Why a message that was not sent cannot be dismissed yet: its bubble is its only copy, and
    /// the composer it would return to holds something else.
    pub(crate) fn dismiss_blocked(&self, id: &str) -> Option<&'static str> {
        let sent = self.operator.sent.iter().find(|sent| sent.id == id)?;
        let mut entries = self.live.as_ref()?.client.submissions().iter();
        let refused = entries.any(|e| e.id == id && matches!(e.state, State::Refused(_)));
        (refused && !composer_empty(&self.drafts, &self.attachments, &sent.target))
            .then_some("Send or clear what is in the composer before dismissing this.")
    }

    /// The operator checked the worker after a send that failed: forget it, and give its text
    /// back to that worker's composer, ahead of a newer draft, unless the conversation shows it
    /// arrived. Sends nothing.
    pub fn dismiss_delivery(&mut self, id: &str) {
        if self.dismiss_blocked(id).is_some() {
            return;
        }
        let Some(live) = &mut self.live else { return };
        if live.client.dismiss(id).is_err() {
            return;
        }
        let Some(at) = self.operator.sent.iter().position(|sent| sent.id == id) else {
            return;
        };
        let arrived = self.operator.recorded(&live.transcript_pages, |_| false)[at].is_some();
        let sent = self.operator.sent.remove(at);
        if arrived
            || give_back(
                &mut self.drafts,
                &self.attachments,
                &sent.target,
                &sent.text,
            )
        {
            return;
        }
        let draft = self.drafts.entry(sent.target).or_default();
        // The same words typed again, to send once this notice is gone, are not doubled.
        if draft.text.trim() == sent.text {
            return;
        }
        // Only files may be attached, with nothing typed.
        let gap = if draft.text.is_empty() { "" } else { "\n\n" };
        let ahead = sent.text + gap;
        let caret = ahead.len() + draft.focus;
        draft.set_caret(0);
        draft.insert(&ahead);
        draft.set_caret(caret);
    }

    /// Tells the engine what is now selected, so it reads that and retires earlier reads.
    pub fn read_selection(&mut self, target: Target) {
        self.composer.leave();
        self.asking.leave();
        if let Some(live) = &mut self.live {
            // The next poll reads the new selection's screen at once, from nothing.
            live.screen_at = None;
            live.screen = None;
            // A Changes pick belongs to that block alone (Electron's `storedPick`).
            if self.panel == Panel::Changes && !self.changes.is_for(&target) {
                self.panel = Panel::Session;
            }
            self.changes.follow(&target);
            let updates = live.client.select(target);
            self.apply(updates);
        }
    }

    /// Applies whatever has arrived, and reads the open worker's screen again when it shows one
    /// (`useScreenState`: every 250 ms while shown; a hidden window, like a hidden Chromium
    /// window's timers, every second). True when something arrived.
    pub fn poll(&mut self, now: f64, tx: &mut Tx) -> bool {
        let screen = self
            .nav
            .open_target()
            .filter(|t| self.nav.worker(t).is_some_and(Worker::shows_screen))
            // A host that is away or without Rex has no screen to read; its return reads it.
            .filter(|t| self.nav.stale_reason(&t.host).is_none())
            // `BlockScreen` pauses while the live terminal covers it.
            .is_some_and(|t| !self.terminal_shown(t));
        let Some(live) = &mut self.live else {
            // No engine (the fixture), but Settings' test still waits for permission and posts.
            if self.notes.deliver(now, &self.nav) {
                tx.wake_after_key(Wake::Notes.into(), std::time::Duration::from_secs(1));
            }
            return self.poll_checkout_success(now, tx) | self.poll_burst_success(now, tx);
        };
        let mut updates = live.client.poll();
        if live.client.watch_owner(now) {
            tx.wake_after_key(Wake::Owner.into(), crate::engine::transport::OWNER_AGAIN);
        }
        if self.inspector.elapsed(now) {
            updates.extend(live.client.inspect_session(self.inspector.target(), true));
        }
        if self.inspector.target().is_some() {
            tx.wake_after_key(Wake::Inspector.into(), std::time::Duration::from_secs(30));
        }
        for host in live.client.take_unsettled() {
            live.settling.entry(host).or_insert(now + SETTLE_SECS);
        }
        let settled: Vec<String> = live
            .settling
            .extract_if(|_, at| now >= *at)
            .map(|(host, _)| host)
            .collect();
        for host in settled {
            updates.extend(live.client.refresh_portfolio(&host));
        }
        if let Some(at) = live.settling.values().copied().reduce(f64::min) {
            tx.wake_after_key(
                Wake::Settling.into(),
                std::time::Duration::from_secs_f64(at - now),
            );
        }
        let shown =
            !std::mem::replace(&mut self.notes.visible, tx.window_visible()) && self.notes.visible;
        // A host that cannot read screens says so once; asking again would only repeat it.
        if screen && !live.screen_unsupported() {
            let every = if tx.window_visible() { 0.25 } else { 1.0 };
            if live.screen_at.is_none_or(|at| now - at >= every) {
                live.screen_at = Some(now);
                updates.extend(live.client.read_screen());
            }
            tx.wake_after_key(
                Wake::Screen.into(),
                std::time::Duration::from_secs_f64(every),
            );
        }
        // `useDiffState`: the open worker's changes, read on selection, on window focus and when
        // its row or its conversation changes.
        if live.client.take_followed() {
            self.changes.refresh();
        }
        // Only while the panel shows, as `ChatRightPanel` holds it: each read is several git
        // processes. A panel that shows later polls as it mounts. Dictation wants the changed
        // files' names whether it shows or not, and any diff has them.
        let dictating = || {
            let target = self.nav.open_target();
            self.changes.diff.is_none() && target.is_some_and(|t| self.mic.recording(t))
        };
        if self.changes.stale && (self.changes.shown.get() || dictating()) {
            let (asked, read) = live.client.read_diff(self.changes.recorded);
            self.changes.stale = !asked;
            // A host that cannot read them refuses at once, each time: once is enough to say.
            updates.extend(read.into_iter().filter(|u| self.changes.news(u)));
        }
        let (due, next) = live.client.tick(now);
        updates.extend(due);
        if let Some(at) = next {
            let wait = std::time::Duration::from_secs_f64((at - now).max(0.0));
            tx.wake_after_key(Wake::Reads.into(), wait);
        }
        crate::transcript_view::hold_reading(self, &updates, tx);
        // The same screen or changes again, or the same failure, are nothing new to draw.
        let changed = self.live.as_ref().is_some_and(|live| {
            updates
                .iter()
                .any(|u| live.news(u) && self.asking.news(u) && self.changes.news(u))
        });
        self.apply(updates);
        let changed = changed | (shown && self.visit_open()) | self.poll_approvals(now, tx);
        let changed = if let Some(live) = &mut self.live
            && let Some(editor) = &mut live.connection_editor
        {
            if self
                .settings
                .as_ref()
                .is_none_or(|state| state.section() != crate::settings::Section::Connections)
            {
                editor.discard_hidden(&mut live.client);
            }
            editor.poll(&mut live.client, tx) | changed
        } else {
            changed
        };
        let changed = self.composer_tick(now, tx) || changed;
        if self.notes.deliver(now, &self.nav) {
            tx.wake_after_key(Wake::Notes.into(), std::time::Duration::from_secs(1));
        }
        self.poll_provision(tx)
            | self.poll_assign(now, tx)
            | changed
            | self.poll_burst_profiles()
            | self.poll_upkeep_success(now, tx)
            | self.poll_checkout_success(now, tx)
            | self.poll_burst_success(now, tx)
    }

    /// What the open worker's screen shows: its text once read (`None` while the first read
    /// runs) and the last read's error. Only ever the open worker's.
    pub fn screen(&self, target: &Target) -> (Option<&str>, Option<&str>) {
        match self.live.as_ref().and_then(|l| l.screen.as_ref()) {
            Some(screen) if screen.target == *target => {
                (screen.text.as_deref(), screen.error.as_deref())
            }
            _ => (None, None),
        }
    }

    pub fn inspect_session(&mut self, target: Option<&Target>) {
        let Some(live) = &mut self.live else { return };
        if self.inspector.follow(target) {
            let updates = live.client.inspect_session(target, false);
            self.apply(updates);
        }
    }

    pub fn refresh_inspector_work(&mut self, target: &Target) {
        let Some(live) = &mut self.live else { return };
        self.inspector.refreshing_work(target.clone());
        let updates = live.client.refresh_board(target);
        self.apply(updates);
    }

    /// Retry on This Mac's engine: another relay at once, to the Effort installed now. A window
    /// that found none at launch gets the installed app's helpers with it.
    pub fn reconnect_local(&mut self) {
        let Some(live) = &mut self.live else { return };
        let argv = live.installed.clone().map(|wake| {
            let owner = crate::engine::transport::installed_relay();
            self.use_installed_helpers(&owner, wake);
            owner
        });
        let Some(live) = &mut self.live else { return };
        let updates = live.client.reconnect_local(argv);
        self.apply(updates);
    }

    /// Retry on a host's list that could not be read.
    pub fn retry_list(&mut self, host: &str) {
        let Some(live) = &mut self.live else { return };
        let updates = live.client.refresh_portfolio(host);
        self.apply(updates);
    }

    /// Reads Archive's dry run for the dashboard dialog open on `target`.
    pub fn read_preview(&mut self, target: &Target) {
        self.dashboard.begin_preview(target);
        let Some(live) = &mut self.live else { return };
        let updates = live
            .client
            .read_preview(target, self.dashboard.upkeep_action.op());
        self.apply(updates);
    }

    pub(crate) fn apply(&mut self, updates: Vec<Update>) {
        if self.live.is_none() {
            return;
        }
        // Each effort's dashboard reads its own Board on its own host, as the rows do.
        for update in &updates {
            self.composer.update(update);
            self.archived_chat_update(update);
            self.archived_report_update(update);
            self.inspector.receive(update);
            self.asking.receive(update);
            self.live_file_update(update);
            if self.retire_batch_update(update) {
                continue;
            }
            match update {
                Update::Workers {
                    host,
                    session,
                    rows,
                } => {
                    let key = (host.clone(), session.clone());
                    match crate::dashboard::home::Home::parse(&rows.board) {
                        Some(home) => self.dashboard.homes.insert(key, home),
                        None => self.dashboard.homes.remove(&key),
                    };
                }
                Update::Sessions { host, sessions } => {
                    self.provision.observe_portfolio(host, sessions);
                    self.dashboard.listed(host, sessions);
                }
                Update::PeerTopology { host, .. } => {
                    self.dashboard.listed(host, &[]);
                    self.dashboard.homes.retain(|(owner, _), _| owner != host);
                    self.dashboard.host_left(host);
                    self.worker_selection.forget_host(host);
                    if self
                        .menu
                        .as_ref()
                        .is_some_and(|target| target.host == *host)
                    {
                        self.menu = None;
                    }
                }
                Update::Failed {
                    host,
                    read: Read::Board { session },
                    code,
                } if code == "ambiguous_session" => {
                    self.dashboard
                        .homes
                        .remove(&(host.clone(), session.clone()));
                    let target = Target::session(host, session);
                    self.worker_selection.forget_scope(&target);
                    if self.nav.open_target().is_some_and(|selection| {
                        selection.host == *host && selection.session == *session
                    }) {
                        self.transcript_controls.leave();
                        self.asking.leave();
                    }
                    if self
                        .menu
                        .as_ref()
                        .is_some_and(|t| t.host == *host && t.session == *session)
                    {
                        self.menu = None;
                    }
                }
                Update::Config { host, reply, .. } => {
                    if host == "local" {
                        self.provision.read_reply(reply);
                    }
                    self.add_project_reply(host, reply);
                }
                Update::Connection { host, status: None } => self.add_project_peer_left(host),
                Update::Diff {
                    target,
                    recorded,
                    diff,
                } => self.changes.received(target, *recorded, diff),
                Update::Failed {
                    host,
                    read:
                        Read::Diff {
                            session,
                            block,
                            recorded,
                        },
                    code,
                } => self
                    .changes
                    .failed(&Target::worker(host, session, block), *recorded, code),
                Update::Host { host, status } if *status != HostStatus::Ready => {
                    self.dashboard.host_left(host);
                    if *status != HostStatus::RexDown {
                        self.add_project_peer_left(host);
                    }
                }
                Update::Preview {
                    host,
                    session,
                    block,
                    action,
                    finished_only: false,
                    lines,
                    resources,
                } => self.dashboard.previewed_upkeep(
                    host,
                    session,
                    block.as_deref(),
                    action,
                    lines.clone(),
                    resources.clone(),
                ),
                Update::Failed {
                    host,
                    read:
                        Read::Preview {
                            session,
                            block,
                            action,
                            finished_only: false,
                        },
                    code,
                } => self.dashboard.preview_failed_upkeep(
                    host,
                    session,
                    block.as_deref(),
                    action,
                    code,
                ),
                _ => {}
            }
        }
        self.retire_listed_creations();
        self.archive_follow_up();
        for update in &updates {
            self.burst_update(update);
        }
        self.burst_follow_up();
        // The mic reads each effort's dictation settings and Board.
        for update in &updates {
            self.mic_update(update);
        }
        // Settings hears its own replies, a host coming back, and the efforts each host lists.
        let (config, updates): (Vec<_>, Vec<_>) = updates
            .into_iter()
            .partition(crate::settings::only_settings);
        for update in config.into_iter().chain(
            updates
                .iter()
                .filter(|u| matches!(u, Update::Host { .. } | Update::Sessions { .. }))
                .cloned(),
        ) {
            self.settings_update(update);
        }
        let before = self.open_worker_state();
        let closed = self.nav.closed_selection().map(|(t, _)| t.clone());
        let Some(live) = &mut self.live else { return };
        let inboxes = notes::inboxes(&updates);
        live.apply(&mut self.nav, updates);
        let resumed = closed.filter(|t| self.nav.open_target() == Some(t));
        self.retire_batch_follow_up();
        self.settings_follow_efforts();
        // A board or host change for the open worker: its changes may be different now.
        if before != self.open_worker_state() {
            self.changes.stale = true;
        }
        let Some(live) = &mut self.live else { return };
        // A send settles off screen: a refusal gives the text back to an empty draft, and a
        // delivered one leaves once the conversation shows it.
        let recorded = self.operator.recorded(&live.transcript_pages, |id| {
            let entry = live.client.submissions().iter().find(|e| e.id == id);
            !entry.is_some_and(|e| {
                matches!(
                    e.state,
                    State::Sending | State::Checking | State::Settled(_)
                )
            })
        });
        let (mut done, mut kept) = (vec![], vec![]);
        for (i, sent) in self.operator.sent.iter().enumerate() {
            let Sent {
                id, target, text, ..
            } = sent;
            let entry = live.client.submissions().iter().find(|e| e.id == *id);
            let state = entry.map(|e| &e.state);
            let latest = self.operator.last_send.get(target) == Some(id);
            match state {
                None => done.push(id.clone()),
                Some(State::Refused(_)) if sent.kept => {}
                Some(State::Refused(code)) => {
                    if latest {
                        self.operator.sent_at.remove(target);
                    }
                    if give_back(&mut self.drafts, &self.attachments, target, text) {
                        let why = not_sent(entry.and_then(|e| e.reason()), code);
                        self.operator.refused.insert(target.clone(), why);
                        done.push(id.clone());
                    } else {
                        kept.push(i);
                    }
                }
                // The owner confirmed it. A conversation shows it once recorded; a worker shown
                // by its screen has no conversation to record it, so the receipt retires it.
                // Its terminal text is never taken as an acknowledgement.
                Some(State::Settled(_)) => {
                    if recorded[i].is_some()
                        || sent.expired()
                        || self.nav.worker(target).is_some_and(Worker::shows_screen)
                    {
                        done.push(id.clone());
                    }
                }
                Some(State::Sending | State::Checking) => {}
                // `unmarkSent`: a send that failed does not show Sent.
                Some(_) if latest => {
                    self.operator.sent_at.remove(target);
                }
                Some(_) => {}
            }
        }
        for i in kept {
            self.operator.sent[i].kept = true;
        }
        self.operator.retire(&done, &recorded);
        self.visit_open();
        self.notify(&inboxes);
        self.update_badge();
        // The worker came back under its ID: what it did meanwhile is read as when it is opened.
        if let Some(target) = resumed {
            self.drafts.entry(target.clone()).or_default();
            self.read_selection(target);
        }
    }

    /// `ChatView`: looking at a worker reads its reports, also those that arrive while it is
    /// open. A window nobody can see reads nothing; the next poll that finds it visible does.
    pub(crate) fn visit_open(&mut self) -> bool {
        self.notes.visible
            && self.nav.open_target().cloned().is_some_and(|open| {
                match (self.nav.session(&open.host, &open.session), &open.worker) {
                    (Some(session), Some(worker)) => self.operator.visit(session, worker),
                    _ => false,
                }
            })
    }
}

/// Puts `text` back in `target`'s composer if nothing is in it. False when it holds something.
fn give_back(
    drafts: &mut HashMap<Target, rune::TextEdit>,
    attachments: &HashMap<Target, Vec<attachments::Attachment>>,
    target: &Target,
    text: &str,
) -> bool {
    let empty = composer_empty(drafts, attachments, target);
    if empty {
        let draft = drafts.entry(target.clone()).or_default();
        draft.text = text.to_owned();
        draft.set_caret(text.len());
    }
    empty
}

fn composer_empty(
    drafts: &HashMap<Target, rune::TextEdit>,
    attachments: &HashMap<Target, Vec<attachments::Attachment>>,
    target: &Target,
) -> bool {
    drafts.get(target).is_none_or(|d| d.text.trim().is_empty())
        && attachments.get(target).is_none_or(Vec::is_empty)
}

/// What to say of a send known not to have reached the worker.
pub(crate) fn not_sent(reason: Option<String>, code: &str) -> String {
    match reason {
        Some(why) => format!("Not sent. {why}"),
        None => format!("Not sent ({code})."),
    }
}

impl Live {
    /// The open screen failed because its host does not offer `screen`.
    fn screen_unsupported(&self) -> bool {
        self.screen
            .as_ref()
            .is_some_and(|s| s.error.as_deref() == Some("unsupported_operation"))
    }

    /// Whether `update` changes what the window shows: a screen read that returned the same
    /// text, or failed the same way again, does not.
    fn news(&self, update: &Update) -> bool {
        let same = |target: &Target| self.screen.as_ref().filter(|s| s.target == *target);
        match update {
            Update::Connection { host, status } => self
                .connections
                .as_ref()
                .and_then(|peers| peers.get(host))
                .is_some_and(|old| *old != peer_status(old, status.as_ref())),
            Update::Screen { target, text } => same(target)
                .is_none_or(|s| s.text.as_deref() != Some(text.as_str()) || s.error.is_some()),
            Update::Failed {
                host,
                read: Read::Screen { session, block },
                code,
            } => same(&Target::worker(host, session, block))
                .is_none_or(|s| s.error.as_deref() != Some(code.as_str())),
            _ => true,
        }
    }

    fn apply(&mut self, nav: &mut Navigator, updates: Vec<Update>) {
        for update in updates {
            match update {
                Update::Connection { host, status } => {
                    if status.is_none()
                        && let Some(editor) = &mut self.connection_editor
                    {
                        editor.peer_setup_disconnected(&host, &mut self.client);
                    }
                    if let Some(row) = self
                        .connections
                        .as_mut()
                        .and_then(|peers| peers.get_mut(&host))
                    {
                        *row = peer_status(row, status.as_ref());
                    }
                }
                // Settings → About and the sidebar read it from the client.
                Update::OwnerFound => {}
                Update::PeerTopology { host, status } => {
                    if let Some(editor) = &mut self.connection_editor {
                        editor.peer_setup_disconnected(&host, &mut self.client);
                    }
                    nav.sessions.retain(|session| session.host != host);
                    nav.closed.retain(|target, _| target.host != host);
                    self.transcripts.retain(|target, _| target.host != host);
                    self.transcript_pages
                        .retain(|target, _| target.host != host);
                    self.action_boards.retain(|target, _| target.host != host);
                    if self
                        .screen
                        .as_ref()
                        .is_some_and(|screen| screen.target.host == host)
                    {
                        self.screen = None;
                        self.screen_at = None;
                    }
                    let peers = self.connections.get_or_insert_with(BTreeMap::new);
                    if let Some(status) = status {
                        if let Some((_, state)) =
                            nav.hosts.iter_mut().find(|(name, _)| name == &host)
                        {
                            *state = HostState::Unavailable;
                        } else {
                            nav.hosts.push((host.clone(), HostState::Unavailable));
                        }
                        peers.insert(host, status);
                    } else {
                        nav.hosts.retain(|(name, _)| name != &host);
                        peers.remove(&host);
                    }
                }
                Update::ConnectionInventory(inventory) => {
                    self.saved_connections = match &inventory {
                        // A removed connection keeps its revision there, without an address.
                        Inventory::Ready(saved) => Some(
                            saved
                                .rows
                                .iter()
                                .filter(|(_, row)| row.url.is_some())
                                .map(|(name, _)| name.clone())
                                .collect(),
                        ),
                        Inventory::Disabled | Inventory::Unavailable => None,
                    };
                    if let Some(editor) = &mut self.connection_editor {
                        editor.inventory(inventory, &mut self.client);
                    }
                }
                Update::PeerSetupReply {
                    host,
                    selector,
                    id,
                    rows,
                } => {
                    if let Some(editor) = &mut self.connection_editor {
                        editor.peer_setup_reply(&host, &selector, id, rows);
                    }
                }
                Update::ConnectionReply { id, outcome } => {
                    if let Some(editor) = &mut self.connection_editor {
                        editor.reply(&mut self.client, id, outcome);
                    }
                }
                Update::Host { host, status } => {
                    if host == "local" && status == HostStatus::Disconnected {
                        self.saved_connections = None;
                    }
                    if host == "local"
                        && matches!(status, HostStatus::Disconnected | HostStatus::Unsupported)
                        && let Some(editor) = &mut self.connection_editor
                    {
                        editor.disconnected(&mut self.client);
                    }
                    let state = match status {
                        HostStatus::Ready | HostStatus::RexDown => HostState::Available,
                        HostStatus::Disconnected | HostStatus::Unsupported => {
                            HostState::Unavailable
                        }
                    };
                    for (id, at) in &mut nav.hosts {
                        if *id == host {
                            *at = state;
                        }
                    }
                    // What the host offers is negotiated afresh: ask for its screen again, and
                    // keep the last one until it answers.
                    if let Some(screen) = self.screen.as_mut().filter(|s| s.target.host == host) {
                        screen.error = None;
                        self.screen_at = None;
                    }
                    // Without Rex the last Board is history: its workers keep the state it gave
                    // them, and every view of the host says so.
                    if status == HostStatus::RexDown {
                        nav.rex_down.insert(host);
                    } else {
                        nav.rex_down.remove(&host);
                    }
                }
                Update::Sessions { host, sessions } => {
                    let fresh: Vec<Session> = sessions
                        .into_iter()
                        .filter(|row| row.live)
                        .map(|row| Session {
                            workers: nav
                                .session(&host, &row.id)
                                .map(|s| s.workers.clone())
                                .unwrap_or_default(),
                            // Its Board's inbox while that is current; else the summary's, so an
                            // effort whose Board is not read still notifies and counts.
                            inbox: match (nav.session(&host, &row.id), row.signals.inbox) {
                                (Some(s), _) if self.client.has_board(&host, &row.id) => {
                                    s.inbox.clone()
                                }
                                (_, Some(inbox)) => inbox,
                                (s, None) => s.map(|s| s.inbox.clone()).unwrap_or_default(),
                            },
                            host: host.clone(),
                            name: row
                                .label
                                .clone()
                                .filter(|label| !label.is_empty())
                                .unwrap_or_else(|| row.id.clone()),
                            label: row.label,
                            id: row.id,
                            kind: if row.effort {
                                SessionKind::Effort
                            } else {
                                SessionKind::Plain
                            },
                        })
                        .collect();
                    if let Some(open) = nav.open_target().filter(|t| t.host == host)
                        && !fresh.iter().any(|s| s.id == open.session)
                    {
                        let session = open.session.clone();
                        nav.keep_closing(&host, &session, |_| false);
                    }
                    nav.sessions.retain(|s| s.host != host);
                    nav.sessions.extend(fresh);
                }
                Update::Workers {
                    host,
                    session,
                    rows,
                } => {
                    let effort = Target::session(&host, &session);
                    if rows.board["actions"].is_array() {
                        self.action_boards.insert(
                            effort,
                            serde_json::json!({
                                "name": rows.board["name"],
                                "orchestrator": rows.board["orchestrator"],
                                "notices": rows.board["notices"],
                                "actions": rows.board["actions"],
                            }),
                        );
                    } else {
                        self.action_boards.remove(&effort);
                    }
                    nav.keep_closing(&host, &session, |id| {
                        rows.workers.iter().any(|row| row.id == id)
                    });
                    // A late Board of a session that is not listed opens nothing in its place.
                    let gone = nav.session(&host, &session).is_none();
                    nav.closed.retain(|t, _| {
                        gone || t.host != host
                            || t.session != session
                            || !rows
                                .workers
                                .iter()
                                .any(|row| Some(&row.id) == t.worker.as_ref())
                    });
                    let workers = rows
                        .workers
                        .into_iter()
                        .map(|row| {
                            let target = Target::worker(&host, &session, &row.id);
                            Worker {
                                output: self.transcripts.get(&target).cloned().unwrap_or_default(),
                                id: row.id,
                                name: row.name,
                                state: row.state,
                                accepted: row.accepted,
                                unfinished: row.unfinished,
                                reported_done: row.reported_done,
                                since: row.since,
                                role: row.role,
                                harness: row.harness,
                                transcript: row.transcript,
                                cwd: row.cwd,
                            }
                        })
                        .collect();
                    if let Some(s) = nav
                        .sessions
                        .iter_mut()
                        .find(|s| s.host == host && s.id == session)
                    {
                        s.workers = workers;
                        s.inbox = rows.inbox;
                    }
                }
                Update::Transcript {
                    target,
                    messages,
                    page,
                } => {
                    // A closed worker's owner may have nothing recorded: what was read stays.
                    if messages.is_empty() && nav.closed.contains_key(&target) {
                        continue;
                    }
                    let session = nav.session(&target.host, &target.session);
                    let lines = messages.into_iter().map(|m| line(m, session)).collect();
                    self.transcript_pages.insert(target.clone(), page);
                    self.show(nav, target, lines);
                }
                Update::Screen { target, text } => {
                    self.screen = Some(Screen {
                        target,
                        text: Some(text),
                        error: None,
                    });
                }
                // Settings applies the config ones ([`Shell::apply`]); the dashboard reads previews.
                Update::Submissions
                | Update::Live { .. }
                | Update::ArchiveTranscript { .. }
                | Update::ArchiveReport { .. }
                | Update::Failed {
                    read: Read::ArchiveReport { .. },
                    ..
                }
                | Update::Session { .. }
                | Update::FileLookup { .. }
                | Update::LiveFile { .. }
                | Update::Archived { .. }
                | Update::Preview { .. }
                | Update::RetireBatchBoard { .. }
                | Update::BurstProfiles { .. }
                | Update::BurstChecked { .. }
                | Update::BurstCheckSaid { .. }
                | Update::Diff { .. }
                | Update::Config { .. }
                | Update::ConfigChanged { .. }
                | Update::ComposerCommands { .. }
                | Update::ComposerModels { .. } => {}
                Update::Failed { host, read, code } => {
                    if self.news(&Update::Failed {
                        host: host.clone(),
                        read: read.clone(),
                        code: code.clone(),
                    }) {
                        // Never the read itself: it names sessions, workers and files.
                        eprintln!("{} failed: {code}", read.op());
                    }
                    if code == "ambiguous_session"
                        && let Read::Board { session } = &read
                    {
                        nav.closed
                            .retain(|t, _| t.host != host || t.session != *session);
                        self.transcripts
                            .retain(|t, _| t.host != host || t.session != *session);
                        // The projected transcript and action snapshots added by the row renderer
                        // must not outlive the same canonical selector's legacy transcript cache.
                        self.transcript_pages
                            .retain(|t, _| t.host != host || t.session != *session);
                        self.action_boards
                            .retain(|t, _| t.host != host || t.session != *session);
                        if self
                            .screen
                            .as_ref()
                            .is_some_and(|s| s.target.host == host && s.target.session == *session)
                        {
                            self.screen = None;
                            self.screen_at = None;
                        }
                    }
                    // `useLiveState`: a failed read keeps the last screen, with the error beside it.
                    if let Read::Screen { session, block } = &read {
                        let target = Target::worker(&host, session, block);
                        match &mut self.screen {
                            Some(screen) if screen.target == target => {
                                screen.error = Some(code.clone());
                            }
                            _ => {
                                self.screen = Some(Screen {
                                    target,
                                    text: None,
                                    error: Some(code.clone()),
                                });
                            }
                        }
                    }
                    // A conversation that could not be read must not look empty.
                    if let Read::Transcript { session, block } = read {
                        let target = Target::worker(&host, &session, &block);
                        if !self.transcripts.contains_key(&target) {
                            let line = format!("This conversation could not be read ({code}).");
                            self.show(nav, target, vec![line.as_str().into()]);
                        }
                    }
                }
            }
        }
        // The same identity may now resolve differently: a host left or came back.
        // A link the route refused is refused whatever the hosts say, so it is left as it is.
        if let Selection::Open(target) | Selection::Unresolved(target, _) = &nav.selection
            && !matches!(&nav.selection, Selection::Unresolved(_, e) if e.is_final())
        {
            nav.open(target.clone());
        }
    }

    fn show(&mut self, nav: &mut Navigator, target: Target, lines: Vec<Line>) {
        let worker = nav
            .sessions
            .iter_mut()
            .filter(|s| s.host == target.host && s.id == target.session)
            .flat_map(|s| &mut s.workers)
            .find(|w| Some(&w.id) == target.worker.as_ref());
        if let Some(worker) = worker {
            worker.output.clone_from(&lines);
        } else if let Some(closed) = nav.closed.get_mut(&target) {
            closed.worker.output.clone_from(&lines);
        }
        self.transcripts.insert(target, lines);
    }
}
