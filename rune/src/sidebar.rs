//! The wide window's sidebar width and open state: `SidebarRail`'s drag, double-click reset and
//! keyboard steps, and the `localStorage` keys Electron restores them from on the next launch
//! (`chat_thread_sidebar_open`, `chat_thread_sidebar_width`). The narrow window's drawer is
//! never saved, as `SidebarProvider` keeps `openMobile` apart from `open`. The folds, Show and
//! Sort that `Sidebar.tsx` keeps in `localStorage` are saved beside them ([`View`]).

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;

use rune::{Drag, Phase, TextEdit, Tx};
use serde_json::{Value, json};

use crate::Shell;
use crate::engine::recovery::write_atomic;
use crate::model::{ProjectRef, Session, Status, Target, Worker};
use crate::theme;

const OPEN: &str = "chat_thread_sidebar_open";
const WIDTH: &str = "chat_thread_sidebar_width";
const VIEW: &str = "view";
/// `SIDEBAR_COLLAPSE_DRAG_RATIO`: a drag that leaves under a quarter of the minimum collapses it.
const COLLAPSE_BELOW: f32 = 0.25;
/// One arrow key's step: `1rem`.
pub const STEP: f32 = 16.0;

/// The sidebar state saved between launches, and the drag in progress.
#[derive(Default)]
pub struct Sidebar {
    /// Collapsed out of a wide window's row (`SidebarProvider`'s `open`, inverted).
    pub closed: bool,
    /// The narrow window's drawer is open (`openMobile`): closed by navigation, never saved.
    pub drawer_open: bool,
    /// The width the operator chose; `None` is the default, as a missing key is.
    pub width: Option<f32>,
    /// A drag past the collapse point: drawn out of the row, collapsed on release.
    pub collapsing: bool,
    /// Explicit sidebar scope, retained when the current route has no project.
    pub scope: Option<Scope>,
    /// The scope the last launch left, until another is chosen. A link or notification that opens
    /// something shows that thing's own scope over it.
    restored: Option<Scope>,
    pub search: TextEdit,
    pub scope_menu: bool,
    pub bursts_menu: Option<Target>,
    pub show: Option<Show>,
    pub sort: Option<Sort>,
    pub folded_hosts: HashSet<String>,
    pub folded_bursts: HashSet<Target>,
    pub expanded_rest: HashSet<(Target, Show)>,
    pub block_groups_open: HashMap<(Target, &'static str), bool>,
    /// The folds, Show and Sort as last saved.
    view: View,
    /// Where the state is saved, once the window has a state folder.
    saved: Option<PathBuf>,
}

/// What `Sidebar.tsx` restores: Show and Sort for the whole sidebar, and the folds of each host's
/// shelf, sessions and sections by the engine's IDs, so one host's never touch another's.
#[derive(Clone, Default, PartialEq)]
struct View {
    scope: Option<Scope>,
    show: Option<Show>,
    sort: Option<Sort>,
    hosts: HashSet<String>,
    bursts: HashSet<Target>,
    rest: HashSet<(Target, Show)>,
    groups: HashMap<(Target, &'static str), bool>,
    /// `History::folders`: a session's row by key, open or closed.
    folders: HashMap<String, bool>,
}

const GROUPS: [(&str, &str); 3] = [
    ("service", "Services"),
    ("shell", "Shells"),
    ("recorder", "Recorders"),
];

impl View {
    /// Reads what [`View::data`] wrote. A value it does not know, from a damaged file or another
    /// version, is left at its default without losing the others.
    fn read(saved: &Value) -> Self {
        let list = |key: &str| saved[key].as_array().into_iter().flatten();
        let session = |row: &Value| {
            let (host, id) = (row[0].as_str()?, row[1].as_str()?);
            Some(Target::session(host, id))
        };
        let show = |v: &Value| Show::ALL.into_iter().find(|s| v == s.saved());
        Self {
            scope: Scope::read(&saved["scope"]),
            show: show(&saved["show"]),
            sort: Sort::ALL.into_iter().find(|s| saved["sort"] == s.saved()),
            hosts: list("foldedHosts")
                .filter_map(|host| host.as_str().map(str::to_owned))
                .collect(),
            bursts: list("foldedBursts").filter_map(session).collect(),
            rest: list("openRest")
                .filter_map(|row| Some((session(row)?, show(&row[2])?)))
                .collect(),
            groups: list("groups")
                .filter_map(|row| {
                    let (role, _) = GROUPS.into_iter().find(|(role, _)| row[2] == *role)?;
                    Some(((session(row)?, role), row[3].as_bool()?))
                })
                .collect(),
            folders: saved["sessions"]
                .as_object()
                .into_iter()
                .flatten()
                .filter_map(|(key, open)| Some((key.clone(), open.as_bool()?)))
                .collect(),
        }
    }

    fn data(&self) -> Value {
        json!({
            "scope": self.scope.as_ref().map(Scope::saved),
            "show": self.show.map(Show::saved),
            "sort": self.sort.map(Sort::saved),
            "foldedHosts": self.hosts,
            "foldedBursts": self.bursts.iter().map(|t| [&t.host, &t.session]).collect::<Vec<_>>(),
            "openRest": self.rest.iter()
                .map(|(t, show)| json!([t.host, t.session, show.saved()]))
                .collect::<Vec<_>>(),
            "groups": self.groups.iter()
                .map(|((t, role), open)| json!([t.host, t.session, role, open]))
                .collect::<Vec<_>>(),
            "sessions": self.folders,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Scope {
    Other,
    Project { host: String, key: String },
}

impl Scope {
    /// `"other"`, or a project's host and its owner's key.
    fn saved(&self) -> Value {
        match self {
            Self::Other => json!("other"),
            Self::Project { host, key } => json!([host, key]),
        }
    }

    fn read(saved: &Value) -> Option<Self> {
        if saved == "other" {
            return Some(Self::Other);
        }
        let scope = Self::Project {
            host: saved[0].as_str()?.to_owned(),
            key: saved[1].as_str()?.to_owned(),
        };
        scope.project().is_some().then_some(scope)
    }

    pub fn project(&self) -> Option<ProjectRef> {
        match self {
            Self::Project { host, key } => ProjectRef::from_key(host, key),
            Self::Other => None,
        }
    }

    pub fn matches(&self, other: &Self) -> bool {
        match (self.project(), other.project()) {
            (Some(a), Some(b)) => a.host == b.host && a.root == b.root,
            _ => self == other,
        }
    }
}

/// The project's owner identity is a JSON pair with its location. Legacy identities can be
/// literal checkout paths. This is display metadata only; actions retain the exact owner key.
pub fn project_location(key: &str) -> String {
    serde_json::from_str::<Value>(key)
        .ok()
        .and_then(|identity| identity.as_array()?.get(1)?.as_str().map(str::to_owned))
        .unwrap_or_else(|| key.to_owned())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Show {
    /// Formerly labelled Active; keep its stable control ID and fold preferences.
    Active,
    Working,
    NeedsYou,
    All,
}

impl Show {
    const ALL: [Self; 4] = [Self::Active, Self::Working, Self::NeedsYou, Self::All];

    /// `AgentShow`, as `Sidebar.tsx` saves it.
    fn saved(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Working => "working",
            Self::NeedsYou => "needs-you",
            Self::All => "all",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sort {
    Status,
    Recent,
    Name,
}

impl Sort {
    const ALL: [Self; 3] = [Self::Status, Self::Recent, Self::Name];

    fn saved(self) -> &'static str {
        match self {
            Self::Status => "status",
            Self::Recent => "recent",
            Self::Name => "name",
        }
    }
}

impl Sidebar {
    /// Shows `scope` from now on, also when it is the one the last launch left.
    pub fn choose_scope(&mut self, scope: Scope) {
        self.scope = Some(scope);
        self.restored = None;
    }

    pub fn query(&self) -> String {
        self.search.text.trim().to_lowercase()
    }

    pub fn bursts_open(&self, session: &Session) -> bool {
        !self.query().is_empty()
            || !self
                .folded_bursts
                .contains(&Target::session(&session.host, &session.id))
    }

    pub fn rest_open(&self, session: &Session, show: Show) -> bool {
        self.expanded_rest
            .contains(&(Target::session(&session.host, &session.id), show))
    }
}

impl Shell {
    pub fn sidebar_show(&self) -> Show {
        self.sidebar.show.unwrap_or(if self.live.is_some() {
            Show::Active
        } else {
            Show::All
        })
    }

    pub fn sidebar_scope_for(&self, target: &Target) -> Scope {
        match self
            .dashboard
            .listing(target)
            .and_then(|row| row.project.as_ref())
        {
            Some(key) => Scope::Project {
                host: target.host.clone(),
                key: key.clone(),
            },
            None => Scope::Other,
        }
    }

    pub fn sidebar_effective_scope(&self) -> Option<Scope> {
        let sidebar = &self.sidebar;
        // What is open beats a scope no one has chosen since the last launch.
        if sidebar.scope.is_some()
            && sidebar.scope == sidebar.restored
            && let Some(target) = self.nav.open_target()
            && self.dashboard.listing(target).is_some()
        {
            return Some(self.sidebar_scope_for(target));
        }
        sidebar.scope.clone().or_else(|| {
            self.shown_project()
                .map(|project| Scope::Project {
                    host: project.host.clone(),
                    key: project.key.clone(),
                })
                .or_else(|| {
                    self.live
                        .as_ref()
                        .and_then(|_| self.nav.open_target())
                        .map(|target| self.sidebar_scope_for(target))
                })
        })
    }

    /// Whether what the scope names is gone: its host has listed what it has, and that is not
    /// there. Until then nothing is known, so a restored scope waits.
    fn sidebar_scope_gone(&self, scope: &Scope) -> bool {
        let Some(live) = &self.live else {
            return matches!(scope, Scope::Project { .. })
                && self.sidebar_scope_name(scope).is_none();
        };
        match scope {
            Scope::Other => live.client.listed("local") && !self.sidebar_has_other(),
            Scope::Project { host, .. } => {
                // A connection's name is known once this Mac's engine has listed its own.
                let known = self.nav.hosts.iter().any(|(id, _)| id == host);
                live.client.listed(if known { host } else { "local" })
                    && self.sidebar_scope_name(scope).is_none()
            }
        }
    }

    /// The effective scope while it can still be shown: what the sidebar says is chosen.
    pub fn sidebar_chosen_scope(&self) -> Option<Scope> {
        self.sidebar_effective_scope()
            .filter(|scope| !self.sidebar_scope_gone(scope))
    }

    fn sidebar_scope_name(&self, scope: &Scope) -> Option<String> {
        self.sidebar_projects()
            .into_iter()
            .find(|(other, _)| other.matches(scope))
            .map(|(_, name)| name)
    }

    /// What the project select shows for the chosen scope.
    pub fn sidebar_scope_label(&self) -> String {
        match self.sidebar_chosen_scope() {
            Some(Scope::Other) => "Other sessions".into(),
            // Not listed yet after a relaunch: its folder's name stands in.
            Some(scope @ Scope::Project { .. }) => {
                self.sidebar_scope_name(&scope).unwrap_or_else(|| {
                    let root = scope.project().map(|project| project.root);
                    let folder = root.as_deref().and_then(|root| root.rsplit('/').next());
                    folder.unwrap_or_default().to_owned()
                })
            }
            None if self.live.is_none() && self.sidebar_effective_scope().is_none() => {
                "Other sessions".into()
            }
            None => "Choose a project".into(),
        }
    }

    pub fn sidebar_project(&self) -> Option<ProjectRef> {
        self.sidebar_effective_scope()?.project()
    }

    pub fn sidebar_projects(&self) -> Vec<(Scope, String)> {
        let mut projects: Vec<(Scope, String)> = Vec::new();
        for row in self
            .dashboard
            .portfolio
            .iter()
            .filter(|row| !row.signals.archived)
        {
            if let Some(key) = &row.project {
                let scope = Scope::Project {
                    host: row.host.clone(),
                    key: key.clone(),
                };
                if !projects.iter().any(|(old, _)| old.matches(&scope)) {
                    projects.push((
                        scope,
                        row.project_name.clone().unwrap_or_else(|| key.clone()),
                    ));
                }
            }
        }
        // `Sidebar.tsx` merges `recovery.selections` for projects with no portfolio row.
        projects.extend(
            self.provisional_projects()
                .into_iter()
                .map(|(project, name)| {
                    let (host, key) = (project.host, project.key);
                    (Scope::Project { host, key }, name)
                }),
        );
        projects.sort_by(|(a, label_a), (b, label_b)| {
            label_a
                .to_lowercase()
                .cmp(&label_b.to_lowercase())
                .then_with(|| match (a, b) {
                    (
                        Scope::Project {
                            host: host_a,
                            key: key_a,
                        },
                        Scope::Project {
                            host: host_b,
                            key: key_b,
                        },
                    ) => (host_a, key_a).cmp(&(host_b, key_b)),
                    _ => std::cmp::Ordering::Equal,
                })
        });
        projects
    }

    pub fn sidebar_has_other(&self) -> bool {
        self.nav.sessions.iter().any(|session| {
            self.sidebar_scope_for(&Target::session(&session.host, &session.id)) == Scope::Other
        })
    }

    pub fn sidebar_finished_count(&self, target: &Target) -> Option<usize> {
        self.sidebar_finished_targets(target)
            .map(|targets| targets.len())
    }

    pub(crate) fn sidebar_finished_targets(&self, target: &Target) -> Option<Vec<Target>> {
        let session = self.nav.session(&target.host, &target.session)?;
        let mut targets = Vec::new();
        for worker in session.workers.iter().filter(|worker| {
            worker.role.as_deref() == Some("agent") && self.sidebar_burst_member(session, worker)
        }) {
            let eligible = match session.status_of(worker) {
                Status::Accepted => true,
                Status::Done => {
                    !self
                        .dashboard
                        .home(target)?
                        .details
                        .get(&worker.id)?
                        .open_pr
                }
                _ => false,
            };
            if eligible {
                targets.push(Target::worker(&target.host, &target.session, &worker.id));
            }
        }
        Some(targets)
    }

    pub(crate) fn project_lead_scope(&self, session: &Session) -> Option<ProjectRef> {
        let listing = self
            .dashboard
            .listing(&Target::session(&session.host, &session.id))?;
        if !listing.project_lead {
            return None;
        }
        let project = ProjectRef::from_key(&session.host, listing.project.as_deref()?)?;
        (self.current_project_lead(&project)?.name == session.id).then_some(project)
    }

    pub(crate) fn current_project_lead(
        &self,
        project: &ProjectRef,
    ) -> Option<&crate::dashboard::Listing> {
        self.dashboard
            .portfolio
            .iter()
            .filter(|row| {
                row.live && !row.signals.archived && row.project_lead && project.contains(row)
            })
            .max_by(|a, b| {
                a.project_lead_generation
                    .cmp(&b.project_lead_generation)
                    .then_with(|| b.label.cmp(&a.label))
                    .then_with(|| b.name.cmp(&a.name))
            })
    }

    /// The selected project's navigation remains available while its Team Lead has stopped.
    pub(crate) fn missing_lead_shortcuts(&self) -> Vec<(ProjectRef, String, bool)> {
        let Some(project) = self.sidebar_project() else {
            return Vec::new();
        };
        if self.current_project_lead(&project).is_some() {
            return Vec::new();
        }
        if !self.portfolio_lists(&project)
            && !self
                .provisional_projects()
                .iter()
                .any(|(own, _)| own.same_project(&project))
        {
            return Vec::new();
        }
        let name = self
            .project_name(&project)
            .unwrap_or_else(|| project.root.clone());
        let query = self.sidebar.query();
        [(true, "team lead"), (false, "dashboard")]
            .into_iter()
            .filter(|(_, title)| {
                query.is_empty() || name.to_lowercase().contains(&query) || title.contains(&query)
            })
            .map(|(lead, _)| (project.clone(), name.clone(), lead))
            .collect()
    }

    pub(crate) fn team_lead_worker<'a>(&self, session: &'a Session) -> Option<&'a Worker> {
        self.project_lead_scope(session)?;
        let target = Target::session(&session.host, &session.id);
        let lead = self.dashboard.home(&target)?.orchestrator.as_deref()?;
        session.workers.iter().find(|worker| worker.id == lead)
    }

    pub(crate) fn session_display_name<'a>(&'a self, session: &'a Session) -> &'a str {
        if self.project_lead_scope(session).is_some() {
            return self
                .dashboard
                .listing(&Target::session(&session.host, &session.id))
                .and_then(|row| row.project_name.as_deref())
                .unwrap_or("Team Lead");
        }
        &session.name
    }

    pub(crate) fn open_sidebar_result(&mut self, target: Target, tx: &mut Tx) {
        if target.worker.is_none()
            && let Some(project) = self
                .nav
                .session(&target.host, &target.session)
                .and_then(|session| self.project_lead_scope(session))
        {
            self.open_provision_page(crate::model::Selection::Project(project, false), tx);
        } else {
            self.open(target, tx);
        }
    }

    pub fn sidebar_session_matches(&self, session: &Session, query: &str) -> bool {
        if query.is_empty() {
            return true;
        }
        self.session_display_name(session)
            .to_lowercase()
            .contains(query)
            || (self.project_lead_scope(session).is_some()
                && ("team lead".contains(query) || "dashboard".contains(query)))
            || session.name.to_lowercase().contains(query)
            || session
                .label
                .as_ref()
                .is_some_and(|label| label.to_lowercase().contains(query))
            || session.workers.iter().any(|w| {
                w.role.as_deref() == Some("orchestrator")
                    && (w.name.to_lowercase().contains(query) || "orchestrator".contains(query))
            })
    }

    pub fn sidebar_sessions(&self) -> Vec<&Session> {
        let query = self.sidebar.query();
        let scope = self.sidebar_effective_scope();
        let mut sessions: Vec<_> = self
            .nav
            .sessions
            .iter()
            .filter(|session| {
                let target = Target::session(&session.host, &session.id);
                let actual = self.sidebar_scope_for(&target);
                // Preserve the older all-host fixture until its operator chooses an explicit scope.
                let scoped = scope
                    .as_ref()
                    .map_or(self.live.is_none(), |scope| scope.matches(&actual));
                scoped
                    && (self.sidebar_session_matches(session, &query)
                        || session
                            .workers
                            .iter()
                            .any(|w| w.name.to_lowercase().contains(&query))
                        || (self.live.is_some() && self.dashboard.home(&target).is_none()))
            })
            .collect();
        sessions.sort_by_key(|session| {
            (
                self.project_lead_scope(session).is_none(),
                scope == Some(Scope::Other) && session.kind == crate::model::SessionKind::Plain,
            )
        });
        sessions
    }

    pub(crate) fn sidebar_orchestrator<'a>(&self, session: &'a Session) -> Option<&'a Worker> {
        if self.project_lead_scope(session).is_some() {
            return None;
        }
        let lead = self
            .dashboard
            .home(&Target::session(&session.host, &session.id))?
            .orchestrator
            .as_deref()?;
        let query = self.sidebar.query();
        session.workers.iter().find(|w| {
            w.id == lead
                && (self.sidebar_session_matches(session, &query)
                    || w.name.to_lowercase().contains(&query))
        })
    }

    pub(crate) fn sidebar_burst_worker(&self, session: &Session, worker: &Worker) -> bool {
        if worker.role.as_deref() == Some("cockpit") {
            return false;
        }
        matches!(
            worker.role.as_deref(),
            None | Some("agent" | "orchestrator")
        ) || self
            .dashboard
            .home(&Target::session(&session.host, &session.id))
            .and_then(|home| home.details.get(&worker.id))
            .is_some_and(|detail| detail.profile.is_some())
    }

    /// Exact membership is independent of search, the display preset and folds. The dedicated
    /// lead is represented by its own row and never belongs to the Bursts bulk actions.
    fn sidebar_burst_member(&self, session: &Session, worker: &Worker) -> bool {
        self.sidebar_burst_worker(session, worker)
            && self
                .dashboard
                .home(&Target::session(&session.host, &session.id))
                .and_then(|home| home.orchestrator.as_deref())
                != Some(worker.id.as_str())
    }

    pub(crate) fn sidebar_has_unread_bursts(&self, session: &Session) -> bool {
        session.workers.iter().any(|worker| {
            self.sidebar_burst_member(session, worker)
                && self.operator.unread_report(session, &worker.id)
        })
    }

    pub(crate) fn sidebar_block_groups<'a>(
        &self,
        session: &'a Session,
    ) -> Vec<(&'static str, &'static str, Vec<&'a Worker>)> {
        let query = self.sidebar.query();
        let all = self.sidebar_session_matches(session, &query);
        let team_lead = self.team_lead_worker(session);
        let orchestrator = self.sidebar_orchestrator(session);
        GROUPS
            .into_iter()
            .filter_map(|(role, label)| {
                let rows: Vec<_> = session
                    .workers
                    .iter()
                    .filter(|worker| {
                        worker.role.as_deref() == Some(role)
                            && !team_lead.is_some_and(|lead| lead.id == worker.id)
                            && !orchestrator.is_some_and(|lead| lead.id == worker.id)
                            && !self.sidebar_burst_worker(session, worker)
                            && (all || worker.name.to_lowercase().contains(&query))
                    })
                    .collect();
                (!rows.is_empty()).then_some((role, label, rows))
            })
            .collect()
    }

    pub(crate) fn sidebar_group_open(
        &self,
        target: &Target,
        role: &'static str,
        len: usize,
    ) -> bool {
        !self.sidebar.query().is_empty()
            || self
                .sidebar
                .block_groups_open
                .get(&(target.clone(), role))
                .copied()
                .unwrap_or(len <= 3)
    }

    pub(crate) fn sidebar_visible_workers<'a>(&self, session: &'a Session) -> Vec<&'a Worker> {
        let target = Target::session(&session.host, &session.id);
        let mut workers: Vec<_> = self.sidebar_orchestrator(session).into_iter().collect();
        if self.sidebar.bursts_open(session) {
            let (rows, rest) = self.sidebar_worker_rows(session);
            workers.extend(rows);
            if self.sidebar.rest_open(session, self.sidebar_show()) {
                workers.extend(rest);
            }
        }
        for (role, _, rows) in self.sidebar_block_groups(session) {
            if self.sidebar_group_open(&target, role, rows.len()) {
                workers.extend(rows);
            }
        }
        workers
    }

    /// Returns the main group and the folded out-of-preset rows, in their displayed order.
    pub fn sidebar_worker_rows<'a>(
        &self,
        session: &'a Session,
    ) -> (Vec<&'a Worker>, Vec<&'a Worker>) {
        let query = self.sidebar.query();
        let self_match = self.sidebar_session_matches(session, &query);
        let show = self.sidebar_show();
        let mut rows = Vec::new();
        let mut rest = Vec::new();
        for worker in &session.workers {
            if !self.sidebar_burst_member(session, worker) {
                continue;
            }
            let target = Target::worker(&session.host, &session.id, &worker.id);
            let status = session.status_of(worker);
            let finished = matches!(status, Status::Done | Status::Accepted | Status::Exited);
            let shown_by_preset = match show {
                Show::All => true,
                Show::NeedsYou => false,
                Show::Active => !finished || self.operator.unread_report(session, &worker.id),
                Show::Working => {
                    status == Status::Working || self.operator.unread_report(session, &worker.id)
                }
            };
            let visible = if !query.is_empty() {
                self_match || worker.name.to_lowercase().contains(&query)
            } else {
                shown_by_preset
                    || self.nav.open_target() == Some(&target)
                    || status == Status::NeedsYou
            };
            if visible {
                rows.push(worker);
            } else if query.is_empty() {
                rest.push(worker);
            }
        }
        let sort = self
            .sidebar
            .sort
            .or(self.live.is_some().then_some(Sort::Status));
        let rank = |worker: &Worker| match session.status_of(worker) {
            Status::NeedsYou => 0,
            Status::Working => 1,
            Status::Idle | Status::Unfinished => 2,
            Status::Done | Status::Accepted => 3,
            Status::Exited => 4,
        };
        let compare = |a: &&Worker, b: &&Worker| match sort {
            Some(Sort::Name) => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
            Some(Sort::Recent) => b
                .since
                .as_deref()
                .and_then(crate::operator::iso_ms)
                .cmp(&a.since.as_deref().and_then(crate::operator::iso_ms)),
            Some(Sort::Status) => rank(a).cmp(&rank(b)),
            None => std::cmp::Ordering::Equal,
        };
        rows.sort_by(compare);
        rest.sort_by(compare);
        (rows, rest)
    }

    /// The rendered host shelves, shared by the view and exact result keyboard ordering.
    pub fn sidebar_hosts<'a>(&'a self, sessions: &[&Session]) -> Vec<&'a str> {
        self.nav
            .hosts
            .iter()
            .map(|(id, _)| id.as_str())
            .filter(|host| sessions.iter().any(|session| session.host == *host))
            .collect()
    }

    /// React's data-sidebar-result order: session and worker rows only, respecting visible host,
    /// effort and Bursts folds. Section headers and their auxiliary controls remain Tab stops,
    /// outside this result-only Arrow/Home/End traversal.
    pub fn sidebar_result_targets(&self) -> Vec<Target> {
        let sessions = self.sidebar_sessions();
        let hosts = self.sidebar_hosts(&sessions);
        let searching = !self.sidebar.query().is_empty();
        let mut results = Vec::new();
        for host in &hosts {
            if (hosts.len() > 1 || *host != "local")
                && !searching
                && self.sidebar.folded_hosts.contains(*host)
            {
                continue;
            }
            for session in sessions.iter().filter(|session| session.host == *host) {
                let scope = Target::session(&session.host, &session.id);
                let folder = searching
                    || self
                        .history
                        .folder_open(&scope.key("session"), self.live.is_some());
                if let Some(lead) = self.team_lead_worker(session) {
                    results.push(Target::worker(&session.host, &session.id, &lead.id));
                }
                results.push(scope);
                if !folder {
                    continue;
                }
                results.extend(
                    self.sidebar_visible_workers(session)
                        .into_iter()
                        .map(|worker| Target::worker(&session.host, &session.id, &worker.id)),
                );
            }
        }
        results
    }

    pub fn sidebar_first_result(&self) -> Option<Target> {
        self.sidebar_result_targets().into_iter().next()
    }

    pub fn sidebar_mark_read(&mut self, target: &Target) {
        if let Some(session) = self.nav.session(&target.host, &target.session) {
            for worker in &session.workers {
                if self.sidebar_burst_member(session, worker) {
                    self.operator.visit(session, &worker.id);
                }
            }
        }
    }
}

impl Sidebar {
    /// Restores what `path` holds and saves there from now on. A missing or unreadable file
    /// keeps the defaults, as `readStoredSidebarOpen` and `readInitialThreadSidebarWidth` do.
    pub fn use_saved(&mut self, path: PathBuf) {
        let saved = fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .unwrap_or_default();
        if let Some(open) = saved[OPEN].as_bool() {
            self.closed = !open;
        }
        self.width = saved[WIDTH]
            .as_f64()
            .map(|w| w as f32)
            .filter(|w| w.is_finite() && *w > 0.0);
        let view = View::read(&saved[VIEW]);
        self.scope.clone_from(&view.scope);
        self.restored.clone_from(&view.scope);
        self.show = view.show;
        self.sort = view.sort;
        self.folded_hosts.clone_from(&view.hosts);
        self.folded_bursts.clone_from(&view.bursts);
        self.expanded_rest.clone_from(&view.rest);
        self.block_groups_open.clone_from(&view.groups);
        self.view = view;
        self.saved = Some(path);
    }

    pub fn save(&self) {
        let Some(path) = &self.saved else {
            return;
        };
        let mut data = json!({ OPEN: !self.closed, WIDTH: self.width });
        if self.view != View::default() {
            data[VIEW] = self.view.data();
        }
        // The journal's write: a uniquely named temporary file, synced, then renamed over the
        // old one, so two windows saving at once never share a half-written file.
        let written = path
            .parent()
            .map_or(Ok(()), fs::create_dir_all)
            .and_then(|_| write_atomic(path, data.to_string().as_bytes()));
        if let Err(e) = written {
            // The width and open state still hold for this window.
            eprintln!("could not save the sidebar: {e}");
        }
    }

    /// Sets the width within what a `window` points wide allows, at once, and saves it.
    pub fn resize(&mut self, window: f32, width: f32, tx: &mut Tx) {
        tx.instant();
        self.width =
            Some(width.clamp(theme::sidebar_min_width(), theme::sidebar_max_width(window)));
        self.save();
    }

    /// The rail's double-click: forget the chosen width (`resetSidebarWidth`).
    pub fn reset(&mut self, tx: &mut Tx) {
        tx.instant();
        self.width = None;
        self.save();
    }
}

impl Shell {
    /// [`Sidebar::use_saved`], and which sessions' rows were open.
    pub fn use_saved_sidebar(&mut self, path: PathBuf) {
        self.sidebar.use_saved(path);
        self.history.folders.clone_from(&self.sidebar.view.folders);
    }

    /// Saves the scope, folds, Show and Sort once a control, a key or a navigation changed any. Rune
    /// polls after every handler, so one place covers them all.
    pub fn save_sidebar_view(&mut self) {
        let sidebar = &mut self.sidebar;
        let old = &sidebar.view;
        if sidebar.saved.is_none()
            || (old.scope == sidebar.scope
                && old.show == sidebar.show
                && old.sort == sidebar.sort
                && old.hosts == sidebar.folded_hosts
                && old.bursts == sidebar.folded_bursts
                && old.rest == sidebar.expanded_rest
                && old.groups == sidebar.block_groups_open
                && old.folders == self.history.folders)
        {
            return;
        }
        sidebar.view = View {
            scope: sidebar.scope.clone(),
            show: sidebar.show,
            sort: sidebar.sort,
            hosts: sidebar.folded_hosts.clone(),
            bursts: sidebar.folded_bursts.clone(),
            rest: sidebar.expanded_rest.clone(),
            groups: sidebar.block_groups_open.clone(),
            folders: self.history.folders.clone(),
        };
        sidebar.save();
    }

    /// `SidebarRail`'s pointer drag: the width follows the pointer within the window's bounds,
    /// and a release commits it. Released past the collapse point, it collapses the sidebar; a
    /// cancelled drag puts the width back.
    pub fn drag_sidebar(&mut self, d: &mut Drag, window: f32, tx: &mut Tx) {
        tx.instant();
        // The width chosen when the drag began, `NAN` for the default, kept for a cancel.
        let start = Some(d.data).filter(|w| !w.is_nan());
        let sidebar = &mut self.sidebar;
        match d.phase {
            Phase::Down => d.data = sidebar.width.unwrap_or(f32::NAN),
            Phase::Move => {
                let raw = theme::sidebar_width(window, start) + d.dx;
                sidebar.collapsing = raw < theme::sidebar_min_width() * COLLAPSE_BELOW;
                sidebar.width =
                    Some(raw.clamp(theme::sidebar_min_width(), theme::sidebar_max_width(window)));
            }
            Phase::Up => {
                let collapse = std::mem::take(&mut sidebar.collapsing);
                if d.cancelled() {
                    sidebar.width = start;
                    return;
                }
                // `commitSidebarWidth` stores what is drawn, a press that did not move too.
                sidebar.width = Some(theme::sidebar_width(window, sidebar.width));
                sidebar.closed |= collapse;
                sidebar.save();
                // `moveFocusOutOfCollapsingSidebar`.
                if collapse && tx.focused() == Some("sidebar-rail") {
                    tx.focus("sidebar-toggle", false);
                }
            }
        }
    }
}
