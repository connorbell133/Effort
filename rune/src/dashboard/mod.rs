//! The effort dashboard a session opens to (`EffortDashboard.tsx`) and its checkout map
//! (`CheckoutMap.tsx`), from each effort's Board on its own host. The engine decides what a
//! session is and owns every checkout's identity; this module keeps what the page shows (folds,
//! scope, the open archive preview) and which upkeep a session may offer.

pub mod archive;
pub mod home;
pub mod map;
mod view;

use std::collections::{HashMap, HashSet};

use serde_json::Value;

pub use view::{actions, archive_dialog, more_menu, page};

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
    pub project: Option<String>,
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
                Some(Listing {
                    host: e["host"].as_str()?.into(),
                    name: e["name"].as_str()?.into(),
                    project: e["projectKey"].as_str().map(str::to_owned),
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

    /// Whether Archive effort can show a preview for `target`: only the fixture answers
    /// `upkeep.preview` in this build, so a live host's Archive stays unavailable.
    pub fn previewable(&self, target: &Target) -> bool {
        self.previews
            .contains_key(&(target.host.clone(), target.session.clone()))
    }

    /// Opens Archive effort for `target`: its preview is the fixture's dry run, bound to the
    /// Board the page shows now. A host with no preview leaves the dialog reading.
    pub fn open_archive(&mut self, target: &Target) {
        let key = (target.host.clone(), target.session.clone());
        let preview = self.previews.get(&key).map(|p| Preview {
            inputs: self.homes.get(&key).map(upkeep_inputs).unwrap_or_default(),
            ..p.clone()
        });
        self.menu = None;
        self.archive = Some((target.clone(), preview));
    }

    /// What confirming the open preview would send for the page now showing `target`.
    pub fn archive_request(&self, target: &Target) -> Option<Result<Value, archive::Refusal>> {
        let (_, preview) = self.archive.as_ref()?;
        let inputs = self.home(target).map(upkeep_inputs).unwrap_or_default();
        Some(
            preview
                .as_ref()?
                .confirm(&target.host, &target.session, &inputs),
        )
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
