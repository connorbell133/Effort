//! Global setup for this Mac. The sidebar and Settings share background readiness reads.
//! Credential changes and Terminal commands still require explicit controls.

mod actions;
pub(crate) mod view;
pub(crate) use view::{guide, guide_popup};
mod harness;

use std::collections::HashSet;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::time::{Duration, Instant};

use rune::{Tx, Waker};

use super::{Section, State as Settings};
use crate::Shell;
use crate::engine::config::{Call, IncidentSummary, Reply};
use crate::engine::{HostStatus, Update};
use crate::integrations::setup_read::Status;
use crate::integrations::setup_read_process::{Adapter, Found, find};
use crate::wake::Wake;

const FRESH_ON_OPEN: Duration = Duration::from_secs(10);
const STALE_AFTER: Duration = Duration::from_secs(60);
const TIMEOUT: Duration = Duration::from_secs(5);
const POLL: Duration = Duration::from_millis(100);

#[derive(Clone, Copy, Debug)]
pub struct Tools {
    rex: bool,
    github: bool,
}

/// Search the app's PATH and standard install locations without running a shell or a tool.
pub fn probe_tools() -> Tools {
    let mut paths: Vec<PathBuf> = std::env::var_os("PATH")
        .iter()
        .flat_map(std::env::split_paths)
        .filter(|path| path.is_absolute())
        .collect();
    if let Some(home) = std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    {
        paths.push(home.join(".local/bin"));
        paths.push(home.join("Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS"));
    }
    paths.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from));
    tools_in(&paths)
}

fn tools_in(paths: &[PathBuf]) -> Tools {
    let found = |name| {
        paths.iter().any(|path| {
            path.join(name)
                .metadata()
                .is_ok_and(|info| info.is_file() && info.permissions().mode() & 0o111 != 0)
        })
    };
    Tools {
        rex: found("rex"),
        github: found("gh"),
    }
}

struct Snapshot {
    tools: Tools,
    checked: Instant,
    link: HostStatus,
}

enum History {
    Loading { request: u64, deadline: Instant },
    Unavailable,
    Ready(IncidentSummary),
}

#[derive(Default)]
pub struct State {
    pub probe: Option<fn() -> Tools>,
    pub guide_open: bool,
    harness: harness::State,
    dismissed: HashSet<String>,
    reminder_error: bool,
    next_refresh: Option<Instant>,
    link: HostStatus,
    snapshot: Option<Snapshot>,
    load: Option<(Receiver<Tools>, Instant)>,
    failed: bool,
    stale: bool,
    history: Option<History>,
    history_request: u64,
    github: Adapter,
    github_find: Option<Box<dyn Fn() -> Found + Send + Sync>>,
    github_wake: Option<Waker>,
    github_outcome: Status,
    github_checked: Option<Instant>,
    github_stale: bool,
    github_unavailable: Option<&'static str>,
    actions: actions::Actions,
    terminal_identity: Option<harness::ActionIdentity>,
}

impl State {
    pub fn load_reminders(&mut self, saved: &serde_json::Value) {
        self.dismissed = saved
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(key, value)| {
                key.starts_with(view::REMINDER_PREFIX) && value.as_str() == Some("1")
            })
            .map(|(key, _)| key.clone())
            .collect();
    }

    pub fn enable(&mut self, wake: Waker) {
        use crate::engine::transport::{desktop_folders, is_desktop};
        self.probe = Some(probe_tools);
        self.next_refresh = Some(Instant::now());
        self.github_find = Some(Box::new(|| find(&desktop_folders(), is_desktop)));
        self.github_wake = Some(wake.clone());
        self.actions.enable(wake);
    }

    fn checking(&self) -> bool {
        self.load.is_some()
            || self.github.state().status == Status::Checking
            || self.harness.pending()
    }

    fn check_harness_helper(&mut self, now: Instant) {
        if let (Some(find), Some(wake)) = (&self.github_find, &self.github_wake) {
            self.harness.check_helper(find(), now, wake.clone());
        }
    }

    fn github_failed(&self) -> bool {
        matches!(
            self.github_outcome,
            Status::Unavailable | Status::Incompatible | Status::TimedOut
        )
    }

    fn current_terminal_identity(&self, id: &str) -> Option<harness::ActionIdentity> {
        if !matches!(self.link, HostStatus::Ready | HostStatus::RexDown) {
            return None;
        }
        self.harness.terminal_identity(id, Instant::now())
    }

    fn terminal_action(&self, id: &str) -> Option<crate::settings::setup_actions::TerminalAction> {
        use crate::engine::config::SetupHarnessKind;
        use crate::settings::setup_actions::{Harness, TerminalAction};
        let harness = if matches!(id, "harness-auth" | "skills") {
            match self.current_terminal_identity(id)?.kind() {
                SetupHarnessKind::Codex => Harness::Codex,
                SetupHarnessKind::Claude => Harness::Claude,
            }
        } else {
            Harness::Other
        };
        TerminalAction::for_row(id, harness)
    }

    fn request_terminal(
        &mut self,
        action: crate::settings::setup_actions::TerminalAction,
        tx: &mut Tx,
    ) {
        if self.terminal_action(action.id()) != Some(action) {
            return;
        }
        if self.actions.request_terminal(action, tx) {
            self.terminal_identity = self.current_terminal_identity(action.id());
        }
    }

    fn terminal_preview_valid(&self) -> bool {
        self.actions.preview.pending().is_some_and(|action| {
            !action.requires_verified_harness()
                || self.terminal_identity.as_ref().is_some_and(|identity| {
                    self.current_terminal_identity(action.id()).as_ref() == Some(identity)
                })
        })
    }

    fn cancel_terminal(&mut self, tx: &mut Tx) {
        self.terminal_identity = None;
        self.actions.cancel_terminal(tx);
    }

    fn confirm_terminal(&mut self, tx: &mut Tx) {
        if self.terminal_preview_valid() {
            if self
                .actions
                .preview
                .pending()
                .is_some_and(|action| self.actions.client.preview_ready(action))
                && self.actions.client.can_start()
            {
                self.terminal_identity = None;
                self.actions.open_terminal(tx);
            }
        } else {
            self.cancel_terminal(tx);
        }
    }

    fn reconcile_terminal_preview(&mut self, tx: &mut Tx) -> bool {
        if self.actions.preview.pending().is_some() && !self.terminal_preview_valid() {
            self.cancel_terminal(tx);
            tx.focus("settings-section-setup", false);
            return true;
        }
        false
    }

    pub fn close_page(&mut self) {
        self.guide_open = false;
        self.terminal_identity = None;
        self.close_history();
        // Shared readiness reads also feed the sidebar after Settings closes.
        if self.next_refresh.is_none() {
            self.github.close();
            self.harness.close_helper();
        }
        self.actions.close();
    }

    pub(super) fn close_history(&mut self) {
        self.history = None;
    }

    fn history_answer(&mut self, request: u64, summary: Option<IncidentSummary>) {
        if matches!(self.history, Some(History::Loading { request: expected, .. }) if expected == request)
        {
            self.history = Some(summary.map_or(History::Unavailable, History::Ready));
        }
    }

    fn settle(&mut self, now: Instant, tools: Option<Tools>) {
        self.load = None;
        self.failed = tools.is_none();
        if let Some(tools) = tools {
            self.snapshot = Some(Snapshot {
                checked: now,
                tools,
                link: self.link,
            });
            self.stale = false;
        }
    }

    fn settle_github(&mut self, now: Instant) {
        let status = self.github.state().status;
        if status != Status::Checking && status != Status::Idle {
            self.github_outcome = status;
            if status == Status::Checked {
                self.github_checked = Some(now);
                self.github_stale = false;
            }
        }
    }

    fn poll(&mut self, now: Instant, tx: &mut Tx) -> bool {
        let mut changed = self.harness.poll(now, tx);
        if self.github.poll(now) {
            self.settle_github(now);
            changed = true;
        }
        if let Some(deadline) = self.github.state().deadline() {
            tx.wake_after(deadline.saturating_duration_since(now));
        }
        if let Some(checked) = self.github_checked {
            let remaining = STALE_AFTER.saturating_sub(now.duration_since(checked));
            let stale = remaining.is_zero();
            changed |= stale != self.github_stale;
            self.github_stale = stale;
            if !stale {
                tx.wake_after_key(Wake::SetupGithubStale.into(), remaining);
            }
        }
        if let Some((reply, deadline)) = &self.load {
            match reply.try_recv() {
                Ok(tools) => {
                    self.settle(now, Some(tools));
                    changed = true;
                }
                Err(TryRecvError::Empty) if now < *deadline => {
                    tx.wake_after_key(Wake::SetupLoad.into(), POLL)
                }
                Err(_) => {
                    self.settle(now, None);
                    changed = true;
                }
            }
        }
        if let Some(snapshot) = &self.snapshot {
            let remaining = STALE_AFTER.saturating_sub(now.duration_since(snapshot.checked));
            let stale = remaining.is_zero();
            changed |= stale != self.stale;
            self.stale = stale;
            if !stale {
                tx.wake_after_key(Wake::SetupToolsStale.into(), remaining);
            }
        }
        if let Some(History::Loading { deadline, .. }) = self.history {
            if now >= deadline {
                self.history = Some(History::Unavailable);
                changed = true;
            } else {
                tx.wake_after(deadline - now);
            }
        }
        changed
    }
}

impl Shell {
    fn set_setup_reminder(&mut self, key: &str, dismissed: bool, tx: &mut Tx) {
        if !view::valid_reminder(&self.global_setup, key, dismissed) {
            return;
        }
        let result = self.appearance.store(|saved| {
            if dismissed {
                saved[key] = serde_json::json!("1");
            } else if let Some(object) = saved.as_object_mut() {
                object.remove(key);
            }
        });
        self.global_setup.reminder_error = result.is_err();
        if result.is_ok() {
            if dismissed {
                self.global_setup.dismissed.insert(key.to_owned());
            } else {
                self.global_setup.dismissed.remove(key);
            }
            // The activated control has gone away. Keep focus on an available nearby action.
            let can_check = self.global_setup.probe.is_some() && !self.global_setup.checking();
            tx.focus(
                match (dismissed, can_check) {
                    (true, true) => "setup-guide-check-again",
                    (true, false) => "setup-guide-open-setup",
                    (false, true) => "setup-check-again",
                    (false, false) => "settings-section-setup",
                },
                false,
            );
        }
    }

    pub(crate) fn open_setup_guide(&mut self, tx: &mut Tx) {
        self.sidebar.scope_menu = false;
        self.sidebar.bursts_menu = None;
        self.global_setup.guide_open = true;
        self.open_global_setup(tx);
    }

    pub(crate) fn close_setup_guide(&mut self, tx: &mut Tx) {
        if self.global_setup.guide_open {
            self.global_setup.close_page();
            tx.focus("setup-guide", false);
        }
    }

    pub(crate) fn open_setup_from_guide(&mut self, tx: &mut Tx) {
        self.open_settings("setup-guide", tx);
        self.choose_section(Section::Setup, tx);
    }

    pub(super) fn open_global_setup(&mut self, tx: &mut Tx) {
        let state = &mut self.global_setup;
        state.close_history();
        state.github.open();
        if !state.guide_open {
            state.actions.open(tx);
        }
        if state.next_refresh.is_some() {
            self.refresh_setup_on_focus(true);
            return;
        }
        if state
            .snapshot
            .as_ref()
            .is_none_or(|v| v.checked.elapsed() >= FRESH_ON_OPEN)
            || state.failed
        {
            self.check_setup_tools(tx);
        }
        if self.global_setup.harness.needs_read(Instant::now()) {
            self.read_harness(false, false);
        } else if !self.global_setup.harness.pending() {
            self.global_setup.check_harness_helper(Instant::now());
        }
    }

    pub(super) fn check_global_setup(&mut self, tx: &mut Tx) {
        self.refresh_global_setup(tx, true);
    }

    fn refresh_global_setup(&mut self, tx: &mut Tx, explicit: bool) {
        if self.global_setup.checking() {
            return;
        }
        self.check_setup_tools(tx);
        let state = &mut self.global_setup;
        if state.next_refresh.is_some() {
            state.next_refresh = Some(Instant::now() + STALE_AFTER);
        }
        if state.next_refresh.is_some() || !state.guide_open {
            state.actions.check(tx, explicit);
        }
        state.github.open();
        if let (Some(find), Some(wake)) = (&state.github_find, &state.github_wake) {
            let found = find();
            let unavailable = match &found {
                Found::NoApp => {
                    Some("Install the Effort desktop app on this Mac to verify GitHub.")
                }
                Found::NoHelper => Some("Update the Effort desktop app to verify GitHub here."),
                Found::Helper { .. } => None,
            };
            let now = Instant::now();
            let wake = wake.clone();
            if state.github.refresh(found, now, move || wake()) {
                state.github_unavailable = unavailable;
                state.settle_github(now);
                if let Some(deadline) = state.github.state().deadline() {
                    tx.wake_after(deadline.saturating_duration_since(now));
                }
            }
        }
        self.read_harness(true, false);
    }

    fn check_setup_tools(&mut self, tx: &mut Tx) {
        let state = &mut self.global_setup;
        let Some(probe) = state.probe.filter(|_| state.load.is_none()) else {
            return;
        };
        let (send, receive) = mpsc::channel();
        state.failed = false;
        if std::thread::Builder::new()
            .spawn(move || {
                let _ = send.send(probe());
            })
            .is_ok()
        {
            state.load = Some((receive, Instant::now() + TIMEOUT));
            tx.wake_after_key(Wake::SetupLoad.into(), POLL);
        } else {
            state.settle(Instant::now(), None);
        }
    }

    pub fn poll_global_setup(&mut self, tx: &mut Tx) -> bool {
        let now = Instant::now();
        // Settle owned local actions even after Settings closes, so a dispatched
        // credential write cannot leave its action slot locked or lose a receipt.
        let mut actions = self.global_setup.reconcile_terminal_preview(tx);
        actions |= self.global_setup.actions.poll(now, tx);
        // Automatic checks use the same fixed reads as Check again, never a write.
        if let Some(next) = self.global_setup.next_refresh {
            if now >= next {
                if !self.global_setup.checking() {
                    self.refresh_global_setup(tx, false);
                    return true;
                }
            } else {
                tx.wake_after_key(Wake::SetupRefresh.into(), next - now);
            }
        }
        // The fixture can still exercise metadata alone.
        if self.global_setup.probe.is_some()
            && self.global_setup.snapshot.is_none()
            && self.global_setup.load.is_none()
            && !self.global_setup.failed
        {
            self.check_setup_tools(tx);
            return true;
        }
        let visible = self.global_setup.next_refresh.is_some()
            || self.settings.as_ref().map(Settings::section) == Some(Section::Setup)
            || self.global_setup.guide_open
            || self.global_setup.load.is_some()
            || self.global_setup.harness.pending()
            || self.global_setup.snapshot.is_some();
        let changed = visible && self.global_setup.poll(now, tx);
        actions | changed | self.global_setup.reconcile_terminal_preview(tx)
    }

    fn toggle_local_incidents(&mut self, tx: &mut Tx) {
        let state = &mut self.global_setup;
        if state.history.take().is_some() {
            return;
        }
        let Some(live) = &mut self.live else {
            state.history = Some(History::Unavailable);
            return;
        };
        state.history_request += 1;
        let request = state.history_request;
        state.history = Some(History::Loading {
            request,
            deadline: Instant::now() + TIMEOUT,
        });
        if let Some(update) = live.client.config(|reads| reads.setup_incidents(request)) {
            self.global_setup_update(&update);
        }
        tx.wake_after(TIMEOUT);
    }

    pub(super) fn global_setup_update(&mut self, update: &Update) -> bool {
        if self.update_harness(update) {
            return true;
        }
        match update {
            Update::Host { host, status } if host == "local" => {
                if self.global_setup.link != *status {
                    self.queue_setup_refresh();
                }
                self.global_setup.link = *status;
            }
            Update::Config { host, reply, .. } if host == "local" => match reply {
                Reply::Incidents { request, summary } => {
                    self.global_setup.history_answer(*request, summary.clone());
                    return true;
                }
                Reply::Refused {
                    call: Call::Incidents { request },
                    ..
                }
                | Reply::Lost {
                    call: Call::Incidents { request },
                } => {
                    self.global_setup.history_answer(*request, None);
                    return true;
                }
                _ => {}
            },
            _ => {}
        }
        false
    }

    pub(crate) fn refresh_setup_on_focus(&mut self, focused: bool) {
        if focused
            && self
                .global_setup
                .next_refresh
                .is_some_and(|at| at <= Instant::now() + STALE_AFTER - FRESH_ON_OPEN)
        {
            self.global_setup.next_refresh = Some(Instant::now());
        }
    }

    fn queue_setup_refresh(&mut self) {
        if let Some(next) = &mut self.global_setup.next_refresh {
            *next = (*next).min(Instant::now() + Duration::from_millis(300));
        }
    }

    fn read_harness(&mut self, explicit: bool, invalidated: bool) {
        if invalidated {
            self.global_setup
                .actions
                .terminal_messages
                .remove("harness-auth");
            self.global_setup.actions.terminal_messages.remove("skills");
        }
        let Some(live) = &mut self.live else {
            if invalidated {
                self.global_setup.harness.clear();
            }
            return;
        };
        let request = self
            .global_setup
            .harness
            .begin(Instant::now(), explicit, invalidated);
        if let Some(update) = live
            .client
            .config(|reads| reads.setup_harness_settings(request))
        {
            self.global_setup_update(&update);
        }
    }

    fn update_harness(&mut self, update: &Update) -> bool {
        let now = Instant::now();
        match update {
            Update::Host { host, status }
                if host == "local" && *status != self.global_setup.link =>
            {
                if matches!(status, HostStatus::Ready | HostStatus::RexDown) {
                    self.read_harness(false, true);
                } else {
                    self.global_setup.harness.clear();
                    self.global_setup
                        .actions
                        .terminal_messages
                        .remove("harness-auth");
                    self.global_setup.actions.terminal_messages.remove("skills");
                }
            }
            Update::ConfigChanged { host } if host == "local" => {
                self.queue_setup_refresh();
                self.read_harness(false, true);
            }
            Update::Config { host, reply, .. } if host == "local" => match reply {
                Reply::HarnessSettings { request, rows } => {
                    if !self.global_setup.harness.accepts_settings(*request) {
                        return true;
                    }
                    let kind = self
                        .global_setup
                        .harness
                        .settings(*request, Some(rows), now);
                    self.global_setup.check_harness_helper(now);
                    if let Some(kind) = kind
                        && let Some(live) = &mut self.live
                        && let Some(update) = live
                            .client
                            .config(|reads| reads.setup_skills(*request, kind))
                    {
                        self.global_setup_update(&update);
                    }
                    return true;
                }
                Reply::SetupSkills {
                    request,
                    kind,
                    available,
                } => {
                    self.global_setup
                        .harness
                        .skills(*request, *kind, Some(*available), now);
                    return true;
                }
                Reply::Refused {
                    call: Call::HarnessSettings { request },
                    ..
                }
                | Reply::Lost {
                    call: Call::HarnessSettings { request },
                } => {
                    self.global_setup.harness.settings(*request, None, now);
                    return true;
                }
                Reply::Refused {
                    call: Call::SetupSkills { request, kind },
                    ..
                }
                | Reply::Lost {
                    call: Call::SetupSkills { request, kind },
                } => {
                    self.global_setup.harness.skills(*request, *kind, None, now);
                    return true;
                }
                _ => {}
            },
            _ => {}
        }
        false
    }
}

#[cfg(test)]
mod tests;
