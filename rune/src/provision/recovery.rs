//! Team Lead creations this window has asked for, read back from the write journal.
//!
//! `useLeadRecovery().selections` keeps a project in the renderer's navigation from the moment
//! the owner names it until the portfolio lists it. Here the journal entry is that record: it
//! holds the owner's exact project identity beside the request ID, so an unconfirmed creation is
//! still reachable after navigation and after a relaunch. Nothing here sends anything.

use serde_json::Value;

use crate::Shell;
use crate::engine::SessionRow;
use crate::engine::recovery::{State, Submission};
use crate::model::{HostState, ProjectRef, Selection};

const OPEN_LEAD: &str = "project.lead.open";

/// The project a journaled Team Lead creation is for, as its owner named it.
fn project_of(entry: &Submission) -> Option<ProjectRef> {
    (entry.op == OPEN_LEAD)
        .then(|| entry.params["expectedProject"].as_str())
        .flatten()
        .and_then(|key| ProjectRef::from_key(&entry.host, key))
}

/// Why a creation that is over made no Team Lead.
pub(super) fn failure(entry: &Submission) -> Option<String> {
    match &entry.state {
        State::Refused(reason) => Some(format!("The owner refused the operation ({reason}).")),
        State::Settled(receipt) if receipt["phase"] != "complete" => Some(
            receipt["message"]
                .as_str()
                .unwrap_or("The owner did not complete the operation.")
                .to_owned(),
        ),
        _ => None,
    }
}

/// The owner answered about this request and still cannot confirm it.
fn answered_without_confirming(entry: &Submission) -> bool {
    matches!(entry.state, State::Missing)
        || (matches!(entry.state, State::CheckReceipt | State::InspectTarget)
            && entry
                .evidence
                .as_ref()
                .is_some_and(|evidence| evidence["phase"].is_string()))
}

impl Shell {
    fn submissions(&self) -> &[Submission] {
        self.live
            .as_ref()
            .map_or(&[], |live| live.client.submissions())
    }

    /// The latest creation for exactly this project on its own host, until the portfolio has
    /// listed what it made.
    pub(super) fn lead_creation(&self, project: &ProjectRef) -> Option<&Submission> {
        self.submissions().iter().rev().find(|entry| {
            !self.provision.listed_creations.contains(&entry.id)
                && project_of(entry).is_some_and(|own| project.same_project(&own))
        })
    }

    /// That creation while its outcome is unknown: starting another would not be safe.
    pub(super) fn unresolved_lead(&self, project: &ProjectRef) -> Option<&Submission> {
        self.lead_creation(project)
            .filter(|entry| !entry.state.finished())
    }

    /// Projects a creation names that no portfolio row does, on the configured hosts, with the
    /// name the owner would give them.
    pub(crate) fn provisional_projects(&self) -> Vec<(ProjectRef, String)> {
        let mut found: Vec<(ProjectRef, String)> = Vec::new();
        for project in self.submissions().iter().rev().filter_map(project_of) {
            if self.nav.hosts.iter().any(|(host, _)| *host == project.host)
                && self.lead_creation(&project).is_some()
                && !self.portfolio_lists(&project)
                && !found.iter().any(|(old, _)| old.same_project(&project))
            {
                // `projectConfig.ts` names a project by its folder. Display only.
                let name = project.root.rsplit('/').next().filter(|n| !n.is_empty());
                let name = name.unwrap_or(&project.root).to_owned();
                found.push((project, name));
            }
        }
        found
    }

    pub(crate) fn portfolio_lists(&self, project: &ProjectRef) -> bool {
        self.dashboard
            .portfolio
            .iter()
            .any(|row| !row.signals.archived && project.contains(row))
    }

    /// The project's name from its portfolio row, else from the creation that is still pending.
    pub(crate) fn project_name(&self, project: &ProjectRef) -> Option<String> {
        self.dashboard
            .portfolio
            .iter()
            .filter(|row| project.contains(row))
            .find_map(|row| row.project_name.clone())
            .or_else(|| {
                self.provisional_projects()
                    .into_iter()
                    .find(|(own, _)| own.same_project(project))
                    .map(|(_, name)| name)
            })
    }

    /// The owner's portfolio now speaks for these projects: a creation that is over must not
    /// bring one back after it is deleted.
    pub(crate) fn creations_listed(&mut self, host: &str, rows: &[SessionRow]) {
        let listed: Vec<String> = self
            .submissions()
            .iter()
            .filter(|entry| entry.host == host && entry.state.finished())
            .filter(|entry| {
                project_of(entry).is_some_and(|project| {
                    rows.iter().any(|row| {
                        row.project
                            .as_deref()
                            .and_then(|key| ProjectRef::from_key(host, key))
                            .is_some_and(|own| project.same_project(&own))
                    })
                })
            })
            .map(|entry| entry.id.clone())
            .collect();
        self.provision.listed_creations.extend(listed);
    }

    /// The submission a page reports on: the shown project's own creation, else the launch this
    /// window is waiting for.
    pub(super) fn shown_submission(&self) -> Option<&Submission> {
        if let Selection::Project(project, _) = &self.nav.selection
            && let Some(entry) = self
                .lead_creation(project)
                .filter(|entry| !entry.state.finished() || !self.portfolio_lists(project))
        {
            return Some(entry);
        }
        let (id, _) = self.provision.submission.as_ref()?;
        self.submissions().iter().find(|entry| &entry.id == id)
    }

    /// Whether this window may follow `entry`: no other launch is waiting for its own answer.
    /// One Team Lead creation may give way to another, as the journal still holds both.
    pub(super) fn can_follow(&self, entry: &Submission) -> bool {
        self.provision.inspection.is_none()
            && self.provision.submission.as_ref().is_none_or(|(id, _)| {
                *id == entry.id
                    || self
                        .submissions()
                        .iter()
                        .any(|other| other.id == *id && project_of(other).is_some())
            })
    }

    /// Looks the receipt up on the original owner, and opens the Team Lead if it confirms one
    /// while this page is still shown.
    pub(super) fn check_shown_receipt(&mut self, id: &str, host: &str) {
        let Some(entry) = self
            .shown_submission()
            .filter(|entry| entry.id == id && entry.host == host && self.can_follow(entry))
        else {
            return;
        };
        let id = entry.id.clone();
        let Some(live) = self.live.as_mut() else {
            return;
        };
        if !live.client.can_check_receipt(&id) {
            return;
        }
        let result = live.client.check_receipt(&id);
        if self
            .provision
            .submission
            .as_ref()
            .is_none_or(|(bound, _)| *bound != id)
        {
            self.provision.submission_add = None;
            self.provision.submission_adopt = None;
            self.provision.submission = Some((id, self.nav.selection.clone()));
        }
        self.provision.receipt_problem = result.err().map(|code| {
            format!("The original owner's receipt could not be checked ({code}). The submission is still unresolved.")
        });
    }

    /// Offered only once a lookup cannot settle the request: the owner answered without
    /// confirming it, or the connected owner is not the one it was sent to.
    pub(super) fn can_dismiss(&self, entry: &Submission) -> bool {
        answered_without_confirming(entry)
            || (!entry.state.finished()
                && !matches!(entry.state, State::Sending | State::Checking)
                && self
                    .nav
                    .hosts
                    .iter()
                    .any(|(host, at)| *host == entry.host && *at == HostState::Available)
                && self
                    .live
                    .as_ref()
                    .is_some_and(|live| !live.client.can_check_receipt(&entry.id)))
    }

    /// The operator inspected the target: forget the request. Starts and stops nothing.
    pub(super) fn dismiss_shown(&mut self, id: &str) {
        if !self
            .shown_submission()
            .is_some_and(|entry| entry.id == id && self.can_dismiss(entry))
        {
            return;
        }
        let Some(live) = self.live.as_mut() else {
            return;
        };
        if let Err(code) = live.client.dismiss(id) {
            self.provision.receipt_problem =
                Some(format!("The request could not be dismissed ({code})."));
            return;
        }
        self.provision.receipt_problem = None;
        if self
            .provision
            .submission
            .as_ref()
            .is_some_and(|(bound, _)| bound == id)
        {
            self.provision.submission = None;
            self.provision.submission_add = None;
            self.provision.submission_adopt = None;
        }
    }
}

/// The receipt's Team Lead conversation, when the owner named one exactly.
pub(super) fn receipt_lead(receipt: &Value) -> Option<&str> {
    receipt["effort"]["orchestrator"]
        .as_str()
        .filter(|block| crate::engine::valid_block_id(block))
}
