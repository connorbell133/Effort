//! Team Lead creations this window has asked for, read back from the write journal.
//!
//! `useLeadRecovery().selections` keeps a project in the renderer's navigation from the moment
//! the owner names it until the portfolio lists it. Here the journal entry is that record: it
//! holds the owner's exact project identity beside the request ID, so an unconfirmed creation is
//! still reachable after navigation and after a relaunch. Nothing here sends anything.

use std::collections::HashSet;

use serde_json::Value;

use super::add_project::AddScope;
use crate::Shell;
use crate::engine::recovery::{State, Submission, lookup_failed, running};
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

/// The owner's last word on this request was neither an outcome nor that it is still running.
/// An answer lost on the way, or from an owner that was not ready, is no word at all.
fn answered_without_confirming(entry: &Submission) -> bool {
    let evidence = entry.evidence.as_ref();
    match entry.state {
        State::Missing => true,
        State::InspectTarget => !evidence.is_some_and(|said| running(entry, said)),
        State::CheckReceipt => {
            evidence.is_some_and(|said| said["phase"] == "uncertain" || lookup_failed(said))
        }
        _ => false,
    }
}

fn in_flight(entry: &Submission) -> bool {
    matches!(entry.state, State::Sending | State::Checking)
}

/// What a request was for, so that a page it did not come from never seems to own it.
pub(super) fn subject(entry: &Submission) -> String {
    let host = super::add_project::host_label(&entry.host);
    let named = |field: &str| entry.params[field].as_str().unwrap_or("unknown").to_owned();
    match (entry.op.as_str(), project_of(entry)) {
        (OPEN_LEAD, Some(project)) => format!("Team Lead for {} on {host}", project.root),
        ("effort.create", _) => format!("New effort {} on {host}", named("name")),
        ("effort.init", _) => format!("Registration of {} on {host}", named("session")),
        _ => format!("Team Lead request on {host}"),
    }
}

impl Shell {
    fn submissions(&self) -> &[Submission] {
        self.live
            .as_ref()
            .map_or(&[], |live| live.client.submissions())
    }

    fn bound_submission(&self) -> Option<&Submission> {
        let (id, _) = self.provision.submission.as_ref()?;
        self.submissions().iter().find(|entry| &entry.id == id)
    }

    /// An owner is being asked something now, or its answer is about to be shown. An unresolved
    /// request holds back only its own target, which the journal guards.
    pub(super) fn provision_busy(&self) -> bool {
        self.provision.inspection.is_some()
            || self
                .bound_submission()
                .is_some_and(|entry| in_flight(entry) || entry.state.finished())
    }

    /// This exact folder's Add is the unresolved request this window follows.
    pub(super) fn add_unresolved(&self, scope: &AddScope) -> bool {
        self.bound_submission().is_some()
            && self
                .provision
                .submission_add
                .as_ref()
                .is_some_and(|(own, _)| own.host == scope.host && own.path == scope.path)
    }

    /// Creations that still speak for their project, newest first.
    fn creations(&self) -> impl Iterator<Item = (ProjectRef, &Submission)> {
        self.submissions().iter().rev().filter_map(|entry| {
            let project = project_of(entry)?;
            (!self.provision.retired_creations.contains(&entry.id)).then_some((project, entry))
        })
    }

    /// The creation that speaks for exactly this project on its own host: an unresolved one
    /// before any that is over.
    fn lead_creation(&self, project: &ProjectRef) -> Option<&Submission> {
        self.unresolved_lead(project).or_else(|| {
            self.creations()
                .find(|(own, _)| project.same_project(own))
                .map(|(_, entry)| entry)
        })
    }

    /// A creation whose outcome is unknown: starting another would not be safe.
    pub(super) fn unresolved_lead(&self, project: &ProjectRef) -> Option<&Submission> {
        self.creations()
            .find(|(own, entry)| !entry.state.finished() && project.same_project(own))
            .map(|(_, entry)| entry)
    }

    fn host_configured(&self, host: &str) -> bool {
        self.nav.hosts.iter().any(|(name, _)| name == host)
    }

    /// Projects a creation names that no portfolio row does, with the name the owner would give
    /// them. An unresolved one stays even when its connection was removed, to be dismissed.
    pub(crate) fn provisional_projects(&self) -> Vec<(ProjectRef, String)> {
        let mut found: Vec<(ProjectRef, String)> = Vec::new();
        let mut creations = self.creations().peekable();
        if creations.peek().is_none() {
            return found;
        }
        // Each identity is parsed once: this runs several times a frame.
        let mut known = self.listed_projects();
        for (project, entry) in creations {
            if (entry.state.finished() && !self.host_configured(&project.host))
                || !known.insert((project.host.clone(), project.root.clone()))
            {
                continue;
            }
            // `projectConfig.ts` names a project by its folder. Display only.
            let name = project.root.rsplit('/').next().filter(|n| !n.is_empty());
            let name = name.unwrap_or(&project.root).to_owned();
            found.push((project, name));
        }
        found
    }

    /// Host and root of every project an unarchived portfolio row belongs to.
    fn listed_projects(&self) -> HashSet<(String, String)> {
        self.dashboard
            .portfolio
            .iter()
            .filter(|row| !row.signals.archived)
            .filter_map(|row| ProjectRef::from_key(&row.host, row.project.as_deref()?))
            .map(|project| (project.host, project.root))
            .collect()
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

    /// Once a creation is over and the portfolio lists its project, the portfolio alone speaks
    /// for it: the creation must not bring the project back after it is deleted.
    pub(crate) fn retire_listed_creations(&mut self) {
        let mut over = self
            .creations()
            .filter(|(_, entry)| entry.state.finished())
            .peekable();
        if over.peek().is_none() {
            return;
        }
        let listed = self.listed_projects();
        let retired: Vec<String> = over
            .filter(|(own, _)| listed.contains(&(own.host.clone(), own.root.clone())))
            .map(|(_, entry)| entry.id.clone())
            .collect();
        self.provision.retired_creations.extend(retired);
    }

    /// `id` now speaks for its project: earlier creations of it that are over never return.
    pub(super) fn retire_finished_beside(&mut self, id: &str) {
        let Some(project) = self
            .submissions()
            .iter()
            .find(|entry| entry.id == id)
            .and_then(project_of)
        else {
            return;
        };
        let retired: Vec<String> = self
            .creations()
            .filter(|(own, entry)| {
                entry.id != id && entry.state.finished() && project.same_project(own)
            })
            .map(|(_, entry)| entry.id.clone())
            .collect();
        self.provision.retired_creations.extend(retired);
    }

    /// The submission a page reports on. A project's page has only that project's own, and
    /// New effort only an effort's; elsewhere it is the one this window follows.
    pub(super) fn shown_submission(&self) -> Option<&Submission> {
        let create = |entry: &&Submission| entry.op == "effort.create" && !entry.state.finished();
        match &self.nav.selection {
            Selection::Project(project, _) => self
                .lead_creation(project)
                .filter(|entry| !entry.state.finished() || !self.portfolio_lists(project)),
            Selection::NewEffort(_) => self
                .bound_submission()
                .filter(create)
                .or_else(|| self.submissions().iter().rev().find(create)),
            _ => self.bound_submission(),
        }
    }

    /// Whether this window may follow `entry`: no other request is waiting for its own answer.
    pub(super) fn can_follow(&self, entry: &Submission) -> bool {
        self.bound_submission()
            .is_some_and(|bound| bound.id == entry.id)
            || !self.provision_busy()
    }

    /// Looks the receipt up on the original owner, and opens what it confirms if the page the
    /// operator asked from is still shown.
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
        let page = self.nav.selection.clone();
        let followed = self.provision.submission.replace((id.clone(), page));
        let same = followed.is_some_and(|(bound, _)| bound == id);
        // Only the Add Project page itself still has the folder that was chosen there.
        if !same || self.nav.selection != Selection::AddProject {
            self.provision.submission_add = None;
        }
        if !same {
            self.provision.submission_adopt = None;
        }
        self.provision.receipt_problem = result.err().map(|code| {
            (id, format!("The original owner's receipt could not be checked ({code}). The submission is still unresolved."))
        });
    }

    /// The owner listed its saved connections and this request's host is not among them.
    pub(super) fn host_removed(&self, entry: &Submission) -> bool {
        !self.host_configured(&entry.host)
            && self
                .live
                .as_ref()
                .and_then(|live| live.saved_connections.as_ref())
                .is_some_and(|saved| !saved.contains(&entry.host))
    }

    /// Offered for a creation that failed, and for an unresolved request once a lookup cannot
    /// settle it: the owner said it cannot confirm it, its connection was removed, or the
    /// connected owner is not the one it was sent to.
    pub(super) fn can_dismiss(&self, entry: &Submission) -> bool {
        if entry.state.finished() {
            return failure(entry).is_some();
        }
        !in_flight(entry)
            && (answered_without_confirming(entry)
                || self.host_removed(entry)
                || (self
                    .nav
                    .hosts
                    .iter()
                    .any(|(host, at)| *host == entry.host && *at == HostState::Available)
                    && self
                        .live
                        .as_ref()
                        .is_some_and(|live| !live.client.can_check_receipt(&entry.id))))
    }

    /// The operator inspected the target: forget the request. Starts and stops nothing.
    pub(super) fn dismiss_shown(&mut self, id: &str) {
        if !self
            .shown_submission()
            .is_some_and(|entry| entry.id == id && self.can_dismiss(entry))
        {
            return;
        }
        self.retire_finished_beside(id);
        let Some(live) = self.live.as_mut() else {
            return;
        };
        if let Err(code) = live.client.dismiss(id) {
            self.provision.receipt_problem = Some((
                id.to_owned(),
                format!("The request could not be dismissed ({code})."),
            ));
            return;
        }
        self.provision.receipt_problem = None;
        if self
            .provision
            .notice
            .as_ref()
            .is_some_and(|(page, _)| *page == self.nav.selection)
        {
            self.provision.notice = None;
        }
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
