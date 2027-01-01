//! A host-scoped checked burst launch. The owner chooses and checks the checkout before
//! the explicit launch, and its durable receipt resolves uncertain results.

use rune::{Cx, El, ScrollSpec, TextEdit, Tx, col, icon, row, text, text_input};

use super::burst_choices::{self, CheckoutChoice, Choices};
use crate::Shell;
use crate::engine::{
    BurstCheck, BurstProfile, BurstSpec, Read, Update,
    recovery::{State, Submission},
};
use crate::model::{Target, item_key};
use crate::theme::{self, Palette, SM, SM_MEDIUM, XS, XS_MEDIUM};
use crate::view::small_button;

pub(crate) struct Burst {
    target: Target,
    generation: u64,
    profiles: Vec<BurstProfile>,
    profile: Option<String>,
    check: Option<BurstCheck>,
    choices: Choices,
    requested: Option<BurstSpec>,
    inputs: Option<String>,
    /// Why the plan cannot be checked now; the next check clears it.
    error: Option<String>,
    /// Why the last launch did not start. Only a new launch or closing the dialog clears it, so a
    /// recheck never invites a duplicate.
    failure: Option<String>,
    popup: Option<PickerPopup>,
    recheck_due: Option<(BurstSpec, String, f64)>,
}

#[derive(Clone)]
pub(crate) struct SubmittedBurst {
    id: String,
    /// None means an explicit inspection of an older durable journal.
    queued: Option<bool>,
}

pub(super) struct Notice {
    id: String,
    target: Target,
    title: &'static str,
    text: String,
    /// A queued burst's receipt stays pending under Burst; a started one's is settled and gone.
    receipt: bool,
    since: Option<f64>,
}

pub(super) enum ProfileState {
    Reading,
    Known(Vec<BurstProfile>),
    Failed,
}

impl Burst {
    fn new(target: Target, generation: u64) -> Self {
        Self {
            target,
            generation,
            profiles: vec![],
            profile: None,
            check: None,
            choices: Choices::default(),
            requested: None,
            inputs: None,
            error: None,
            failure: None,
            popup: None,
            recheck_due: None,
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

    /// A mounted dashboard reads its owner's profiles once on entry, or again after that
    /// owner's configuration changes. The button becomes actionable only after a non-empty
    /// owner list arrives; a recorded unresolved launch always remains reachable for recovery.
    pub(crate) fn poll_burst_profiles(&mut self) -> bool {
        let target = self
            .nav
            .open_target()
            .filter(|target| {
                target.worker.is_none()
                    && self.dashboard.home(target).is_some()
                    && self.burst_unavailable(target).is_none()
            })
            .cloned();
        let Some(target) = target else {
            return self.dashboard.opener_profiles.take().is_some();
        };
        if self
            .dashboard
            .opener_profiles
            .as_ref()
            .is_some_and(|(scope, _)| scope == &target)
        {
            return false;
        }
        self.dashboard.opener_profiles = Some((target.clone(), ProfileState::Reading));
        let updates = self
            .live
            .as_mut()
            .unwrap()
            .client
            .burst_profiles(&target.host, &target.session);
        self.apply(updates);
        true
    }

    pub(crate) fn refresh_burst_profiles(&mut self) {
        let Some((target, _)) = self.dashboard.opener_profiles.take() else {
            return;
        };
        if self.nav.open_target() == Some(&target)
            && let Some(burst) = self
                .dashboard
                .burst
                .as_mut()
                .filter(|burst| burst.target == target)
        {
            burst.check = None;
            burst.requested = None;
            burst.inputs = None;
        }
    }

    pub(super) fn burst_opener_unavailable(&self, target: &Target) -> Option<&'static str> {
        if self.burst_submission(target).is_some() {
            return None;
        }
        self.burst_unavailable(target)
            .or_else(|| match self.dashboard.opener_profiles.as_ref() {
                Some((scope, ProfileState::Known(profiles))) if scope == target => profiles
                    .is_empty()
                    .then_some("The owner has no available burst profiles."),
                Some((scope, ProfileState::Failed)) if scope == target => {
                    Some("The owner could not read burst profiles.")
                }
                _ => Some("Reading available burst profiles from this owner."),
            })
    }

    /// Why the owner's profile list keeps Burst off, for the page to say: a disabled button alone
    /// explains nothing.
    pub(super) fn burst_profiles_problem(&self, target: &Target) -> Option<&'static str> {
        let (scope, state) = self.dashboard.opener_profiles.as_ref()?;
        let known = !matches!(state, ProfileState::Reading);
        (scope == target && known && self.burst_unavailable(target).is_none())
            .then(|| self.burst_opener_unavailable(target))
            .flatten()
    }

    /// Reads the profiles again at the next poll.
    pub(super) fn retry_burst_profiles(&mut self, target: &Target) {
        self.dashboard
            .opener_profiles
            .take_if(|(scope, _)| scope == target);
    }

    pub(super) fn open_burst(&mut self, target: &Target, tx: &mut Tx) {
        if self.burst_opener_unavailable(target).is_some() || self.nav.open_target() != Some(target)
        {
            return;
        }
        let profiles = match self.dashboard.opener_profiles.as_ref() {
            Some((scope, ProfileState::Known(profiles))) if scope == target => profiles.clone(),
            _ => Vec::new(),
        };
        let default = profiles
            .iter()
            .find(|p| p.default)
            .or_else(|| profiles.first())
            .map(|p| p.name.clone());
        self.dashboard.close_operator_popups();
        self.dashboard.next_burst_generation = self.dashboard.next_burst_generation.wrapping_add(1);
        let mut burst = Burst::new(target.clone(), self.dashboard.next_burst_generation);
        burst.profiles = profiles;
        self.dashboard.burst = Some(burst);
        self.dashboard
            .burst_drafts
            .entry(target.clone())
            .or_default();
        if let Some(profile) = default {
            self.check_burst(target, &profile);
        }
        tx.focus(target.key("burst-task"), false);
    }

    /// The mounted task editor's exact target and modal generation. Reopening the same effort
    /// creates a new destination for microphone responses while retaining an ordinary draft.
    pub(crate) fn burst_task_scope(&self) -> Option<(Target, u64)> {
        let b = self.dashboard.burst.as_ref()?;
        (self.nav.open_target() == Some(&b.target) && self.burst_submission(&b.target).is_none())
            .then(|| (b.target.clone(), b.generation))
    }

    fn check_burst(&mut self, target: &Target, profile: &str) {
        if self.burst_opener_unavailable(target).is_some()
            || self.burst_submission(target).is_some()
        {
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
        burst.recheck_due = None;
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

    /// Text fields participate in the same checked plan as picker choices. A brief debounce
    /// coalesces a paste or typing burst, and the launch remains disabled until its exact reply.
    pub(crate) fn poll_burst_choices(&mut self, now: f64, tx: &mut Tx) -> bool {
        let Some(burst) = &self.dashboard.burst else {
            return false;
        };
        let target = burst.target.clone();
        if self.nav.open_target() != Some(&target)
            || self.burst_submission(&target).is_some()
            || self.burst_opener_unavailable(&target).is_some()
        {
            return false;
        }
        let Some(profile) = burst.profile.clone() else {
            return false;
        };
        let Some(home) = self.dashboard.home(&target) else {
            return false;
        };
        let spec = burst.choices.spec(home, &profile).ok();
        let inputs = burst_choices::inputs(home);
        let burst = self.dashboard.burst.as_mut().unwrap();
        let Some(spec) = spec else {
            burst.recheck_due = None;
            return false;
        };
        if burst.requested.as_ref() == Some(&spec) && burst.inputs.as_ref() == Some(&inputs) {
            burst.recheck_due = None;
            return false;
        }
        let due = match &burst.recheck_due {
            Some((pending, board, due)) if pending == &spec && board == &inputs => *due,
            _ => {
                let due = now + 0.15;
                burst.recheck_due = Some((spec, inputs, due));
                due
            }
        };
        if due > now {
            tx.wake_after(std::time::Duration::from_secs_f64(due - now));
            return false;
        }
        burst.recheck_due = None;
        self.check_burst(&target, &profile);
        true
    }

    pub(crate) fn burst_update(&mut self, update: &Update) {
        match update {
            Update::BurstProfiles {
                host,
                session,
                profiles,
            } => {
                let Some((target, state)) = &mut self.dashboard.opener_profiles else {
                    return;
                };
                if &target.host != host || &target.session != session {
                    return;
                }
                *state = ProfileState::Known(profiles.clone());
            }
            Update::Failed {
                host,
                read: Read::Profiles { session },
                ..
            } => {
                let Some((target, state)) = &mut self.dashboard.opener_profiles else {
                    return;
                };
                if &target.host != host || &target.session != session {
                    return;
                }
                *state = ProfileState::Failed;
            }
            Update::ConfigChanged { host } | Update::Host { host, .. }
                if self
                    .dashboard
                    .opener_profiles
                    .as_ref()
                    .is_some_and(|(target, _)| &target.host == host) =>
            {
                self.dashboard.opener_profiles = None;
            }
            _ => {}
        }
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
                        .find(|p| burst.profile.as_ref() == Some(&p.name))
                        .or_else(|| profiles.iter().find(|p| p.default))
                        .or_else(|| profiles.first())
                    {
                        check = Some((target.clone(), default.name.clone()));
                    } else {
                        burst.profile = None;
                        burst.check = None;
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
                Update::BurstCheckSaid {
                    host,
                    session,
                    spec,
                    said,
                } if &target.host == host
                    && &target.session == session
                    && burst.requested.as_ref() == Some(spec) =>
                {
                    burst.error = Some(format!("The owner could not check the burst. {said}"));
                }
                Update::Failed { host, read, code }
                    if &target.host == host
                        && (matches!(read, Read::Profiles { session } if &target.session == session)
                            || matches!(read, Read::BurstCheck { session, spec } if &target.session == session && burst.requested.as_ref() == Some(spec))) =>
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
                Update::ConfigChanged { host } if &target.host == host => {
                    burst.check = None;
                    burst.requested = None;
                    burst.inputs = None;
                }
                Update::Host { host, status }
                    if &target.host == host && *status != crate::engine::HostStatus::Ready =>
                {
                    burst.error =
                        Some("The host is no longer available. Check the plan again.".into());
                    burst.check = None;
                    burst.requested = None;
                    burst.inputs = None;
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
                        || self
                            .dashboard
                            .burst_submitted
                            .get(target)
                            .is_some_and(|sent| sent.id == submission.id))
            })
    }

    fn burst_ready(&self, target: &Target) -> bool {
        let Some(burst) = &self.dashboard.burst else {
            return false;
        };
        burst.target == *target
            && self.nav.open_target() == Some(target)
            && self.burst_opener_unavailable(target).is_none()
            && self.burst_submission(target).is_none()
            && !self.mic.burst_busy(target)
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

    fn submit_burst_from_key(&mut self, target: &Target) {
        if self.mic.recording(target) {
            self.stop_burst_mic(target);
        } else {
            self.submit_burst(target);
        }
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
        let queued = params["after"].is_string();
        let sent = self
            .live
            .as_mut()
            .unwrap()
            .client
            .submit(&target.host, "burst.create", params);
        let burst = self.dashboard.burst.as_mut().unwrap();
        burst.failure = None;
        match sent {
            Ok(id) => {
                self.dashboard.burst_submitted.insert(
                    target.clone(),
                    SubmittedBurst {
                        id,
                        queued: Some(queued),
                    },
                );
            }
            Err(_) => {
                burst.failure = Some(
                    "The burst was not sent. Inspect any existing recovery record before launching again.".into(),
                );
            }
        }
    }

    fn check_burst_receipt(&mut self, target: &Target, id: &str) {
        if self.nav.open_target() != Some(target)
            || self
                .burst_submission(target)
                .is_none_or(|entry| entry.id != id)
        {
            return;
        }
        if self
            .live
            .as_mut()
            .is_some_and(|live| live.client.check_receipt(id).is_ok())
        {
            // The restored journal contains the operation identity, but not its private original
            // task or queue selection. Present only the complete typed receipt answering this
            // explicit check, using its original authority rather than replaying a write.
            self.dashboard
                .burst_submitted
                .entry(target.clone())
                .or_insert_with(|| SubmittedBurst {
                    id: id.to_owned(),
                    queued: None,
                });
        }
    }

    pub(crate) fn burst_follow_up(&mut self) {
        let submitted: Vec<_> = self
            .dashboard
            .burst_submitted
            .iter()
            .map(|(target, sent)| (target.clone(), sent.id.clone()))
            .collect();
        for (target, id) in submitted {
            let Some(submission) = self
                .live
                .as_ref()
                .and_then(|live| {
                    live.client.submissions().iter().find(|entry| {
                        entry.id == id
                            && entry.host == target.host
                            && entry.op == "burst.create"
                            && entry.params["effort"] == target.session
                    })
                })
                .cloned()
            else {
                if let Some(sent) = self.dashboard.burst_submitted.remove(&target) {
                    self.dashboard.burst_presented.remove(&sent.id);
                }
                continue;
            };
            if !submission.state.finished() {
                if let Some((title, text)) = self.queue_receipt(&target, &submission)
                    && self.dashboard.burst_presented.insert(submission.id.clone())
                {
                    self.present_burst(&target, &submission.id, title, text, true);
                }
                continue;
            }
            let started = match &submission.state {
                State::Settled(value) => [value, &value["result"]]
                    .into_iter()
                    .find(|result| result["phase"] == "started"),
                _ => None,
            };
            if let Some(result) = started {
                let name = [&result["name"], &submission.params["name"]]
                    .into_iter()
                    .find_map(|name| name.as_str());
                let text = format!("started {}", name.unwrap_or("the worker"));
                let title = if result["harness"] == "waiting" {
                    "Burst starting"
                } else {
                    "Burst started"
                };
                self.present_burst(&target, &submission.id, title, text, false);
            } else if let Some(burst) = self.dashboard.burst.as_mut().filter(|b| b.target == target)
            {
                // The launch may have changed what was checked: the next poll asks again.
                burst.check = None;
                burst.requested = None;
                // The record goes with this answer, so the owner's words are kept here.
                let said = match &submission.state {
                    State::Settled(value) => [&value["message"], &value["result"]["message"]]
                        .into_iter()
                        .find_map(|said| said.as_str())
                        .map(str::to_owned),
                    _ => submission.reason(),
                };
                burst.failure = Some(format!(
                    "Could not start the burst. {}",
                    said.unwrap_or_else(|| "The owner gave no reason.".into())
                ));
            }
            let _ = self.live.as_mut().unwrap().client.dismiss(&submission.id);
            self.dashboard.burst_submitted.remove(&target);
            self.dashboard.burst_presented.remove(&submission.id);
        }
    }

    /// An accepted burst: its toast replaces its launch dialog and draft, as in Electron.
    fn present_burst(
        &mut self,
        target: &Target,
        id: &str,
        title: &'static str,
        text: String,
        receipt: bool,
    ) {
        let dashboard = &mut self.dashboard;
        dashboard.burst_drafts.remove(target);
        dashboard.burst_notices.retain(|notice| notice.id != id);
        dashboard.burst_notices.push(Notice {
            id: id.into(),
            target: target.clone(),
            title,
            text,
            receipt,
            since: None,
        });
        if dashboard
            .burst
            .as_ref()
            .is_some_and(|b| &b.target == target)
        {
            dashboard.burst = None;
            if self.nav.open_target() == Some(target) {
                dashboard.burst_focus = Some(target.clone());
            }
        }
    }

    fn queue_receipt(
        &self,
        target: &Target,
        submission: &Submission,
    ) -> Option<(&'static str, String)> {
        let sent = self
            .dashboard
            .burst_submitted
            .get(target)
            .filter(|sent| sent.id == submission.id);
        // The owner resolves handoffs and successors when queueing, so its canonical after ID
        // can legitimately differ from the checked selection. A direct-run request cannot
        // spontaneously become a queue receipt. Restored journals remain inspect-only.
        if sent.is_some_and(|sent| sent.queued == Some(false)) {
            return None;
        }
        confirmed_queue(submission)
    }

    pub(crate) fn poll_burst_success(&mut self, now: f64, tx: &mut Tx) -> bool {
        let mut changed = false;
        if let Some(target) = self.dashboard.burst_focus.take()
            && self.nav.open_target() == Some(&target)
            && self.dashboard.burst.is_none()
        {
            tx.focus(target.key("dashboard-burst"), false);
        }
        self.dashboard.burst_notices.retain_mut(|notice| {
            let due = 5.0 - (now - *notice.since.get_or_insert(now));
            if due <= 0.0 {
                changed = true;
                false
            } else {
                tx.wake_after(std::time::Duration::from_secs_f64(due));
                true
            }
        });
        changed
    }
}

pub(super) fn success_cards(s: &Shell, p: &Palette) -> Vec<El> {
    use rune::Shadow;
    s.dashboard
        .burst_notices
        .iter()
        .rev()
        .map(|notice| {
            let target = &notice.target;
            let id = notice.id.clone();
            let mut card = col()
                .key(item_key("burst-submitted-toast", target, &notice.id))
                .role("status")
                .label(notice.title)
                .description(format!(
                    "{} in {} on host {}.{}",
                    notice.title,
                    target.session,
                    target.host,
                    if notice.receipt {
                        " The original owner receipt remains available from Burst."
                    } else {
                        ""
                    }
                ))
                .padding(14.0)
                .gap(2.0)
                .radius(8.0)
                .fill(p.popover)
                .border(1.0, p.popover_border)
                .border_layout()
                .box_shadow(Shadow {
                    x: 0.0,
                    y: 10.0,
                    blur: 30.0,
                    spread: 0.0,
                    color: rune::Color::BLACK.alpha(0.25),
                    inset: false,
                })
                .child(
                    row()
                        .gap(8.0)
                        .center_y()
                        .child(icon(&theme::CIRCLE_CHECK, 16.0).color(p.success_fg))
                        .child(text(notice.title).font(SM_MEDIUM).color(p.fg)),
                );
            if s.nav.open_target() != Some(target) {
                card = card.child(
                    text(format!("{} on host {}", target.session, target.host))
                        .font(XS)
                        .color(p.muted),
                );
            }
            card.child(
                text(notice.text.clone())
                    .key(item_key("burst-submitted-toast-item", target, &notice.id))
                    .font(SM)
                    .color(p.muted)
                    .wrap(),
            )
            .child(
                row()
                    .key(item_key(
                        "burst-submitted-toast-dismiss",
                        target,
                        &notice.id,
                    ))
                    .role("button")
                    .label("Dismiss")
                    .description(format!(
                        "Dismiss the Burst notification for {} on host {}.{}",
                        target.session,
                        target.host,
                        if notice.receipt {
                            " The original receipt remains available."
                        } else {
                            ""
                        }
                    ))
                    .focusable(true)
                    .press_on_return()
                    .focus_ring(2.0, -2.0, p.ring)
                    .pin(None, Some(-6.0), Some(-6.0), None)
                    .size(22.0, 22.0)
                    .center()
                    .radius(11.0)
                    .fill(p.popover)
                    .border(1.0, p.popover_border)
                    .hover_fill(p.accent)
                    .child(icon(&theme::X, 12.0).color(p.muted))
                    .on_press(move |s: &mut Shell, _: &mut Tx| {
                        s.dashboard.burst_notices.retain(|n| n.id != id)
                    }),
            )
        })
        .collect()
}

pub(crate) fn view(s: &Shell, p: &Palette, cx: &Cx<Shell>) -> Option<El> {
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
    let name = s
        .nav
        .session(&target.host, &target.session)
        .and_then(|session| session.label.as_deref())
        .unwrap_or(&target.session);
    let header = col()
        .px(24.0)
        .pt(24.0)
        .pb(12.0)
        .gap(8.0)
        .key(target.key("burst-header"))
        .child(
            text("Start a burst")
                .key(target.key("burst-title"))
                .role("heading")
                .font(rune::tok::TextStyle::new(20.0, 600.0).lh(27.5))
                .color(p.fg),
        )
        .child(
            text(format!(
                "A new agent block in {name}, started by the orchestrator."
            ))
            .key(target.key("burst-description"))
            .font(SM)
            .color(p.muted)
            .wrap(),
        );
    let mut panel = col()
        .key(target.key("burst-panel"))
        .gap(16.0)
        .px(24.0)
        .pt(4.0)
        .pb(24.0);
    let profile_name = burst.profile.clone().unwrap_or_default();
    let mut profile_field = col()
        .key(target.key("burst-profile-field"))
        .gap(6.0)
        .child(field_label("Profile", p))
        .child(picker_trigger(
            burst,
            Picker::Profile,
            if profile_name.is_empty() {
                "Reading profiles…".into()
            } else {
                profile_name.clone()
            },
            pending.is_some() || burst.profiles.is_empty(),
            p,
        ));
    if let Some(profile) = burst.profiles.iter().find(|p| p.name == profile_name) {
        let mut details = vec![profile.agent.clone()];
        details.extend(profile.model.clone());
        details.extend(profile.effort.clone());
        if let Some(until) = &profile.until {
            details.push(format!("until {until}"));
        }
        details.extend(profile.place.clone());
        profile_field = profile_field.child(
            text(details.join(" · "))
                .key(target.key("burst-profile-detail"))
                .font(XS)
                .color(p.muted)
                .wrap(),
        );
    }
    panel = panel.child(profile_field);
    if let Some(warning) = burst
        .profiles
        .iter()
        .find(|p| p.name == profile_name)
        .and_then(|p| p.model_warning.as_ref())
    {
        panel = panel.child(
            text(warning.clone())
                .key(target.key("burst-profile-warning"))
                .role("status")
                .font(XS)
                .color(p.warning_fg)
                .wrap(),
        );
    }
    let scope = target.clone();
    let recording = s.mic.recording(target);
    let task = text_input(draft, SM)
        .return_inserts_newline(!recording)
        .key(target.key("burst-task"))
        .label("Task")
        .description(format!(
            "Describe the new burst in {} on host {}. {}",
            target.session, target.host,
            if recording { "Return stops this recording." } else { "Return adds a new line; Command+Return on Mac or Control+Return elsewhere submits the checked task." }
        ))
        .placeholder("What to do, or a ticket id", p.muted)
        .w_full()
        .min_h(66.0)
        .px(9.0)
        .pr(40.0)
        .py(3.0)
        .color(p.fg);
    let task = if pending.is_some() {
        task.disabled(true)
    } else {
        task.on_edit_opt(move |s: &mut Shell| {
            s.dashboard
                .burst
                .as_ref()
                .is_some_and(|b| b.target == scope)
                .then(|| s.dashboard.burst_drafts.entry(scope.clone()).or_default())
        })
    };
    let to = target.clone();
    let task = if recording {
        task.on_submit(move |s: &mut Shell, _: &mut Tx| s.stop_burst_mic(&to))
    } else {
        task.on_submit(move |s: &mut Shell, _: &mut Tx| s.submit_burst_from_key(&to))
    };
    let destination = format!(
        "the Burst task in {} on host {}",
        target.session, target.host
    );
    let mic_blocked = if pending.is_some() {
        Some("A burst launch is awaiting its owner's result.")
    } else if s.mic.transcribing() && !s.mic.burst_busy(target) {
        Some("Another draft's dictation is still being transcribed.")
    } else {
        None
    };
    let mic = crate::view::mic_button(s, target, &destination, mic_blocked, p)
        .map(|button| button.pin(None, Some(4.0), Some(4.0), None));
    panel = panel.child(
        col()
            .key(target.key("burst-task-field"))
            .gap(6.0)
            .child(field_label("Task", p))
            .child(
                col()
                    .key(target.key("burst-task-control"))
                    .w_full()
                    .border(1.0, p.input)
                    .border_layout()
                    .radius(8.0)
                    .fill(input_fill(p))
                    .child(task)
                    .children(mic),
            ),
    );
    // A task-level dictation error belongs inside the active modal. A window-level toast is
    // inert to the native accessibility bridge while the Burst dialog owns interaction.
    if let Some(notice) = s.mic.notice.as_ref().filter(|notice| {
        &notice.target == target
            && s.burst_task_scope()
                .is_some_and(|scope| s.mic.burst_scope_current(&scope))
    }) {
        let dismiss_to = target.clone();
        panel = panel.child(col()
            .key(target.key("dictate-error")).role("alert").label(notice.why.clone())
            .description(format!("Dictation stopped for the Burst task in {} on host {}. The draft is kept.",target.session,target.host))
            .padding(14.0).gap(2.0).radius(8.0).fill(p.popover).border(1.0,p.popover_border).border_layout()
            .child(row().gap(8.0).center_y()
                .child(icon(&theme::CIRCLE_ALERT,16.0).color(p.destructive))
                .child(text(notice.title).font(SM_MEDIUM).color(p.fg)))
            .child(text(notice.why.clone()).font(SM).color(p.muted).wrap())
            .child(row().key(target.key("dictate-error-dismiss")).role("button").label("Dismiss")
                .description(format!("Dismiss the Burst task dictation notice in {} on host {}. The draft is kept.",target.session,target.host))
                .focusable(true).press_on_return().focus_ring(2.0,-2.0,p.ring)
                .pin(None,Some(-6.0),Some(-6.0),None).size(22.0,22.0).center().radius(11.0)
                .fill(p.popover).border(1.0,p.popover_border).border_layout().hover_fill(p.accent)
                .child(icon(&theme::X,12.0).color(p.muted))
                .on_press(move |s:&mut Shell,tx:&mut Tx| {
                    if s.burst_task_scope().is_some_and(|scope|scope.0==dismiss_to && s.mic.burst_scope_current(&scope)) {
                        s.mic.notice = None;
                        tx.focus(dismiss_to.key("burst-task"), false);
                    }
                })));
    }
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
            let run = burst
                .choices
                .after
                .as_ref()
                .and_then(|id| predecessors.iter().find(|(candidate, _)| candidate == id))
                .map(|(_, name)| format!("After {name} is accepted"))
                .unwrap_or_else(|| "Now".into());
            panel = panel.child(
                col()
                    .key(target.key("burst-run-field"))
                    .gap(6.0)
                    .child(field_label("Run", p))
                    .child(picker_trigger(
                        burst,
                        Picker::Run,
                        run,
                        pending.is_some(),
                        p,
                    )),
            );
        }
        if burst.choices.after.is_none() {
            let shown = match &burst.choices.checkout {
                CheckoutChoice::Automatic => "Automatic".to_owned(),
                CheckoutChoice::Known(path) => path.clone(),
                CheckoutChoice::Repo => "New worktree from a repo".to_owned(),
                CheckoutChoice::Directory => "Use another directory".to_owned(),
            };
            let mut checkout = col()
                .key(target.key("burst-checkout-field"))
                .gap(6.0)
                .child(field_label("Checkout", p))
                .child(picker_trigger(
                    burst,
                    Picker::Checkout,
                    shown,
                    pending.is_some(),
                    p,
                ));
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
                    .h(28.0)
                    .px(9.0)
                    .border(1.0, p.input)
                    .border_layout()
                    .radius(8.0)
                    .fill(input_fill(p))
                    .color(p.fg);
                checkout = checkout.child(if pending.is_some() {
                    field.disabled(true)
                } else {
                    let to = target.clone();
                    let submit = target.clone();
                    field
                        .on_submit(move |s: &mut Shell, _: &mut Tx| {
                            s.submit_burst_from_key(&submit)
                        })
                        .on_edit_opt(move |s: &mut Shell| {
                            s.dashboard
                                .burst
                                .as_mut()
                                .filter(|b| b.target == to)
                                .map(|b| &mut b.choices.path)
                        })
                });
            }
            panel = panel.child(checkout);
        }
    }
    if let Some(checked) = burst.check.as_ref().filter(|_| checked_current) {
        if let (Some(checkout), Some(role)) = (&checked.checkout, &checked.role) {
            let proposed = if !burst.choices.name.text.trim().is_empty() {
                burst.choices.name.text.trim().to_owned()
            } else {
                checked.branch.clone().unwrap_or_else(|| "New burst".into())
            };
            let after = burst
                .choices
                .after
                .as_ref()
                .and_then(|id| {
                    s.dashboard.home(target).and_then(|h| {
                        burst_choices::predecessors(h)
                            .into_iter()
                            .find(|(candidate, _)| candidate == id)
                    })
                })
                .map(|(_, name)| format!("after {name} · "))
                .unwrap_or_default();
            let base = checked
                .base_commit
                .as_ref()
                .map(|b| format!(" · base {}", b.chars().take(10).collect::<String>()))
                .unwrap_or_default();
            let others = if checked.others.is_empty() {
                String::new()
            } else {
                format!(" · with {}", checked.others.join(", "))
            };
            let dash = row()
                .gap(3.0)
                .w(24.0)
                .pt(6.0)
                .child(row().size(6.0, 2.0).fill(p.muted))
                .child(row().size(6.0, 2.0).fill(p.muted))
                .child(row().size(6.0, 2.0).fill(p.muted))
                .a11y_hidden();
            panel = panel.child(
                row()
                    .key(target.key("burst-plan"))
                    .gap(8.0)
                    .py(4.0)
                    .child(dash)
                    .child(text(proposed).font(XS_MEDIUM).color(p.fg))
                    .child(
                        text(format!(
                            "Proposed · {after}{checkout} · {role}{base}{others}"
                        ))
                        .font(XS)
                        .color(p.muted)
                        .wrap()
                        .grow(1.0)
                        .min_w(0.0),
                    ),
            );
        }
        if checked.no_remote {
            panel = panel.child(text("This checkout has no GitHub remote. The burst finishes on its commits and report without opening a pull request.").key(target.key("burst-no-remote")).role("status").font(XS).color(p.warning_fg).wrap());
        }
    }
    let name = text_input(&burst.choices.name,SM).key(target.key("burst-name")).single_line().label("Name")
        .description(format!("Optional block label up to 64 characters for {} on host {}. The owner validates its branch slug.",target.session,target.host))
        .placeholder("BURST-n, or the ticket id",p.muted).max_len(64).h(28.0).px(9.0).border(1.0,p.input).border_layout().radius(8.0).fill(input_fill(p)).color(p.fg);
    let name = if pending.is_some() {
        name.disabled(true)
    } else {
        let to = target.clone();
        let submit = target.clone();
        name.on_submit(move |s: &mut Shell, _: &mut Tx| s.submit_burst_from_key(&submit))
            .on_edit_opt(move |s: &mut Shell| {
                s.dashboard
                    .burst
                    .as_mut()
                    .filter(|b| b.target == to)
                    .map(|b| &mut b.choices.name)
            })
    };
    let hint = burst
        .check
        .as_ref()
        .and_then(|c| c.branch.as_ref())
        .map(|b| format!(" Branch: {b}."))
        .unwrap_or_default();
    panel = panel.child(
        col()
            .key(target.key("burst-name-field"))
            .gap(6.0)
            .child(field_label("Name", p))
            .child(name)
            .child(
                text(format!("Its block label, 64 characters at most.{hint}"))
                    .font(XS)
                    .color(p.muted)
                    .wrap(),
            ),
    );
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
    // Why Start is off or the last one failed: between the scrolled form and Start, so never out of sight.
    let mut problems: Vec<(String, String)> = burst
        .failure
        .iter()
        .map(|failure| (target.key("burst-failure"), failure.clone()))
        .collect();
    let mut skills = col().key(target.key("burst-skills")).gap(8.0);
    let mut skill_header = row()
        .key(target.key("burst-skill-header"))
        .gap(8.0)
        .center_y()
        .child(text("Skills").font(SM_MEDIUM).color(p.fg))
        .child(
            text(format!("on {}", burst_agent(burst)))
                .font(XS)
                .color(p.muted)
                .grow(1.0),
        );
    if let Some(profile) = burst.profile.clone() {
        let to = target.clone();
        let recheck = row()
            .key(target.key("burst-recheck"))
            .role("button")
            .label("Check skills again")
            .description(format!(
                "Ask the owner to recheck the selected profile and plan for {} on host {}.",
                target.session, target.host
            ))
            .focusable(true)
            .press_on_return()
            .focus_ring(2.0, -2.0, p.ring)
            .size(24.0, 24.0)
            .center()
            .radius(6.0)
            .hover_fill(p.accent)
            .child(icon(&theme::REFRESH_CW, 14.0).color(p.fg).a11y_hidden());
        skill_header = skill_header.child(if pending.is_some() {
            recheck.aria_disabled(true)
        } else {
            recheck.on_press(move |s: &mut Shell, _: &mut Tx| s.check_burst(&to, &profile))
        });
    }
    skills = skills.child(skill_header);
    if let Some(checked) = burst.check.as_ref().filter(|_| checked_current) {
        let mut rows = col().key(target.key("burst-skill-list")).gap(6.0);
        for skill in &checked.skills {
            let to = target.clone();
            let skill_name = skill.name.clone();
            let omitted = burst.choices.omitted.contains(&skill_name);
            let check = row()
                .size(16.0, 16.0)
                .radius(4.0)
                .border(1.0, if omitted { p.input } else { p.fg })
                .center()
                .fill(if omitted {
                    rune::Color::TRANSPARENT
                } else {
                    p.fg
                })
                .children((!omitted).then(|| icon(&theme::CHECK, 12.0).color(p.bg).a11y_hidden()))
                .a11y_hidden();
            let mut toggle=row().key(item_key("burst-skill",target,&skill.path)).role("checkbox").label(format!("Use {} for this run",skill.name))
                .description(format!("Use {} from {} for this run in {} on host {}. Leaving it out changes only this run.",skill.name,skill.source,target.session,target.host))
                .checked(!omitted).focusable(true).focus_ring(2.0,-2.0,p.ring).center_y().gap(8.0)
                .child(check).child(text(skill.name.clone()).font(SM).color(if omitted{p.muted}else{p.fg}));
            if omitted {
                toggle = toggle.child(text("left out this run").font(XS).color(p.muted));
            } else if !skill.available {
                toggle = toggle.child(text("unavailable").font(XS).color(p.warning_fg));
            }
            let toggle = if pending.is_some() {
                toggle.aria_disabled(true)
            } else {
                toggle.on_press(move |s: &mut Shell, _: &mut Tx| {
                    if s.burst_submission(&to).is_some() || s.nav.open_target() != Some(&to) {
                        return;
                    }
                    if let Some(b) = s.dashboard.burst.as_mut().filter(|b| b.target == to) {
                        if let Some(i) = b.choices.omitted.iter().position(|n| n == &skill_name) {
                            b.choices.omitted.remove(i);
                        } else {
                            b.choices.omitted.push(skill_name.clone());
                        }
                    }
                })
            };
            let mut detail = col()
                .key(item_key("burst-skill-row", target, &skill.path))
                .gap(2.0)
                .px(10.0)
                .py(6.0)
                .radius(6.0)
                .border(1.0, p.border.alpha(p.border.a * 0.7))
                .border_layout()
                .child(toggle)
                .child(
                    text(skill_line(
                        skill.scope.as_deref(),
                        &skill.source,
                        skill.delivery.as_deref(),
                        skill.seen.as_deref(),
                        burst_agent(burst),
                    ))
                    .pl(24.0)
                    .font(XS)
                    .color(p.muted)
                    .wrap(),
                );
            if !skill.available && !omitted {
                detail = detail.child(
                    text(skill.reason.clone())
                        .key(item_key("burst-skill-problem", target, &skill.path))
                        .pl(24.0)
                        .font(XS)
                        .color(p.warning_fg)
                        .wrap(),
                );
            }
            if !skill.others.is_empty() {
                detail = detail.child(
                    text(format!("Not this one: {}", skill.others.join(", ")))
                        .pl(24.0)
                        .font(XS)
                        .color(p.muted)
                        .wrap(),
                );
            }
            rows = rows.child(detail);
        }
        skills = skills.child(if checked.skills.is_empty() {
            text("No skills.")
                .key(target.key("burst-no-skills"))
                .font(XS)
                .color(p.muted)
        } else {
            rows
        });
        if checked
            .offers
            .iter()
            .any(|o| !burst.choices.added.contains(&o.path))
        {
            skills = skills.child(picker_trigger(
                burst,
                Picker::Skill,
                "Add a skill for this run…".into(),
                pending.is_some(),
                p,
            ));
        }
        for (i, problem) in checked.problems.iter().enumerate() {
            problems.push((
                item_key("burst-plan-problem", target, &i.to_string()),
                problem.clone(),
            ));
        }
    } else if burst.error.is_none() {
        skills = skills.child(
            text("Checking skills…")
                .key(target.key("burst-skills-checking"))
                .font(XS)
                .color(p.muted),
        );
    }
    panel = panel.child(skills);
    if let Some(problem) = &burst.error {
        problems.push((target.key("burst-error"), problem.clone()));
    }
    if let Some(submission) = pending {
        let id = submission.id.clone();
        panel = panel.child(
            text(if s.queue_receipt(target, submission).is_some() {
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
            let owner = target.clone();
            panel = panel.child(small_button(target.key("burst-check-receipt"), "Check status", format!("Read the existing burst receipt for {} on host {}. Does not launch another agent.", target.session, target.host), None, p)
                .press_on_return()
                .on_press(move |s: &mut Shell, _: &mut Tx| s.check_burst_receipt(&owner, &check_id)));
            if matches!(
                submission.state,
                State::Missing | State::InspectTarget | State::InspectStatus
            ) {
                panel = panel.child(small_button(target.key("burst-dismiss-receipt"), "Dismiss after inspection", format!("Dismiss the unresolved receipt only after inspecting {} on host {}. This sends no launch.", target.session, target.host), None, p)
                    .press_on_return()
                    .on_press(move |s: &mut Shell, _: &mut Tx| { if let Some(live) = &mut s.live { let _ = live.client.dismiss(&id); } }));
            }
        }
    }
    let mut footer = row().gap(8.0).justify_end().center_y();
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
    let blocked = burst
        .check
        .as_ref()
        .filter(|_| checked_current)
        .map_or(0, |c| {
            c.skills
                .iter()
                .filter(|skill| !skill.available && !burst.choices.omitted.contains(&skill.name))
                .count()
        });
    let button_label = if blocked > 0 {
        format!(
            "{verb} ({blocked} unavailable skill{})",
            if blocked == 1 { "" } else { "s" }
        )
    } else if without.is_empty() {
        verb.to_owned()
    } else {
        format!("{verb} without {}", without.join(", "))
    };
    let start=row().key(target.key("burst-start")).role("button").label(button_label.clone())
        .description(format!("Launch the current task with the selected profile in {} on host {}, using the checked checkout and skill plan. A lost receipt is not retried automatically.{}",target.session,target.host,if ready{""}else{" A current plan, task, and settled recovery are required."}))
        .focusable(true).press_on_return().focus_ring(2.0,-2.0,p.ring).h(32.0).px(12.0).gap(8.0).center_y().radius(8.0).fill(p.fg)
        .child(icon(&theme::ZAP,16.0).color(p.bg).mx(-2.0).a11y_hidden()).child(text(button_label).font(SM_MEDIUM).color(p.bg));
    footer = footer
        .child(
            super::view::small_dialog_button(
                target.key("burst-cancel"),
                "Cancel",
                format!(
                    "Cancel the launch dialog for {} on host {} and discard its unsent task.",
                    target.session, target.host
                )
                .as_str(),
                p,
            )
            .press_on_return()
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
    // Scroll containers have no natural main-axis height; size the dialog from its measured
    // content, then cap it to the fixed desktop viewport insets. The panel keeps its natural
    // height inside the scroll viewport, so layout-size reads settle after a content change.
    let viewport = cx.window_size();
    let max_height = (viewport.1 - 32.0).max(0.0);
    let notices = (!problems.is_empty()).then(|| {
        col()
            .key(target.key("burst-problems"))
            // A long reason scrolls here, so it cannot push Start out of a short window.
            .max_h(120.0)
            .scroll(ScrollSpec::default())
            .gap(8.0)
            .px(24.0)
            .py(12.0)
            .children(problems.into_iter().map(|(key, problem)| {
                text(problem)
                    .key(key)
                    .role("alert")
                    .font(SM)
                    .color(p.error_fg)
                    .wrap()
            }))
    });
    let measured = ["burst-header", "burst-panel", "burst-footer"]
        .iter()
        .chain(notices.as_ref().map(|_| &"burst-problems"))
        .map(|purpose| cx.layout_size(&target.key(purpose)).map(|size| size[1]))
        .collect::<Option<Vec<_>>>();
    let dialog_height = measured
        .map(|heights| 2.0 + heights.iter().sum::<f32>())
        .unwrap_or(max_height)
        .min(max_height);
    let submit_target = target.clone();
    let submit_chord = rune::Chord::parse("mod+enter").expect("valid Burst shortcut");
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
                    .modal_tx(true, close.clone())
                    .on_menu_shortcut(move |s:&mut Shell,event:&rune::KeyEvent,tx:&mut Tx| {
                        if !submit_chord.matches_tx(event,tx) {return false;}
                        s.submit_burst_from_key(&submit_target);
                        true
                    })
                    .w(512.0)
                    .max_w((viewport.0 - 32.0).max(0.0))
                    .h(dialog_height)
                    .max_h(max_height)
                    .radius(16.0)
                    .clip_rounded(16.0)
                    .border(1.0, p.popover_border)
                    .border_layout()
                    .backdrop_blur(rune::BackdropBlur::new(12.0).saturate(1.14))
                    .fill(p.bg.alpha(0.8))
                    .box_shadow(super::view::popup_shadow(p))
                    .child(header)
                    .child(
                        col()
                            .key(target.key("burst-fields"))
                            .grow(1.0)
                            .min_h(0.0)
                            .scroll(ScrollSpec::default())
                            .child(panel),
                    )
                    .children(notices)
                    .child(super::view::footer(p,footer).key(target.key("burst-footer")))
                    .child(row().key(target.key("burst-dialog-close")).role("button").label("Close")
                        .description(format!("Close the Burst dialog for {} on host {} and retain its unsent draft.",target.session,target.host))
                        .focusable(true).press_on_return().focus_ring(2.0,-2.0,p.ring).pin(None,Some(8.0),Some(8.0),None).size(32.0,32.0).center().radius(8.0).hover_fill(p.accent)
                        .child(icon(&theme::X,16.0).color(p.fg).a11y_hidden()).on_press(close.clone())),
            ),
    )
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Picker {
    Profile,
    Run,
    Checkout,
    Skill,
}

impl Picker {
    fn key(self, target: &Target) -> String {
        target.key(match self {
            Self::Profile => "burst-profiles",
            Self::Run => "burst-run",
            Self::Checkout => "burst-checkout",
            Self::Skill => "burst-add-skill-picker",
        })
    }
    fn label(self) -> &'static str {
        match self {
            Self::Profile => "Profile",
            Self::Run => "Run",
            Self::Checkout => "Checkout",
            Self::Skill => "Add a skill for this run",
        }
    }
}

#[derive(Clone, Copy)]
struct PickerPopup {
    field: Picker,
    width: f32,
}

#[derive(Clone)]
enum Pick {
    Profile(String),
    Run(Option<String>),
    Checkout(CheckoutChoice),
    Skill(String),
}

struct PickerOption {
    key: String,
    title: String,
    help: String,
    selected: bool,
    value: Pick,
}

fn picker_trigger(burst: &Burst, field: Picker, shown: String, disabled: bool, p: &Palette) -> El {
    use crate::settings::appearance::view::select_trigger;
    let target = &burst.target;
    let key = field.key(target);
    let open = burst.popup.is_some_and(|popup| popup.field == field);
    let button = select_trigger(
        &key,
        open,
        field.label(),
        shown.clone(),
        format!(
            "Choose {} for {} on host {}. Current selection: {shown}.",
            field.label().to_lowercase(),
            target.session,
            target.host
        ),
        p,
    )
    .press_on_return()
    .w_full();
    if disabled {
        return button.aria_disabled(true).opacity(0.64);
    }
    let scope = target.clone();
    button.on_press(move |s: &mut Shell, tx: &mut Tx| {
        if s.nav.open_target() != Some(&scope) || s.burst_submission(&scope).is_some() {
            return;
        }
        let Some(burst) = s.dashboard.burst.as_mut().filter(|b| b.target == scope) else {
            return;
        };
        if burst.popup.is_some_and(|popup| popup.field == field) {
            burst.popup = None;
            return;
        }
        let scope = scope.clone();
        tx.read_layout(field.key(&scope), move |s: &mut Shell, rect, tx| {
            if let Some(burst) = s.dashboard.burst.as_mut().filter(|b| b.target == scope)
                && let Some([_, _, width, height]) = rect.filter(|r| r[3] > 0.0)
            {
                // Layout reads are in window points; anchored menus inherit the trigger's
                // scale. Convert its measured width back to the 28pt trigger's layout units.
                burst.popup = Some(PickerPopup {
                    field,
                    width: width * 28.0 / height,
                });
                tx.instant();
            }
        });
    })
}

fn picker_options(s: &Shell, burst: &Burst, field: Picker) -> Vec<PickerOption> {
    let t = &burst.target;
    let on = format!(" in {} on host {}.", t.session, t.host);
    let make = |key, title: String, help: String, selected, value| PickerOption {
        key,
        title,
        help,
        selected,
        value,
    };
    match field {
        Picker::Profile => burst
            .profiles
            .iter()
            .map(|p| {
                make(
                    item_key("burst-profile", t, &p.name),
                    if p.default {
                        format!("{} (default)", p.name)
                    } else {
                        p.name.clone()
                    },
                    format!("Select {} ({}){on}", p.name, p.agent),
                    burst.profile.as_deref() == Some(p.name.as_str()),
                    Pick::Profile(p.name.clone()),
                )
            })
            .collect(),
        Picker::Run => {
            let mut values = vec![make(
                t.key("burst-run-now"),
                "Now".into(),
                format!("Run now{on}"),
                burst.choices.after.is_none(),
                Pick::Run(None),
            )];
            if let Some(home) = s.dashboard.home(t) {
                values.extend(
                    burst_choices::predecessors(home)
                        .into_iter()
                        .map(|(id, name)| {
                            make(
                                item_key("burst-after", t, &id),
                                format!("After {name} is accepted"),
                                format!("Queue after {name} ({id}){on}"),
                                burst.choices.after.as_ref() == Some(&id),
                                Pick::Run(Some(id)),
                            )
                        }),
                );
            }
            values
        }
        Picker::Checkout => {
            let mut values = vec![(
                CheckoutChoice::Automatic,
                "automatic".to_owned(),
                "Automatic".to_owned(),
            )];
            if let Some(home) = s.dashboard.home(t) {
                values.extend(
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
            }
            values.extend([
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
            values
                .into_iter()
                .map(|(choice, id, title)| {
                    make(
                        item_key("burst-checkout-option", t, &id),
                        title.clone(),
                        format!("Choose {title}{on}"),
                        burst.choices.checkout == choice,
                        Pick::Checkout(choice),
                    )
                })
                .collect()
        }
        Picker::Skill => burst
            .check
            .iter()
            .flat_map(|c| &c.offers)
            .filter(|o| !burst.choices.added.contains(&o.path))
            .map(|o| {
                let duplicate = burst
                    .check
                    .as_ref()
                    .is_some_and(|c| c.skills.iter().any(|s| s.name == o.name));
                let name = if duplicate {
                    format!("{} ({})", o.name, o.path)
                } else {
                    o.name.clone()
                };
                make(
                    item_key("burst-add-skill", t, &o.path),
                    format!(
                        "{name} · {}",
                        skill_line(
                            o.scope.as_deref(),
                            &o.source,
                            o.delivery.as_deref(),
                            None,
                            burst_agent(burst)
                        )
                    ),
                    format!(
                        "Add {} from {} for this run{on} This does not edit the profile.",
                        o.name, o.source
                    ),
                    false,
                    Pick::Skill(o.path.clone()),
                )
            })
            .collect(),
    }
}

pub(crate) fn options(s: &Shell, p: &Palette) -> Option<El> {
    use crate::settings::appearance::view::{listbox, option};
    let b = s.dashboard.burst.as_ref()?;
    let popup = b.popup?;
    let t = &b.target;
    if s.nav.open_target() != Some(t) {
        return None;
    }
    let scope = t.clone();
    let field = popup.field;
    let key = field.key(t);
    let close = key.clone();
    let mut menu = listbox(&key, field.label(), popup.width, p)
        .anchored_fit(&key, rune::Side::Bottom, rune::Align::Start, 4.0)
        .anchored_round()
        .w(popup.width)
        .focus_group()
        .modal_tx(true, move |s: &mut Shell, tx: &mut Tx| {
            if let Some(b) = s.dashboard.burst.as_mut().filter(|b| b.target == scope) {
                b.popup = None;
            }
            tx.focus(close.clone(), false);
        });
    let choices = picker_options(s, b, field);
    let has_selected = choices.iter().any(|o| o.selected);
    for (i, o) in choices.into_iter().enumerate() {
        let to = t.clone();
        let focus = key.clone();
        let value = o.value.clone();
        let mut item = option(&o.key, o.title, o.selected, p)
            .description(o.help)
            .press_on_return()
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                if s.nav.open_target() != Some(&to) || s.burst_submission(&to).is_some() {
                    return;
                }
                let Some(b) = s
                    .dashboard
                    .burst
                    .as_mut()
                    .filter(|b| b.target == to && b.popup.is_some_and(|p| p.field == field))
                else {
                    return;
                };
                b.popup = None;
                match value.clone() {
                    Pick::Profile(name) => s.check_burst(&to, &name),
                    Pick::Run(after) => s.choose_burst(&to, |c| c.after = after),
                    Pick::Checkout(choice) => s.choose_burst(&to, |c| c.checkout = choice),
                    Pick::Skill(path) => s.choose_burst(&to, |c| {
                        if !c.added.contains(&path) {
                            c.added.push(path);
                        }
                    }),
                }
                tx.focus(focus.clone(), false);
            });
        if i == 0 && !has_selected {
            item = item.autofocus();
        }
        menu = menu.child(item);
    }
    Some(menu)
}

fn burst_agent(b: &Burst) -> &str {
    b.profile
        .as_ref()
        .and_then(|name| b.profiles.iter().find(|p| &p.name == name))
        .map(|p| p.agent.as_str())
        .unwrap_or("agent")
}

fn skill_line(
    scope: Option<&str>,
    source: &str,
    delivery: Option<&str>,
    seen: Option<&str>,
    agent: &str,
) -> String {
    let source_label = match scope {
        Some("repo") => "this repo",
        Some("user") => "your skills",
        Some("rex-effort") => "rex-effort",
        Some("config") => "skill_paths",
        Some("system") => "system",
        _ => "a path",
    };
    let via = match delivery {
        Some("plugin") => format!("handed to {agent} by rex-effort"),
        Some("native") => format!(
            "{agent} finds it{}",
            seen.map(|p| format!(" at {p}")).unwrap_or_default()
        ),
        _ => format!("not available to {agent}"),
    };
    format!("{source_label} · {source} · {via}")
}

fn field_label(label: &str, p: &Palette) -> El {
    text(label.to_owned()).font(SM_MEDIUM.lh(16.0)).color(p.fg)
}

fn input_fill(p: &Palette) -> rune::Color {
    if p.dark {
        p.input.alpha(p.input.a * 0.32)
    } else {
        p.bg
    }
}

/// A complete typed owner receipt can be presented as successful queue submission.
/// The durable original remains Pending and checkable; incomplete or unrelated replies cannot
/// dismiss a draft or make an unknown write look confirmed.
fn confirmed_queue(submission: &Submission) -> Option<(&'static str, String)> {
    if !matches!(submission.state, State::Pending) || submission.op != "burst.create" {
        return None;
    }
    let evidence = submission.evidence.as_ref()?;
    let result = if evidence["result"].is_object() {
        // Lookup replies are already associated with the exact owner transport. The journal
        // host is the engine's OS hostname, which need not equal this client's route alias.
        if evidence["operation"] != "burst.create" {
            return None;
        }
        &evidence["result"]
    } else {
        evidence
    };
    if result["requestId"] != submission.id || result["effort"] != submission.params["effort"] {
        return None;
    }
    let queue = result["queueId"].as_str()?;
    if queue.is_empty()
        || queue.len() > 128
        || !queue
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
    {
        return None;
    }
    let name = result["name"]
        .as_str()
        .filter(|name| !name.trim().is_empty())?;
    if submission.params["name"]
        .as_str()
        .is_some_and(|requested| requested != name)
    {
        return None;
    }
    result["after"]
        .as_str()
        .filter(|after| !after.trim().is_empty())?;
    let after_name = result["afterName"]
        .as_str()
        .filter(|after| !after.trim().is_empty())?;
    match result["phase"].as_str() {
        Some("queued") => Some((
            "Burst submitted",
            format!(
                "queued {name} after {after_name}: it starts in its checkout once rex-effort accept {after_name}"
            ),
        )),
        Some("starting") => Some((
            "Burst starting",
            format!("starting {name}: {after_name} is already accepted"),
        )),
        _ => None,
    }
}

#[cfg(test)]
mod receipt_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_complete_correlated_queue_evidence_is_presentable() {
        let owner = json!({
            "phase":"queued", "requestId":"req", "effort":"atlas", "name":"worker",
            "queueId":"queue_123", "after":"block:predecessor", "afterName":"Predecessor"
        });
        let mut submission = Submission {
            id: "req".into(),
            host: "local".into(),
            op: "burst.create".into(),
            params: json!({"effort":"atlas","name":"worker"}),
            digest: "digest".into(),
            evidence: Some(owner.clone()),
            state: State::Pending,
        };
        assert_eq!(confirmed_queue(&submission).unwrap().0, "Burst submitted");
        for (field, wrong) in [
            ("requestId", json!("wrong")),
            ("effort", json!("beacon")),
            ("name", json!("wrong")),
            ("queueId", json!("path/to/other")),
            ("after", json!("")),
            ("afterName", json!(null)),
        ] {
            let mut unrelated = owner.clone();
            unrelated[field] = wrong;
            submission.evidence = Some(unrelated);
            assert!(confirmed_queue(&submission).is_none(), "{field}");
        }
        let mut resolved = owner.clone();
        resolved["after"] = json!("block:successor");
        resolved["afterName"] = json!("Successor");
        submission.evidence = Some(resolved);
        assert!(
            confirmed_queue(&submission)
                .unwrap()
                .1
                .contains("after Successor")
        );
        submission.evidence =
            Some(json!({"operation":"queue.start","host":"owner-machine.local","result":owner}));
        assert!(
            confirmed_queue(&submission).is_none(),
            "unrelated operation"
        );
        submission.evidence =
            Some(json!({"operation":"burst.create","host":"owner-machine.local","result":owner}));
        assert!(
            confirmed_queue(&submission).is_some(),
            "OS hostname is not a route alias"
        );
        submission.state = State::CheckReceipt;
        assert!(
            confirmed_queue(&submission).is_none(),
            "lost cannot be presented"
        );
    }
}
