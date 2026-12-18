use rune::{El, ScrollSpec, TextEdit, Tx, col, icon, row, text, text_input};

use super::ProjectRef;
use crate::Shell;
use crate::engine::recovery::State;
use crate::model::{Selection, Session, Target};
use crate::theme::{self, Palette, SM, SM_MEDIUM, XS};

fn action(
    key: impl Into<String>,
    label: &str,
    help: impl Into<String>,
    enabled: bool,
    p: &Palette,
) -> El {
    row()
        .key(key.into())
        .role("button")
        .label(label.to_owned())
        .description(help.into())
        .aria_disabled(!enabled)
        .focusable(enabled)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .hover_fill(p.accent)
        .opacity(if enabled { 1.0 } else { 0.64 })
        .h(32.0)
        .px(10.0)
        .radius(8.0)
        .center_y()
        .child(
            text(label.to_owned())
                .font(SM_MEDIUM)
                .color(p.fg)
                .a11y_hidden(),
        )
}

pub fn project_picker(s: &Shell, p: &Palette) -> El {
    let mut projects = vec![];
    for listing in &s.dashboard.portfolio {
        let Some(project) = listing
            .project
            .as_deref()
            .and_then(|key| ProjectRef::from_key(&listing.host, key))
        else {
            continue;
        };
        if !projects.iter().any(|(known, _)| *known == project) {
            let name = listing
                .project_name
                .clone()
                .unwrap_or_else(|| project.root.clone());
            projects.push((project, name));
        }
    }
    let selected = s.shown_project();
    let label = selected
        .and_then(|selected| projects.iter().find(|(project, _)| project == selected))
        .map_or("Other sessions", |(_, name)| name);
    let button = action(
        "project-scope",
        label,
        "Choose a project dashboard by project and host.",
        !projects.is_empty(),
        p,
    )
    .w_full()
    .justify_between()
    .expanded(s.provision.project_menu)
    .on_press(|s: &mut Shell, _: &mut Tx| s.provision.project_menu = !s.provision.project_menu)
    .child(
        icon(&theme::CHEVRON_DOWN, 14.0)
            .color(p.muted)
            .a11y_hidden(),
    );
    if !s.provision.project_menu {
        return button;
    }
    let menu = col()
        .gap(4.0)
        .padding(4.0)
        .max_h(224.0)
        .scroll(ScrollSpec::default())
        .radius(8.0)
        .border(1.0, p.border)
        .border_layout()
        .child(
            action(
                "project-other-sessions",
                "Other sessions",
                "Return to the unscoped sessions view.",
                true,
                p,
            )
            .on_press(|s: &mut Shell, tx: &mut Tx| s.open_provision_page(Selection::None, tx)),
        )
        .children(projects.into_iter().map(|(project, name)| {
            action(
                format!("project-open:{}", project.key()),
                &name,
                format!(
                    "Open the dashboard for {name} at {} on host {}.",
                    project.root, project.host
                ),
                true,
                p,
            )
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                s.open_provision_page(Selection::Project(project.clone(), false), tx);
            })
        }));
    col().gap(4.0).child(button).child(menu)
}

pub fn page(s: &Shell, pane: El, inset: f32, p: &Palette) -> El {
    let (title, body) = match &s.nav.selection {
        Selection::NewEffort(_) => ("New effort", new_effort(s, p)),
        Selection::Project(project, lead) => (
            if *lead {
                "Team lead"
            } else {
                "Project dashboard"
            },
            project_page(s, project, *lead, p),
        ),
        _ => unreachable!("only provisioning pages use this view"),
    };
    pane.child(
        row()
            .key("conversation-header")
            .h(theme::TOPBAR_H)
            .min_h(theme::TOPBAR_H)
            .pl(inset)
            .center_y()
            .border_sides([0.0, 0.0, 1.0, 0.0], p.border)
            .border_layout()
            .child(text(title).font(SM_MEDIUM).color(p.fg).role("heading")),
    )
    .child(
        col()
            .key("provision-scroll")
            .grow(1.0)
            .min_h(0.0)
            .scroll(ScrollSpec::default())
            .child(body),
    )
}

fn field(
    key: &str,
    label: &str,
    help: &str,
    edit: &TextEdit,
    lens: impl for<'a> Fn(&'a mut Shell) -> &'a mut TextEdit + 'static,
    enabled: bool,
    p: &Palette,
) -> El {
    col()
        .gap(6.0)
        .child(
            text(label.to_owned())
                .font(SM_MEDIUM)
                .color(p.fg)
                .a11y_hidden(),
        )
        .child(
            text_input(edit, SM)
                .key(key.to_owned())
                .label(label.to_owned())
                .description(help.to_owned())
                .single_line()
                .h(32.0)
                .px(8.0)
                .radius(8.0)
                .border(1.0, p.input)
                .border_layout()
                .focus_ring(2.0, -2.0, p.ring)
                .disabled(!enabled)
                .on_edit(lens),
        )
        .child(
            text(help.to_owned())
                .font(XS)
                .color(p.muted)
                .wrap()
                .a11y_hidden(),
        )
}

fn new_effort(s: &Shell, p: &Palette) -> El {
    let form = &s.provision.form;
    col().key("new-effort-page").role("group").label("New effort")
        .w_full().max_w(448.0).self_center().px(20.0).py(28.0).gap(20.0)
        .child(text("Start a Rex session with an orchestrator in your project.").font(SM).color(p.muted).wrap())
        .child(field("new-effort-name", "Name",
            s.name_problem().unwrap_or("The Rex session's label. Starts with a letter or digit, 64 at most."),
            &form.name, |s| &mut s.provision.form.name, !s.provision.busy(), p))
        .child(field("new-effort-dir", "Working directory",
            s.folder_problem().unwrap_or("The absolute path where the orchestrator starts."),
            &form.folder, |s| &mut s.provision.form.folder, !s.provision.busy(), p))
        .child(orchestrator(s, p))
        .child(row().justify_end().child(action("new-effort-start", "Start effort",
            "Validate the directory on this Mac and start the named effort with the shown orchestrator.",
            s.can_start(), p).on_press(|s: &mut Shell| s.start_effort())))
        .children(status(s, p))
}

fn orchestrator(s: &Shell, p: &Palette) -> El {
    let form = &s.provision.form;
    let enabled = !s.provision.busy();
    let mut options = col()
        .key("new-effort-orchestrator")
        .role("group")
        .label("Orchestrator")
        .gap(6.0)
        .child(text("Orchestrator").font(SM_MEDIUM).color(p.fg))
        .child(
            action(
                "new-effort-harness-default",
                "Claude Code default",
                "Use the owner's default Claude Code harness and model.",
                enabled,
                p,
            )
            .on_press(|s: &mut Shell| {
                s.provision.form.agent = None;
                s.provision.form.model = None;
                s.provision.form.level = None;
            }),
        );
    for (agent, kind) in &s.provision.agents {
        if s.provision
            .catalogs
            .get(kind)
            .is_none_or(|catalog| catalog.models.is_empty())
        {
            continue;
        }
        let choice = agent.clone();
        options = options.child(action(format!("new-effort-harness:{agent}"), agent,
            format!("Choose the configured {agent} harness ({kind}) and show its owner-provided models."), enabled, p)
            .on_press(move |s: &mut Shell| {
                s.provision.form.agent = Some(choice.clone());
                s.provision.form.model = None;
                s.provision.form.level = None;
            }));
    }
    if let Some(catalog) = s.provision.chosen_catalog() {
        let agent = form.agent.as_deref().unwrap_or_default();
        options = options.child(text("Model").font(SM_MEDIUM).color(p.fg));
        for (id, label) in &catalog.models {
            let model = id.clone();
            options = options.child(
                action(
                    format!("new-effort-model:{agent}:{id}"),
                    label,
                    format!("Use {label} for the {agent} orchestrator."),
                    enabled,
                    p,
                )
                .on_press(move |s: &mut Shell| s.provision.form.model = Some(model.clone())),
            );
        }
        if !catalog.efforts.is_empty() {
            options = options
                .child(text("Effort").font(SM_MEDIUM).color(p.fg))
                .child(
                    action(
                        "new-effort-level-default",
                        "Harness default",
                        "Use the selected harness's default effort level.",
                        enabled,
                        p,
                    )
                    .on_press(|s: &mut Shell| s.provision.form.level = None),
                );
            for level in &catalog.efforts {
                let choice = level.clone();
                options = options.child(
                    action(
                        format!("new-effort-level:{level}"),
                        level,
                        format!("Use the {level} effort level for the {agent} orchestrator."),
                        enabled,
                        p,
                    )
                    .on_press(move |s: &mut Shell| s.provision.form.level = Some(choice.clone())),
                );
            }
        }
    }
    let current = match (&form.agent, &form.model) {
        (Some(agent), Some(model)) => {
            let level = form.level.as_deref().unwrap_or("harness default");
            format!("{agent} · {model} · {level}")
        }
        (Some(agent), None) => format!("Choose a model for {agent}."),
        _ => "Claude Code on its default model, in the working directory.".into(),
    };
    options.child(
        text(current)
            .key("new-effort-orchestrator-selection")
            .font(XS)
            .color(p.muted)
            .wrap(),
    )
}

fn project_page(s: &Shell, project: &ProjectRef, lead: bool, p: &Palette) -> El {
    let members: Vec<_> = s
        .dashboard
        .portfolio
        .iter()
        .filter(|member| project.contains(member))
        .collect();
    let name = members
        .iter()
        .find_map(|member| member.project_name.as_deref())
        .unwrap_or(&project.root);
    let mut body = col()
        .key("project-dashboard-page")
        .padding(32.0)
        .gap(16.0)
        .child(text(name.to_owned()).font(SM_MEDIUM).color(p.fg))
        .child(
            text(format!("{} · {}", project.root, project.host))
                .font(XS)
                .color(p.muted)
                .wrap(),
        );
    if lead {
        if let Some(member) = members
            .iter()
            .find(|member| member.project_lead && member.live)
        {
            let target = Target::session(&member.host, &member.name);
            body = body.child(
                action(
                    "project-lead-open",
                    "Open Team Lead",
                    format!("Open {} on host {}.", member.label, member.host),
                    true,
                    p,
                )
                .on_press(move |s: &mut Shell, tx: &mut Tx| s.open(target.clone(), tx)),
            );
        } else {
            let target = project.clone();
            body = body.child(
                action(
                    "project-lead-start",
                    "Start Team Lead",
                    format!(
                        "Open or start the Team Lead for {} on {}.",
                        project.root, project.host
                    ),
                    project.host == "local"
                        && s.launch_capable("project.lead.open", "project.inspect"),
                    p,
                )
                .on_press(move |s: &mut Shell| s.start_project_lead(target.clone())),
            );
        }
    } else {
        let target = project.clone();
        let lead = project.clone();
        body = body.child(
            row()
                .gap(8.0)
                .child(
                    action(
                        "project-new-effort",
                        "New effort",
                        format!(
                            "Open the new effort form for {} on {}.",
                            project.root, project.host
                        ),
                        true,
                        p,
                    )
                    .on_press(move |s: &mut Shell, tx: &mut Tx| {
                        s.open_provision_page(Selection::NewEffort(Some(target.clone())), tx)
                    }),
                )
                .child(
                    action(
                        "project-team-lead",
                        "Team lead",
                        format!(
                            "Show the Team Lead for {} on {}.",
                            project.root, project.host
                        ),
                        true,
                        p,
                    )
                    .on_press(move |s: &mut Shell, tx: &mut Tx| {
                        s.open_provision_page(Selection::Project(lead.clone(), true), tx)
                    }),
                ),
        );
        for member in members
            .iter()
            .filter(|member| member.live && member.effort && !member.project_lead)
        {
            let target = Target::session(&member.host, &member.name);
            body = body.child(
                action(
                    target.key("project-member"),
                    &member.label,
                    format!("Open {} on host {}.", member.label, member.host),
                    true,
                    p,
                )
                .on_press(move |s: &mut Shell, tx: &mut Tx| s.open(target.clone(), tx)),
            );
        }
    }
    body.children(status(s, p))
}

pub fn adopt_controls(s: &Shell, target: &Target, session: &Session, p: &Palette) -> El {
    let enabled = s.can_adopt_session(target);
    let target = target.clone();
    row()
        .key(target.key("make-effort"))
        .role("button")
        .label("Make this an effort")
        .description(format!(
            "Adopt the exact Rex session {} on {} as an effort.",
            session.label.as_deref().unwrap_or(&session.name),
            session.host
        ))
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
            text("Make this an effort")
                .font(XS)
                .color(if enabled { p.fg } else { p.muted }),
        )
        .on_press(move |s: &mut Shell| s.adopt_session(target.clone()))
}

pub fn status(s: &Shell, p: &Palette) -> Option<El> {
    if let Some((page, notice)) = &s.provision.notice
        && page == &s.nav.selection
    {
        return Some(
            text(notice.clone())
                .key("provision-error")
                .role("alert")
                .font(XS)
                .color(p.destructive)
                .wrap(),
        );
    }
    if s.provision.inspection.is_some() {
        return Some(
            text("Checking the selection with the local owner…")
                .key("provision-inspecting")
                .role("status")
                .font(XS)
                .color(p.muted),
        );
    }
    let (id, _) = s.provision.submission.as_ref()?;
    let entry = s
        .live
        .as_ref()?
        .client
        .submissions()
        .iter()
        .find(|entry| &entry.id == id)?;
    let recover = matches!(
        entry.state,
        State::CheckReceipt | State::Pending | State::Missing | State::InspectTarget
    );
    let message = if recover {
        "The owner has not confirmed the outcome. Check its receipt before trying again."
    } else {
        "Waiting for the local owner…"
    };
    let layout = col().gap(8.0).child(
        text(message)
            .key("provision-status")
            .role("status")
            .font(XS)
            .color(p.muted)
            .wrap(),
    );
    let id = id.clone();
    Some(layout.children(recover.then(|| {
        action(
            "provision-receipt",
            "Check receipt",
            "Look up this submission on its original local owner without sending another launch.",
            true,
            p,
        )
        .on_press(move |s: &mut Shell| {
            if let Some(live) = &mut s.live {
                let _ = live.client.check_receipt(&id);
            }
        })
    })))
}
