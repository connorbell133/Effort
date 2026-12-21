//! The effort dashboard a session opens to (`EffortDashboard.tsx`) and its checkout map
//! (`CheckoutMap.tsx`), from each effort's Board on its own host. The engine decides what a
//! session is and owns every checkout's identity; this module keeps what the page shows (folds,
//! scope, the open archive preview) and which upkeep a session may offer.

mod apply;
pub mod archive;
pub(crate) mod burst;
mod burst_choices;
mod checkout_action;
pub(crate) mod checkout_actions;
pub mod home;
pub mod map;
mod metrics;
mod plan;
pub(crate) mod retire_batch;
mod view;

use std::collections::{HashMap, HashSet};

use serde_json::Value;

pub use view::{actions, archive_dialog, more_menu, page, success_toasts, view_toggle};
pub(crate) use view::{
    open_sidebar_effort_upkeep, open_worker_close, sidebar_effort_upkeep_unavailable,
    worker_close_unavailable,
};

use crate::model::{Selection, SessionKind, Status, Target};
use archive::{Preview, Resource};
use home::Home;

/// The shared dashboard fixture: Board homes for the navigation fixture's sessions.
pub const FIXTURE: &str =
    include_str!("../../../tests/fixtures/rune/dashboard/shared-checkout.json");

/// A portfolio row as far as the map reads it: which efforts on a host form one project.
#[derive(Clone, Debug, PartialEq)]
pub struct Listing {
    pub host: String,
    pub name: String,
    /// The Rex session's label (`session`), as Settings → Archived titles the effort.
    pub label: String,
    /// False for a plain Rex session (`isEffort`).
    pub effort: bool,
    pub project: Option<String>,
    pub project_name: Option<String>,
    pub last_activity: Option<String>,
    /// `isProjectLead`: its dashboard is the project's, with no Orchestrator tab.
    pub project_lead: bool,
    pub project_lead_generation: u64,
    pub signals: crate::engine::ProjectSignals,
    pub live: bool,
}

#[derive(Default)]
pub struct Dashboard {
    pub(super) burst: Option<burst::Burst>,
    opener_profiles: Option<(Target, burst::ProfileState)>,
    next_burst_generation: u64,
    checkout_menu: Option<checkout_actions::Menu>,
    checkout_dialog: Option<checkout_actions::Dialog>,
    checkout_notices: Vec<checkout_actions::Notice>,
    pub(super) burst_drafts: HashMap<Target, rune::TextEdit>,
    pub(super) burst_submitted: HashMap<Target, burst::SubmittedBurst>,
    burst_presented: HashSet<String>,
    burst_notices: Vec<burst::Notice>,
    burst_focus: Option<Target>,
    /// Boards by host and effort name, as the engine last reported them.
    pub homes: HashMap<(String, String), Home>,
    pub portfolio: Vec<Listing>,
    /// Dry runs the fixture answers `upkeep.preview` with, by host and effort.
    previews: HashMap<(String, String), Preview>,
    /// Lane keys whose finished checkouts are unfolded.
    pub expanded: HashSet<String>,
    /// The map shows only the open effort's lanes (`This effort`), not the project's.
    pub effort_scope: bool,
    /// The More actions menu of this session's page is open.
    pub menu: Option<Target>,
    /// The Archive effort dialog and the preview it shows, `None` while the preview is read.
    pub archive: Option<(Target, Option<Preview>)>,
    /// The exact worker and its displayed Stop/Retire label when its confirmation opened.
    exact_close: Option<crate::worker_actions::CloseTarget>,
    retire_batch: Option<retire_batch::Batch>,
    next_retire_batch: u64,
    pub upkeep_action: Upkeep,
    pub upkeep_opener: Option<String>,
    /// An effort-row preview belongs to its row, while the original route remains open.
    upkeep_sidebar_origin: Option<Selection>,
    /// Board inputs at dispatch, never reassigned when a response arrives.
    preview_inputs: Option<String>,
    pub upkeep_skip: HashSet<String>,
    /// Connected to engines: Archive reads its preview with `upkeep.preview`.
    pub live: bool,
    /// An `upkeep.preview` for the open dialog is in flight.
    pub reading: bool,
    /// Why the open dialog's preview could not be read.
    pub archive_error: Option<String>,
    /// Archive's writes and their outcomes, by the (host, effort) whose dialog confirmed them. A
    /// dialog reads only its own entry, and an answer re-reads a preview only while that same
    /// effort's dialog is open: nothing one effort's Archive says can reach another's dialog,
    /// whichever dialog is open when it lands.
    pub applies: HashMap<(Target, Upkeep), Apply>,
    successes: Vec<Success>,
    success_focus: Option<SuccessFocus>,
}

/// Restore the opener only while its original navigation context is still present.
struct SuccessFocus {
    target: Target,
    opener: String,
    worker_origin: Option<Target>,
    sidebar_origin: Option<Selection>,
}

/// One effort's Archive: its write until settled, then what came of it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Apply {
    /// The journaled `upkeep.apply`, until it settles; kept while lost, to be dismissed.
    pub id: Option<String>,
    /// Why Archive did not run, or that its reply was lost.
    pub failure: Option<String>,
    /// `Cleanup results`: each resource applied, stale or failed, when any was not applied.
    pub outcomes: Vec<String>,
    close: Option<crate::worker_actions::CloseTarget>,
    focus_origin: Option<Target>,
}

/// Completed owner operations appear as a scoped success toast for five seconds, as the
/// renderer's ToastProvider does. Uncertain and stale results remain in the original dialog.
#[derive(Clone, Debug)]
struct Success {
    target: Target,
    action: Upkeep,
    close: Option<crate::worker_actions::CloseTarget>,
    lines: Vec<String>,
    since: Option<f64>,
    visible: bool,
}

impl Dashboard {
    /// Only one dashboard operator popup can own focus. Drafts, submissions and their
    /// receipts remain attached to their original targets when presentation is replaced.
    pub(crate) fn close_operator_popups(&mut self) {
        if let Some(batch) = &mut self.retire_batch {
            batch.leave();
        }
        self.menu = None;
        self.archive = None;
        self.upkeep_sidebar_origin = None;
        self.burst = None;
        self.checkout_menu = None;
        self.checkout_dialog = None;
    }

    pub fn from_fixture() -> Self {
        let trace: Value = serde_json::from_str(FIXTURE).expect("the dashboard fixture is JSON");
        let mut d = Self::default();
        for board in trace["boards"].as_array().into_iter().flatten() {
            if let Some(home) = Home::parse(board) {
                d.homes.insert((home.host.clone(), home.name.clone()), home);
            }
        }
        d.portfolio = trace["portfolio"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|e| {
                let name: String = e["name"].as_str()?.into();
                Some(Listing {
                    host: e["host"].as_str()?.into(),
                    label: e["session"].as_str().unwrap_or(&name).into(),
                    effort: e["effort"] != false,
                    name,
                    project: e["projectKey"].as_str().map(str::to_owned),
                    project_name: e["projectName"].as_str().map(str::to_owned),
                    last_activity: e["last_activity"].as_str().map(str::to_owned),
                    project_lead: e["isProjectLead"] == true,
                    project_lead_generation: e["projectLeadGeneration"]
                        .as_u64()
                        .unwrap_or_default(),
                    signals: crate::engine::ProjectSignals::from_portfolio(e),
                    live: e["live"] == true && e["archived"] != true,
                })
            })
            .collect();
        for p in trace["previews"].as_array().into_iter().flatten() {
            let (Some(host), Some(effort)) = (p["host"].as_str(), p["effort"].as_str()) else {
                continue;
            };
            let preview = Preview {
                action: Upkeep::Archive,
                host: host.into(),
                effort: effort.into(),
                block: None,
                inputs: String::new(),
                lines: p["lines"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|l| l.as_str().map(str::to_owned))
                    .collect(),
                resources: p["resources"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|r| {
                        Some(Resource {
                            id: r["id"].as_str()?.into(),
                            fingerprint: r["fingerprint"].as_str()?.into(),
                            label: r["label"].as_str()?.into(),
                            skip_key: None,
                        })
                    })
                    .collect(),
            };
            d.previews.insert((host.into(), effort.into()), preview);
        }
        d
    }

    /// The portfolio row of `target`'s effort.
    pub fn listing(&self, target: &Target) -> Option<&Listing> {
        self.portfolio
            .iter()
            .find(|e| e.host == target.host && e.name == target.session)
    }

    pub fn home(&self, target: &Target) -> Option<&Home> {
        self.homes
            .get(&(target.host.clone(), target.session.clone()))
    }

    /// `mapEfforts`: the open effort first, then every live effort of its project on that host.
    pub fn map_efforts(&self, target: &Target) -> Vec<&Home> {
        let mut out: Vec<&Home> = self.home(target).into_iter().collect();
        let project = self
            .portfolio
            .iter()
            .find(|e| e.host == target.host && e.name == target.session)
            .and_then(|e| e.project.as_ref());
        for e in &self.portfolio {
            if project.is_some()
                && e.project.as_ref() == project
                && e.host == target.host
                && e.live
                && e.name != target.session
                && let Some(home) = self.homes.get(&(e.host.clone(), e.name.clone()))
            {
                out.push(home);
            }
        }
        out
    }

    /// Whether Archive effort can show a preview for `target`: a live effort whose Board was
    /// read asks its engine; the fixture answers only for the efforts it has a dry run of.
    pub fn previewable(&self, target: &Target) -> bool {
        let key = (target.host.clone(), target.session.clone());
        self.previews.contains_key(&key) || (self.live && self.homes.contains_key(&key))
    }

    /// Exact block retirement can be read only for the currently named block on its owning Board.
    /// A plain Rex session may close its own block too; the engine owns that capability.
    pub fn exact_block_available(&self, target: &Target) -> bool {
        self.exact_close_target(target).is_some()
    }

    fn exact_close_target(&self, target: &Target) -> Option<crate::worker_actions::CloseTarget> {
        let block = target.worker.as_deref()?;
        if !crate::engine::valid_block_id(block) {
            return None;
        }
        let home = self.home(target)?;
        // Native relays identify themselves as `local` in the raw owner Board.
        // `home(target)` already binds the authenticated outer host and effort.
        if home.name != target.session {
            return None;
        }
        let mut matches = home.blocks.iter().filter(|row| row.id == block);
        let row = matches.next()?;
        if matches.next().is_some() {
            return None;
        }
        Some(crate::worker_actions::CloseTarget {
            target: target.clone(),
            name: row.name.clone(),
            role: row.role.clone()?,
            verb: crate::worker_actions::close_verb(row)?,
        })
    }

    /// Discards only a single-worker dialog's transient preview, preserving any dispatched
    /// receipt in `applies` and the journal.
    pub(crate) fn dismiss_worker_close(&mut self) {
        if self
            .archive
            .as_ref()
            .is_some_and(|(target, _)| target.worker.is_some())
        {
            self.archive = None;
            self.exact_close = None;
            self.upkeep_opener = None;
            self.preview_inputs = None;
            self.archive_error = None;
            self.reading = false;
        }
    }

    /// Opens an upkeep dry run for the precise effort and action.
    pub fn open_upkeep(&mut self, target: &Target, action: Upkeep) -> bool {
        if target.worker.is_some()
            && (action != Upkeep::Retire || !self.exact_block_available(target))
        {
            return false;
        }
        let key = (target.host.clone(), target.session.clone());
        let inputs = self.home(target).map(upkeep_inputs).unwrap_or_default();
        let preview = if action == Upkeep::Archive {
            self.previews.get(&key).map(|p| Preview {
                inputs: inputs.clone(),
                ..p.clone()
            })
        } else {
            None
        };
        let read = preview.is_none() && self.live;
        self.close_operator_popups();
        self.upkeep_action = action;
        self.upkeep_opener = None;
        self.upkeep_skip.clear();
        self.exact_close = self.exact_close_target(target);
        self.archive = Some((target.clone(), preview));
        self.archive_error = None;
        let apply_key = (target.clone(), action);
        if self.applies.get(&apply_key).is_some_and(|a| a.id.is_none()) {
            self.applies.remove(&apply_key);
        }
        self.preview_inputs = Some(inputs);
        self.reading = read;
        read
    }

    #[cfg(test)]
    pub fn open_archive(&mut self, target: &Target) -> bool {
        self.open_upkeep(target, Upkeep::Archive)
    }

    pub fn begin_preview(&mut self, target: &Target) {
        self.preview_inputs = self.home(target).map(upkeep_inputs);
        self.reading = true;
    }

    pub fn previewed_upkeep(
        &mut self,
        host: &str,
        session: &str,
        block: Option<&str>,
        action: &str,
        lines: Vec<String>,
        resources: Vec<Resource>,
    ) {
        if let Some((target, preview)) = &mut self.archive
            && target.host == host
            && target.session == session
            && target.worker.as_deref() == block
            && self.upkeep_action.op() == action
            && self.reading
        {
            *preview = Some(Preview {
                action: self.upkeep_action,
                host: host.into(),
                effort: session.into(),
                block: block.map(str::to_owned),
                inputs: self.preview_inputs.clone().unwrap_or_default(),
                lines,
                resources,
            });
            self.reading = false;
            self.archive_error = None;
        }
    }

    #[cfg(test)]
    pub fn previewed(
        &mut self,
        host: &str,
        session: &str,
        lines: Vec<String>,
        resources: Vec<(String, String)>,
    ) {
        if self
            .archive
            .as_ref()
            .is_some_and(|(t, _)| t.host == host && t.session == session)
        {
            self.begin_preview(&Target::session(host, session));
        }
        self.previewed_upkeep(
            host,
            session,
            None,
            "close",
            lines,
            resources
                .into_iter()
                .map(|(id, fingerprint)| Resource {
                    id,
                    fingerprint,
                    label: String::new(),
                    skip_key: None,
                })
                .collect(),
        );
    }

    pub fn preview_failed_upkeep(
        &mut self,
        host: &str,
        session: &str,
        block: Option<&str>,
        action: &str,
        code: &str,
    ) {
        if self.archive.as_ref().is_some_and(|(t, _)| {
            t.host == host && t.session == session && t.worker.as_deref() == block
        }) && self.upkeep_action.op() == action
            && self.reading
        {
            self.reading = false;
            self.archive_error = Some(code.into());
        }
    }

    #[cfg(test)]
    pub fn preview_failed(&mut self, host: &str, session: &str, code: &str) {
        self.preview_failed_upkeep(host, session, None, "close", code);
    }

    /// `UpkeepDialog`: a live preview follows its effort. When the Board it was bound to
    /// changes, the dialog shows it stale and reads it again, one read at a time.
    pub fn stale_preview(&self) -> Option<Target> {
        let (target, Some(preview)) = self.archive.as_ref()? else {
            return None;
        };
        let inputs = self.home(target).map(upkeep_inputs).unwrap_or_default();
        (self.live && !self.reading && self.archive_error.is_none() && preview.inputs != inputs)
            .then(|| target.clone())
    }

    /// A host's portfolio was read: its efforts' projects, for the checkout map.
    pub fn listed(&mut self, host: &str, sessions: &[crate::engine::SessionRow]) {
        self.portfolio.retain(|e| e.host != host);
        self.portfolio.extend(sessions.iter().map(|s| Listing {
            host: host.into(),
            name: s.id.clone(),
            label: s.label.clone().unwrap_or_else(|| s.id.clone()),
            effort: s.effort,
            project: s.project.clone(),
            project_name: s.project_name.clone(),
            last_activity: s.last_activity.clone(),
            project_lead: s.project_lead,
            project_lead_generation: s.project_lead_generation,
            signals: s.signals.clone(),
            live: s.live,
        }));
    }

    /// What confirming the open preview would send for the page now showing `target`. Fails
    /// closed: the dialog's own effort and host, its Board read, no re-read in flight, the inputs
    /// it was read against, and only the resources the engine listed.
    /// The Archive `target`'s dialog confirmed, if any.
    pub fn applied(&self, target: &Target) -> Option<&Apply> {
        self.applies.get(&(target.clone(), self.upkeep_action))
    }

    pub fn archive_request(&self, target: &Target) -> Option<Result<Value, archive::Refusal>> {
        if self.upkeep_action == Upkeep::Doctor {
            return None;
        }
        let (opened, preview) = self.archive.as_ref()?;
        let preview = preview.as_ref()?;
        if opened.host != target.host || opened.session != target.session {
            return Some(Err(archive::Refusal::OtherEffort));
        }
        if opened.worker != target.worker
            || (target.worker.is_some()
                && (self.exact_close.is_none()
                    || self.exact_close != self.exact_close_target(target)))
        {
            return Some(Err(archive::Refusal::OtherBlock));
        }
        let Some(home) = self.home(target) else {
            return Some(Err(archive::Refusal::NoBoard));
        };
        if self.applies.iter().any(|((other, action), entry)| {
            other.host == target.host
                && other.session == target.session
                && (other != target || *action != self.upkeep_action)
                && entry.id.is_some()
        }) {
            return Some(Err(archive::Refusal::Busy));
        }
        let checked = preview.confirm(
            &target.host,
            &target.session,
            target.worker.as_deref(),
            self.upkeep_action,
            &upkeep_inputs(home),
            &self.upkeep_skip,
        );
        if (self.reading || self.archive_error.is_some()) && checked.is_ok() {
            return Some(Err(archive::Refusal::Reading));
        }
        Some(checked)
    }

    /// A host stopped answering: a preview it gave may no longer hold once it is back.
    pub fn host_left(&mut self, host: &str) {
        if let Some(batch) = &mut self.retire_batch {
            batch.host_left(host);
        }
        if let Some((target, preview)) = &mut self.archive
            && target.host == host
        {
            *preview = None;
            self.reading = false;
            self.archive_error = Some("disconnected".into());
            self.preview_inputs = None;
        }
    }
}

/// `effortKpis`: blocks working, what Needs you lists, bursts done, PRs ready, bursts live.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Kpis {
    pub working: usize,
    pub needs_you: usize,
    pub done: usize,
    pub merge_ready: usize,
    pub live_bursts: usize,
}

pub fn kpis(home: &Home) -> Kpis {
    let chat =
        |b: &&crate::model::Worker| matches!(b.role.as_deref(), Some("agent" | "orchestrator"));
    let bursts: Vec<Status> = home
        .blocks
        .iter()
        .filter(|b| b.role.as_deref() == Some("agent"))
        .map(|b| home.status(b))
        .collect();
    let done = |s: &Status| matches!(s, Status::Done | Status::Accepted);
    Kpis {
        working: home
            .blocks
            .iter()
            .filter(chat)
            .filter(|b| home.status(b) == Status::Working)
            .count(),
        needs_you: home.needs_you,
        done: bursts.iter().filter(|s| done(s)).count(),
        merge_ready: home
            .prs
            .iter()
            .filter(|p| p.state == "open" && p.merge_ready)
            .count(),
        live_bursts: bursts
            .iter()
            .filter(|s| !done(s) && **s != Status::Exited)
            .count(),
    }
}

/// `engineMetric`: who acts for the session, and whether that is a warning.
pub fn engine_metric(home: &Home, kind: SessionKind) -> Option<(&'static str, bool)> {
    Some(match home.engine.as_ref()?.as_deref() {
        Some("serve") => ("Running", false),
        Some("board") => ("Board", false),
        _ if kind == SessionKind::Plain => ("Watching", false),
        _ => ("Stopped", true),
    })
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Upkeep {
    Doctor,
    Sweep,
    Retire,
    #[default]
    Archive,
}

impl Upkeep {
    pub fn op(self) -> &'static str {
        match self {
            Self::Doctor => "doctor",
            Self::Sweep => "sweep",
            Self::Retire => "retire",
            Self::Archive => "close",
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            Self::Doctor => "Doctor",
            Self::Sweep => "Sweep",
            Self::Retire => "Retire",
            Self::Archive => "Archive effort",
        }
    }
    pub fn prefix(self) -> &'static str {
        match self {
            Self::Archive => "archive",
            Self::Doctor => "doctor",
            Self::Sweep => "sweep",
            Self::Retire => "retire",
        }
    }
    pub fn busy(self) -> &'static str {
        match self {
            Self::Doctor => "Checking…",
            Self::Sweep => "Sweeping…",
            Self::Retire => "Retiring…",
            Self::Archive => "Archiving…",
        }
    }
}

/// `dashboardUpkeeps`: Sweep, Retire and Archive effort are an effort's only. A plain Rex
/// session has no effort records for them and the engine refuses them for it (EFT-318).
/// An unresolved link never reaches a page, so it offers nothing (EFT-317).
pub fn upkeeps(kind: SessionKind) -> &'static [Upkeep] {
    match kind {
        SessionKind::Effort => &[Upkeep::Sweep, Upkeep::Retire, Upkeep::Archive],
        SessionKind::Plain => &[],
    }
}

/// `upkeepInputs`: what a cleanup preview reads that the Board also shows. When it changes the
/// open preview is out of date. A block's status is left out: no cleanup depends on it.
pub fn upkeep_inputs(home: &Home) -> String {
    let mut blocks: Vec<_> = home
        .blocks
        .iter()
        .map(|b| (b.id.as_str(), b.role.as_deref(), b.name.as_str()))
        .collect();
    blocks.sort();
    let mut checkouts: Vec<_> = home
        .checkouts
        .iter()
        .flatten()
        .map(|c| {
            let mut blocks = c.blocks.clone();
            blocks.sort();
            (&c.path, &c.branch, &c.head, c.changes, blocks)
        })
        .collect();
    checkouts.sort();
    format!("{blocks:?}{:?}{checkouts:?}", home.queue)
}

#[cfg(test)]
mod tests;
