//! Archive effort's Confirm: one journaled `upkeep.apply` with exactly the resources the engine
//! listed in the preview the dialog shows, on the host it came from. `UpkeepDialog.run` in the
//! renderer: stale or failed resources are listed and the preview is read again; a lost reply is
//! never resent, only dismissed once the operator has looked.

use crate::Shell;
use crate::engine::recovery::{Rejected, State};
use crate::model::Target;

impl Shell {
    /// Confirm on the dialog shown for `shown`. Sends nothing unless [`super::Dashboard::archive_request`]
    /// binds the request to this preview now, and no Archive of this dialog is unsettled.
    pub fn confirm_archive(&mut self, shown: &Target) {
        if self.dashboard.applying.is_some() {
            return;
        }
        let Some(Ok(params)) = self.dashboard.archive_request(shown) else {
            return;
        };
        let Some(live) = &mut self.live else { return };
        self.dashboard.apply_failure = None;
        self.dashboard.outcomes.clear();
        match live.client.submit(&shown.host, "upkeep.apply", params) {
            Ok(id) => self.dashboard.applying = Some(id),
            Err(Rejected::Unconfirmed(_)) => {
                self.dashboard.apply_failure = Some("An earlier Archive of this effort is not confirmed. Check the effort's blocks and worktrees before archiving again.".into());
            }
            Err(Rejected::NotSent(code)) => {
                self.dashboard.apply_failure =
                    Some(format!("Archive effort failed: not sent ({code})."));
            }
        }
    }

    /// The operator has looked after a lost reply: forget it and read the preview again.
    pub fn dismiss_archive(&mut self) {
        let (Some(id), Some(live)) = (self.dashboard.applying.clone(), &mut self.live) else {
            return;
        };
        if live.client.dismiss(&id).is_ok() {
            self.dashboard.applying = None;
            self.dashboard.apply_failure = None;
            if let Some((target, _)) = self.dashboard.archive.clone() {
                self.read_preview(&target);
            }
        }
    }

    /// After each batch of updates: settle Confirm's write, then read a stale preview again.
    pub fn archive_follow_up(&mut self) {
        self.settle_archive();
        if let Some(target) = self.dashboard.stale_preview() {
            self.read_preview(&target);
        }
    }

    fn settle_archive(&mut self) {
        let (Some(id), Some(live)) = (self.dashboard.applying.clone(), &mut self.live) else {
            return;
        };
        let Some(state) = live
            .client
            .submissions()
            .iter()
            .find(|e| e.id == id)
            .map(|e| e.state.clone())
        else {
            self.dashboard.applying = None;
            return;
        };
        let d = &mut self.dashboard;
        match state {
            State::Sending | State::Checking | State::Pending => {}
            State::Settled(result) => {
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
                    d.outcomes = applied
                        .chain(resources.iter().filter(|r| issue(r)).map(line))
                        .collect();
                    d.applying = None;
                    let _ = live.client.dismiss(&id);
                    if let Some((target, _)) = d.archive.clone() {
                        self.read_preview(&target);
                    }
                } else {
                    let lines: Vec<String> = result["lines"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|l| l.as_str().map(str::to_owned))
                        .collect();
                    d.done = Some(super::archive::sentences(&lines));
                    d.applying = None;
                    let _ = live.client.dismiss(&id);
                }
            }
            State::Refused(code) => {
                d.apply_failure = Some(format!("Archive effort failed: {code}."));
                d.applying = None;
                let _ = live.client.dismiss(&id);
            }
            // Lost while it ran: it may have archived. Nothing is resent.
            _ => {
                d.apply_failure = Some("Archive effort's reply was lost while it ran, so it may have archived. Check the effort's blocks and worktrees, then dismiss this.".into());
            }
        }
    }
}
