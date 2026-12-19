//! A sidebar selection closes exactly the reviewed workers, one owner receipt at a time.
//! No batch engine operation: each approved resource uses the existing exact-block journal.

use crate::Shell;
use crate::engine::{
    Read, Update,
    recovery::{Rejected, State, Submission, exact_upkeep_resource},
};
use crate::model::{Target, item_key};
use crate::theme::{Palette, SM, SM_MEDIUM, XS};
use crate::worker_actions::{CloseTarget, close_targets};
use rune::{El, ScrollSpec, Tx, col, row, text};
use serde_json::Value;
use std::collections::HashSet;

use super::{Upkeep, archive::Preview, upkeep_inputs, view};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Source {
    Selected,
    Finished,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Review,
    Running,
    Complete,
    Uncertain,
    Abandoned,
}

struct Entry {
    close: CloseTarget,
    pending: bool,
    preview: Option<Preview>,
    params: Option<Value>,
    outcome: Option<String>,
    applied: bool,
    had_open_pr: bool,
}

pub(super) struct Batch {
    id: u64,
    scope: Target,
    source: Source,
    opener: String,
    inputs: String,
    epoch: Option<String>,
    finished_epoch: Option<u64>,
    board_wait: Option<usize>,
    board_sent: bool,
    entries: Vec<Entry>,
    phase: Phase,
    receipt: Option<(usize, String)>,
    error: Option<String>,
    halt: bool,
}

impl Batch {
    pub(super) fn leave(&mut self) {
        if self.phase == Phase::Review {
            self.phase = Phase::Abandoned;
        }
    }

    pub(super) fn host_left(&mut self, host: &str) {
        if self.scope.host != host {
            return;
        }
        for entry in &mut self.entries {
            entry.pending = false;
        }
        if matches!(self.phase, Phase::Review | Phase::Running) {
            self.board_wait = None;
            self.halt = true;
            self.error = Some("The owner disconnected. No further closes will be sent.".into());
        }
    }

    fn recipients(&self) -> Vec<CloseTarget> {
        self.entries
            .iter()
            .map(|entry| entry.close.clone())
            .collect()
    }

    fn key(&self, purpose: &str) -> String {
        self.scope.key(&format!("worker-retire-batch-{purpose}"))
    }

    fn verb(&self) -> &'static str {
        if self.entries.iter().all(|entry| entry.close.verb == "Stop") {
            "Stop"
        } else {
            "Retire"
        }
    }

    fn what(&self) -> String {
        if self.entries.len() == 1 {
            self.entries[0].close.name.clone()
        } else {
            format!("{} blocks", self.entries.len())
        }
    }
}

pub(crate) fn recipients(s: &Shell, scope: &Target, source: Source) -> Option<Vec<CloseTarget>> {
    let session = s.nav.session(&scope.host, &scope.session)?;
    let targets: Vec<Target> = match source {
        Source::Selected => session
            .workers
            .iter()
            .map(|worker| Target::worker(&scope.host, &scope.session, &worker.id))
            .filter(|target| s.worker_selection.contains(target))
            .collect(),
        Source::Finished => s.sidebar_finished_targets(scope)?,
    };
    Some(close_targets(&s.nav, scope, &targets))
}

fn owner_busy(s: &Shell, scope: &Target) -> Option<&'static str> {
    if let Some(reason) = super::checkout_actions::unsettled(s, scope) {
        return Some(reason);
    }
    s.live
        .as_ref()?
        .client
        .submissions()
        .iter()
        .any(|entry| {
            entry.host == scope.host
                && entry.op == "upkeep.apply"
                && entry.params["effort"] == scope.session
                && !entry.state.finished()
        })
        .then_some("An earlier upkeep of this effort is unconfirmed. Inspect its result first.")
}

fn owner_unavailable(s: &Shell, scope: &Target, closes: &[CloseTarget]) -> Option<&'static str> {
    if closes.is_empty() {
        return Some("No eligible workers to close.");
    }
    let mut unique = HashSet::new();
    for close in closes {
        if close.target.host != scope.host
            || close.target.session != scope.session
            || !unique.insert(&close.target)
        {
            return Some("The recipients do not identify unique workers of this effort.");
        }
        if let Some(reason) = view::worker_close_unavailable(s, close) {
            return Some(reason);
        }
    }
    owner_busy(s, scope)
}

pub(crate) fn unavailable(
    s: &Shell,
    scope: &Target,
    closes: &[CloseTarget],
) -> Option<&'static str> {
    if s.dashboard.retire_batch.is_some() {
        return Some("Review the earlier worker close first.");
    }
    owner_unavailable(s, scope, closes)
}

pub(crate) fn finished_unavailable(
    s: &Shell,
    scope: &Target,
    closes: &[CloseTarget],
) -> Option<&'static str> {
    if finished_epoch(s, scope).is_none() {
        return Some(
            "This owner does not support checking that a worker is still finished before retirement.",
        );
    }
    unavailable(s, scope, closes)
}

fn finished_epoch(s: &Shell, scope: &Target) -> Option<u64> {
    s.live.as_ref()?.client.finished_retire_epoch(&scope.host)
}

pub(crate) fn open(
    s: &mut Shell,
    tx: &mut Tx,
    scope: &Target,
    source: Source,
    shown: &[CloseTarget],
    opener: &str,
) {
    if unavailable(s, scope, shown).is_some()
        || recipients(s, scope, source).as_deref() != Some(shown)
    {
        return;
    }
    let guarded_epoch = if source == Source::Finished {
        let Some(epoch) = finished_epoch(s, scope) else {
            return;
        };
        Some(epoch)
    } else {
        None
    };
    let Some(home) = s.dashboard.home(scope) else {
        return;
    };
    let inputs = upkeep_inputs(home);
    let open_prs: HashSet<String> = home
        .details
        .iter()
        .filter_map(|(id, detail)| detail.open_pr.then_some(id.clone()))
        .collect();
    let opener = if s.sidebar.drawer_open {
        "sidebar-toggle".into()
    } else {
        opener.to_owned()
    };
    s.close_drawer(tx);
    s.menu = None;
    s.sidebar.bursts_menu = None;
    s.dashboard.close_operator_popups();
    s.dashboard.next_retire_batch += 1;
    let id = s.dashboard.next_retire_batch;
    s.dashboard.retire_batch = Some(Batch {
        id,
        scope: scope.clone(),
        source,
        opener,
        inputs,
        epoch: s
            .live
            .as_ref()
            .and_then(|live| live.client.board_epoch(scope))
            .map(str::to_owned),
        finished_epoch: guarded_epoch,
        board_wait: None,
        board_sent: false,
        entries: shown
            .iter()
            .cloned()
            .map(|close| Entry {
                had_open_pr: close
                    .target
                    .worker
                    .as_ref()
                    .is_some_and(|id| open_prs.contains(id)),
                close,
                pending: true,
                preview: None,
                params: None,
                outcome: None,
                applied: false,
            })
            .collect(),
        phase: Phase::Review,
        receipt: None,
        error: None,
        halt: false,
    });
    // Read every exact preview before one approval. Each pending read remains owned by this batch
    // until it answers, even if its dialog is cancelled.
    for close in shown {
        let Some(live) = &mut s.live else { return };
        let updates = if source == Source::Finished {
            live.client.read_finished_preview(&close.target)
        } else {
            live.client.read_preview(&close.target, Upkeep::Retire.op())
        };
        s.apply(updates);
    }
}

impl Shell {
    /// Consume only the pending exact preview replies belonging to this batch.
    pub(crate) fn retire_batch_update(&mut self, update: &Update) -> bool {
        let Some(batch) = &mut self.dashboard.retire_batch else {
            return false;
        };
        let fence = match update {
            Update::RetireBatchBoard {
                host,
                session,
                batch,
                step,
                epoch,
            } => Some((host, session, batch, step, Ok(epoch))),
            Update::Failed {
                host,
                read:
                    Read::RetireBatchBoard {
                        session,
                        batch,
                        step,
                    },
                code,
            } => Some((host, session, batch, step, Err(code))),
            _ => None,
        };
        if let Some((host, session, id, step, reply)) = fence {
            if host == &batch.scope.host
                && session == &batch.scope.session
                && *id == batch.id
                && batch.board_wait == Some(*step)
            {
                batch.board_wait = None;
                match reply {
                    Ok(epoch) if epoch == &batch.epoch => {}
                    Ok(_) => {
                        batch.halt = true;
                        batch.error = Some(
                            "The owner Board epoch changed. No further closes were sent.".into(),
                        );
                    }
                    Err(code) => {
                        batch.halt = true;
                        batch.error = Some(format!(
                            "The current owner Board could not be verified ({code}). No further closes were sent."
                        ));
                    }
                }
            }
            return true;
        }
        let (host, session, block, action, finished_only, reply) = match update {
            Update::Preview {
                host,
                session,
                block,
                action,
                finished_only,
                lines,
                resources,
            } => (
                host,
                session,
                block,
                action,
                finished_only,
                Ok((lines, resources)),
            ),
            Update::Failed {
                host,
                read:
                    Read::Preview {
                        session,
                        block,
                        action,
                        finished_only,
                    },
                code,
            } => (host, session, block, action, finished_only, Err(code)),
            _ => return false,
        };
        if host != &batch.scope.host
            || session != &batch.scope.session
            || *action != Upkeep::Retire.op()
            || *finished_only != (batch.source == Source::Finished)
        {
            return false;
        }
        let Some(entry) = batch
            .entries
            .iter_mut()
            .find(|entry| entry.pending && entry.close.target.worker == *block)
        else {
            return false;
        };
        entry.pending = false;
        if batch.phase != Phase::Review {
            return true;
        }
        match reply {
            Ok((lines, resources)) => {
                entry.preview = Some(Preview {
                    action: Upkeep::Retire,
                    host: host.clone(),
                    effort: session.clone(),
                    block: block.clone(),
                    inputs: batch.inputs.clone(),
                    lines: lines.clone(),
                    resources: resources.clone(),
                })
            }
            Err(code) => entry.outcome = Some(format!("Preview failed ({code}).")),
        }
        true
    }

    /// Check the current Board and the user's exact selection before freezing the parameters.
    fn confirm_retire_batch(&mut self, id: u64) {
        let Some(batch) = self
            .dashboard
            .retire_batch
            .as_ref()
            .filter(|batch| batch.id == id)
        else {
            return;
        };
        let Ok(params) = ready(self, batch) else {
            return;
        };
        let batch = self
            .dashboard
            .retire_batch
            .as_mut()
            .expect("reviewed batch");
        for (entry, params) in batch.entries.iter_mut().zip(params) {
            entry.params = Some(params);
        }
        batch.phase = Phase::Running;
        batch.board_wait = Some(0);
        batch.board_sent = false;
        self.retire_batch_follow_up();
    }

    /// Each result is the journal's authenticated exact owner receipt. Known failures are
    /// reported per worker. An unknown result stops the remaining approved writes.
    pub(crate) fn retire_batch_follow_up(&mut self) {
        let Some(mut batch) = self.dashboard.retire_batch.take() else {
            return;
        };
        if batch.phase == Phase::Abandoned && !batch.entries.iter().any(|entry| entry.pending) {
            return;
        }
        if batch.phase == Phase::Running {
            self.advance_retire_batch(&mut batch);
        }
        let read = batch
            .board_wait
            .filter(|_| batch.phase == Phase::Running && !batch.board_sent)
            .map(|step| {
                batch.board_sent = true;
                (batch.scope.clone(), batch.id, step)
            });
        self.dashboard.retire_batch = Some(batch);
        if let Some((scope, id, step)) = read
            && let Some(live) = &mut self.live
        {
            let updates = live.client.retire_batch_board(&scope, id, step);
            self.apply(updates);
        }
    }

    fn advance_retire_batch(&mut self, batch: &mut Batch) {
        if let Some((index, id)) = batch.receipt.clone() {
            let expected = batch.entries[index]
                .params
                .as_ref()
                .expect("frozen parameters");
            let state = self
                .live
                .as_ref()
                .and_then(|live| {
                    live.client.submissions().iter().find(|entry| {
                        entry.id == id
                            && entry.host == batch.scope.host
                            && entry.op == "upkeep.apply"
                            && entry.params == *expected
                    })
                })
                .map(|entry| entry.state.clone());
            let (label, applied) = match state {
                Some(State::Sending | State::Checking) => {
                    return;
                }
                Some(State::Settled(result)) => {
                    let resource = result["resources"].as_array().and_then(|rows| {
                        (rows.len() == 1 && rows[0]["id"] == expected["expected"][0]["id"])
                            .then(|| &rows[0])
                    });
                    let Some(resource) = resource else {
                        uncertain(
                            batch,
                            index,
                            "Receipt does not identify the approved resource. Inspect the original Board and Archived.",
                        );
                        return;
                    };
                    let applied = resource["status"] == "applied";
                    let label = match resource["status"].as_str() {
                        Some("applied") => "Applied",
                        Some("stale") => "Stale",
                        Some("kept") => "Kept",
                        Some("failed") => "Failed",
                        _ => {
                            uncertain(
                                batch,
                                index,
                                "Receipt has an unknown outcome. Inspect the original Board and Archived.",
                            );
                            return;
                        }
                    };
                    (
                        resource["reason"].as_str().map_or_else(
                            || label.to_owned(),
                            |reason| format!("{label}: {reason}"),
                        ),
                        applied,
                    )
                }
                Some(State::Refused(code)) => (format!("Refused: {code}"), false),
                _ => {
                    uncertain(
                        batch,
                        index,
                        "Unconfirmed reply. Inspect the original Board and Archived. Nothing will be repeated.",
                    );
                    return;
                }
            };
            batch.entries[index].outcome = Some(label);
            batch.entries[index].applied = applied;
            if applied {
                self.worker_selection
                    .forget_target(&batch.entries[index].close.target);
            }
            if let Some(live) = &mut self.live {
                let _ = live.client.dismiss(&id);
            }
            batch.receipt = None;
            if !batch.halt && index + 1 < batch.entries.len() {
                batch.board_wait = Some(index + 1);
                batch.board_sent = false;
                return;
            }
        }
        if batch.halt {
            finish(self, batch);
            return;
        }
        if batch.board_wait.is_some() {
            return;
        }
        let Some(index) = batch
            .entries
            .iter()
            .position(|entry| entry.outcome.is_none())
        else {
            finish(self, batch);
            return;
        };
        if index == 0
            && (recipients(self, &batch.scope, batch.source).as_ref() != Some(&batch.recipients())
                || self
                    .dashboard
                    .home(&batch.scope)
                    .map(upkeep_inputs)
                    .as_deref()
                    != Some(batch.inputs.as_str()))
        {
            batch.error = Some(
                "The owning Board or selection changed before dispatch. Nothing was sent.".into(),
            );
            finish(self, batch);
            return;
        }
        // Never substitute a newly selected/finished worker. Even after the earlier writes have
        // changed the Board, each remaining exact identity and owner capability must still hold.
        let remaining: Vec<_> = batch.entries[index..]
            .iter()
            .map(|entry| entry.close.clone())
            .collect();
        let visible = self
            .nav
            .session(&batch.scope.host, &batch.scope.session)
            .map(|_| {
                close_targets(
                    &self.nav,
                    &batch.scope,
                    &remaining
                        .iter()
                        .map(|close| close.target.clone())
                        .collect::<Vec<_>>(),
                )
            });
        let eligible = batch.source != Source::Finished
            || (!new_pr(self, batch, index)
                && self
                    .sidebar_finished_targets(&batch.scope)
                    .is_some_and(|targets| {
                        remaining
                            .iter()
                            .all(|close| targets.contains(&close.target))
                    }));
        if visible.as_ref() != Some(&remaining) || !eligible {
            batch.error = Some(
                "The remaining workers changed since confirmation. No further closes were sent."
                    .into(),
            );
            finish(self, batch);
            return;
        }
        if batch.source == Source::Finished
            && (batch.finished_epoch.is_none()
                || finished_epoch(self, &batch.scope) != batch.finished_epoch)
        {
            batch.error = Some("The owner changed or no longer supports checking that a worker is still finished. No further closes were sent.".into());
            finish(self, batch);
            return;
        }
        if let Some(reason) = owner_unavailable(self, &batch.scope, &remaining) {
            batch.error = Some(reason.into());
            finish(self, batch);
            return;
        }
        let Some(live) = &mut self.live else { return };
        let params = batch.entries[index]
            .params
            .clone()
            .expect("frozen parameters");
        match live
            .client
            .submit(&batch.scope.host, "upkeep.apply", params)
        {
            Ok(id) => batch.receipt = Some((index, id)),
            Err(Rejected::NotSent(code)) => {
                batch.entries[index].outcome = Some(format!("Not sent ({code})."));
                finish(self, batch);
            }
            Err(Rejected::Unconfirmed(_)) => {
                batch.entries[index].outcome =
                    Some("An earlier request is unconfirmed. Nothing was repeated.".into());
                finish(self, batch);
            }
        }
    }
}

fn new_pr(s: &Shell, batch: &Batch, first: usize) -> bool {
    let Some(home) = s.dashboard.home(&batch.scope) else {
        return true;
    };
    batch.entries[first..].iter().any(|entry| {
        !entry.had_open_pr
            && entry
                .close
                .target
                .worker
                .as_ref()
                .and_then(|id| home.details.get(id))
                .is_some_and(|detail| detail.open_pr)
    })
}

fn uncertain(batch: &mut Batch, index: usize, reason: &str) {
    batch.phase = Phase::Uncertain;
    batch.entries[index].outcome = Some(reason.into());
    for entry in &mut batch.entries[index + 1..] {
        entry.outcome = Some("Not sent.".into());
    }
}

fn finish(s: &mut Shell, batch: &mut Batch) {
    batch.phase = Phase::Complete;
    for entry in &mut batch.entries {
        if entry.outcome.is_none() {
            entry.outcome = Some("Not sent.".into());
        }
    }
    s.worker_selection.forget_scope(&batch.scope);
}

fn ready(s: &Shell, batch: &Batch) -> Result<Vec<Value>, String> {
    if batch.phase != Phase::Review {
        return Err("This approval has already been used.".into());
    }
    if let Some(error) = &batch.error {
        return Err(error.clone());
    }
    let closes = batch.recipients();
    if recipients(s, &batch.scope, batch.source).as_ref() != Some(&closes) {
        return Err("The selected workers changed. Open the action again.".into());
    }
    if let Some(reason) = owner_unavailable(s, &batch.scope, &closes) {
        return Err(reason.into());
    }
    let inputs = s
        .dashboard
        .home(&batch.scope)
        .map(upkeep_inputs)
        .ok_or("The owning Board is unavailable.")?;
    let epoch = s
        .live
        .as_ref()
        .and_then(|live| live.client.board_epoch(&batch.scope));
    if epoch != batch.epoch.as_deref()
        || inputs != batch.inputs
        || (batch.source == Source::Finished && new_pr(s, batch, 0))
    {
        return Err("The owning Board changed. Open the action again.".into());
    }
    if batch.source == Source::Finished
        && (batch.finished_epoch.is_none()
            || finished_epoch(s, &batch.scope) != batch.finished_epoch)
    {
        return Err("The owner changed or no longer supports checking that a worker is still finished. Open the action again.".into());
    }
    let mut params = Vec::new();
    let mut resources = HashSet::new();
    for entry in &batch.entries {
        if let Some(outcome) = &entry.outcome {
            return Err(outcome.clone());
        }
        let preview = entry
            .preview
            .as_ref()
            .ok_or("Reading exact owner previews…")?;
        if let Some(resource) = preview.resources.first()
            && !resources.insert(&resource.id)
        {
            return Err("The owner returned a duplicate resource for distinct workers.".into());
        }
        let mut confirmed = preview
            .confirm(
                &batch.scope.host,
                &batch.scope.session,
                entry.close.target.worker.as_deref(),
                Upkeep::Retire,
                &inputs,
                &HashSet::new(),
            )
            .map_err(|reason| reason.text())?;
        if batch.source == Source::Finished {
            confirmed["finishedOnly"] = serde_json::Value::Bool(true);
        }
        params.push(confirmed);
    }
    Ok(params)
}

pub(super) fn dialog(s: &Shell, p: &Palette) -> Option<El> {
    let batch = s.dashboard.retire_batch.as_ref()?;
    if batch.phase == Phase::Abandoned {
        return None;
    }
    let running = batch.phase == Phase::Running;
    let review = batch.phase == Phase::Review;
    let completed = batch.phase == Phase::Complete;
    let success = completed && batch.entries.iter().all(|entry| entry.applied);
    let title = if success {
        format!(
            "{} {}",
            if batch.verb() == "Stop" {
                "Stopped"
            } else {
                "Retired"
            },
            batch.what()
        )
    } else if completed || batch.phase == Phase::Uncertain {
        format!(
            "Could not close {}",
            if batch.entries.iter().any(|entry| entry.applied) {
                "every block".into()
            } else {
                batch.what()
            }
        )
    } else {
        format!("{} {}?", batch.verb(), batch.what())
    };
    let scope = format!("{} on host {}", batch.scope.session, batch.scope.host);
    let description = "Closes the Rex blocks, ending what runs there. Their chats or screens stay readable under Archived; worktrees and branches stay for sweep.";
    let review_ready = ready(s, batch);
    let id = batch.id;
    let close = move |s: &mut Shell, tx: &mut Tx| {
        let Some(batch) = s
            .dashboard
            .retire_batch
            .as_mut()
            .filter(|batch| batch.id == id)
        else {
            return;
        };
        if batch.phase == Phase::Running {
            return;
        }
        let opener = if batch.phase == Phase::Complete && batch.opener != "sidebar-toggle" {
            batch.scope.key("bursts-menu")
        } else {
            batch.opener.clone()
        };
        batch.phase = Phase::Abandoned;
        s.retire_batch_follow_up();
        tx.focus(opener, false);
    };
    let mut list = col()
        .role("list")
        .gap(4.0)
        .px(12.0)
        .py(8.0)
        .radius(8.0)
        .fill(p.muted_surface);
    for entry in &batch.entries {
        let block = entry.close.target.worker.as_deref().unwrap_or_default();
        let title = format!("{} ({})", entry.close.name, entry.close.role);
        let position = entry
            .outcome
            .as_deref()
            .unwrap_or(if running { "Waiting" } else { "" });
        let mut item = col()
            .gap(2.0)
            .key(item_key(
                "worker-retire-batch-recipient",
                &batch.scope,
                block,
            ))
            .role("listitem")
            .label(title.clone())
            .description(format!(
                "{} {block} in {scope}. {position}",
                entry.close.verb
            ))
            .child(text(title).font(XS).color(p.fg).wrap());
        if !position.is_empty() {
            item = item.child(text(position.to_owned()).font(XS).color(p.muted).wrap());
        }
        if let Some(preview) = &entry.preview
            && preview.resources.is_empty()
        {
            for line in &preview.lines {
                item = item.child(text(line.clone()).font(XS).color(p.muted).wrap());
            }
        }
        list = list.child(item);
    }
    let mut frame = col()
        .key(batch.key("dialog"))
        .role("dialog")
        .label(title.clone())
        .description(format!("{scope}. {description}"))
        .modal_tx(true, close)
        .w(512.0)
        .max_w_frac(0.9)
        .radius(16.0)
        .clip_rounded(16.0)
        .fill(p.bg.alpha(0.8))
        .backdrop_blur(rune::BackdropBlur::new(12.0).saturate(1.14))
        .border(1.0, p.popover_border)
        .border_layout()
        .box_shadow(view::popup_shadow(p))
        .child(
            col()
                .padding(24.0)
                .gap(8.0)
                .child(
                    text(title)
                        .role("heading")
                        .font(rune::tok::TextStyle::new(20.0, 600.0).lh(27.5))
                        .color(p.fg)
                        .wrap(),
                )
                .child(text(description).font(SM).color(p.muted).wrap())
                .child(list),
        );
    if let Some(error) = batch.error.as_ref().cloned().or_else(|| {
        review
            .then(|| review_ready.as_ref().err().cloned())
            .flatten()
    }) {
        frame = frame.child(
            text(error)
                .key(batch.key("status"))
                .role("status")
                .font(SM)
                .color(p.muted)
                .wrap()
                .px(24.0)
                .pb(12.0),
        );
    }
    let cancel_label = if review { "Cancel" } else { "Close" };
    let cancel = view::small_dialog_button(
        batch.key("cancel"),
        cancel_label,
        &format!("{cancel_label} the reviewed worker set in {scope}."),
        p,
    );
    let cancel = if running {
        cancel.aria_disabled(true).focusable(false).opacity(0.64)
    } else {
        cancel.press_on_return().on_press(close).autofocus()
    };
    let mut buttons = row().justify_end().gap(8.0).child(cancel);
    if review || running {
        let label = if running { "Closing…" } else { batch.verb() };
        let confirm = row()
            .key(batch.key("confirm"))
            .role("button")
            .label(label)
            .description(format!(
                "Confirm {} for {} in {scope}, once per approved owner resource.",
                batch.verb(),
                batch.what()
            ))
            .h(32.0)
            .px(12.0)
            .center_y()
            .radius(8.0)
            .fill(p.destructive)
            .focus_ring(2.0, -2.0, p.ring)
            .child(text(label).font(SM_MEDIUM).color(rune::Color::WHITE));
        buttons = buttons.child(if review_ready.is_ok() {
            confirm
                .focusable(true)
                .press_on_return()
                .on_press(move |s: &mut Shell, _: &mut Tx| s.confirm_retire_batch(id))
        } else {
            confirm.aria_disabled(true).opacity(0.64)
        });
    }
    Some(view::overlay(
        frame.child(view::footer(p, buttons)),
        Upkeep::Retire,
        p,
    ))
}

/// A missing final reply is recoverable from the journal even after the worker disappears,
/// its batch closes, or the client restarts. Other writes and in-flight actions are excluded.
fn recovery_target(entry: &Submission) -> Option<Target> {
    if entry.op != "upkeep.apply" || entry.state != State::InspectStatus {
        return None;
    }
    exact_upkeep_resource(entry.params.as_object()?)?;
    let effort = entry.params["effort"].as_str()?;
    let block = entry.params["block"].as_str()?;
    if entry.host.is_empty() || effort.is_empty() {
        return None;
    }
    Some(Target::worker(&entry.host, effort, block))
}

pub(super) fn recovery_card(s: &Shell, p: &Palette) -> Option<El> {
    let live = s.live.as_ref()?;
    let mut rows = Vec::new();
    for entry in live.client.submissions() {
        let Some(target) = recovery_target(entry) else {
            continue;
        };
        let scope = format!(
            "{} in {} on host {}",
            target.worker.as_deref()?,
            target.session,
            target.host
        );
        let receipt = entry.clone();
        let dismiss = view::small_dialog_button(
            item_key("worker-retire-recovery-dismiss", &target, &entry.id),
            "Dismiss after inspection",
            &format!("After checking the original Board and Archived for {scope}, dismiss this exact recorded worker close. Sends nothing and does not repeat the close."),
            p,
        ).press_on_return().on_press(move |s: &mut Shell, tx: &mut Tx| {
            s.dismiss_retire_recovery(&receipt, tx);
        });
        rows.push(col()
            .key(item_key("worker-retire-recovery", &target, &entry.id))
            .role("group").label(format!("Worker close unconfirmed: {scope}"))
            .description(format!("The owner did not confirm the close of {scope}. Inspect the original Board and Archived before dismissing."))
            .gap(4.0)
            .child(text(scope).font(XS).color(p.muted).wrap())
            .child(row().justify_end().child(dismiss)));
    }
    if rows.is_empty() {
        return None;
    }
    Some(col().key("worker-retire-recovery-card").role("group").label("Unconfirmed worker closes")
        .gap(8.0).padding(12.0).radius(8.0).fill(p.popover).border(1.0,p.popover_border).border_layout().box_shadow(view::popup_shadow(p))
        .child(text("Worker close unconfirmed").font(SM_MEDIUM).color(p.fg))
        .child(text("Check the original Board and Archived. Dismissing a reviewed receipt sends nothing.").font(XS).color(p.muted).wrap())
        .child(col().gap(8.0).max_h(240.0).scroll(ScrollSpec::default()).children(rows)))
}

impl Shell {
    fn dismiss_retire_recovery(&mut self, receipt: &Submission, tx: &mut Tx) {
        let Some(target) = recovery_target(receipt) else {
            return;
        };
        let Some(live) = &mut self.live else { return };
        // A deferred activation must still refer to the original exact persisted submission,
        // and its result must still require inspection. This is a local journal dismissal.
        let current = live
            .client
            .submissions()
            .iter()
            .find(|entry| entry.id == receipt.id);
        if current.is_none_or(|entry| {
            entry.host != receipt.host
                || entry.op != receipt.op
                || entry.params != receipt.params
                || entry.digest != receipt.digest
                || recovery_target(entry).as_ref() != Some(&target)
        }) {
            return;
        }
        if live.client.dismiss(&receipt.id).is_ok() {
            let key = (target, Upkeep::Retire);
            if self
                .dashboard
                .applies
                .get(&key)
                .is_some_and(|entry| entry.id.as_deref() == Some(receipt.id.as_str()))
            {
                self.dashboard.applies.remove(&key);
            }
            tx.focus("sidebar-toggle", false);
        }
    }
}
