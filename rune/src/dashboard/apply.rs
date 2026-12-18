//! Archive effort's Confirm: one journaled `upkeep.apply` with exactly the resources the engine
//! listed in the preview the dialog shows, on the host it came from. `UpkeepDialog.run` in the
//! renderer: stale or failed resources are listed and the preview is read again; a lost reply is
//! never resent, only dismissed once the operator has looked.

use super::{Apply, Upkeep};
use crate::Shell;
use crate::engine::recovery::{Rejected, State, Submission};
use crate::model::Target;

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
        if self.dashboard.upkeep_action != action
            || (shown.worker.is_none() && self.nav.open_target() != Some(shown))
        {
            return;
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
                ..Apply::default()
            },
            Err(Rejected::Unconfirmed(_)) => Apply {
                failure: Some(format!(
                    "An earlier {} of this effort is not confirmed. Check the effort’s blocks and worktrees before confirming again.",
                    action.label()
                )),
                ..Apply::default()
            },
            Err(Rejected::NotSent(code)) => Apply {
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
                        format!("{label} · {}", r["reason"].as_str().unwrap_or("Applied"))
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
                    entry.done = Some(super::archive::sentences(&lines));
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
                entry.failure = Some(format!(
                    "{}’s reply was lost while it ran, so it may have changed resources. Check the effort’s blocks and worktrees, then dismiss this.",
                    action.label()
                ));
            }
        }
        // Only its own dialog reads its effort's preview again.
        if reread && self.showing(target, action) {
            self.read_preview(target);
        }
    }
}
