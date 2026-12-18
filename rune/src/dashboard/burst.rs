//! A host-scoped checked burst launch. The owner chooses and checks the checkout before
//! the explicit launch, and its durable receipt resolves uncertain results.

use rune::{El, ScrollSpec, TextEdit, Tx, col, row, text, text_input};

use super::burst_choices::{self, CheckoutChoice, Choices};
use crate::Shell;
use crate::engine::{BurstCheck, BurstProfile, BurstSpec, Read, Update, recovery::State};
use crate::model::{Target, item_key};
use crate::theme::{self, Palette, SM};
use crate::view::small_button;

pub(crate) struct Burst {
    target: Target,
    profiles: Vec<BurstProfile>,
    profile: Option<String>,
    check: Option<BurstCheck>,
    choices: Choices,
    requested: Option<BurstSpec>,
    inputs: Option<String>,
    error: Option<String>,
}

impl Burst {
    fn new(target: Target) -> Self {
        Self {
            target,
            profiles: vec![],
            profile: None,
            check: None,
            choices: Choices::default(),
            requested: None,
            inputs: None,
            error: None,
        }
    }
}

impl Shell {
    pub(super) fn burst_unavailable(&self, target: &Target) -> Option<&'static str> {
        let Some(live) = &self.live else {
            return Some(crate::view::UNAVAILABLE);
        };
        ["profiles", "burst.check"]
            .iter()
            .find_map(|op| live.client.usable(&target.host, op, true).err())
            .or_else(|| live.client.writable(&target.host, "burst.create").err())
    }

    pub(super) fn open_burst(&mut self, target: &Target, tx: &mut Tx) {
        if self.burst_unavailable(target).is_some() || self.nav.open_target() != Some(target) {
            return;
        }
        self.dashboard.close_operator_popups();
        self.dashboard.burst = Some(Burst::new(target.clone()));
        self.dashboard
            .burst_drafts
            .entry(target.clone())
            .or_default();
        let updates = self
            .live
            .as_mut()
            .unwrap()
            .client
            .burst_profiles(&target.host, &target.session);
        self.apply(updates);
        tx.focus(target.key("burst-task"), false);
    }

    fn check_burst(&mut self, target: &Target, profile: &str) {
        if self.burst_unavailable(target).is_some() || self.burst_submission(target).is_some() {
            return;
        }
        let Some(home) = self
            .dashboard
            .homes
            .get(&(target.host.clone(), target.session.clone()))
        else {
            return;
        };
        let inputs = burst_choices::inputs(home);
        let Some(burst) = &mut self.dashboard.burst else {
            return;
        };
        if burst.target != *target || !burst.profiles.iter().any(|p| p.name == profile) {
            return;
        }
        if burst.profile.as_deref() != Some(profile) {
            burst.choices.added.clear();
            burst.choices.omitted.clear();
        }
        burst.profile = Some(profile.into());
        burst.inputs = Some(inputs);
        burst.check = None;
        burst.error = None;
        let spec = match burst.choices.spec(home, profile) {
            Ok(spec) => spec,
            Err(problem) => {
                burst.requested = None;
                burst.error = Some(problem.into());
                return;
            }
        };
        burst.requested = Some(spec.clone());
        let updates =
            self.live
                .as_mut()
                .unwrap()
                .client
                .burst_check(&target.host, &target.session, spec);
        self.apply(updates);
    }

    fn choose_burst(&mut self, target: &Target, edit: impl FnOnce(&mut Choices)) {
        if self.burst_submission(target).is_some() || self.nav.open_target() != Some(target) {
            return;
        }
        let Some(burst) = self
            .dashboard
            .burst
            .as_mut()
            .filter(|b| b.target == *target)
        else {
            return;
        };
        edit(&mut burst.choices);
        if let Some(profile) = burst.profile.clone() {
            self.check_burst(target, &profile);
        }
    }

    pub(crate) fn burst_update(&mut self, update: &Update) {
        let mut check = None;
        if let Some(burst) = &mut self.dashboard.burst {
            let target = &burst.target;
            match update {
                Update::BurstProfiles {
                    host,
                    session,
                    profiles,
                } if &target.host == host && &target.session == session => {
                    burst.profiles = profiles.clone();
                    if let Some(default) = profiles
                        .iter()
                        .find(|p| p.default)
                        .or_else(|| profiles.first())
                    {
                        check = Some((target.clone(), default.name.clone()));
                    } else {
                        burst.error = Some("The owner has no available burst profiles.".into());
                    }
                }
                Update::BurstChecked {
                    host,
                    session,
                    spec,
                    checked,
                } if &target.host == host
                    && &target.session == session
                    && burst.requested.as_ref() == Some(spec) =>
                {
                    burst.check = Some(checked.clone());
                    burst.error = None;
                }
                Update::Failed { host, read, code }
                    if &target.host == host
                        && (matches!(read, Read::Profiles { session } if &target.session == session)
                            || matches!(read, Read::BurstCheck { session, spec } if &target.session == session && burst.requested.as_ref() == Some(spec))) =>
                {
                    burst.error = Some(format!("The owner could not check the burst ({code})."));
                    burst.check = None;
                }
                Update::Host { host, status }
                    if &target.host == host && *status != crate::engine::HostStatus::Ready =>
                {
                    burst.error =
                        Some("The host is no longer available. Check the plan again.".into());
                    burst.check = None;
                }
                _ => {}
            }
        }
        if let Some((target, profile)) = check {
            self.check_burst(&target, &profile);
        }
    }

    fn burst_submission(&self, target: &Target) -> Option<&crate::engine::recovery::Submission> {
        self.live
            .as_ref()?
            .client
            .submissions()
            .iter()
            .find(|submission| {
                submission.op == "burst.create"
                    && submission.host == target.host
                    && submission.params["effort"] == target.session
                    && (!submission.state.finished()
                        || self.dashboard.burst_submitted.get(target) == Some(&submission.id))
            })
    }

    fn burst_ready(&self, target: &Target) -> bool {
        let Some(burst) = &self.dashboard.burst else {
            return false;
        };
        burst.target == *target
            && self.nav.open_target() == Some(target)
            && self.burst_unavailable(target).is_none()
            && self.burst_submission(target).is_none()
            && burst
                .check
                .as_ref()
                .is_some_and(|c| c.ready(&burst.choices.omitted))
            && self
                .dashboard
                .home(target)
                .and_then(|h| {
                    burst
                        .profile
                        .as_ref()
                        .and_then(|p| burst.choices.spec(h, p).ok())
                })
                .as_ref()
                == burst.requested.as_ref()
            && burst.inputs.is_some()
            && burst.inputs == self.dashboard.home(target).map(burst_choices::inputs)
            && self
                .dashboard
                .burst_drafts
                .get(target)
                .is_some_and(|d| !d.text.trim().is_empty() && !d.text.contains('\0'))
    }

    fn submit_burst(&mut self, target: &Target) {
        if !self.burst_ready(target) {
            return;
        }
        let burst = self.dashboard.burst.as_ref().unwrap();
        let spec = burst.requested.as_ref().unwrap();
        let without = burst
            .check
            .as_ref()
            .unwrap()
            .without(&burst.choices.omitted);
        let task = self.dashboard.burst_drafts[target].text.trim();
        let params = spec.launch(&target.session, task, &without);
        match self
            .live
            .as_mut()
            .unwrap()
            .client
            .submit(&target.host, "burst.create", params)
        {
            Ok(id) => {
                self.dashboard.burst_submitted.insert(target.clone(), id);
            }
            Err(_) => {
                self.dashboard.burst.as_mut().unwrap().error = Some("The burst was not sent. Inspect any existing recovery record before launching again.".into());
            }
        }
    }

    pub(crate) fn burst_follow_up(&mut self) {
        let targets: Vec<_> = self.dashboard.burst_submitted.keys().cloned().collect();
        for target in targets {
            let Some(submission) = self.burst_submission(&target).cloned() else {
                self.dashboard.burst_submitted.remove(&target);
                continue;
            };
            if !submission.state.finished() {
                if queued(&submission) {
                    self.dashboard.burst_drafts.remove(&target);
                }
                continue;
            }
            let success = match &submission.state {
                State::Settled(value) => {
                    value["phase"] == "started" || value["result"]["phase"] == "started"
                }
                _ => false,
            };
            if success {
                self.dashboard.burst_drafts.remove(&target);
            }
            if let Some(burst) = self.dashboard.burst.as_mut().filter(|b| b.target == target) {
                burst.check = None;
                burst.error = Some(if success { "Burst started." } else { "The burst was not confirmed as started. Inspect the owner’s result before retrying." }.into());
            }
            let _ = self.live.as_mut().unwrap().client.dismiss(&submission.id);
            self.dashboard.burst_submitted.remove(&target);
        }
    }
}

pub(crate) fn view(s: &Shell, p: &Palette) -> Option<El> {
    let burst = s.dashboard.burst.as_ref()?;
    let target = &burst.target;
    let close_to = target.key("dashboard-burst");
    let close = move |s: &mut Shell, tx: &mut Tx| {
        s.dashboard.burst = None;
        tx.focus(close_to.clone(), false);
    };
    let pending = s.burst_submission(target);
    let empty = TextEdit::default();
    let draft = s.dashboard.burst_drafts.get(target).unwrap_or(&empty);
    let mut panel = col()
        .gap(12.0)
        .padding(24.0)
        .child(
            text("Start a burst")
                .font(rune::tok::TextStyle::new(18.0, 600.0).lh(28.0))
                .color(p.fg)
                .role("heading"),
        )
        .child(
            text(format!(
                "Launch a task in {} on host {} with the owner's checked checkout and skill plan.",
                target.session, target.host
            ))
            .font(SM)
            .color(p.muted)
            .wrap(),
        );
    let mut profiles = col()
        .gap(4.0)
        .key(target.key("burst-profiles"))
        .role("group")
        .label("Burst profiles");
    for profile in &burst.profiles {
        let name = profile.name.clone();
        let scope = target.clone();
        let selected = burst.profile.as_ref() == Some(&name);
        let button = small_button(
            item_key("burst-profile", target, &name),
            &name,
            format!(
                "Select the {} profile ({}) for {} on host {}.",
                name, profile.agent, target.session, target.host
            ),
            None,
            p,
        )
        .checked(selected);
        profiles = profiles.child(if pending.is_some() {
            button.aria_disabled(true)
        } else {
            button.on_press(move |s: &mut Shell, _: &mut Tx| s.check_burst(&scope, &name))
        });
    }
    if burst.profiles.is_empty() {
        profiles = profiles.child(text("Reading profiles…").font(SM).color(p.muted));
    }
    panel = panel.child(profiles);
    let scope = target.clone();
    let task = text_input(draft, theme::PROMPT)
        .key(target.key("burst-task"))
        .label("Task")
        .description(format!(
            "Describe the new burst in {} on host {}.",
            target.session, target.host
        ))
        .placeholder("What should the burst do?", p.muted)
        .w_full()
        .min_h(90.0)
        .padding(8.0)
        .border(1.0, p.input)
        .radius(8.0)
        .color(p.fg);
    panel = panel.child(if pending.is_some() {
        task.disabled(true)
    } else {
        task.on_edit(move |s: &mut Shell| {
            s.dashboard.burst_drafts.entry(scope.clone()).or_default()
        })
    });
    let current = s
        .dashboard
        .home(target)
        .and_then(|h| burst.profile.as_ref().map(|p| burst.choices.spec(h, p)));
    let checked_current = current.as_ref().and_then(|r| r.as_ref().ok())
        == burst.requested.as_ref()
        && burst.inputs == s.dashboard.home(target).map(burst_choices::inputs);
    if let Some(home) = s.dashboard.home(target) {
        let predecessors = burst_choices::predecessors(home);
        if !predecessors.is_empty() || burst.choices.after.is_some() {
            let mut run = col()
                .gap(4.0)
                .key(target.key("burst-run"))
                .role("group")
                .label("Run");
            let to = target.clone();
            run = run.child(
                choice_button(
                    target.key("burst-run-now"),
                    "Now",
                    format!("Run now in {} on host {}.", target.session, target.host),
                    burst.choices.after.is_none(),
                    pending.is_some(),
                    p,
                )
                .on_press(move |s: &mut Shell, _: &mut Tx| s.choose_burst(&to, |c| c.after = None)),
            );
            for (id, name) in predecessors {
                let to = target.clone();
                let selected = burst.choices.after.as_ref() == Some(&id);
                run = run.child(
                    choice_button(
                        item_key("burst-after", target, &id),
                        &format!("After {name} is accepted"),
                        format!(
                            "Queue after {name} ({id}) in {} on host {}.",
                            target.session, target.host
                        ),
                        selected,
                        pending.is_some(),
                        p,
                    )
                    .on_press(move |s: &mut Shell, _: &mut Tx| {
                        s.choose_burst(&to, |c| c.after = Some(id.clone()))
                    }),
                );
            }
            panel = panel.child(text("Run").font(SM).color(p.fg)).child(run);
        }
        if burst.choices.after.is_none() {
            let mut checkout = col()
                .gap(4.0)
                .key(target.key("burst-checkout"))
                .role("group")
                .label("Checkout");
            let mut options = vec![(
                CheckoutChoice::Automatic,
                "automatic".to_owned(),
                "Automatic".to_owned(),
            )];
            options.extend(
                home.checkouts
                    .iter()
                    .flatten()
                    .filter(|c| !c.missing)
                    .map(|c| {
                        (
                            CheckoutChoice::Known(c.path.clone()),
                            format!("path:{}", c.path),
                            c.path.clone(),
                        )
                    }),
            );
            options.extend([
                (
                    CheckoutChoice::Repo,
                    "repo".into(),
                    "New worktree from a repo".into(),
                ),
                (
                    CheckoutChoice::Directory,
                    "directory".into(),
                    "Use another directory".into(),
                ),
            ]);
            for (choice, id, label) in options {
                let to = target.clone();
                let selected = burst.choices.checkout == choice;
                checkout = checkout.child(
                    choice_button(
                        item_key("burst-checkout-option", target, &id),
                        &label,
                        format!(
                            "Choose {label} for {} on host {}.",
                            target.session, target.host
                        ),
                        selected,
                        pending.is_some(),
                        p,
                    )
                    .on_press(move |s: &mut Shell, _: &mut Tx| {
                        s.choose_burst(&to, |c| c.checkout = choice.clone())
                    }),
                );
            }
            panel = panel
                .child(text("Checkout").font(SM).color(p.fg))
                .child(checkout);
            if matches!(
                burst.choices.checkout,
                CheckoutChoice::Repo | CheckoutChoice::Directory
            ) {
                let label = if burst.choices.checkout == CheckoutChoice::Repo {
                    "Repo path"
                } else {
                    "Directory path"
                };
                let field = text_input(&burst.choices.path, SM)
                    .key(target.key("burst-path"))
                    .single_line()
                    .label(label)
                    .description(format!(
                        "Enter the {label} for {} on host {}. The owner validates the path.",
                        target.session, target.host
                    ))
                    .placeholder("/path/to/checkout", p.muted)
                    .padding(8.0)
                    .border(1.0, p.input)
                    .radius(8.0)
                    .color(p.fg);
                panel = panel.child(if pending.is_some() {
                    field.disabled(true)
                } else {
                    field.on_edit(|s: &mut Shell| {
                        &mut s
                            .dashboard
                            .burst
                            .as_mut()
                            .expect("Burst dialog is open")
                            .choices
                            .path
                    })
                });
            }
        }
    }
    let name = text_input(&burst.choices.name, SM).key(target.key("burst-name")).single_line().label("Name")
        .description(format!("Optional block label up to 64 characters for {} on host {}. The owner validates its branch slug.", target.session, target.host))
        .placeholder("BURST-n, or the ticket id", p.muted).padding(8.0).border(1.0, p.input).radius(8.0).color(p.fg);
    panel = panel
        .child(text("Name").font(SM).color(p.fg))
        .child(if pending.is_some() {
            name.disabled(true)
        } else {
            name.on_edit(|s: &mut Shell| {
                &mut s
                    .dashboard
                    .burst
                    .as_mut()
                    .expect("Burst dialog is open")
                    .choices
                    .name
            })
        });
    if let Some(Err(problem)) = current.as_ref() {
        panel = panel.child(
            text(*problem)
                .key(target.key("burst-choice-error"))
                .role("alert")
                .font(SM)
                .color(p.error_fg),
        );
    } else if !checked_current {
        panel = panel.child(
            text("The launch options changed. Check the plan again.")
                .key(target.key("burst-stale-plan"))
                .role("status")
                .font(SM)
                .color(p.muted),
        );
    }
    if let Some(checked) = burst.check.as_ref().filter(|_| checked_current) {
        if let (Some(checkout), Some(role)) = (&checked.checkout, &checked.role) {
            panel = panel.child(
                text(format!(
                    "Proposed checkout: {checkout} · {role}{}",
                    checked
                        .branch
                        .as_ref()
                        .map(|b| format!(" · {b}"))
                        .unwrap_or_default()
                ))
                .key(target.key("burst-plan"))
                .font(SM)
                .color(p.muted)
                .wrap(),
            );
        }
        if checked.no_remote {
            panel = panel.child(text("This checkout has no GitHub remote. The burst finishes on its commits and report without opening a pull request.").key(target.key("burst-no-remote")).role("status").font(SM).color(p.warning_fg).wrap());
        }
        panel = panel.child(text("Skills").font(SM).color(p.fg));
        for skill in &checked.skills {
            let to = target.clone();
            let skill_name = skill.name.clone();
            let omitted = burst.choices.omitted.contains(&skill_name);
            let toggle = choice_button(item_key("burst-skill", target, &skill.path), &format!("Use {}", skill.name),
                format!("Use {} from {} for this run in {} on host {}. Leaving it out changes only this run.", skill.name, skill.source, target.session, target.host), !omitted, pending.is_some(), p)
                .on_press(move |s: &mut Shell, _: &mut Tx| {
                    if s.burst_submission(&to).is_some() || s.nav.open_target() != Some(&to) { return; }
                    if let Some(b) = s.dashboard.burst.as_mut().filter(|b| b.target == to) {
                        if let Some(i) = b.choices.omitted.iter().position(|n| n == &skill_name) { b.choices.omitted.remove(i); }
                        else { b.choices.omitted.push(skill_name.clone()); }
                    }
                });
            panel = panel.child(toggle);
            if !skill.available && !omitted {
                panel = panel.child(
                    text(format!("Unavailable: {}", skill.reason))
                        .key(item_key("burst-skill-problem", target, &skill.path))
                        .font(SM)
                        .color(p.warning_fg)
                        .wrap(),
                );
            }
        }
        if checked.skills.is_empty() {
            panel = panel.child(text("No skills.").font(SM).color(p.muted));
        }
        for offer in checked
            .offers
            .iter()
            .filter(|o| !burst.choices.added.contains(&o.path))
        {
            let to = target.clone();
            let path = offer.path.clone();
            let control = choice_button(
                item_key("burst-add-skill", target, &path),
                &format!("Add {}", offer.name),
                format!(
                    "Add {} from {} for this run in {} on host {}. This does not edit the profile.",
                    offer.name, offer.source, target.session, target.host
                ),
                false,
                pending.is_some(),
                p,
            )
            .on_press(move |s: &mut Shell, _: &mut Tx| {
                s.choose_burst(&to, |c| {
                    if !c.added.contains(&path) {
                        c.added.push(path.clone());
                    }
                })
            });
            panel = panel.child(control);
        }
        for (i, problem) in checked.problems.iter().enumerate() {
            panel = panel.child(
                text(problem.clone())
                    .key(item_key("burst-plan-problem", target, &i.to_string()))
                    .role("alert")
                    .font(SM)
                    .color(p.error_fg)
                    .wrap(),
            );
        }
    }
    if let Some(error) = &burst.error {
        panel = panel.child(
            text(error.clone())
                .key(target.key("burst-error"))
                .role("status")
                .font(SM)
                .color(p.muted)
                .wrap(),
        );
    }
    if let Some(submission) = pending {
        let id = submission.id.clone();
        panel = panel.child(
            text(if queued(submission) {
                "Burst queued. Wait for the predecessor to be accepted or check the existing receipt."
            } else {
                "The owner’s burst receipt is unresolved. Check its status before another launch."
            })
            .key(target.key("burst-recovery"))
            .font(SM)
            .color(p.warning_fg)
            .wrap(),
        );
        if !matches!(
            submission.state,
            State::Sending | State::Checking | State::Settled(_) | State::Refused(_)
        ) {
            let check_id = id.clone();
            panel = panel.child(small_button(target.key("burst-check-receipt"), "Check status", format!("Read the existing burst receipt for {} on host {}. Does not launch another agent.", target.session, target.host), None, p)
                .on_press(move |s: &mut Shell, _: &mut Tx| { if let Some(live) = &mut s.live { let _ = live.client.check_receipt(&check_id); } }));
            if matches!(
                submission.state,
                State::Missing | State::InspectTarget | State::InspectStatus
            ) {
                panel = panel.child(small_button(target.key("burst-dismiss-receipt"), "Dismiss after inspection", format!("Dismiss the unresolved receipt only after inspecting {} on host {}. This sends no launch.", target.session, target.host), None, p)
                    .on_press(move |s: &mut Shell, _: &mut Tx| { if let Some(live) = &mut s.live { let _ = live.client.dismiss(&id); } }));
            }
        }
    }
    let mut footer = row().gap(8.0).justify_end().center_y();
    if let Some(profile) = burst.profile.clone() {
        let scope = target.clone();
        let button = small_button(
            target.key("burst-recheck"),
            "Check again",
            format!(
                "Ask the owner to check the selected profile and checkout plan again for {} on host {}.",
                target.session, target.host
            ),
            None,
            p,
        );
        footer = footer.child(if pending.is_some() {
            button.aria_disabled(true)
        } else {
            button.on_press(move |s: &mut Shell, _: &mut Tx| s.check_burst(&scope, &profile))
        });
    }
    let scope = target.clone();
    let ready = s.burst_ready(target);
    let verb = if burst.choices.after.is_some() {
        "Approve and queue"
    } else if burst
        .check
        .as_ref()
        .is_some_and(|c| c.policy.as_deref() == Some("ask"))
    {
        "Approve and start"
    } else {
        "Start burst"
    };
    let without = burst
        .check
        .as_ref()
        .map(|c| c.without(&burst.choices.omitted))
        .unwrap_or_default();
    let button_label = if without.is_empty() {
        verb.to_owned()
    } else {
        format!("{verb} without {}", without.join(", "))
    };
    let start = small_button(
        target.key("burst-start"),
        &button_label,
        format!(
            "Launch the current task with the selected profile in {} on host {}, using the checked checkout and skill plan. A lost receipt is not retried automatically.{}",
            target.session,
            target.host,
            if ready {
                ""
            } else {
                " A current plan, task, and settled recovery are required."
            }
        ),
        Some(&theme::ZAP),
        p,
    );
    footer = footer
        .child(
            small_button(
                target.key("burst-cancel"),
                "Cancel",
                format!(
                    "Cancel the launch dialog for {} on host {} and discard its unsent task.",
                    target.session, target.host
                ),
                None,
                p,
            )
            .on_press({
                let to = target.clone();
                let cancel = close.clone();
                move |s: &mut Shell, tx: &mut Tx| {
                    if s.burst_submission(&to).is_none() {
                        s.dashboard.burst_drafts.remove(&to);
                    }
                    cancel(s, tx);
                }
            }),
        )
        .child(if ready {
            start.on_press(move |s: &mut Shell, _: &mut Tx| s.submit_burst(&scope))
        } else {
            start.aria_disabled(true).opacity(0.64)
        });
    Some(
        col()
            .key("burst-overlay")
            .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
            .center()
            .fill(p.bg.alpha(0.64))
            .backdrop_blur(rune::BackdropBlur::new(4.0))
            .child(
                col()
                    .key(target.key("burst-dialog"))
                    .role("dialog")
                    .label("Start a burst")
                    .description(format!(
                        "Configure a burst for {} on host {}.",
                        target.session, target.host
                    ))
                    .modal_tx(true, close)
                    .w(512.0)
                    .max_w_frac(0.9)
                    .max_h_frac(0.92)
                    .radius(16.0)
                    .border(1.0, p.popover_border)
                    .fill(p.bg)
                    .child(
                        col()
                            .key(target.key("burst-fields"))
                            .grow(1.0)
                            .min_h(0.0)
                            .scroll(ScrollSpec::default())
                            .child(panel),
                    )
                    .child(footer.padding(16.0)),
            ),
    )
}

fn choice_button(
    key: String,
    label: &str,
    description: String,
    selected: bool,
    disabled: bool,
    p: &Palette,
) -> El {
    small_button(key, label, description, None, p)
        .checked(selected)
        .disabled(disabled)
}

fn queued(submission: &crate::engine::recovery::Submission) -> bool {
    matches!(submission.state, State::Pending)
        && submission.evidence.as_ref().is_some_and(|value| {
            let result = if value["result"].is_object() {
                &value["result"]
            } else {
                value
            };
            result["phase"] == "queued"
                && result["requestId"] == submission.id
                && result["effort"] == submission.params["effort"]
        })
}
