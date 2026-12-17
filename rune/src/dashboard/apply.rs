//! Archive effort's Confirm: one journaled `upkeep.apply` with exactly the resources the engine
//! listed in the preview the dialog shows, on the host it came from. `UpkeepDialog.run` in the
//! renderer: stale or failed resources are listed and the preview is read again; a lost reply is
//! never resent, only dismissed once the operator has looked.

use super::Apply;
use crate::Shell;
use crate::engine::recovery::{Rejected, State};
use crate::model::Target;

impl Shell {
    /// Confirm on the dialog shown for `shown`. Sends nothing unless [`super::Dashboard::archive_request`]
    /// binds the request to this preview now, and no Archive of this effort is unsettled.
    pub fn confirm_archive(&mut self, shown: &Target) {
        let key = (shown.host.clone(), shown.session.clone());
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
        // One write: a lost reply is never resent (`InspectStatus`), and the journal refuses the
        // same write again while one is unconfirmed.
        let entry = match live.client.submit(&shown.host, "upkeep.apply", params) {
            Ok(id) => Apply { id: Some(id), ..Apply::default() },
            Err(Rejected::Unconfirmed(_)) => Apply {
                failure: Some("An earlier Archive of this effort is not confirmed. Check the effort's blocks and worktrees before archiving again.".into()),
                ..Apply::default()
            },
            Err(Rejected::NotSent(code)) => Apply {
                failure: Some(format!("Archive effort failed: not sent ({code}).")),
                ..Apply::default()
            },
        };
        self.dashboard.applies.insert(key, entry);
    }

    /// The operator has looked after `shown`'s lost reply: forget it and read its preview again.
    pub fn dismiss_archive(&mut self, shown: &Target) {
        let key = (shown.host.clone(), shown.session.clone());
        let (Some(id), Some(live)) = (
            self.dashboard.applies.get(&key).and_then(|a| a.id.clone()),
            &mut self.live,
        ) else {
            return;
        };
        if live.client.dismiss(&id).is_ok() {
            self.dashboard.applies.remove(&key);
            if self.showing(shown) {
                self.read_preview(shown);
            }
        }
    }

    /// After each batch of updates: settle Confirm's writes, then read a stale preview again.
    pub fn archive_follow_up(&mut self) {
        let keys: Vec<_> = self.dashboard.applies.keys().cloned().collect();
        for (host, session) in keys {
            self.settle_archive(&Target::session(&host, &session));
        }
        if let Some(target) = self.dashboard.stale_preview() {
            self.read_preview(&target);
        }
    }

    /// `target`'s dialog is the one open.
    fn showing(&self, target: &Target) -> bool {
        self.dashboard
            .archive
            .as_ref()
            .is_some_and(|(t, _)| t.host == target.host && t.session == target.session)
    }

    fn settle_archive(&mut self, target: &Target) {
        let key = (target.host.clone(), target.session.clone());
        let (Some(id), Some(live)) = (
            self.dashboard.applies.get(&key).and_then(|a| a.id.clone()),
            &mut self.live,
        ) else {
            return;
        };
        let state = live
            .client
            .submissions()
            .iter()
            .find(|e| e.id == id)
            .map(|e| e.state.clone());
        let mut reread = false;
        let Some(entry) = self.dashboard.applies.get_mut(&key) else {
            return;
        };
        match state {
            // Dismissed elsewhere: nothing is left to settle.
            None => entry.id = None,
            Some(State::Sending | State::Checking | State::Pending) => {}
            Some(State::Settled(result)) => {
                let resources = result["resources"].as_array().cloned().unwrap_or_default();
                let issue = |r: &serde_json::Value| {
                    matches!(r["status"].as_str(), Some("stale" | "failed"))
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
                entry.failure = Some(format!("Archive effort failed: {code}."));
                entry.id = None;
                let _ = live.client.dismiss(&id);
            }
            // Lost while it ran: it may have archived. Nothing is resent.
            Some(_) => {
                entry.failure = Some("Archive effort's reply was lost while it ran, so it may have archived. Check the effort's blocks and worktrees, then dismiss this.".into());
            }
        }
        // Only its own dialog reads its effort's preview again.
        if reread && self.showing(target) {
            self.read_preview(target);
        }
    }
}
