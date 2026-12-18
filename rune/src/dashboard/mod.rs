//! The effort dashboard a session opens to (`EffortDashboard.tsx`) and its checkout map
//! (`CheckoutMap.tsx`), from each effort's Board on its own host. The engine decides what a
//! session is and owns every checkout's identity; this module keeps what the page shows (folds,
//! scope, the open archive preview) and which upkeep a session may offer.

mod apply;
pub mod archive;
pub mod home;
pub mod map;
mod view;

use std::collections::{HashMap, HashSet};

use serde_json::Value;

pub use view::{actions, archive_dialog, more_menu, page, view_toggle};

use crate::model::{SessionKind, Status, Target};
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
    pub live: bool,
}

#[derive(Default)]
pub struct Dashboard {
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
    pub applies: HashMap<(String, String), Apply>,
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
    /// Archive ran: its result's steps and what it kept.
    pub done: Option<(Vec<String>, Vec<String>)>,
}

impl Dashboard {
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
                    live: e["live"] == true && e["archived"] != true,
                })
            })
            .collect();
        for p in trace["previews"].as_array().into_iter().flatten() {
            let (Some(host), Some(effort)) = (p["host"].as_str(), p["effort"].as_str()) else {
                continue;
            };
            let preview = Preview {
                host: host.into(),
                effort: effort.into(),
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

    /// Opens Archive effort for `target`, bound to the Board the page shows now. True when
    /// the caller must read the preview from the engine; the fixture has its dry run at hand.
    pub fn open_archive(&mut self, target: &Target) -> bool {
        let key = (target.host.clone(), target.session.clone());
        let preview = self.previews.get(&key).map(|p| Preview {
            inputs: self.homes.get(&key).map(upkeep_inputs).unwrap_or_default(),
            ..p.clone()
        });
        let read = preview.is_none() && self.live;
        self.menu = None;
        self.archive = Some((target.clone(), preview));
        self.archive_error = None;
        // A settled outcome was for a preview no longer shown; an unsettled write stays, so its
        // dialog keeps Confirm off until it settles or is dismissed.
        if self.applies.get(&key).is_some_and(|a| a.id.is_none()) {
            self.applies.remove(&key);
        }
        self.reading = read;
        read
    }

    /// `upkeep.preview` answered: the open dialog for that effort shows it, bound to the Board
    /// the page shows as it arrives.
    pub fn previewed(
        &mut self,
        host: &str,
        session: &str,
        lines: Vec<String>,
        resources: Vec<(String, String)>,
    ) {
        let inputs = self
            .homes
            .get(&(host.into(), session.into()))
            .map(upkeep_inputs)
            .unwrap_or_default();
        if let Some((target, preview)) = &mut self.archive
            && target.host == host
            && target.session == session
        {
            *preview = Some(Preview {
                host: host.into(),
                effort: session.into(),
                inputs,
                lines,
                resources: resources
                    .into_iter()
                    .map(|(id, fingerprint)| Resource { id, fingerprint })
                    .collect(),
            });
            self.reading = false;
            self.archive_error = None;
        }
    }

    pub fn preview_failed(&mut self, host: &str, session: &str, code: &str) {
        if self
            .archive
            .as_ref()
            .is_some_and(|(t, _)| t.host == host && t.session == session)
        {
            self.reading = false;
            self.archive_error = Some(code.into());
        }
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
            live: s.live,
        }));
    }

    /// What confirming the open preview would send for the page now showing `target`. Fails
    /// closed: the dialog's own effort and host, its Board read, no re-read in flight, the inputs
    /// it was read against, and only the resources the engine listed.
    /// The Archive `target`'s dialog confirmed, if any.
    pub fn applied(&self, target: &Target) -> Option<&Apply> {
        self.applies
            .get(&(target.host.clone(), target.session.clone()))
    }

    pub fn archive_request(&self, target: &Target) -> Option<Result<Value, archive::Refusal>> {
        let (opened, preview) = self.archive.as_ref()?;
        let preview = preview.as_ref()?;
        if opened.host != target.host || opened.session != target.session {
            return Some(Err(archive::Refusal::OtherEffort));
        }
        let Some(home) = self.home(target) else {
            return Some(Err(archive::Refusal::NoBoard));
        };
        let checked = preview.confirm(&target.host, &target.session, &upkeep_inputs(home));
        if self.reading && checked.is_ok() {
            return Some(Err(archive::Refusal::Reading));
        }
        Some(checked)
    }

    /// A host stopped answering: a preview it gave may no longer hold once it is back.
    pub fn host_left(&mut self, host: &str) {
        if let Some((target, preview)) = &mut self.archive
            && target.host == host
        {
            *preview = None;
            self.reading = false;
            self.archive_error = Some("disconnected".into());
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Upkeep {
    Sweep,
    Retire,
    Archive,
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
