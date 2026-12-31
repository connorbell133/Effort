//! Native project routes and owner-validated effort provisioning.

mod add_project;
mod assign;
mod overview;
mod recovery;
#[cfg(test)]
mod recovery_tests;
#[cfg(test)]
mod tests;
mod view;

use std::collections::{HashMap, HashSet};

use add_project::{AddReview, AddScope, Browser};
use rune::{El, TextEdit, Tx};
use serde_json::{Value, json};

use crate::Shell;
use crate::engine::config::{Call, Reply};
use crate::engine::recovery::{Rejected, State};
use crate::model::{ProjectRef, Selection, SessionKind, Target};

pub use assign::{assign_controls, dialog as assign_dialog, orphaned_assignments};
pub use view::{adopt_controls, page, status};

impl ProjectRef {
    pub(crate) fn same_project(&self, other: &Self) -> bool {
        self.host == other.host && self.root == other.root
    }

    pub(crate) fn contains(&self, member: &crate::dashboard::Listing) -> bool {
        member
            .project
            .as_deref()
            .and_then(|key| Self::from_key(&member.host, key))
            .is_some_and(|project| self.same_project(&project))
    }
}

fn tidy_folder(folder: &str) -> &str {
    let trimmed = folder.trim_end_matches('/');
    if trimmed.is_empty() && folder.starts_with('/') {
        "/"
    } else {
        trimmed
    }
}

#[derive(Default)]
pub struct Form {
    project: Option<ProjectRef>,
    name: TextEdit,
    folder: TextEdit,
    agent: Option<String>,
    model: Option<String>,
    level: Option<String>,
}

struct Catalog {
    models: Vec<(String, String)>,
    efforts: Vec<String>,
}

#[derive(Default)]
pub struct Provision {
    form: Form,
    add_project: add_project::Browser,
    assign: assign::Assign,
    recent_menu: bool,
    sequence: u64,
    inspection: Option<(u64, Intent)>,
    submission: Option<(String, Selection)>,
    submission_add: Option<(AddScope, String)>,
    submission_adopt: Option<Target>,
    confirmed_adoptions: HashMap<Target, Target>,
    /// Finished Team Lead creations that no longer speak for their project: its portfolio lists
    /// it, or a later request or the operator replaced them.
    retired_creations: HashSet<String>,
    notice: Option<(Selection, String)>,
    add_outcome: Option<String>,
    /// The submission whose lookup or dismissal could not be made, and why.
    receipt_problem: Option<(String, String)>,
    asked_agents: bool,
    agents: Vec<(String, String)>,
    waiting_catalogs: Vec<String>,
    catalogs: std::collections::BTreeMap<String, Catalog>,
}

enum IntentKind {
    Create,
    Lead(ProjectRef),
    Add(AddScope),
    Adopt(Target, String),
}

struct Intent {
    origin: Selection,
    kind: IntentKind,
    params: Value,
    reply: Option<Reply>,
}

impl Provision {
    pub(crate) fn observe_portfolio(&mut self, host: &str, rows: &[crate::engine::SessionRow]) {
        self.assign.observe_portfolio(host, rows);
        self.confirmed_adoptions.retain(|source, registered| {
            source.host != host
                || (!rows
                    .iter()
                    .any(|row| row.id == registered.session && row.effort)
                    && rows
                        .iter()
                        .any(|row| row.id == source.session && !row.effort))
        });
    }

    pub fn form_for(&mut self, project: Option<&ProjectRef>) {
        if self.form.project.as_ref() == project {
            return;
        }
        self.form = Form {
            project: project.cloned(),
            folder: TextEdit::new(
                project
                    .filter(|p| p.host == "local")
                    .map_or("", |p| p.root.as_str()),
            ),
            ..Form::default()
        };
    }

    pub fn open_add_project(&mut self) {
        self.add_project.open();
    }

    pub fn selection_changed(&mut self) {
        self.add_project.close();
        self.assign.close();
        self.recent_menu = false;
        self.inspection = None;
    }

    pub fn read_reply(&mut self, reply: &Reply) {
        match reply {
            Reply::LaunchAgents(rows) => {
                self.agents = rows
                    .iter()
                    .filter_map(|row| {
                        let agent = row
                            .key
                            .strip_prefix("burst.agents.")?
                            .strip_suffix(".kind")?;
                        let kind = row.value.as_str()?;
                        if agent.is_empty()
                            || agent.contains('.')
                            || !matches!(kind, "claude" | "codex" | "opencode")
                        {
                            return None;
                        }
                        let prefix = format!("burst.agents.{agent}.");
                        let has = |field: &str, check: fn(&Value) -> bool| {
                            rows.iter().any(|r| {
                                r.key.strip_prefix(&prefix) == Some(field) && check(&r.value)
                            })
                        };
                        let cmd = has("cmd", |v| v.as_str().is_some_and(|s| !s.trim().is_empty()));
                        let model = has("model", |v| {
                            v.as_str().is_some_and(|s| s.contains("{model}"))
                        });
                        let threaded = has("resume", |v| !v.is_null() && v != false)
                            && rows.iter().any(|r| {
                                r.key
                                    .strip_prefix(&prefix)
                                    .is_some_and(|field| field.starts_with("thread."))
                            });
                        (cmd && (model || threaded)).then(|| (agent.into(), kind.into()))
                    })
                    .collect();
                for (_, kind) in &self.agents {
                    if !self.catalogs.contains_key(kind) && !self.waiting_catalogs.contains(kind) {
                        self.waiting_catalogs.push(kind.clone());
                    }
                }
                return;
            }
            Reply::LaunchCatalog {
                kind,
                models,
                efforts,
            } => {
                self.catalogs.insert(
                    kind.clone(),
                    Catalog {
                        models: models.clone(),
                        efforts: efforts.clone(),
                    },
                );
                return;
            }
            // The owner left before answering: the open form asks again once it is back.
            Reply::Lost {
                call: Call::LaunchAgents | Call::LaunchCatalog { .. },
            } => {
                self.asked_agents = false;
                return;
            }
            _ => {}
        }
        self.assign.read_reply(reply);
        self.record_inspection("local", reply);
    }

    fn record_inspection(&mut self, host: &str, reply: &Reply) {
        let request = match reply {
            Reply::Inspected { request, .. } | Reply::SessionList { request, .. } => *request,
            Reply::Refused {
                call: Call::Inspect { request } | Call::SessionList { request },
                ..
            }
            | Reply::Lost {
                call: Call::Inspect { request } | Call::SessionList { request },
            } => *request,
            _ => return,
        };
        if let Some((id, intent)) = &mut self.inspection
            && *id == request
            && match &intent.kind {
                IntentKind::Add(scope) => scope.host == host,
                _ => host == "local",
            }
        {
            intent.reply = Some(reply.clone());
        }
    }

    fn chosen_catalog(&self) -> Option<&Catalog> {
        let agent = self.form.agent.as_ref()?;
        let (_, kind) = self.agents.iter().find(|(name, _)| name == agent)?;
        self.catalogs.get(kind)
    }

    fn choice_ready(&self) -> bool {
        let Some(agent) = &self.form.agent else {
            return true;
        };
        let Some(catalog) = self.chosen_catalog() else {
            return false;
        };
        !agent.is_empty()
            && self
                .form
                .model
                .as_ref()
                .is_some_and(|model| catalog.models.iter().any(|(id, _)| id == model))
            && self
                .form
                .level
                .as_ref()
                .is_none_or(|level| catalog.efforts.contains(level))
    }
}

impl Shell {
    /// The sidebar owns its scope menu; opening the picker retains the current scope and
    /// navigates through the usual history so closing restores the launching control.
    pub fn open_add_project_from_sidebar(&mut self, tx: &mut Tx) {
        if self.live.is_none() || !self.sidebar.scope_menu {
            return;
        }
        let trigger = if self.sidebar.drawer_open {
            "sidebar-toggle"
        } else {
            "project-scope"
        };
        self.sidebar.scope_menu = false;
        self.open_provision_page(Selection::AddProject, tx);
        if self.nav.selection == Selection::AddProject {
            self.provision.add_project.return_focus_to(trigger);
        }
    }

    pub fn stage_add_project(&mut self) {
        self.nav.hosts = vec![
            ("local".into(), crate::model::HostState::Available),
            ("studio".into(), crate::model::HostState::Available),
            ("offline".into(), crate::model::HostState::Unavailable),
        ];
        self.nav.selection = Selection::AddProject;
        self.provision.add_project.load_fixture();
    }

    pub fn poll_add_project(&mut self) -> bool {
        add_project::Browser::poll(self)
    }

    pub fn add_project_reply(&mut self, host: &str, reply: &Reply) {
        if host != "local" {
            self.provision.record_inspection(host, reply);
        }
        let live = self.live.as_ref();
        self.provision.add_project.read_reply(host, reply, |op| {
            live.and_then(|live| live.client.config_epoch(host, op))
        });
    }

    pub fn add_project_peer_left(&mut self, host: &str) {
        self.provision.add_project.peer_left(host);
    }

    pub fn add_project_dialog(&self, height: f32, p: &crate::theme::Palette) -> El {
        add_project::view(self, height, p)
    }

    pub fn shown_project(&self) -> Option<&ProjectRef> {
        match &self.nav.selection {
            Selection::Project(project, _) | Selection::NewEffort(Some(project)) => Some(project),
            _ => None,
        }
    }

    pub fn open_provision_page(&mut self, page: Selection, tx: &mut Tx) {
        if self.ask_leave(crate::settings::Leave::Page(page.clone()), tx) {
            return;
        }
        self.settings = None;
        if page != self.nav.selection {
            self.remember(tx);
        }
        self.go(page, tx);
        if matches!(self.nav.selection, Selection::NewEffort(_)) {
            tx.focus_when_shown("new-effort-name", false);
        }
    }

    fn launch_problem(&self, op: &str, read: &str) -> Option<&'static str> {
        if self.provision_busy() {
            return Some("An effort or project launch is already in progress.");
        }
        let Some(live) = self.live.as_ref() else {
            return Some("No local Effort owner is connected.");
        };
        if let Err(code) = live.client.writable("local", op) {
            return Some(match code {
                "no_journal" => "The local recovery journal is unavailable.",
                "unsupported_operation" => "The local Effort owner does not offer this operation.",
                "unavailable" | "unknown_host" => "The local Effort owner or Rex is unavailable.",
                _ => "The local Effort owner cannot perform this action.",
            });
        }
        (!live.client.offers("local", read))
            .then_some("The local Effort owner does not offer the required read operation.")
    }

    fn launch_capable(&self, op: &str, read: &str) -> bool {
        self.launch_problem(op, read).is_none()
    }

    fn name_problem(&self) -> Option<&'static str> {
        let name = &self.provision.form.name.text;
        if name.is_empty() {
            return None;
        }
        if !name.as_bytes()[0].is_ascii_alphanumeric()
            || name.ends_with(' ')
            || name.len() > 64
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b" _.-".contains(&b))
        {
            return Some(
                "Start with a letter or digit. Use at most 64 letters, digits, spaces, _ . or -.",
            );
        }
        let key = crate::model::effort_key;
        let candidate = key(name);
        let portfolio_takes_name = self.dashboard.portfolio.iter().any(|e| {
            e.host == "local" && (key(&e.name) == candidate || key(&e.label) == candidate)
        });
        let session_takes_name = self.nav.sessions.iter().any(|s| {
            s.host == "local"
                && (key(&s.name) == candidate
                    || s.label
                        .as_ref()
                        .is_some_and(|label| key(label) == candidate))
        });
        (portfolio_takes_name || session_takes_name)
            .then_some("This Mac already has a session or effort with that name.")
    }

    /// NewEffortPane's suggestions come from already-observed Boards for live local efforts.
    /// An owner-guarded row that drops out of the portfolio cannot keep suggesting its cached paths.
    fn recent_folders(&self) -> Vec<&str> {
        let project = self
            .provision
            .form
            .project
            .as_ref()
            .filter(|project| project.host == "local");
        let mut candidates = vec![];
        for member in self
            .dashboard
            .portfolio
            .iter()
            .filter(|member| member.host == "local" && member.effort && member.live)
        {
            let Some(home) = self
                .dashboard
                .homes
                .get(&(member.host.clone(), member.name.clone()))
            else {
                continue;
            };
            let own_project = project.is_some_and(|project| project.contains(member));
            for block in &home.blocks {
                let orchestrator = home.orchestrator.as_ref() == Some(&block.id);
                if !orchestrator && !matches!(block.role.as_deref(), Some("shell" | "service")) {
                    continue;
                }
                if let Some(path) = block
                    .cwd
                    .as_deref()
                    .filter(|path| path.starts_with('/') && !path.contains('\0'))
                {
                    candidates.push((
                        own_project,
                        orchestrator,
                        block.since.as_deref().unwrap_or_default(),
                        tidy_folder(path),
                    ));
                }
            }
        }
        candidates.sort_unstable_by(|a, b| {
            b.0.cmp(&a.0)
                .then_with(|| b.1.cmp(&a.1))
                .then_with(|| b.2.cmp(a.2))
                .then_with(|| a.3.cmp(b.3))
        });
        let mut seen = HashSet::new();
        project
            .into_iter()
            .map(|project| project.root.as_str())
            .chain(candidates.into_iter().map(|row| row.3))
            .filter(|path| seen.insert(*path))
            .take(8)
            .collect()
    }

    fn pick_recent_folder(&mut self, path: &str, tx: &mut Tx) {
        if self.provision_busy() || !self.recent_folders().contains(&path) {
            return;
        }
        self.provision.form.folder = TextEdit::new(path);
        self.provision.recent_menu = false;
        tx.focus_when_shown("new-effort-dir", true);
    }

    fn folder_problem(&self) -> Option<&'static str> {
        let folder = &self.provision.form.folder.text;
        (!folder.is_empty() && (!folder.starts_with('/') || folder.contains('\0')))
            .then_some("Enter an absolute working directory, starting with /.")
    }

    fn start_problem(&self) -> Option<&'static str> {
        if let Some(reason) = self.launch_problem("effort.create", "project.inspect") {
            return Some(reason);
        }
        match (
            self.provision.form.name.text.is_empty(),
            self.provision.form.folder.text.is_empty(),
        ) {
            (true, _) => return Some("Name the effort to start it."),
            (false, true) => return Some("Choose a working directory to start it."),
            (false, false) => {}
        }
        self.name_problem()
            .or_else(|| self.folder_problem())
            .or_else(|| {
                (!self.provision.choice_ready())
                    .then_some("Choose a supported model and effort for the selected harness.")
            })
    }

    fn can_start(&self) -> bool {
        self.start_problem().is_none()
    }

    fn start_effort(&mut self) {
        if !matches!(self.nav.selection, Selection::NewEffort(_)) || !self.can_start() {
            return;
        }
        let folder = tidy_folder(&self.provision.form.folder.text);
        let mut params =
            json!({"host":"local","name":self.provision.form.name.text,"checkout":folder});
        let form = &self.provision.form;
        if let (Some(agent), Some(model)) = (&form.agent, &form.model) {
            params["agent"] = agent.clone().into();
            params["model"] = model.clone().into();
            if let Some(level) = &form.level {
                params["level"] = level.clone().into();
            }
        }
        self.inspect(IntentKind::Create, params);
    }

    fn start_project_lead(&mut self, project: ProjectRef) {
        if project.host != "local"
            || self.unresolved_lead(&project).is_some()
            || !self.launch_capable("project.lead.open", "project.inspect")
        {
            return;
        }
        let params = json!({"host":"local","checkout":project.root});
        self.inspect(IntentKind::Lead(project), params);
    }

    fn add_capable(&self, scope: &AddScope) -> bool {
        !self.provision_busy()
            && !self.add_unresolved(scope)
            && self.live.as_ref().is_some_and(|live| {
                live.client
                    .writable(&scope.host, "project.lead.open")
                    .is_ok()
            })
    }

    fn start_add_project(&mut self, scope: AddScope) {
        if Browser::project_scope(self).as_ref() != Some(&scope)
            || self.provision.add_project.review.is_some()
            || !self.add_capable(&scope)
        {
            return;
        }
        let params = json!({"host":scope.host,"checkout":scope.path});
        self.provision.add_outcome = None;
        self.inspect(IntentKind::Add(scope), params);
    }

    fn confirm_add_project(&mut self, review: AddReview) {
        if self.provision.add_project.review.as_ref() != Some(&review)
            || Browser::project_scope(self).as_ref() != Some(&review.scope)
            || !self.add_capable(&review.scope)
        {
            return;
        }
        self.provision.add_project.review = None;
        let params = json!({
            "host":review.scope.host,
            "checkout":review.scope.path,
            "expectedProject":review.key,
        });
        self.submit_launch(
            "project.lead.open",
            params,
            Selection::AddProject,
            Some(review.scope),
            None,
        );
    }

    pub(crate) fn adoption_refreshing(&self, target: &Target) -> bool {
        self.provision.confirmed_adoptions.contains_key(target)
    }

    fn adopt_problem(&self, target: &Target) -> Option<&'static str> {
        if target.host != "local" {
            return Some("This action is available only for a session on This Mac.");
        }
        if target.worker.is_some() {
            return Some("Select the session to make it an effort.");
        }
        if self.adoption_refreshing(target) {
            return Some(
                "Registration succeeded. Waiting for the owner to refresh its session list.",
            );
        }
        if let Some(reason) = self.launch_problem("effort.init", "call") {
            return Some(reason);
        }
        if self.dashboard.listing(target).is_some_and(|row| row.effort) {
            return Some("The selected session is already an effort.");
        }
        match self.nav.session("local", &target.session) {
            None => Some("The selected session is no longer available."),
            Some(session) if session.kind != SessionKind::Plain => {
                Some("The selected session is already an effort.")
            }
            Some(_) => None,
        }
    }

    pub fn can_adopt_session(&self, target: &Target) -> bool {
        self.adopt_problem(target).is_none()
    }

    pub fn adopt_session(&mut self, target: Target) {
        if !self.can_adopt_session(&target) {
            return;
        }
        let Some(session) = self
            .nav
            .session("local", &target.session)
            .filter(|s| s.kind == SessionKind::Plain)
        else {
            return;
        };
        let label = session.label.as_ref().unwrap_or(&session.name).clone();
        self.inspect(IntentKind::Adopt(target, label), json!({"host":"local"}));
    }

    fn inspect(&mut self, kind: IntentKind, params: Value) {
        let Some(live) = &mut self.live else { return };
        self.provision.sequence += 1;
        let request = self.provision.sequence;
        let reply = match &kind {
            IntentKind::Add(scope) if scope.host != "local" => live
                .client
                .config(|reads| reads.inspect_owner_folder(&scope.host, request, &scope.path)),
            IntentKind::Create | IntentKind::Lead(_) | IntentKind::Add(_) => {
                live.client.config(|r| {
                    r.inspect_launch_folder(
                        request,
                        params["checkout"].as_str().expect("launch folder"),
                    )
                })
            }
            IntentKind::Adopt(..) => live.client.config(|r| r.list_adoptable_sessions(request)),
        };
        self.provision.notice = None;
        self.provision.inspection = Some((
            request,
            Intent {
                origin: self.nav.selection.clone(),
                kind,
                params,
                reply: None,
            },
        ));
        if let Some(crate::engine::Update::Config { host, reply, .. }) = reply {
            if host == "local" {
                self.provision.read_reply(&reply);
            } else {
                self.provision.record_inspection(&host, &reply);
            }
        }
    }

    pub fn poll_provision(&mut self, tx: &mut Tx) -> bool {
        if matches!(self.nav.selection, Selection::NewEffort(_))
            && let Some(live) = &mut self.live
        {
            if !self.provision.asked_agents
                && live.client.offers("local", "settings.global")
                && live.client.offers("local", "harness.catalog")
            {
                self.provision.asked_agents = true;
                live.client.config(|reads| reads.launch_agents());
            }
            for kind in std::mem::take(&mut self.provision.waiting_catalogs) {
                live.client.config(|reads| reads.launch_catalog(&kind));
            }
        }
        if self
            .provision
            .inspection
            .as_ref()
            .is_some_and(|(_, intent)| intent.reply.is_some())
        {
            let (_, mut intent) = self.provision.inspection.take().expect("inspection exists");
            let reply = intent.reply.take().expect("a reply arrived");
            if intent.origin == self.nav.selection {
                self.finish_inspection(intent, reply, tx);
            }
            return true;
        }
        let Some((id, origin)) = self.provision.submission.as_ref() else {
            return false;
        };
        let Some(entry) = self
            .live
            .as_ref()
            .and_then(|l| l.client.submissions().iter().find(|entry| &entry.id == id))
        else {
            return false;
        };
        let origin = origin.clone();
        let add_scope = self.provision.submission_add.clone();
        let host = add_scope
            .as_ref()
            .map_or(entry.host.as_str(), |(scope, _)| scope.host.as_str())
            .to_owned();
        if entry.host != host || (add_scope.is_some() && entry.op != "project.lead.open") {
            return false;
        }
        let state = &entry.state;
        let same_add = add_scope
            .as_ref()
            .is_none_or(|(scope, _)| Browser::project_scope(self).as_ref() == Some(scope));
        match state {
            State::Settled(receipt) => {
                let is_add = add_scope.is_some();
                let target = receipt["effort"]["name"].as_str().and_then(|name| {
                    if is_add {
                        if receipt["phase"] != "complete"
                            || receipt["effort"]["host"] != host
                            || name.is_empty()
                            || name.contains('\0')
                        {
                            return None;
                        }
                        recovery::receipt_lead(receipt)
                            .map(|block| Target::worker(&host, name, block))
                    } else {
                        // `projectLeadRoute`: a Team Lead opens as its own conversation.
                        recovery::receipt_lead(receipt)
                            .filter(|_| entry.op == "project.lead.open")
                            .map(|block| Target::worker(&host, name, block))
                            .or_else(|| Some(Target::session(&host, name)))
                    }
                });
                let problem = receipt["message"]
                    .as_str()
                    .unwrap_or(if is_add && receipt["phase"] == "complete" {
                        "The project was opened, but the owner did not confirm an exact Team Lead conversation. Check the sidebar."
                    } else {
                        "The owner did not complete the operation."
                    })
                    .to_owned();
                let complete = receipt["phase"] == "complete";
                if complete
                    && entry.op == "effort.create"
                    && entry.params["name"] == self.provision.form.name.text.as_str()
                {
                    // The name is taken now. The kept form must not offer it again.
                    self.provision.form.name = TextEdit::default();
                }
                if complete
                    && entry.op == "effort.init"
                    && let (Some(source), Some(registered)) =
                        (self.provision.submission_adopt.take(), target.as_ref())
                    && !self
                        .dashboard
                        .listing(registered)
                        .is_some_and(|row| row.effort)
                {
                    self.provision
                        .confirmed_adoptions
                        .insert(source, registered.clone());
                }
                self.provision.submission = None;
                self.provision.submission_add = None;
                self.provision.submission_adopt = None;
                self.provision.receipt_problem = None;
                if complete && let Some(live) = &mut self.live {
                    let updates = live.client.refresh_portfolio(&host);
                    self.apply(updates);
                }
                if let Some(target) = target {
                    if origin == self.nav.selection && same_add {
                        self.open(target, tx);
                        if let Some((_, key)) = add_scope {
                            // The just-created lead may not yet be in the refreshed
                            // portfolio. Scope the sidebar to the same confirmed
                            // project instead of keeping the project we left.
                            self.sidebar.scope = Some(crate::sidebar::Scope::Project {
                                host: host.clone(),
                                key,
                            });
                            self.sidebar.search = TextEdit::default();
                        }
                    } else if is_add {
                        self.provision.add_outcome = Some(format!(
                            "The Team Lead {} was opened on {}. Open it from that owner's sidebar.",
                            target.session,
                            add_project::host_label(&host)
                        ));
                    }
                } else if is_add {
                    self.provision.notice = Some((
                        origin,
                        format!("{}: {problem}", add_project::host_label(&host)),
                    ));
                } else if same_add {
                    self.provision.notice = Some((origin, problem));
                }
                true
            }
            State::Refused(reason) => {
                if add_scope.is_some() {
                    self.provision.notice = Some((
                        origin,
                        format!(
                            "{} refused the operation ({reason}).",
                            add_project::host_label(&host)
                        ),
                    ));
                } else if same_add {
                    self.provision.notice = Some((
                        origin,
                        format!("The owner refused the operation ({reason})."),
                    ));
                }
                self.provision.submission = None;
                self.provision.submission_add = None;
                self.provision.submission_adopt = None;
                self.provision.receipt_problem = None;
                true
            }
            _ => false,
        }
    }

    fn finish_inspection(&mut self, mut intent: Intent, reply: Reply, tx: &mut Tx) {
        let adoption = match &intent.kind {
            IntentKind::Adopt(target, _) => Some(target.clone()),
            _ => None,
        };
        let add_scope = match &intent.kind {
            IntentKind::Add(scope) => {
                if Browser::project_scope(self).as_ref() != Some(scope) || !self.add_capable(scope)
                {
                    return;
                }
                Some(scope.clone())
            }
            _ => None,
        };
        let launch = match (intent.kind, reply) {
            (IntentKind::Create, Reply::Inspected { key, .. }) => {
                intent.params["expectedProject"] = key.into();
                Ok("effort.create")
            }
            (IntentKind::Lead(project), Reply::Inspected { key, .. })
                if ProjectRef::from_key("local", &key)
                    .is_some_and(|confirmed| project.same_project(&confirmed)) =>
            {
                intent.params["expectedProject"] = key.into();
                Ok("project.lead.open")
            }
            (
                IntentKind::Add(scope),
                Reply::Inspected {
                    key,
                    root: Some(root),
                    selected: Some(selected),
                    ..
                },
            ) if serde_json::from_str::<[String; 2]>(&key).is_ok_and(|[host, key_root]| {
                host == scope.host
                    && key_root == root
                    && add_project::normalize(&root).as_ref() == Some(&root)
                    && add_project::normalize(&selected).as_ref() == Some(&selected)
            }) =>
            {
                if selected != root || selected != scope.path {
                    tx.focus_when_shown(
                        add_project::folder_key(
                            "add-project-confirm-owner",
                            &scope.host,
                            Some(&scope.path),
                        ),
                        true,
                    );
                    self.provision.add_project.review = Some(AddReview {
                        scope,
                        key,
                        root,
                        selected,
                    });
                    return;
                }
                intent.params["expectedProject"] = key.into();
                Ok("project.lead.open")
            }
            (IntentKind::Adopt(target, label), Reply::SessionList { sessions, .. })
                if self
                    .nav
                    .session("local", &target.session)
                    .is_some_and(|s| s.kind == SessionKind::Plain)
                    && !self
                        .dashboard
                        .listing(&target)
                        .is_some_and(|row| row.effort) =>
            {
                let mut matches = sessions.iter().filter(|(id, name)| {
                    if exact_session(&target.session) {
                        id == &target.session
                    } else {
                        id == &target.session || name == &label
                    }
                });
                match (matches.next(), matches.next()) {
                    (Some((id, _)), None) if exact_session(id) => {
                        intent.params["session"] = id.clone().into();
                        Ok("effort.init")
                    }
                    _ => Err("The owner did not identify exactly one Rex session.".into()),
                }
            }
            (_, Reply::Refused { message, .. }) => Err(message),
            (_, Reply::Lost { .. }) => {
                Err("The owner disconnected before confirming the target. Try again.".into())
            }
            _ => Err("The owner did not confirm the selected target.".into()),
        };
        match launch {
            Ok(op) => self.submit_launch(op, intent.params, intent.origin, add_scope, adoption),
            Err(reason) => self.provision.notice = Some((intent.origin, reason)),
        }
    }

    fn submit_launch(
        &mut self,
        op: &str,
        params: Value,
        origin: Selection,
        add_scope: Option<AddScope>,
        adoption: Option<Target>,
    ) {
        let host = add_scope
            .as_ref()
            .map_or("local", |scope| scope.host.as_str())
            .to_owned();
        if let Some(scope) = &add_scope
            && (op != "project.lead.open"
                || Browser::project_scope(self).as_ref() != Some(scope)
                || !self.add_capable(scope)
                || params["host"] != scope.host
                || params["checkout"] != scope.path)
        {
            return;
        }
        let add_submission = add_scope.map(|scope| {
            let key = params["expectedProject"]
                .as_str()
                .expect("Add has its confirmed owning project")
                .to_owned();
            (scope, key)
        });
        let Some(live) = &mut self.live else { return };
        match live.client.submit(&host, op, params) {
            Ok(id) | Err(Rejected::Unconfirmed(id)) => {
                self.retire_finished_beside(&id);
                self.provision.submission = Some((id, origin));
                self.provision.submission_add = add_submission;
                self.provision.submission_adopt = adoption;
                self.provision.receipt_problem = None;
            }
            Err(Rejected::NotSent(reason)) => {
                self.provision.notice =
                    Some((origin, format!("The operation was not sent ({reason}).")));
            }
        }
    }
}

fn exact_session(id: &str) -> bool {
    id.strip_prefix("session:").is_some_and(|suffix| {
        !suffix.is_empty()
            && suffix.len() <= 128
            && suffix
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    })
}
