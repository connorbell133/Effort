use rune::{
    Align, El, Key, Mods, ScrollSpec, Side, TextEdit, Tx, col, icon, row, text, text_input,
};

use super::ProjectRef;
use crate::Shell;
use crate::engine::recovery::{State, Submission};
use crate::model::{Selection, Session, Target};
use crate::settings::view::{BASE_SEMIBOLD, group};
use crate::theme::{self, Palette, SM, SM_MEDIUM, XS, XS_MEDIUM};

pub(super) fn action_surface(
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
}

pub(super) fn action(
    key: impl Into<String>,
    label: &str,
    help: impl Into<String>,
    enabled: bool,
    p: &Palette,
) -> El {
    action_surface(key, label, help, enabled, p).child(
        text(label.to_owned())
            .font(SM_MEDIUM)
            .color(p.fg)
            .a11y_hidden(),
    )
}

pub fn page(s: &Shell, pane: El, inset: f32, window: f32, p: &Palette) -> El {
    let (title, body) = match &s.nav.selection {
        Selection::NewEffort(_) => ("New effort", new_effort(s, p)),
        Selection::Project(project, lead) => (
            if *lead {
                "Team lead"
            } else {
                "Project dashboard"
            },
            project_page(s, project, *lead, window < 640.0, p),
        ),
        _ => unreachable!("only provisioning pages use this view"),
    };
    let project_name = s.shown_project().and_then(|project| {
        matches!(s.nav.selection, Selection::Project(..)).then(|| {
            s.project_name(project)
                .unwrap_or_else(|| project.root.clone())
        })
    });
    let titled = project_name.is_some();
    pane.child(
        row()
            .key("conversation-header")
            .h(theme::TOPBAR_H)
            .min_h(theme::TOPBAR_H)
            .pl(inset)
            .gap(8.0)
            .center_y()
            .border_sides([0.0, 0.0, 1.0, 0.0], p.border)
            .border_layout()
            .children(project_name.map(|name| text(name).font(SM).color(p.muted).truncate()))
            .children(titled.then(|| {
                icon(&theme::CHEVRON_RIGHT, 12.0)
                    .color(p.muted)
                    .a11y_hidden()
            }))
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

fn field(label: &str, help: &str, input: El, p: &Palette) -> El {
    col()
        .gap(6.0)
        .child(
            text(label.to_owned())
                .font(SM_MEDIUM.lh(16.0))
                .color(p.fg)
                .a11y_hidden(),
        )
        // Input.tsx puts the one-point frame outside the input. Autocomplete
        // positions its popup against the inner control, including at narrow widths.
        .child(
            col()
                .radius(8.0)
                .fill(if p.dark {
                    p.input.alpha(p.input.a * 0.32)
                } else {
                    p.bg
                })
                .border(1.0, p.input)
                .border_layout()
                .child(input),
        )
        .child(
            text(help.to_owned())
                .font(XS)
                .color(p.muted)
                .wrap()
                .a11y_hidden(),
        )
}

fn field_input(
    key: &str,
    label: &str,
    help: &str,
    edit: &TextEdit,
    lens: impl for<'a> Fn(&'a mut Shell) -> &'a mut TextEdit + 'static,
    enabled: bool,
    p: &Palette,
) -> El {
    text_input(edit, SM)
        .key(key.to_owned())
        .label(label.to_owned())
        .description(help.to_owned())
        .single_line()
        .h(26.0)
        .px(9.0)
        .radius(7.0)
        .focus_ring(2.0, -2.0, p.ring)
        .disabled(!enabled)
        .on_edit(lens)
}

fn folder_option_key(path: &str) -> String {
    crate::model::encode_key("new-effort-recent", ["local", path])
}

fn working_directory(s: &Shell, p: &Palette) -> El {
    let enabled = !s.provision_busy();
    let dir = &s.provision.form.folder;
    let recent = s.recent_folders();
    let help = s
        .folder_problem()
        .unwrap_or("Where the orchestrator starts.");
    let input = field_input(
        "new-effort-dir",
        "Working directory",
        &format!("{help} Use an absolute path on This Mac."),
        dir,
        |s| &mut s.provision.form.folder,
        enabled,
        p,
    );
    let input = input.placeholder(
        if recent.is_empty() {
            "Type an absolute path"
        } else {
            "Type a path, or pick a recent folder"
        },
        p.muted,
    );
    if recent.is_empty() || !enabled {
        return field("Working directory", help, input, p);
    }

    let typed = dir.text.trim().to_lowercase();
    let chosen = super::tidy_folder(&dir.text);
    let show_all = typed.is_empty() || recent.contains(&chosen);
    let options: Vec<_> = recent
        .into_iter()
        .filter(|path| show_all || path.to_lowercase().contains(&typed))
        .collect();
    let first = options.first().map(|path| folder_option_key(path));
    let expanded = s.provision.recent_menu && !options.is_empty();
    let field_group = col()
        .key("new-effort-directory-suggestions")
        .on_focus_within_change(|s: &mut Shell, within, _: &mut Tx| {
            if !within {
                s.provision.recent_menu = false;
            }
        })
        .on_key(|s: &mut Shell, event: &rune::KeyEvent, tx: &mut Tx| {
            if event.key != Key::Escape || !s.provision.recent_menu {
                return false;
            }
            s.provision.recent_menu = false;
            tx.focus_when_shown("new-effort-dir", true);
            true
        })
        .child(
            input
                .expanded(expanded)
                .on_press(|s: &mut Shell| s.provision.recent_menu = true)
                .on_key_preview(move |s: &mut Shell, event, tx: &mut Tx| {
                    if event.key != Key::Down || event.mods != Mods::default() {
                        return false;
                    }
                    let Some(first) = &first else { return false };
                    s.provision.recent_menu = true;
                    tx.focus_when_shown(first.clone(), true);
                    true
                }),
        )
        .children(expanded.then(|| {
            col()
                .key("new-effort-recent-options")
                .role("listbox")
                .label("Recent working directories")
                .focus_group()
                .focus_group_wrap(false)
                .anchored_fit("new-effort-dir", Side::Bottom, Align::Start, 4.0)
                .anchored_round()
                // The renderer portals the popup above the form and its help text.
                .raise()
                .w_full()
                .max_h(208.0)
                .scroll(ScrollSpec::default())
                .padding(4.0)
                .radius(8.0)
                .fill(p.popover.alpha(1.0))
                .border(1.0, p.popover_border)
                .border_layout()
                .children(options.into_iter().map(|path| {
                    let selected_path = path.to_owned();
                    action_surface(
                        folder_option_key(path),
                        path,
                        format!("Use {path} on This Mac as the working directory."),
                        true,
                        p,
                    )
                    .role("option")
                    .checked(path == chosen)
                    .h(28.0)
                    .child(
                        text(path.to_owned())
                            .font(XS.mono())
                            .color(p.fg)
                            .truncate()
                            .a11y_hidden(),
                    )
                    .on_press(move |s: &mut Shell, tx: &mut Tx| {
                        s.pick_recent_folder(&selected_path, tx)
                    })
                }))
        }));
    field("Working directory", help, field_group, p)
}

fn new_effort(s: &Shell, p: &Palette) -> El {
    let form = &s.provision.form;
    let name_help = s.name_problem().unwrap_or(
        "The Rex session's label. Starts with a letter or digit, then letters, digits, spaces, _ . - (no slash), 64 at most.",
    );
    let problem = s.start_problem();
    let status = status(s, p);
    let help = "Validate the directory on this Mac and start the named effort with the shown orchestrator.";
    let start = action_surface(
        "new-effort-start",
        "Start effort",
        problem.map_or_else(|| help.to_owned(), |reason| format!("{help} {reason}")),
        problem.is_none(),
        &Palette {
            fg: p.bg,
            ..p.clone()
        },
    )
    .fill(p.fg)
    .hover_fill(p.fg.alpha(0.90))
    .gap(8.0)
    .child(icon(&theme::PLUS, 16.0).color(p.bg).a11y_hidden())
    .child(
        text("Start effort")
            .font(SM_MEDIUM)
            .color(p.bg)
            .a11y_hidden(),
    )
    .on_press(|s: &mut Shell| s.start_effort());
    // NewEffortPane: the page's padding is outside the max-w-md form.
    col()
        .key("new-effort-inset")
        .w_full()
        .px(20.0)
        .py(32.0)
        .child(
            col()
                .key("new-effort-page")
                .role("group")
                .label("New effort")
                .w_full()
                .max_w(448.0)
                .self_center()
                .gap(20.0)
                .child(
                    text("Start a Rex session with an orchestrator in your project.")
                        .font(SM)
                        .color(p.muted)
                        .wrap(),
                )
                .child(
                    col()
                        .key("new-effort-fields")
                        .gap(16.0)
                        .child(field(
                            "Name",
                            name_help,
                            field_input(
                                "new-effort-name",
                                "Name",
                                name_help,
                                &form.name,
                                |s| &mut s.provision.form.name,
                                !s.provision_busy(),
                                p,
                            )
                            .placeholder("Payments v2", p.muted),
                            p,
                        ))
                        .child(working_directory(s, p))
                        .child(orchestrator(s, p)),
                )
                .child(
                    row()
                        .key("new-effort-submit-row")
                        .gap(12.0)
                        .center_y()
                        .justify_end()
                        .children(
                            problem
                                .filter(|_| !s.provision_busy() || status.is_none())
                                .map(|reason| {
                                    text(reason)
                                        .key("new-effort-blocker")
                                        .font(XS)
                                        .color(p.muted)
                                        .wrap()
                                }),
                        )
                        .child(start),
                )
                .children(status),
        )
}

fn orchestrator(s: &Shell, p: &Palette) -> El {
    let form = &s.provision.form;
    let enabled = !s.provision_busy();
    let mut choices = col()
        .key("new-effort-model-choices")
        .min_h(0.0)
        .grow(1.0)
        .padding(4.0)
        .scroll(ScrollSpec::default())
        .child(
            action(
                "new-effort-harness-default",
                "Claude Code default",
                "Use the owner's default Claude Code harness and model.",
                enabled,
                p,
            )
            .fill(if form.agent.is_none() {
                p.accent
            } else {
                rune::Color::TRANSPARENT
            })
            .on_press(|s: &mut Shell, tx: &mut Tx| {
                tx.instant();
                s.provision.form.agent = None;
                s.provision.form.model = None;
                s.provision.form.level = None;
            }),
        );
    let mut has_models = false;
    for (agent, kind) in &s.provision.agents {
        let Some(catalog) = s
            .provision
            .catalogs
            .get(kind)
            .filter(|catalog| !catalog.models.is_empty())
        else {
            continue;
        };
        has_models = true;
        let current = form.agent.as_deref() == Some(agent);
        let choice = agent.clone();
        choices = choices.child(
            action(
                format!("new-effort-harness:{agent}"),
                agent,
                format!("Choose the configured {agent} harness ({kind}) and show its owner-provided models."),
                enabled, p,
            )
            .fill(if current { p.accent } else { rune::Color::TRANSPARENT })
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                tx.instant();
                s.provision.form.agent = Some(choice.clone());
                s.provision.form.model = None;
                s.provision.form.level = None;
            }),
        );
        if !current {
            continue;
        }
        for (id, label) in &catalog.models {
            let model = id.clone();
            let picked = form.model.as_deref() == Some(id);
            choices = choices.child(
                action(
                    format!("new-effort-model:{agent}:{id}"),
                    label,
                    format!("Use {label} for the {agent} orchestrator."),
                    enabled,
                    p,
                )
                .ml(12.0)
                .h(28.0)
                .gap(6.0)
                .fill(if picked {
                    p.accent
                } else {
                    rune::Color::TRANSPARENT
                })
                .children(picked.then(|| icon(&theme::CHECK, 14.0).color(p.muted).a11y_hidden()))
                .on_press(move |s: &mut Shell, tx: &mut Tx| {
                    tx.instant();
                    s.provision.form.model = Some(model.clone());
                }),
            );
        }
    }
    let catalog = s.provision.chosen_catalog();
    let summary = match (&form.agent, &form.model) {
        (Some(agent), Some(model)) => {
            let label = catalog
                .and_then(|catalog| catalog.models.iter().find(|(id, _)| id == model))
                .map_or(model.as_str(), |(_, label)| label);
            format!("{agent} · {label}, in the working directory.")
        }
        (Some(agent), None) => format!("Choose a model for {agent}."),
        _ => "Claude Code on its default model, in the working directory.".into(),
    };
    let kind = form
        .agent
        .as_ref()
        .and_then(|agent| s.provision.agents.iter().find(|(name, _)| name == agent))
        .map_or("claude", |(_, kind)| kind.as_str());
    let mut options = col()
        .key("new-effort-orchestrator")
        .role("group")
        .label("Orchestrator")
        .gap(6.0)
        .child(text("Orchestrator").font(SM_MEDIUM.lh(16.0)).color(p.fg))
        .children(has_models.then(||
            // NewEffortPane's h-48 ModelList keeps the launch action from moving with the catalog.
            col()
                .key("new-effort-model-panel")
                .h(192.0)
                .clip_rounded(8.0)
                .fill(p.muted_surface.alpha(p.muted_surface.a * 0.40))
                .border(1.0, p.input)
                .border_layout()
                .child(choices)))
        .child(
            row()
                .gap(6.0)
                .center_y()
                .child(crate::components::harness_mark(kind, 12.0, p).a11y_hidden())
                .child(
                    text(summary)
                        .key("new-effort-orchestrator-selection")
                        .font(XS)
                        .color(p.muted)
                        .wrap(),
                ),
        );
    if let Some(catalog) = catalog.filter(|catalog| !catalog.efforts.is_empty()) {
        let agent = form.agent.as_deref().unwrap_or_default();
        let mut levels = row()
            .key("new-effort-level-choices")
            .gap(4.0)
            .padding(1.0)
            .radius(8.0)
            .border(1.0, p.input)
            .border_layout()
            .clip_rounded(8.0)
            .scroll_x()
            .child(
                action(
                    "new-effort-level-default",
                    "Harness default",
                    "Use the selected harness's default effort level.",
                    enabled,
                    p,
                )
                .h(26.0)
                .fill(if form.level.is_none() {
                    p.accent
                } else {
                    rune::Color::TRANSPARENT
                })
                .on_press(|s: &mut Shell| s.provision.form.level = None),
            );
        for level in &catalog.efforts {
            let choice = level.clone();
            let label = level
                .get(..1)
                .map_or_else(|| level.clone(), |first| first.to_uppercase() + &level[1..]);
            let selected = form.level.as_deref() == Some(level);
            levels = levels.child(
                action(
                    format!("new-effort-level:{level}"),
                    &label,
                    format!("Use the {level} effort level for the {agent} orchestrator."),
                    enabled,
                    p,
                )
                .h(26.0)
                .fill(if selected {
                    p.accent
                } else {
                    rune::Color::TRANSPARENT
                })
                .on_press(move |s: &mut Shell| s.provision.form.level = Some(choice.clone())),
            );
        }
        options = options.child(
            col()
                .key("new-effort-levels")
                .role("group")
                .label("Effort")
                .mt(10.0)
                .gap(6.0)
                .child(text("Effort").font(SM_MEDIUM.lh(16.0)).color(p.fg))
                .child(levels),
        );
    }
    options
}

fn project_page(s: &Shell, project: &ProjectRef, lead: bool, narrow: bool, p: &Palette) -> El {
    let members: Vec<_> = s
        .dashboard
        .portfolio
        .iter()
        .filter(|member| project.contains(member))
        .collect();
    let name = s
        .project_name(project)
        .unwrap_or_else(|| project.root.clone());
    let name = name.as_str();
    let mut body = col()
        .key("project-dashboard-page")
        .w_full()
        .max_w(1152.0)
        .self_center()
        .px(24.0)
        .pt(24.0)
        .pb(48.0)
        .gap(24.0);
    if lead {
        body = body
            .child(
                text(name.to_owned())
                    .key("project-lead-heading")
                    .font(BASE_SEMIBOLD)
                    .color(p.fg)
                    .role("heading"),
            )
            .child(
                text(format!("{} · {}", project.root, project.host))
                    .key("project-lead-location")
                    .font(XS)
                    .color(p.muted)
                    .wrap(),
            );
        if let Some((member, block)) = s.current_project_lead(project).and_then(|member| {
            let session = s.nav.session(&member.host, &member.name)?;
            Some((member, s.team_lead_worker(session)?))
        }) {
            let target = Target::worker(&member.host, &member.name, &block.id);
            body = body.child(
                action(
                    "project-lead-open",
                    "Open Team Lead",
                    format!(
                        "Open the Team Lead for {} (worker {}) on host {}.",
                        name, block.id, member.host
                    ),
                    true,
                    p,
                )
                .on_press(move |s: &mut Shell, tx: &mut Tx| s.open(target.clone(), tx)),
            );
        } else {
            let target = project.clone();
            let unresolved = s.unresolved_lead(project).is_some();
            let mut help = format!(
                "Open or start the Team Lead for {} on {}.",
                project.root, project.host
            );
            if unresolved {
                help.push_str(" An earlier request for it is not confirmed yet.");
            }
            body = body.child(
                action(
                    "project-lead-start",
                    "Start Team Lead",
                    help,
                    project.host == "local"
                        && !unresolved
                        && s.launch_capable("project.lead.open", "project.inspect"),
                    p,
                )
                .on_press(move |s: &mut Shell| s.start_project_lead(target.clone())),
            );
        }
    } else {
        body = body.child(super::overview::attention(
            s, project, name, &members, narrow, p,
        ));
        let target = project.clone();
        let lead = project.clone();
        body = body.child(
            row()
                .key("project-dashboard-actions")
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
        let mut rows = vec![];
        for member in members
            .iter()
            .filter(|member| member.live && member.effort && !member.project_lead)
        {
            let target = Target::session(&member.host, &member.name);
            rows.push(
                action(
                    target.key("project-member"),
                    &member.label,
                    format!("Open {} on host {}.", member.label, member.host),
                    true,
                    p,
                )
                .on_press(move |s: &mut Shell, tx: &mut Tx| s.open(target.clone(), tx))
                .h(44.0)
                .px(16.0),
            );
        }
        if rows.is_empty() {
            rows.push(
                text("No named efforts yet.")
                    .key("project-named-efforts-empty")
                    .font(SM)
                    .color(p.muted)
                    .padding(16.0),
            );
        }
        body = body.child(group(
            "project-named-efforts",
            "Named efforts",
            "Each effort has its own outcome, current work and handoff.",
            rows,
            p,
        ));
    }
    body.children(status(s, p))
}

pub fn adopt_controls(s: &Shell, target: &Target, session: &Session, p: &Palette) -> El {
    let problem = s.adopt_problem(target);
    let enabled = problem.is_none();
    let label = if s.adoption_refreshing(target) {
        "Registered · refreshing…"
    } else {
        "Make this an effort"
    };
    let target = target.clone();
    let mut help = format!(
        "Adopt the exact Rex session {} on {} as an effort.",
        session.label.as_deref().unwrap_or(&session.name),
        session.host
    );
    if let Some(reason) = problem {
        help.push(' ');
        help.push_str(reason);
    }
    row()
        .key(target.key("make-effort"))
        .role("button")
        .label(label)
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
                .color(if enabled { p.fg } else { p.muted }),
        )
        .on_press(move |s: &mut Shell| s.adopt_session(target.clone()))
}

pub fn status(s: &Shell, p: &Palette) -> Option<El> {
    if let Some((page, notice)) = &s.provision.notice
        && page == &s.nav.selection
    {
        let failed = s
            .shown_submission()
            .filter(|entry| super::recovery::failure(entry).is_some());
        return Some(failure(s, notice, failed, p));
    }
    if let Some((_, intent)) = &s.provision.inspection {
        let message = match &intent.kind {
            super::IntentKind::Add(scope) if scope.host != "local" => {
                format!("Checking the selection with the owner on {}…", scope.host)
            }
            _ => "Checking the selection with the local owner…".into(),
        };
        return Some(
            text(message)
                .key("provision-inspecting")
                .role("status")
                .font(XS)
                .color(p.muted),
        );
    }
    let Some(entry) = s.shown_submission() else {
        return if s.nav.selection == Selection::AddProject {
            s.provision.add_outcome.as_ref().map(|message| {
                text(message.clone())
                    .key("provision-outcome")
                    .role("status")
                    .font(XS)
                    .color(p.muted)
                    .wrap()
            })
        } else {
            None
        };
    };
    if let Some(reason) = super::recovery::failure(entry) {
        return Some(failure(s, &reason, Some(entry), p));
    }
    if entry.state.finished() {
        return None;
    }
    let client = &s.live.as_ref()?.client;
    let add = s.provision.submission_add.as_ref().filter(|_| {
        s.provision
            .submission
            .as_ref()
            .is_some_and(|(id, _)| *id == entry.id)
    });
    let expected_host = add.map_or(entry.host.as_str(), |(scope, _)| scope.host.as_str());
    let host_label = super::add_project::host_label(expected_host);
    let same_owner =
        entry.host == expected_host && (add.is_none() || entry.op == "project.lead.open");
    let recover = matches!(
        entry.state,
        State::CheckReceipt | State::Pending | State::Missing | State::InspectTarget
    );
    let free = s.can_follow(entry);
    let available = same_owner && free && client.can_check_receipt(&entry.id);
    let local = expected_host == "local";
    let message = if !same_owner {
        "The original owner could not be identified. Preserve this unresolved submission for review.".into()
    } else if recover && !free {
        "The owner has not confirmed the outcome. Finish the other launch before checking its receipt."
            .into()
    } else if recover && s.host_removed(entry) {
        format!(
            "{host_label} is no longer a configured connection, so its owner cannot confirm the outcome."
        )
    } else if recover && !available {
        format!(
            "{} has not confirmed the outcome. Reconnect to the original owner before checking its receipt.",
            host_label
        )
    } else if recover && local {
        "The owner has not confirmed the outcome. Check its receipt before trying again.".into()
    } else if recover {
        format!(
            "The owner on {} has not confirmed the outcome. Check its receipt before trying again.",
            host_label
        )
    } else if local {
        "Waiting for the local owner…".into()
    } else {
        format!("Waiting for the owner on {}…", host_label)
    };
    let subject = super::recovery::subject(entry);
    let mut layout = col()
        .gap(8.0)
        .child(
            text(subject.clone())
                .key("provision-subject")
                .font(XS_MEDIUM)
                .color(p.fg)
                .wrap(),
        )
        .child(
            text(message)
                .key("provision-status")
                .role("status")
                .font(XS)
                .color(p.muted)
                .wrap(),
        );
    // Why the owner could not confirm it: what the operator needs before deciding.
    if let Some(reason) = entry
        .evidence
        .as_ref()
        .filter(|evidence| recover && evidence["phase"].is_string())
        .and_then(|evidence| evidence["message"].as_str())
    {
        layout = layout.child(
            text(reason.to_owned())
                .key("provision-reason")
                .role("status")
                .font(XS)
                .color(p.muted)
                .wrap(),
        );
    }
    if let Some((_, problem)) = s
        .provision
        .receipt_problem
        .as_ref()
        .filter(|(id, _)| *id == entry.id)
    {
        layout = layout.child(
            text(problem.clone())
                .key("provision-receipt-error")
                .role("alert")
                .font(XS)
                .color(p.destructive)
                .wrap(),
        );
    }
    if !recover {
        return Some(layout);
    }
    let id = entry.id.clone();
    let host = entry.host.clone();
    let help = if local {
        format!(
            "Look up this submission on its original local owner without sending another launch. {subject}."
        )
    } else {
        format!(
            "Look up this submission on its original owner on {} without sending another launch. {subject}.",
            host_label
        )
    };
    let mut actions = row().gap(8.0).child(
        action("provision-receipt", "Check receipt", help, available, p)
            .on_press(move |s: &mut Shell| s.check_shown_receipt(&id, &host)),
    );
    if same_owner && s.can_dismiss(entry) {
        actions = actions.child(dismiss(entry, p));
    }
    Some(layout.child(actions))
}

/// Why nothing was made, and for a journaled creation the way to stop listing it.
fn failure(s: &Shell, reason: &str, entry: Option<&Submission>, p: &Palette) -> El {
    let error = text(reason.to_owned())
        .key("provision-error")
        .role("alert")
        .font(XS)
        .color(p.destructive)
        .wrap();
    match entry.filter(|entry| s.can_dismiss(entry)) {
        Some(entry) => col()
            .gap(8.0)
            .child(error)
            .child(row().child(dismiss(entry, p))),
        None => error,
    }
}

fn dismiss(entry: &Submission, p: &Palette) -> El {
    let id = entry.id.clone();
    action(
        "provision-dismiss",
        "Dismiss",
        format!(
            "Forget this request after inspecting it: {}. Nothing is started or stopped; a new launch is a separate action.",
            super::recovery::subject(entry)
        ),
        true,
        p,
    )
    .on_press(move |s: &mut Shell, tx: &mut Tx| {
        s.dismiss_shown(&id);
        // The pressed control leaves with the request.
        tx.focus("project-scope", false);
    })
}
