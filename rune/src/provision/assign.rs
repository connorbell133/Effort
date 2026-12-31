//! Assigning an already registered, unassigned effort to one of its owner's projects.
//!
//! The owner decides which projects exist and whether this effort may join one. Rune names the
//! exact effort, session, revision and project the operator chose, once: an unconfirmed request
//! stays in the journal until the operator checks its receipt or discards it.

use std::collections::HashMap;
use std::time::Duration;

use rune::{BackdropBlur, El, Key, Mods, ScrollSpec, Shadow, Tx, col, icon, row, text};
use serde_json::json;

use super::view::{action, action_surface};
use crate::Shell;
use crate::engine::config::{
    Call, EFFORT_PROJECT, EffortProject, ExistingProject, ProjectEffect, Reply, SettingChange,
};
use crate::engine::recovery::{ASSIGN_PROJECT, Rejected, State, Submission};
use crate::model::{Session, SessionKind, Target};
use crate::sidebar::Scope;
use crate::theme::{self, Palette, SM, SM_MEDIUM, XS};
use crate::wake::Wake;

/// How often a confirmed assignment asks for the portfolio again, and how many times. The owner
/// reads its configs about once a second, so its first answer can still show the old group.
const REFRESH_EVERY: f64 = 1.0;
const REFRESH_LIMIT: u8 = 10;

enum Read {
    Loading,
    Ready(EffortProject),
    Failed(String),
}

struct Dialog {
    target: Target,
    request: u64,
    read: Read,
    chosen: Option<String>,
    notice: Option<String>,
}

/// The owner saved the assignment; its portfolio has not shown it yet.
struct Confirmed {
    refreshes: u8,
    at: Option<f64>,
}

#[derive(Default)]
pub struct Assign {
    sequence: u64,
    dialog: Option<Dialog>,
    /// Requests whose outcome this window still has to show.
    waiting: HashMap<String, Target>,
    /// Requests whose receipt the operator had looked up from this window.
    looked: std::collections::HashSet<String>,
    confirmed: HashMap<Target, Confirmed>,
}

impl Assign {
    pub(super) fn close(&mut self) {
        self.dialog = None;
    }

    pub(super) fn observe_portfolio(&mut self, host: &str, rows: &[crate::engine::SessionRow]) {
        self.confirmed.retain(|target, _| {
            target.host != host
                || rows
                    .iter()
                    .any(|row| row.id == target.session && row.effort && row.project.is_none())
        });
    }

    pub(super) fn read_reply(&mut self, reply: &Reply) {
        let (request, read) = match reply {
            Reply::EffortProject { request, project } => (request, Read::Ready(project.clone())),
            Reply::Refused {
                call: Call::EffortProject { request },
                message,
            } => (request, Read::Failed(message.clone())),
            Reply::Lost {
                call: Call::EffortProject { request },
            } => (
                request,
                Read::Failed("The owner disconnected before it answered. Read it again.".into()),
            ),
            _ => return,
        };
        if let Some(dialog) = self.dialog.as_mut().filter(|d| d.request == *request) {
            if let Read::Ready(project) = &read
                && let Some(chosen) = &dialog.chosen
                && !project
                    .projects
                    .iter()
                    .any(|p| &p.key == chosen && p.joining.is_ok())
            {
                dialog.chosen = None;
            }
            dialog.read = read;
        }
    }
}

fn unresolved<'a>(s: &'a Shell, target: &Target) -> Option<&'a Submission> {
    s.live.as_ref()?.client.submissions().iter().find(|entry| {
        entry.op == ASSIGN_PROJECT
            && entry.host == target.host
            && entry.params["effort"] == target.session
            && !entry.state.finished()
    })
}

/// Unassigned on the owner's own word: its portfolio lists this effort without a project.
fn unassigned(s: &Shell, target: &Target) -> bool {
    s.dashboard
        .listing(target)
        .is_some_and(|row| row.effort && row.project.is_none() && !row.signals.archived)
}

/// Why this effort cannot be assigned from here now.
fn problem(s: &Shell, target: &Target) -> Option<&'static str> {
    if target.host != "local" {
        return Some("Assign it in Effort on the host that owns this effort.");
    }
    if s.provision.assign.confirmed.contains_key(target) {
        return Some("The owner saved the assignment. Waiting for its session list to refresh.");
    }
    if !unassigned(s, target) {
        return Some("This effort already belongs to a project or is no longer registered.");
    }
    let Some(live) = s.live.as_ref() else {
        return Some("No local Effort owner is connected.");
    };
    match live.client.writable("local", ASSIGN_PROJECT) {
        Ok(()) if live.client.offers("local", EFFORT_PROJECT) => None,
        Ok(()) | Err("unsupported_operation") => {
            Some("The running Effort engine is older than this action. Update and restart it.")
        }
        Err("no_journal") => Some("The local recovery journal is unavailable."),
        Err(_) => Some("The local Effort owner or Rex is unavailable."),
    }
}

impl Shell {
    pub(super) fn open_assign(&mut self, target: Target, tx: &mut Tx) {
        let open = unresolved(self, &target).map(|entry| {
            (
                entry.id.clone(),
                entry.params["project"].as_str().map(str::to_owned),
            )
        });
        if open.is_none() && problem(self, &target).is_some() {
            return;
        }
        let chosen = open.and_then(|(id, project)| {
            self.provision.assign.waiting.insert(id, target.clone());
            project
        });
        self.provision.assign.dialog = Some(Dialog {
            target,
            request: 0,
            read: Read::Loading,
            chosen,
            notice: None,
        });
        self.read_assign();
        tx.focus_when_shown("assign-project", false);
    }

    /// Reads the effort and its choices again. Sends no write.
    fn read_assign(&mut self) {
        let assign = &mut self.provision.assign;
        let (Some(dialog), Some(live)) = (&mut assign.dialog, &mut self.live) else {
            return;
        };
        assign.sequence += 1;
        dialog.request = assign.sequence;
        dialog.read = Read::Loading;
        let refused = live
            .client
            .config(|reads| reads.effort_project(&dialog.target.session, dialog.request));
        if let Some(crate::engine::Update::Config { reply, .. }) = refused {
            assign.read_reply(&reply);
        }
    }

    fn assign_ready(&self) -> Result<(&str, &ExistingProject), String> {
        let dialog = self.provision.assign.dialog.as_ref().ok_or("")?;
        if unresolved(self, &dialog.target).is_some() {
            return Err("An earlier assignment of this effort is not confirmed yet.".into());
        }
        if let Some(reason) = problem(self, &dialog.target) {
            return Err(reason.into());
        }
        let Read::Ready(project) = &dialog.read else {
            return Err("The owner has not listed its projects.".into());
        };
        if project.problem.is_some() {
            return Err("The owner cannot assign this effort now.".into());
        }
        let session = project
            .session
            .as_deref()
            .ok_or("The owner has no exact Rex session for this effort.")?;
        let chosen = project
            .projects
            .iter()
            .find(|p| Some(&p.key) == dialog.chosen.as_ref())
            .ok_or("Choose a project.")?;
        match &chosen.joining {
            Ok(_) => Ok((session, chosen)),
            Err(reason) => Err(reason.clone()),
        }
    }

    fn confirm_assign(&mut self, target: &Target, chosen: &str) {
        if self
            .provision
            .assign
            .dialog
            .as_ref()
            .is_none_or(|d| &d.target != target || d.chosen.as_deref() != Some(chosen))
        {
            return;
        }
        let Ok((session, project)) = self.assign_ready() else {
            return;
        };
        let params = json!({
            "host": "local",
            "effort": target.session,
            "session": session,
            "revision": project.revision,
            "project": project.key,
        });
        let Some(live) = &mut self.live else { return };
        let submitted = live.client.submit("local", ASSIGN_PROJECT, params);
        let assign = &mut self.provision.assign;
        let dialog = assign.dialog.as_mut().expect("the dialog was checked");
        dialog.notice = None;
        match submitted {
            Ok(id) | Err(Rejected::Unconfirmed(id)) => {
                assign.waiting.insert(id, target.clone());
            }
            Err(Rejected::NotSent(reason)) => {
                dialog.notice = Some(format!("Nothing was sent ({reason})."));
            }
        }
    }

    /// The operator read that the owner holds no usable receipt and chose to look again.
    fn discard_assign(&mut self, id: &str) {
        let Some(live) = &mut self.live else { return };
        if live.client.dismiss(id).is_ok() {
            self.provision.assign.waiting.remove(id);
            self.provision.assign.looked.remove(id);
            self.read_assign();
        }
    }

    pub fn poll_assign(&mut self, now: f64, tx: &mut Tx) -> bool {
        let Some(live) = &mut self.live else {
            return false;
        };
        let assign = &mut self.provision.assign;
        let mut asked = false;
        for state in assign.confirmed.values_mut() {
            if state.refreshes >= REFRESH_LIMIT {
                continue;
            }
            if state.at.is_none_or(|at| now - at >= REFRESH_EVERY) {
                state.at = Some(now);
                state.refreshes += 1;
                asked = true;
            }
            tx.wake_after_key(Wake::Assign.into(), Duration::from_secs_f64(REFRESH_EVERY));
        }
        let updates = if asked {
            live.client.refresh_portfolio("local")
        } else {
            vec![]
        };
        let settled: Vec<(String, State)> = live
            .client
            .submissions()
            .iter()
            .filter(|e| e.state.finished() && assign.waiting.contains_key(&e.id))
            .map(|e| (e.id.clone(), e.state.clone()))
            .collect();
        let changed = !settled.is_empty();
        self.apply(updates);
        for (id, state) in settled {
            let assign = &mut self.provision.assign;
            let target = assign.waiting.remove(&id).expect("filtered on it");
            assign.looked.remove(&id);
            let shown = assign
                .dialog
                .as_mut()
                .filter(|dialog| dialog.target == target);
            match &state {
                State::Settled(receipt) if receipt["phase"] == "complete" => {
                    let open = shown.is_some();
                    // Its config went since: no portfolio will ever show this assignment.
                    if self
                        .dashboard
                        .listing(&target)
                        .is_none_or(|row| !row.effort)
                    {
                        if open {
                            assign.dialog = None;
                            tx.focus_when_shown(target.key("session"), false);
                        }
                        self.provision.notice = Some((
                            self.nav.selection.clone(),
                            format!(
                                "The owner saved the assignment, but {} is no longer an effort.",
                                target.session
                            ),
                        ));
                        continue;
                    }
                    assign.confirmed.insert(
                        target.clone(),
                        Confirmed {
                            refreshes: 0,
                            at: None,
                        },
                    );
                    tx.wake_after(Duration::ZERO);
                    if open {
                        assign.dialog = None;
                        // The operator is still here: follow the effort to its new group.
                        if let Some(key) = receipt["effort"]["project"]["key"].as_str() {
                            self.sidebar.choose_scope(Scope::Project {
                                host: target.host.clone(),
                                key: key.into(),
                            });
                        }
                        tx.focus_when_shown(target.key("session"), false);
                    }
                }
                state => {
                    let why = match state {
                        State::Settled(receipt) => receipt["message"]
                            .as_str()
                            .unwrap_or("The owner did not assign the project.")
                            .to_owned(),
                        State::Refused(code) => format!("The owner refused the request ({code})."),
                        _ => unreachable!("only finished submissions are taken"),
                    };
                    if let Some(dialog) = shown {
                        dialog.notice = Some(why);
                        // A fresh read, so another choice names what the owner has now.
                        self.read_assign();
                    } else {
                        self.provision.notice = Some((
                            self.nav.selection.clone(),
                            format!("{} was not assigned to a project. {why}", target.session),
                        ));
                    }
                }
            }
        }
        changed
    }
}

/// The sidebar row under an unassigned effort, like a plain session's **Make this an effort**.
pub fn assign_controls(s: &Shell, target: &Target, session: &Session, p: &Palette) -> Option<El> {
    let unresolved = unresolved(s, target).is_some();
    // A lost reply can leave the request open after the portfolio already shows its project.
    if !unresolved && (session.kind != SessionKind::Effort || !unassigned(s, target)) {
        return None;
    }
    Some(assign_row(s, target, &session.name, unresolved, p))
}

/// Unresolved requests whose effort has no session row to sit under: it is gone or archived.
pub fn orphaned_assignments(s: &Shell, listed: &[&Session], p: &Palette) -> Vec<El> {
    let Some(live) = s.live.as_ref() else {
        return vec![];
    };
    // Before the owner's first portfolio every effort looks gone.
    if !s.dashboard.portfolio.iter().any(|row| row.host == "local") {
        return vec![];
    }
    let mut targets: Vec<Target> = live
        .client
        .submissions()
        .iter()
        .filter(|entry| entry.op == ASSIGN_PROJECT && !entry.state.finished())
        .filter_map(|entry| {
            Some(Target::session(
                &entry.host,
                entry.params["effort"].as_str()?,
            ))
        })
        .filter(|target| {
            !listed
                .iter()
                .any(|session| session.host == target.host && session.id == target.session)
                && (s.nav.session(&target.host, &target.session).is_none()
                    || s.dashboard
                        .listing(target)
                        .is_some_and(|row| row.signals.archived))
        })
        .collect();
    targets.dedup();
    targets
        .iter()
        .map(|target| assign_row(s, target, &target.session, true, p))
        .collect()
}

fn assign_row(s: &Shell, target: &Target, name: &str, unresolved: bool, p: &Palette) -> El {
    let reason = problem(s, target).filter(|_| !unresolved);
    let orphan = s.nav.session(&target.host, &target.session).is_none();
    let enabled = reason.is_none();
    let label = if orphan {
        format!("{name}: assignment unconfirmed…")
    } else if unresolved {
        "Assignment unconfirmed…".into()
    } else if s.provision.assign.confirmed.contains_key(target) {
        "Assigned · refreshing…".into()
    } else {
        "Assign to project…".into()
    };
    let mut help = format!(
        "Choose an existing project for the {name} effort (session {}) on {}. Nothing changes until you confirm.",
        target.session, target.host
    );
    if unresolved {
        help.push_str(" An earlier request has no confirmed outcome; open it to check.");
    }
    if let Some(reason) = reason {
        help.push(' ');
        help.push_str(reason);
    }
    let target = target.clone();
    row()
        .key(target.key("assign-project"))
        .role("button")
        .label(label.clone())
        .description(help)
        .aria_disabled(!enabled)
        .focusable(enabled)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .h(34.0)
        .pl(36.0)
        .pr(10.0)
        .pt(4.0)
        .pb(6.0)
        .center_y()
        .child(
            text(label)
                .font(XS)
                .color(if enabled { p.fg } else { p.muted })
                .a11y_hidden(),
        )
        .on_press(move |s: &mut Shell, tx: &mut Tx| s.open_assign(target.clone(), tx))
}

fn close(s: &mut Shell, tx: &mut Tx) {
    if let Some(dialog) = s.provision.assign.dialog.take() {
        tx.focus_when_shown(dialog.target.key("assign-project"), true);
    }
}

fn note(key: &str, role: &'static str, message: impl Into<String>, color: rune::Color) -> El {
    text(message.into())
        .key(key.to_owned())
        .role(role)
        .font(XS)
        .color(color)
        .wrap()
}

/// Which host, effort and project one choice belongs to, so equal names stay distinct targets.
fn option_key(target: &Target, project: &str) -> String {
    crate::model::encode_key(
        "assign-project-option",
        [target.host.as_str(), &target.session, project],
    )
}

fn choices(dialog: &Dialog, project: &EffortProject, enabled: bool, p: &Palette) -> El {
    let group = "assign-project-options";
    let mut list = col()
        .key(group)
        .role("radiogroup")
        .label("Projects on This Mac")
        .gap(2.0)
        .max_h(280.0)
        .scroll(ScrollSpec::default())
        .on_key_preview(move |_: &mut Shell, event, tx: &mut Tx| {
            if event.mods != Mods::default() {
                return false;
            }
            match event.key {
                Key::Up => tx.focus_previous_in(group, true),
                Key::Down => tx.focus_next_in(group, true),
                _ => return false,
            }
            true
        });
    for choice in &project.projects {
        let refused = choice.joining.as_ref().err();
        let enabled = enabled && refused.is_none();
        let selected = dialog.chosen.as_ref() == Some(&choice.key);
        let (target, key) = (dialog.target.clone(), choice.key.clone());
        list = list.child(
            action_surface(
                option_key(&dialog.target, &choice.key),
                &choice.name,
                refused.map_or_else(
                    || {
                        format!(
                            "Choose {} at {} on This Mac for the {} effort.",
                            choice.name, choice.root, dialog.target.session
                        )
                    },
                    |reason| format!("{} is unavailable. {reason}", choice.root),
                ),
                enabled,
                p,
            )
            .role("radio")
            .checked(selected)
            .fill(if selected {
                p.accent
            } else {
                rune::Color::TRANSPARENT
            })
            .h(44.0)
            .gap(8.0)
            .child(
                col()
                    .grow(1.0)
                    .min_w(0.0)
                    .child(
                        text(choice.name.clone())
                            .font(SM_MEDIUM)
                            .color(p.fg)
                            .truncate()
                            .a11y_hidden(),
                    )
                    .child(
                        text(choice.root.clone())
                            .font(XS)
                            .color(p.muted)
                            .truncate()
                            .a11y_hidden(),
                    ),
            )
            .children(selected.then(|| icon(&theme::CHECK, 14.0).color(p.fg).a11y_hidden()))
            .on_press(move |s: &mut Shell| {
                if let Some(dialog) = s
                    .provision
                    .assign
                    .dialog
                    .as_mut()
                    .filter(|dialog| dialog.target == target)
                {
                    dialog.chosen = Some(key.clone());
                }
            }),
        );
        if let Some(reason) = refused {
            // The option's description reads the same words.
            list = list.child(
                row().px(10.0).pb(6.0).child(
                    text(reason.clone())
                        .font(XS)
                        .color(p.destructive)
                        .wrap()
                        .min_w(0.0)
                        .a11y_hidden(),
                ),
            );
        }
    }
    list
}

/// At most four of them, and how many more there are.
fn few(items: impl ExactSizeIterator<Item = String>) -> String {
    let more = items.len().saturating_sub(4);
    let mut line = items.take(4).collect::<Vec<_>>().join(", ");
    if more > 0 {
        line.push_str(&format!(" and {more} more"));
    }
    line
}

/// What joining changes, one line for each kind of change the owner reported.
fn effect_lines(effort: &str, project: &str, effect: &ProjectEffect) -> Vec<String> {
    let short = |key: &str| key.trim_start_matches("burst.").to_owned();
    let change = |c: &SettingChange| {
        format!(
            "{}: {} → {}",
            short(&c.key).trim_start_matches("checkout_policy."),
            c.from.as_deref().unwrap_or("not set"),
            c.to
        )
    };
    let mut lines = vec![format!(
        "Workers started later in {effort} use {project}'s profiles and checkout policy."
    )];
    if !effect.changed.is_empty() {
        lines.push(format!(
            "Changes for {effort}: {}.",
            few(effect.changed.iter().map(change))
        ));
    }
    if !effect.dropped.is_empty() {
        lines.push(format!(
            "No longer used: {}.",
            few(effect.dropped.iter().map(|key| short(key)))
        ));
    }
    if !effect.checkout.is_empty() {
        lines.push(format!(
            "Checkout policy: {}.",
            few(effect.checkout.iter().map(change))
        ));
    }
    if !effect.adopted.is_empty() {
        lines.push(format!(
            "{project} takes these from {effort}, for every effort in it: {}.",
            few(effect.adopted.iter().map(|key| short(key)))
        ));
    }
    if lines.len() == 1 {
        lines.push(format!("Those match what {effort} uses now."));
    }
    lines
}

/// What an unconfirmed request offers: read its receipt, or drop it once the owner has none.
fn recovery(s: &Shell, target: &Target, entry: &Submission, p: &Palette) -> El {
    let checking = matches!(entry.state, State::Sending | State::Checking);
    // The owner can hold a receipt it will never settle, as after a crash while assigning. It
    // refuses a second assignment, so forgetting this one is safe once it has said so.
    // So is one whose lookup the owner can only answer with an error.
    let unsettled = entry.state == State::CheckReceipt
        && entry.evidence.as_ref().is_some_and(|said| {
            crate::engine::recovery::lookup_failed(said)
                || (said["phase"] == "uncertain" && s.provision.assign.looked.contains(&entry.id))
        });
    let why = entry.reason().map_or(String::new(), |why| why + " ");
    let message = match entry.state {
        State::Sending => "Waiting for the owner to save the assignment…".into(),
        State::Checking => "Checking the receipt with the owner…".into(),
        State::Missing => {
            "The owner has no receipt for this request. Discard it to read the effort again; nothing is sent.".into()
        }
        State::InspectTarget => {
            "The owner's answer does not match this request. Discard it to read the effort again; nothing is sent.".into()
        }
        _ if unsettled => format!(
            "The owner could not say whether it saved the assignment. {why}Check it again, or discard the request to read the effort again; nothing is sent."
        ),
        _ => format!(
            "The owner has not confirmed the assignment. {why}Check its receipt. The request is not sent again."
        ),
    };
    let mut layout = col().key("assign-project-recovery").gap(8.0).child(note(
        "assign-project-status",
        "status",
        message,
        p.muted,
    ));
    if checking {
        return layout;
    }
    let id = entry.id.clone();
    let available = s
        .live
        .as_ref()
        .is_some_and(|live| live.client.can_check_receipt(&id));
    let mut actions = row().gap(8.0).child(
        action(
            target.key("assign-project-receipt"),
            "Check receipt",
            format!(
                "Read what the owner recorded for the {} effort's assignment. Sends no assignment.",
                target.session
            ),
            available,
            p,
        )
        .on_press({
            let id = id.clone();
            move |s: &mut Shell| {
                if let Some(live) = &mut s.live
                    && live.client.check_receipt(&id).is_ok()
                {
                    s.provision.assign.looked.insert(id.clone());
                }
            }
        }),
    );
    if unsettled || matches!(entry.state, State::Missing | State::InspectTarget) {
        actions = actions.child(
            action(
                target.key("assign-project-discard"),
                "Discard request",
                format!(
                    "Forget this unconfirmed request and read the {} effort from its owner again.",
                    target.session
                ),
                true,
                p,
            )
            .on_press(move |s: &mut Shell| s.discard_assign(&id)),
        );
    }
    layout = layout.child(actions);
    layout
}

fn chosen_project(dialog: &Dialog) -> Option<&ExistingProject> {
    let Read::Ready(project) = &dialog.read else {
        return None;
    };
    let chosen = dialog.chosen.as_ref()?;
    project.projects.iter().find(|p| &p.key == chosen)
}

pub fn dialog(s: &Shell, height: f32, p: &Palette) -> Option<El> {
    let dialog = s.provision.assign.dialog.as_ref()?;
    let target = &dialog.target;
    let pending = unresolved(s, target);
    let label = s
        .nav
        .session(&target.host, &target.session)
        .map_or(target.session.as_str(), |session| session.name.as_str());
    let mut panel = col().px(24.0).pt(4.0).pb(24.0).gap(12.0);
    if let Some(notice) = &dialog.notice {
        panel = panel.child(note(
            "assign-project-error",
            "alert",
            notice.clone(),
            p.destructive,
        ));
    }
    match &dialog.read {
        Read::Loading => {
            panel = panel.child(note(
                "assign-project-loading",
                "status",
                "Reading this effort's projects from its owner…",
                p.muted,
            ));
        }
        Read::Failed(message) => {
            panel = panel
                .child(note(
                    "assign-project-read-error",
                    "alert",
                    message.clone(),
                    p.destructive,
                ))
                .child(
                    action(
                        target.key("assign-project-reload"),
                        "Read again",
                        format!("Read the {} effort from its owner again.", target.session),
                        true,
                        p,
                    )
                    .on_press(|s: &mut Shell| s.read_assign()),
                );
        }
        Read::Ready(project) => {
            if let Some(problem) = &project.problem {
                panel = panel.child(note(
                    "assign-project-problem",
                    "alert",
                    problem.clone(),
                    p.destructive,
                ));
            }
            if !project.projects.is_empty() {
                panel = panel.child(choices(
                    dialog,
                    project,
                    pending.is_none() && project.problem.is_none(),
                    p,
                ));
            } else if project.problem.is_none() {
                panel = panel.child(note(
                    "assign-project-empty",
                    "status",
                    "This Mac has no saved project yet. Add a project first.",
                    p.muted,
                ));
            }
            if let Some(choice) = chosen_project(dialog)
                && let Ok(effect) = &choice.joining
            {
                panel = panel.child(note(
                    "assign-project-effect",
                    "note",
                    effect_lines(&target.session, &choice.name, effect).join("\n"),
                    p.muted,
                ));
            }
        }
    }
    if let Some(entry) = pending {
        panel = panel.child(recovery(s, target, entry, p));
    }
    let ready = s.assign_ready();
    let chosen = dialog.chosen.clone();
    let confirm_help = match &ready {
        Ok((session, project)) => format!(
            "Assign the {} effort ({session}) on This Mac to {} at {}. Its session, worktrees and history stay as they are.",
            target.session, project.name, project.root
        ),
        Err(reason) => reason.clone(),
    };
    let enabled = ready.is_ok();
    let confirm_label = chosen_project(dialog).map_or("Assign to project".into(), |project| {
        format!("Assign to {}", project.name)
    });
    let confirm_target = target.clone();
    let footer = row()
        .key("assign-project-footer")
        .gap(8.0)
        .justify_end()
        .child(
            action(
                target.key("assign-project-cancel"),
                "Close",
                "Close without assigning a project. A request already sent keeps its own outcome.",
                true,
                p,
            )
            .on_press(close),
        )
        .child(
            action(
                target.key("assign-project-confirm"),
                &confirm_label,
                confirm_help,
                enabled,
                p,
            )
            .fill(p.accent)
            .on_press(move |s: &mut Shell| {
                if let Some(chosen) = &chosen {
                    s.confirm_assign(&confirm_target, chosen);
                }
            }),
        );
    let popup = col()
        .key("assign-project")
        .role("dialog")
        .label("Assign to project")
        .description(format!(
            "Choose an existing project for the {} effort on This Mac. Escape closes without assigning.",
            target.session
        ))
        .focusable(true)
        .no_focus_ring()
        .w_full()
        .max_w(480.0)
        .max_h(height * 0.85)
        .fill(p.bg)
        .border(1.0, p.border)
        .border_layout()
        .radius(16.0)
        .clip_rounded(16.0)
        .box_shadow(Shadow {
            x: 0.0,
            y: 24.0,
            blur: if p.dark { 72.0 } else { 64.0 },
            spread: if p.dark { -20.0 } else { -24.0 },
            color: rune::Color::BLACK.alpha(if p.dark { 0.90 } else { 0.65 }),
            inset: false,
        })
        .modal_tx(true, close)
        .on_escape(close)
        .child(
            col()
                .px(24.0)
                .pt(24.0)
                .pb(12.0)
                .gap(8.0)
                .child(
                    text("Assign to project")
                        .key("assign-project-title")
                        .role("heading")
                        .font(rune::tok::TextStyle::new(20.0, 600.0).lh(27.5))
                        .color(p.fg),
                )
                .child(
                    text(format!(
                        "{label} on This Mac joins the project you choose. Its Rex session, worktrees and history stay as they are."
                    ))
                    .font(SM)
                    .color(p.muted)
                    .wrap(),
                ),
        )
        .child(
            col()
                .min_h(0.0)
                .scroll(ScrollSpec::default())
                .child(panel.child(footer)),
        );
    Some(
        col()
            .key("assign-project-backdrop")
            .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
            .padding(24.0)
            .fill(p.bg.alpha(if p.dark { 0.64 } else { 0.60 }))
            .backdrop_blur(BackdropBlur::new(4.0))
            .center()
            .child(popup),
    )
}

#[cfg(test)]
mod tests;
