//! Archive effort's Confirm: one journaled `upkeep.apply` with exactly the resources the engine
//! listed in the preview the dialog shows, on the host it came from. `UpkeepDialog.run` in the
//! renderer: stale or failed resources are listed and the preview is read again; a lost reply is
//! never resent, only dismissed once the operator has looked.

use super::{Apply, SuccessFocus, Upkeep};
use crate::Shell;
use crate::engine::recovery::{Rejected, State, Submission};
use crate::model::{Selection, Target};

fn selected_identity(s: &Shell) -> Option<&Target> {
    match &s.nav.selection {
        Selection::Open(target) | Selection::Unresolved(target, _) => Some(target),
        Selection::None
        | Selection::Project(..)
        | Selection::NewEffort(_)
        | Selection::AddProject => None,
    }
}

fn same_upkeep(entry: &Submission, target: &Target, action: Upkeep) -> bool {
    entry.op == "upkeep.apply"
        && entry.host == target.host
        && entry.params["effort"] == target.session
        && entry.params["action"] == action.op()
        && entry.params["block"].as_str() == target.worker.as_deref()
        && (target.worker.is_none() || entry.params["exactBlock"] == true)
}

impl Shell {
    /// Confirm on the dialog shown for `shown`. Sends nothing unless [`super::Dashboard::archive_request`]
    /// binds the request to this preview now, and no Archive of this effort is unsettled.
    pub fn confirm_upkeep(&mut self, shown: &Target, action: Upkeep) {
        if self.dashboard.upkeep_action != action {
            return;
        }
        if shown.worker.is_none() {
            let valid = match &self.dashboard.upkeep_sidebar_origin {
                Some(origin) => {
                    origin == &self.nav.selection
                        && super::sidebar_effort_upkeep_unavailable(self, shown, action).is_none()
                }
                None => self.nav.open_target() == Some(shown),
            };
            if !valid {
                return;
            }
        }
        let key = (shown.clone(), action);
        if self
            .dashboard
            .applies
            .get(&key)
            .is_some_and(|a| a.id.is_some())
        {
            return;
        }
        let Some(Ok(params)) = self.dashboard.archive_request(shown) else {
            return;
        };
        let close = self
            .dashboard
            .exact_close
            .clone()
            .filter(|close| close.target == *shown);
        let focus_origin = close
            .as_ref()
            .and_then(|_| selected_identity(self).cloned());
        if let Some(reason) = super::checkout_actions::unsettled(self, shown) {
            self.dashboard.applies.insert(
                key,
                Apply {
                    close,
                    focus_origin,
                    failure: Some(reason.into()),
                    ..Apply::default()
                },
            );
            return;
        }
        let Some(live) = &mut self.live else { return };
        if let Some(open) = live.client.submissions().iter().find(|e| {
            e.op == "upkeep.apply"
                && e.host == shown.host
                && e.params["effort"] == shown.session
                && !e.state.finished()
        }) {
            let same_action = same_upkeep(open, shown, action);
            self.dashboard.applies.insert(key, Apply {
                id: same_action.then(|| open.id.clone()),
                close: close.clone(),
                focus_origin,
                failure: Some(format!("An earlier upkeep ({}) of this effort is unconfirmed. Inspect the resources before applying anything else.", open.params["action"].as_str().unwrap_or_default())),
                ..Apply::default()
            });
            return;
        }
        // One write: a lost reply is never resent (`InspectStatus`), and the journal refuses the
        // same write again while one is unconfirmed.
        let entry = match live.client.submit(&shown.host, "upkeep.apply", params) {
            Ok(id) => Apply {
                id: Some(id),
                close,
                focus_origin,
                ..Apply::default()
            },
            Err(Rejected::Unconfirmed(_)) => Apply {
                close,
                focus_origin,
                failure: Some(format!(
                    "An earlier {} of this effort is not confirmed. Check the effort’s blocks and worktrees before confirming again.",
                    action.label()
                )),
                ..Apply::default()
            },
            Err(Rejected::NotSent(code)) => Apply {
                close,
                focus_origin,
                failure: Some(format!("{} failed: not sent ({code}).", action.label())),
                ..Apply::default()
            },
        };
        self.dashboard.applies.insert(key, entry);
    }

    #[cfg(test)]
    pub fn confirm_archive(&mut self, shown: &Target) {
        self.confirm_upkeep(shown, Upkeep::Archive);
    }

    /// The operator has looked after `shown`'s lost reply: forget it and read its preview again.
    pub fn dismiss_upkeep(&mut self, shown: &Target, action: Upkeep) {
        let key = (shown.clone(), action);
        let (Some(id), Some(live)) = (
            self.dashboard.applies.get(&key).and_then(|a| a.id.clone()),
            &mut self.live,
        ) else {
            return;
        };
        if live
            .client
            .submissions()
            .iter()
            .any(|entry| entry.id == id && same_upkeep(entry, shown, action))
            && live.client.dismiss(&id).is_ok()
        {
            self.dashboard.applies.remove(&key);
            if self.showing(shown, action) {
                self.read_preview(shown);
            }
        }
    }

    /// After each batch of updates: settle Confirm's writes, then read a stale preview again.
    pub fn archive_follow_up(&mut self) {
        let keys: Vec<_> = self.dashboard.applies.keys().cloned().collect();
        for (target, action) in keys {
            self.settle_upkeep(&target, action);
        }
        if let Some(target) = self.dashboard.stale_preview() {
            self.read_preview(&target);
        }
    }

    /// Toast expiry and initial dialog focus restoration happen on the UI transaction.
    pub(crate) fn poll_upkeep_success(&mut self, now: f64, tx: &mut rune::Tx) -> bool {
        let mut changed = false;
        if let Some(SuccessFocus {
            target,
            opener,
            worker_origin,
            sidebar_origin,
        }) = self.dashboard.success_focus.take()
        {
            if let Some(origin) = sidebar_origin {
                if self.nav.selection == origin {
                    let row_visible = self
                        .sidebar_sessions()
                        .iter()
                        .any(|row| row.host == target.host && row.id == target.session);
                    let focus = if opener == "sidebar-toggle" || row_visible {
                        opener
                    } else {
                        "project-scope".to_owned()
                    };
                    tx.focus(focus, false);
                }
            } else if target.worker.is_some() && selected_identity(self) == worker_origin.as_ref() {
                let focus = if opener == "sidebar-toggle" || self.nav.worker(&target).is_some() {
                    opener
                } else {
                    Target::session(&target.host, &target.session).key("session")
                };
                tx.focus(focus, false);
            } else if target.worker.is_none() && self.nav.open_target() == Some(&target) {
                tx.focus(opener, false);
            }
            changed = true;
        }
        for toast in self
            .dashboard
            .successes
            .iter_mut()
            .filter(|toast| toast.visible)
        {
            let since = *toast.since.get_or_insert(now);
            let due = 5.0 - (now - since);
            if due > 0.0 {
                tx.wake_after(std::time::Duration::from_secs_f64(due));
            } else {
                // Keep its exact owner result reviewable from the dashboard action menu.
                toast.visible = false;
                changed = true;
            }
        }
        changed
    }

    /// `target`'s dialog is the one open.
    fn showing(&self, target: &Target, action: Upkeep) -> bool {
        self.dashboard.upkeep_action == action
            && self
                .dashboard
                .archive
                .as_ref()
                .is_some_and(|(t, _)| t == target)
    }

    fn settle_upkeep(&mut self, target: &Target, action: Upkeep) {
        let key = (target.clone(), action);
        let (Some(id), Some(live)) = (
            self.dashboard.applies.get(&key).and_then(|a| a.id.clone()),
            &mut self.live,
        ) else {
            return;
        };
        let submission = live
            .client
            .submissions()
            .iter()
            .find(|entry| entry.id == id);
        let wrong_target = submission.is_some_and(|entry| !same_upkeep(entry, target, action));
        let state = submission
            .filter(|entry| same_upkeep(entry, target, action))
            .map(|entry| entry.state.clone());
        let mut reread = false;
        let mut completed = None;
        let Some(entry) = self.dashboard.applies.get_mut(&key) else {
            return;
        };
        if wrong_target {
            entry.id = None;
            entry.failure = Some("The recovery entry is for a different target. Inspect that action's original scope.".into());
            return;
        }
        match state {
            // Dismissed elsewhere: nothing is left to settle.
            None => entry.id = None,
            Some(State::Sending | State::Checking | State::Pending) => {}
            Some(State::Settled(result)) => {
                let resources = result["resources"].as_array().cloned().unwrap_or_default();
                let issue = |r: &serde_json::Value| {
                    if target.worker.is_some() {
                        r["status"] != "applied"
                    } else {
                        matches!(r["status"].as_str(), Some("stale" | "failed"))
                    }
                };
                if resources.iter().any(issue) {
                    let line = |r: &serde_json::Value| {
                        let label = r["label"].as_str().unwrap_or("A resource");
                        let disposition = match r["status"].as_str() {
                            Some("applied") => "Applied",
                            Some("stale") => "Stale",
                            Some("kept") => "Kept",
                            Some("failed") => "Failed",
                            _ => "Unknown outcome",
                        };
                        format!("{label} · {}", r["reason"].as_str().unwrap_or(disposition))
                    };
                    let applied = resources
                        .iter()
                        .filter(|r| r["status"] == "applied")
                        .map(line);
                    entry.outcomes = applied
                        .chain(resources.iter().filter(|r| issue(r)).map(line))
                        .collect();
                    reread = true;
                } else {
                    let lines: Vec<String> = result["lines"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|l| l.as_str().map(str::to_owned))
                        .collect();
                    let summary = if action == Upkeep::Archive {
                        let (steps, kept) = super::archive::sentences(&lines);
                        steps.into_iter().chain(kept).collect::<Vec<_>>()
                    } else {
                        vec![super::plan::summary(&lines)]
                    };
                    let summary: Vec<_> = summary
                        .into_iter()
                        .filter(|line| !line.is_empty())
                        .collect();
                    completed = Some(if summary.is_empty() {
                        vec![
                            match action {
                                Upkeep::Sweep => "Nothing to sweep.",
                                Upkeep::Retire => "Nothing to retire.",
                                _ => "Nothing to archive.",
                            }
                            .into(),
                        ]
                    } else {
                        summary
                    });
                }
                entry.id = None;
                let _ = live.client.dismiss(&id);
            }
            Some(State::Refused(code)) => {
                entry.failure = Some(format!("{} failed: {code}.", action.label()));
                entry.id = None;
                let _ = live.client.dismiss(&id);
            }
            // Lost while it ran: it may have archived. Nothing is resent.
            Some(_) => {
                entry.failure = Some(if let Some(close) = &entry.close {
                    format!(
                        "The reply for {} ({}) on host {} was lost. Check the original Board and Archived before dismissing. Nothing is sent again.",
                        close.name,
                        target.worker.as_deref().unwrap_or_default(),
                        target.host
                    )
                } else {
                    format!(
                        "{}’s reply was lost while it ran, so it may have changed resources. Check the effort’s blocks and worktrees, then dismiss this.",
                        action.label()
                    )
                });
            }
        }
        if let Some(lines) = completed {
            let close = entry.close.clone();
            let focus_origin = entry.focus_origin.clone();
            let lines = if close.is_some() {
                vec!["Its chat stays readable under Archived.".into()]
            } else {
                lines
            };
            if close.is_some() {
                self.worker_selection.forget_target(target);
            }
            if self.showing(target, action) {
                let opener = self.dashboard.upkeep_opener.take();
                let sidebar_origin = self.dashboard.upkeep_sidebar_origin.take();
                if target.worker.is_some() {
                    self.dashboard.dismiss_worker_close();
                } else {
                    self.dashboard.archive = None;
                    self.dashboard.reading = false;
                }
                if let Some(opener) = opener {
                    self.dashboard.success_focus = Some(SuccessFocus {
                        target: target.clone(),
                        opener,
                        worker_origin: focus_origin,
                        sidebar_origin,
                    });
                }
            }
            self.dashboard
                .successes
                .retain(|toast| toast.target != *target || toast.action != action);
            self.dashboard.successes.push(super::Success {
                target: target.clone(),
                action,
                close,
                lines,
                since: None,
                visible: true,
            });
            self.dashboard.applies.remove(&key);
        }
        // Only its own dialog reads its effort's preview again.
        if reread && self.showing(target, action) {
            self.read_preview(target);
        }
    }
}
