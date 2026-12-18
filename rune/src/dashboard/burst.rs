//! A host-scoped automatic burst launch. The owner chooses and checks the checkout before
//! the explicit launch, and its durable receipt resolves uncertain results.

use rune::{El, TextEdit, Tx, col, row, text, text_input};
use serde_json::json;

use super::upkeep_inputs;
use crate::Shell;
use crate::engine::{BurstCheck, BurstProfile, Read, Update, recovery::State};
use crate::model::{Target, item_key};
use crate::theme::{self, Palette, SM};
use crate::view::small_button;

pub(crate) struct Burst {
    target: Target,
    profiles: Vec<BurstProfile>,
    profile: Option<String>,
    check: Option<BurstCheck>,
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
        let inputs = self.dashboard.home(target).map(upkeep_inputs);
        let Some(burst) = &mut self.dashboard.burst else {
            return;
        };
        if burst.target != *target || !burst.profiles.iter().any(|p| p.name == profile) {
            return;
        }
        burst.profile = Some(profile.into());
        burst.inputs = inputs;
        burst.check = None;
        burst.error = None;
        let updates =
            self.live
                .as_mut()
                .unwrap()
                .client
                .burst_check(&target.host, &target.session, profile);
        self.apply(updates);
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
                    profile,
                    checked,
                } if &target.host == host
                    && &target.session == session
                    && burst.profile.as_ref() == Some(profile) =>
                {
                    burst.check = Some(checked.clone());
                    burst.error = None;
                }
                Update::Failed { host, read, code }
                    if &target.host == host
                        && (matches!(read, Read::Profiles { session } if &target.session == session)
                            || matches!(read, Read::BurstCheck { session, profile } if &target.session == session && burst.profile.as_ref() == Some(profile))) =>
                {
                    burst.error = Some(format!("The owner could not check the burst ({code})."));
                    burst.check = None;
                }
                Update::Failed {
                    host,
                    read: Read::Board { session },
                    code,
                } if &target.host == host
                    && &target.session == session
                    && code == "ambiguous_session" =>
                {
                    burst.profiles.clear();
                    burst.profile = None;
                    burst.check = None;
                    burst.error = Some("The owner no longer has a unique effort selector. Reopen Burst after the effort is available again.".into());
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
            && burst.check.as_ref().is_some_and(|c| c.problems.is_empty())
            && burst.inputs.is_some()
            && burst.inputs == self.dashboard.home(target).map(upkeep_inputs)
            && self
                .dashboard
                .burst_drafts
                .get(target)
                .is_some_and(|d| !d.text.trim().is_empty())
    }

    fn submit_burst(&mut self, target: &Target) {
        if !self.burst_ready(target) {
            return;
        }
        let profile = self
            .dashboard
            .burst
            .as_ref()
            .and_then(|b| b.profile.clone())
            .unwrap();
        let task = self.dashboard.burst_drafts[target].text.trim().to_owned();
        match self.live.as_mut().unwrap().client.submit(
            &target.host,
            "burst.create",
            json!({"effort":target.session,"profile":profile,"task":task}),
        ) {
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
                "Launch a task in {} on host {} with the owner's automatic checkout plan.",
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
    if let Some(checked) = &burst.check {
        if let (Some(checkout), Some(role)) = (&checked.checkout, &checked.role) {
            panel = panel.child(
                text(format!("Automatic checkout: {checkout} · {role}"))
                    .key(target.key("burst-plan"))
                    .font(SM)
                    .color(p.muted)
                    .wrap(),
            );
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
            text(
                "The owner’s burst receipt is unresolved. Check its status before another launch.",
            )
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
    let start = small_button(
        target.key("burst-start"),
        "Start burst",
        format!(
            "Launch the current task with the selected profile in {} on host {}, using the checked automatic plan. A lost receipt is not retried automatically.{}",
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
                    "Close the launch dialog and keep the task draft for {} on host {}.",
                    target.session, target.host
                ),
                None,
                p,
            )
            .on_press(close.clone()),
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
                    .radius(16.0)
                    .border(1.0, p.popover_border)
                    .fill(p.bg)
                    .child(panel)
                    .child(footer.padding(16.0)),
            ),
    )
}
