//! Local Setup actions. Only explicit controls can submit a mutation or Terminal
//! intent. Opening the page negotiates with the installed helper without reading a key.

use std::collections::BTreeMap;
use std::sync::mpsc::TryRecvError;
use std::time::{Duration, Instant};

use rune::{Tx, Waker};

use crate::integrations::setup_read_process::Found;
use crate::settings::setup_action_client::ActionClient;
use crate::settings::setup_action_process::{ActionRunner, find};
use crate::settings::setup_action_receipt::{Failure, Identity, Outcome, Source};
use crate::settings::setup_actions::{KeyEditor, SavedKey, TerminalAction, TerminalPreview};
use crate::wake::Wake;

pub(super) struct Actions {
    pub client: ActionClient,
    runner: ActionRunner,
    pub preview: TerminalPreview,
    pub message: Option<&'static str>,
    pub terminal_messages: BTreeMap<&'static str, &'static str>,
    terminal_pending: Option<&'static str>,
    pub removal_scroll: Option<[f32; 2]>,
    pub linear: Option<(Source, Identity)>,
    linear_checked: Option<Instant>,
    check_requested: bool,
    status_pending: bool,
    auto_blocked: bool,
    find: Option<Box<dyn Fn() -> Found + Send + Sync>>,
    wake: Option<Waker>,
    visible: bool,
}

impl Default for Actions {
    fn default() -> Self {
        Self {
            client: ActionClient::new(KeyEditor::new(false, SavedKey::Unavailable)),
            runner: ActionRunner::default(),
            preview: TerminalPreview::default(),
            message: None,
            terminal_messages: BTreeMap::new(),
            terminal_pending: None,
            removal_scroll: None,
            linear: None,
            linear_checked: None,
            check_requested: false,
            status_pending: false,
            auto_blocked: false,
            find: None,
            wake: None,
            visible: false,
        }
    }
}

impl Actions {
    pub(super) fn enable(&mut self, wake: Waker) {
        use crate::engine::transport::{desktop_folders, is_desktop};
        self.find = Some(Box::new(|| find(&desktop_folders(), is_desktop)));
        self.wake = Some(wake);
    }

    #[cfg(test)]
    pub(super) fn inject(&mut self, find: impl Fn() -> Found + Send + Sync + 'static, wake: Waker) {
        self.find = Some(Box::new(find));
        self.wake = Some(wake);
    }

    pub(super) fn open(&mut self, tx: &mut Tx) {
        self.visible = true;
        self.client.enter();
        self.ensure_runner(tx);
    }

    fn ensure_runner(&mut self, tx: &mut Tx) {
        if self.runner.running() {
            return;
        }
        let (Some(find), Some(wake)) = (&self.find, &self.wake) else {
            return;
        };
        self.message = None;
        if self.runner.start(find(), wake.clone()) && self.client.hello(&mut self.runner) {
            self.schedule(tx);
        } else {
            self.message = Some(
                "Install or update the Effort desktop app on this Mac to manage the key or open setup commands.",
            );
        }
    }

    pub(super) fn check(&mut self, tx: &mut Tx, explicit: bool) {
        // A new helper process cannot inherit the desktop's denied-Keychain cache.
        if explicit {
            self.auto_blocked = false;
        } else if self.auto_blocked {
            return;
        }
        self.ensure_runner(tx);
        self.check_requested = self.runner.running();
        if !self.check_requested {
            self.auto_blocked = true;
        }
        self.try_check(tx);
    }

    fn try_check(&mut self, tx: &mut Tx) {
        if self.check_requested && self.client.status(&mut self.runner) {
            self.check_requested = false;
            self.linear_checked = None;
            self.status_pending = true;
            self.schedule(tx);
        }
    }

    pub(super) fn close(&mut self) {
        if !self.visible {
            return;
        }
        self.visible = false;
        self.preview.cancel();
        self.terminal_messages.clear();
        self.removal_scroll = None;
        self.client.close(&mut self.runner, self.check_requested);
        if self.client.pending_id().is_none() {
            self.status_pending = false;
            self.terminal_pending = None;
        }
        self.stop_if_closed();
    }

    fn stop_if_closed(&mut self) {
        // A dispatched write remains serialized even if the page closes. A
        // validated result or exact process stop is required before retry.
        if !self.visible && !self.check_requested && self.client.pending_id().is_none() {
            self.stop();
        }
    }

    fn stop(&mut self) {
        self.runner.stop();
        self.auto_blocked |= self.check_requested || self.status_pending;
        self.check_requested = false;
        self.status_pending = false;
        self.client.disconnected();
        self.client.keys().set_available(false);
    }

    fn schedule(&self, tx: &mut Tx) {
        if let Some(deadline) = self.runner.deadline() {
            tx.wake_after(deadline.saturating_duration_since(Instant::now()));
        }
    }

    pub(super) fn save(&mut self, tx: &mut Tx) {
        self.message = Some(if self.client.save(&mut self.runner) {
            "Validating credential change…"
        } else {
            "Enter a Linear API key (8–4096 characters, no spaces)."
        });
        self.schedule(tx);
    }

    pub(super) fn remove(&mut self, tx: &mut Tx) {
        if self.client.remove(&mut self.runner) {
            self.message = Some("Validating credential change…");
            self.restore_removal_scroll(tx);
        }
        self.schedule(tx);
    }

    pub(super) fn restore_removal_scroll(&mut self, tx: &mut Tx) {
        if let Some([x, y]) = self.removal_scroll.take() {
            tx.scroll_to_instant("settings-scroll", x, y);
        }
    }

    pub(super) fn retry_refresh(&mut self, tx: &mut Tx) {
        if self.client.retry_refresh(&mut self.runner) {
            self.message = Some("Refreshing the local Effort link…");
        }
        self.schedule(tx);
    }

    pub(super) fn request_terminal(&mut self, action: TerminalAction, tx: &mut Tx) -> bool {
        // Only the admitted, fixed action ID reaches the installed helper. The
        // helper still resolves and pins its actual command, never text from UI.
        if !self.client.can_start() {
            return false;
        }
        let Some(request) = self.preview.request(action.id(), action.harness(), true) else {
            return false;
        };
        if !self.client.preview(request, &mut self.runner) {
            self.preview.cancel();
            return false;
        }
        self.terminal_pending = Some(request.id());
        self.terminal_messages.remove(request.id());
        self.schedule(tx);
        true
    }

    pub(super) fn cancel_terminal(&mut self, tx: &mut Tx) {
        let waiting = self.client.pending_id().is_some();
        self.preview.cancel();
        self.client.cancel_preview(&mut self.runner);
        if self.client.pending_id().is_none() {
            self.terminal_pending = None;
        }
        if waiting && self.client.pending_id().is_none() {
            // A cancelled pending preview must not race the next action.
            self.stop();
            let credential_message = self.message;
            self.open(tx);
            if self.message.is_none() {
                self.message = credential_message;
            }
        }
    }

    pub(super) fn open_terminal(&mut self, tx: &mut Tx) {
        if let Some(action) = self.preview.pending()
            && let Some(intent) = self.preview.confirm()
            && self.client.open_terminal(intent, &mut self.runner)
        {
            self.terminal_pending = Some(action.id());
            self.terminal_messages
                .insert(action.id(), "Opening the setup command preview…");
        }
        self.schedule(tx);
    }

    pub(super) fn linear_verified(&self) -> bool {
        self.linear_checked.is_some()
    }

    pub(super) fn poll(&mut self, now: Instant, tx: &mut Tx) -> bool {
        let mut changed = false;
        if let Some(checked) = self.linear_checked {
            let remaining =
                Duration::from_secs(60).saturating_sub(now.saturating_duration_since(checked));
            if remaining.is_zero() {
                self.linear_checked = None;
                // Known optional readiness also appears in the sidebar guide.
                changed = true;
            } else {
                tx.wake_after_key(Wake::SetupLinearStale.into(), remaining);
            }
        }
        if !self.runner.running() {
            if self.client.pending_id().is_some() {
                self.stop();
                self.preview.cancel();
                self.settle_message(Some(
                    "The local Setup helper disconnected. Check again before retrying.",
                ));
                return true;
            }
            return changed;
        }
        if self
            .runner
            .deadline()
            .is_some_and(|deadline| now >= deadline)
        {
            self.stop();
            self.preview.cancel();
            self.settle_message(Some(
                "Setup action timed out. The result could not be verified. Check again before retrying.",
            ));
            return true;
        }
        for _ in 0..8 {
            match self.runner.receive() {
                Ok(line) => {
                    if let Some(outcome) = self.client.receive(&line, &mut self.runner) {
                        changed = true;
                        if self.client.pending_id().is_none() {
                            self.runner.settled();
                        }
                        self.settle(outcome);
                    }
                }
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    self.stop();
                    self.preview.cancel();
                    self.settle_message(Some(
                        "The local Setup helper disconnected. Check again before retrying.",
                    ));
                    return true;
                }
            }
        }
        self.stop_if_closed();
        if !self.client.ready() && self.client.pending_id().is_none() {
            self.stop();
        }
        self.try_check(tx);
        self.schedule(tx);
        changed
    }

    // Terminal status belongs to the originating Setup row. A Linear write or
    // status read must never replace that row's independently verified result.
    fn settle_message(&mut self, message: Option<&'static str>) {
        if let Some(row) = self.terminal_pending {
            if self.visible {
                match message {
                    Some(message) => {
                        self.terminal_messages.insert(row, message);
                    }
                    None => {
                        self.terminal_messages.remove(row);
                    }
                }
            }
            if self.client.pending_id().is_none() {
                self.terminal_pending = None;
            }
        } else {
            self.message = message;
        }
    }

    fn settle(&mut self, outcome: Result<Outcome, Failure>) {
        if self.status_pending {
            self.auto_blocked = !matches!(&outcome, Ok(Outcome::LinearStatus { source, identity }) if *source != Source::Unavailable && *identity != Identity::Unknown);
            self.status_pending = false;
        }
        let retain_message = matches!(&outcome, Ok(Outcome::Ready | Outcome::LinearStatus { .. }));
        let (message, close_preview) = match outcome {
            Ok(Outcome::Ready) => {
                self.client.keys().set_available(true);
                (None, false)
            }
            Ok(Outcome::LinearStatus { source, identity }) => {
                self.linear = Some((source, identity));
                self.linear_checked = Some(Instant::now());
                (None, false)
            }
            Ok(Outcome::Saved { .. }) => {
                self.auto_blocked = false;
                self.linear = Some((Source::Saved, Identity::Ready));
                self.linear_checked = Some(Instant::now());
                (Some("Key saved in macOS Keychain."), false)
            }
            Ok(Outcome::Removed { .. }) => {
                self.auto_blocked = false;
                self.linear = None;
                self.linear_checked = None;
                (
                    Some("Saved key removed. An inherited environment key may still be used."),
                    false,
                )
            }
            Ok(Outcome::Current) => (Some("Engine refresh completed."), false),
            Ok(Outcome::RefreshPending) => (
                Some(
                    "Engine refresh pending; reconnect to apply saved credentials to active work.",
                ),
                false,
            ),
            Ok(Outcome::PreviewReady) => (None, false),
            Ok(Outcome::Opened) => (
                Some("Opened in Terminal. Press Enter there to run, then Check again here."),
                true,
            ),
            Err(Failure::IdentityRejected) => (
                Some(
                    "Linear key could not be validated; the saved key was not replaced. Check the key and connection.",
                ),
                false,
            ),
            Err(Failure::ChangeUnverified | Failure::MalformedReply) => (
                Some("Credential change could not be verified. Check again."),
                true,
            ),
            Err(Failure::Cancelled) => (None, true),
            Err(
                Failure::TerminalUnavailable
                | Failure::UnsupportedAction
                | Failure::PreviewRequired,
            ) => (
                Some("Could not open the setup command preview. Try again."),
                true,
            ),
            Err(_) => (
                Some("Setup action unavailable. Update the Effort desktop app or check again."),
                true,
            ),
        };
        if !retain_message || self.terminal_pending.is_some() {
            self.settle_message(message);
        }
        if close_preview {
            self.preview.cancel();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    #[test]
    fn closing_setup_keeps_pending_read_but_cancels_key_edit() {
        use rune::a11y::Action;
        use std::fs;
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!("rune-linear-close-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let runtime = dir.join("runtime");
        let script = dir.join("setup-action-helper.js");
        fs::write(&runtime, "#!/bin/sh\nexec python3 \"$1\"\n").unwrap();
        fs::set_permissions(&runtime, fs::Permissions::from_mode(0o700)).unwrap();
        fs::write(
            &script,
            include_str!("../../../../tests/fixtures/rune/settings/setup-action-process.py"),
        )
        .unwrap();
        fs::write(dir.join("linear-unavailable"), "").unwrap();
        let mut rt = crate::tests::window_sized((960.0, 600.0));
        rt.update(|s, tx| {
            s.global_setup.actions.inject(
                move || Found::Helper {
                    runtime: runtime.clone(),
                    script: script.clone(),
                },
                Arc::new(|| {}),
            );
            s.open_settings("settings", tx);
        });
        rt.frame(0.0);
        crate::tests::act(&mut rt, "settings-section-setup", Action::Click);
        rt.update(|s, tx| s.global_setup.actions.check(tx, false));
        crate::tests::pump(&mut rt, "Linear status request dispatched", |_| {
            fs::read_to_string(dir.join("calls.txt")).is_ok_and(|v| v == "hello\nlinear.status\n")
        });
        rt.update(|s, _| {
            assert!(s.global_setup.actions.status_pending);
            s.global_setup
                .actions
                .client
                .keys()
                .draft()
                .replace_str("fixture-only");
        });
        crate::tests::act(&mut rt, "settings-section-appearance", Action::Click);
        rt.update(|s, _| {
            let actions = &mut s.global_setup.actions;
            assert!(!actions.visible);
            assert!(actions.status_pending);
            assert!(!actions.client.can_start());
            assert_eq!(actions.client.keys().draft().len(), 0);
        });
        fs::write(dir.join("linear-release"), "").unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if crate::tests::read(&mut rt, |s| {
                let actions = &s.global_setup.actions;
                actions.linear == Some((Source::Unavailable, Identity::Unknown))
                    && !actions.runner.running()
            }) {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "denied status was not retained after closing Setup"
            );
            std::thread::yield_now();
        }
        rt.update(|s, tx| {
            let actions = &mut s.global_setup.actions;
            assert!(actions.auto_blocked);
            actions.check(tx, false);
            assert!(!actions.runner.running());
        });
        assert_eq!(
            fs::read_to_string(dir.join("calls.txt")).unwrap(),
            "hello\nlinear.status\n"
        );
        drop(rt);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn denied_keychain_access_waits_for_an_explicit_refresh() {
        let checks = Arc::new(AtomicUsize::new(0));
        let mut rt = crate::tests::window_sized((960.0, 600.0));
        rt.update(|s, tx| {
            let actions = &mut s.global_setup.actions;
            let count = checks.clone();
            actions.inject(
                move || {
                    count.fetch_add(1, Ordering::SeqCst);
                    Found::NoApp
                },
                Arc::new(|| {}),
            );
            actions.status_pending = true;
            actions.settle(Ok(Outcome::LinearStatus {
                source: Source::Unavailable,
                identity: Identity::Unknown,
            }));
            actions.check(tx, false);
            assert_eq!(checks.load(Ordering::SeqCst), 0);
            actions.check(tx, true);
            assert_eq!(checks.load(Ordering::SeqCst), 1);
        });
    }
}
