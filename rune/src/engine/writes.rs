//! [`Reads`]' write half: dispatch, replies and the operator's recovery actions. Nothing here
//! sends on its own after a loss.

use std::path::PathBuf;

use serde_json::Value;

use crate::model::{Target, effort_key};

use super::block_live::APPROVE;
use super::recovery::{self, Class, Journal, Persisted, Rejected, State, Store, Submission};
use super::{HostStatus, Link, Reads, Update, run_window};

pub(super) struct Flight {
    submission: String,
    needs_rex: bool,
    kind: Kind,
}

enum Kind {
    Write { repeat: bool },
    Lookup,
}

/// A write whose journal record is not durable yet. It is dispatched only once it is.
pub(super) struct Held {
    generation: u64,
    host: String,
    op: String,
    params: Value,
    flight: Flight,
    run_scope: Option<(u64, String)>,
    project_scope: Option<(u64, String)>,
    finished_epoch: Option<u64>,
}

const OPEN_LEAD: &str = "project.lead.open";

fn remote_checkout(params: &Value, host: &str) -> bool {
    let absolute = |path: &str| {
        path.starts_with('/')
            && !path.contains('\0')
            && (path == "/"
                || path[1..]
                    .split('/')
                    .all(|part| !matches!(part, "" | "." | "..")))
    };
    params.as_object().is_some_and(|fields| fields.len() == 3)
        && params["host"] == host
        && params["checkout"].as_str().is_some_and(absolute)
        && params["expectedProject"]
            .as_str()
            .and_then(|key| serde_json::from_str::<[String; 2]>(key).ok())
            .is_some_and(|[owner, root]| owner == host && absolute(&root))
}

impl Link {
    fn can_write(&self, op: &str, needs_rex: bool) -> Result<(), &'static str> {
        match self.status {
            HostStatus::Ready => {}
            HostStatus::RexDown if !needs_rex => {}
            _ => return Err("unavailable"),
        }
        if self.version != 1 || !self.operations.iter().any(|o| o == op) {
            return Err("unsupported_operation");
        }
        Ok(())
    }
}

impl Reads {
    /// Loads the unfinished submissions. Without a journal every write is refused.
    #[allow(dead_code)]
    pub fn use_journal(&mut self, path: PathBuf) -> Result<(), String> {
        self.use_store(path, Store::Now)
    }

    /// As [`Reads::use_journal`], writing through `store`.
    pub fn use_store(&mut self, path: PathBuf, store: Store) -> Result<(), String> {
        self.journal = Some(Journal::open(path, store)?);
        Ok(())
    }

    /// The store made `generation` (and every older snapshot) durable, or failed to. Releases the
    /// writes that were waiting for it; a failed save refuses them, and nothing is sent.
    pub fn saved(&mut self, generation: u64, written: bool) -> Vec<Update> {
        let (ready, waiting) = std::mem::take(&mut self.held)
            .into_iter()
            .partition::<Vec<_>, _>(|h| h.generation <= generation);
        self.held = waiting;
        if ready.is_empty() {
            return vec![];
        }
        for held in ready {
            let usable = self.links.get(&held.host).map(|link| {
                link.can_write(&held.op, held.flight.needs_rex)?;
                if let Some((epoch, owner)) = &held.project_scope
                    && (link.epoch != *epoch || link.project_owner.as_ref() != Some(owner))
                {
                    return Err("owner_changed");
                }
                if let Some(epoch) = held.finished_epoch
                    && self.finished_retire_epoch(&held.host) != Some(epoch)
                {
                    return Err("owner_changed");
                }
                if let Some((epoch, owner)) = &held.run_scope {
                    if *epoch != link.run_epoch || self.local_run_owner.as_ref() != Some(owner) {
                        return Err("owner_changed");
                    }
                    link.can_target(held.params["effort"].as_str().ok_or("invalid_params")?)?;
                }
                Ok(())
            });
            match (written, usable) {
                (true, Some(Ok(()))) => self.send(&held.host, &held.op, &held.params, held.flight),
                // Never dispatched, so it is known not to have run.
                (true, _) => self.update(&held.flight.submission, |e| {
                    e.state = State::Refused("unavailable".into())
                }),
                (false, _) => self.update(&held.flight.submission, |e| {
                    e.state = State::Refused("journal_failed".into())
                }),
            }
        }
        vec![Update::Submissions]
    }

    /// Whether [`Reads::submit`] would dispatch `op` to `host` now, and if not, why.
    pub fn writable(&self, host: &str, op: &str) -> Result<(), &'static str> {
        if host != "local" && recovery::provisioning(op) && op != OPEN_LEAD {
            return Err("local_only");
        }
        let (_, needs_rex) = recovery::operation(op).ok_or("not_a_write")?;
        self.journal.as_ref().ok_or("no_journal")?;
        self.links
            .get(host)
            .ok_or("unknown_host")?
            .can_write(op, needs_rex)
    }

    /// Whether `host` takes `op` now, for an operation the window runs outside the journal (a
    /// terminal attachment): the same status, dialect and capability checks as a write.
    pub fn usable(&self, host: &str, op: &str, needs_rex: bool) -> Result<(), &'static str> {
        self.links
            .get(host)
            .ok_or("unknown_host")?
            .can_write(op, needs_rex)
    }

    pub fn submissions(&self) -> &[Submission] {
        self.journal.as_ref().map_or(&[], |j| &j.entries)
    }

    /// Journals the write, then queues it for `host` and no other, and returns the submission's
    /// ID, which a receipted write also carries as `requestId`. Only the journaled operations
    /// are accepted. An error means nothing was sent.
    pub fn submit(&mut self, host: &str, op: &str, params: Value) -> Result<String, Rejected> {
        if op == run_window::RUN {
            return Err(Rejected::NotSent("unbound_run"));
        }
        self.submit_scoped(host, op, params, None)
    }

    pub fn run_writable(&self, target: &Target) -> Result<(), &'static str> {
        if target.host != "local" || target.worker.is_none() {
            return Err("local_worker_required");
        }
        self.local_run_owner.as_ref().ok_or("owner_unknown")?;
        self.writable(&target.host, run_window::RUN)?;
        let link = self.links.get(&target.host).ok_or("unknown_host")?;
        link.can_write(run_window::LOOKUP, false)?;
        link.can_target(&target.session)?;
        Ok(())
    }

    pub fn submit_run(
        &mut self,
        target: &Target,
        fence: &str,
        command: &str,
        require_cwd: bool,
    ) -> Result<String, Rejected> {
        self.run_writable(target).map_err(Rejected::NotSent)?;
        let owner = self
            .local_run_owner
            .clone()
            .ok_or(Rejected::NotSent("owner_unknown"))?;
        let block = target
            .worker
            .as_deref()
            .ok_or(Rejected::NotSent("local_worker_required"))?;
        let params = run_window::params(&target.session, block, command, require_cwd);
        if !run_window::valid(&params) || fence.is_empty() || fence.len() > 8192 {
            return Err(Rejected::NotSent("invalid_params"));
        }
        self.submit_scoped(&target.host, run_window::RUN, params, Some((fence, owner)))
    }

    fn submit_scoped(
        &mut self,
        host: &str,
        op: &str,
        mut params: Value,
        run: Option<(&str, String)>,
    ) -> Result<String, Rejected> {
        let not_sent = Rejected::NotSent;
        if recovery::provisioning(op)
            && (params["host"] != host || (host != "local" && op != OPEN_LEAD))
        {
            return Err(not_sent("local_only"));
        }
        let (class, needs_rex) = recovery::operation(op)
            .filter(|(class, _)| *class != Class::Read)
            .ok_or(not_sent("not_a_write"))?;
        recovery::kept(op).ok_or(not_sent("not_journaled"))?;
        let link = self.links.get(host).ok_or(not_sent("unknown_host"))?;
        link.can_write(op, needs_rex).map_err(not_sent)?;
        let project_scope = if host != "local" && op == OPEN_LEAD {
            if !remote_checkout(&params, host) {
                return Err(not_sent("invalid_params"));
            }
            Some((
                link.epoch,
                link.project_owner
                    .clone()
                    .ok_or(not_sent("owner_unknown"))?,
            ))
        } else {
            None
        };
        if let Some(effort) = params["effort"].as_str() {
            link.can_target(effort).map_err(not_sent)?;
        }
        let finished_epoch = if params.get("finishedOnly").is_some() {
            if op != "upkeep.apply"
                || params["finishedOnly"] != true
                || params
                    .as_object()
                    .and_then(recovery::exact_upkeep_resource)
                    .is_none()
            {
                return Err(not_sent("invalid_params"));
            }
            Some(
                self.finished_retire_epoch(host)
                    .ok_or(not_sent("unsupported_operation"))?,
            )
        } else {
            None
        };
        let journal = self.journal.as_mut().ok_or(not_sent("no_journal"))?;
        let fields = params.as_object_mut().ok_or(not_sent("invalid_params"))?;
        fields.remove("requestId");
        if op == "upkeep.apply"
            && (fields.contains_key("block") || fields.contains_key("exactBlock"))
            && recovery::exact_upkeep_resource(fields).is_none()
        {
            return Err(not_sent("invalid_params"));
        }
        let mut inspect = recovery::inspect_fields(op, fields);
        if let Some((_, owner)) = &project_scope {
            inspect["projectOwner"] = owner.clone().into();
        }
        // Electron coalesces the same command for a worker even if its CWD display changes.
        // The owner fingerprint still includes the exact requireCwd value we send.
        let run_dedup = run.as_ref().map(|_| {
            serde_json::json!({
                "effort": params["effort"], "block": params["block"], "command": params["command"],
            })
        });
        let dedup = run_dedup.as_ref().unwrap_or(&params);
        if let Some(open) = journal.entries.iter().position(|e| {
            !e.state.finished()
                && (e.digest == recovery::digest(&e.id, host, op, dedup)
                    || run.as_ref().is_some_and(|(fence, _)| {
                        e.op == run_window::RUN
                            && e.host == host
                            && e.params["effort"] == params["effort"]
                            && e.params["block"] == params["block"]
                            && e.params["fence"] == *fence
                    })
                    // One verdict per work round, whichever it was: a second waits for the first.
                    || (recovery::verdict(op)
                        && recovery::verdict(&e.op)
                        && e.host == host
                        && ["effort", "block", "expectedRound"]
                            .iter()
                            .all(|field| e.params[field] == inspect[field]))
                    // One answer per approval request, whichever it was.
                    || (op == APPROVE
                        && e.op == op
                        && e.host == host
                        && ["effort", "block", "approvalId"]
                            .iter()
                            .all(|field| e.params[field] == inspect[field]))
                    // One effort takes one unresolved cleanup or project assignment at a time.
                    || (matches!(op, "upkeep.apply" | recovery::ASSIGN_PROJECT)
                        && e.op == op
                        && e.host == host
                        && inspect["effort"].is_string()
                        && e.params["effort"] == inspect["effort"])
                    // One owner project, whichever of its folders was chosen, or one effort
                    // name: a second request would ask for a replacement while the first is
                    // unconfirmed. A re-addressed peer does not make it another project.
                    || (op == OPEN_LEAD
                        && e.op == op
                        && e.host == host
                        && inspect["expectedProject"].is_string()
                        && e.params["expectedProject"] == inspect["expectedProject"])
                    || (op == "effort.create"
                        && e.op == op
                        && e.host == host
                        && matches!(
                            (e.params["name"].as_str(), inspect["name"].as_str()),
                            (Some(a), Some(b)) if effort_key(a) == effort_key(b)
                        )))
        }) {
            let id = journal.entries[open].id.clone();
            // An entry from before the project was journaled: the same inputs identify it.
            if op == OPEN_LEAD
                && inspect["expectedProject"].is_string()
                && journal.entries[open].params["expectedProject"].is_null()
            {
                journal.entries[open].params["expectedProject"] =
                    inspect["expectedProject"].clone();
                let _ = journal.persist();
            }
            return Err(Rejected::Unconfirmed(id));
        }
        let id = recovery::new_id().map_err(|_| not_sent("journal_failed"))?;
        let run_scope = run.map(|(fence, owner)| {
            inspect["fence"] = fence.into();
            inspect["owner"] = owner.clone().into();
            inspect["fingerprint"] = run_window::fingerprint(&params, &id).into();
            (link.run_epoch, owner)
        });
        journal.entries.push(Submission {
            id: id.clone(),
            host: host.into(),
            op: op.into(),
            params: inspect,
            digest: recovery::digest(&id, host, op, dedup),
            evidence: None,
            state: State::Sending,
        });
        let persisted = journal.persist();
        if let Persisted::Done(Err(_)) = persisted {
            journal.entries.pop();
            return Err(not_sent("journal_failed"));
        }
        if class == Class::ReceiptedWrite {
            params["requestId"] = id.clone().into();
        }
        let flight = Flight {
            submission: id.clone(),
            needs_rex,
            kind: Kind::Write { repeat: false },
        };
        match persisted {
            Persisted::Pending(generation) => self.held.push(Held {
                generation,
                host: host.into(),
                op: op.into(),
                params,
                flight,
                run_scope,
                project_scope,
                finished_epoch,
            }),
            Persisted::Done(_) => self.send(host, op, &params, flight),
        }
        Ok(id)
    }

    /// A write still waiting for its journal receipt has not been dispatched. An ambiguous
    /// owner scope invalidates it immediately, even if the owner recovers before the save.
    pub(super) fn refuse_ambiguous_held(
        &mut self,
        host: &str,
        blocked: &std::collections::HashSet<String>,
    ) -> bool {
        let (refused, waiting): (Vec<_>, Vec<_>) = std::mem::take(&mut self.held)
            .into_iter()
            .partition(|held| {
                held.host == host
                    && held.params["effort"]
                        .as_str()
                        .is_some_and(|effort| blocked.contains(effort))
            });
        self.held = waiting;
        let changed = !refused.is_empty();
        for held in refused {
            self.update(&held.flight.submission, |e| {
                e.state = State::Refused("ambiguous_session".into())
            });
        }
        changed
    }

    fn receipt_target(
        &self,
        id: &str,
    ) -> Result<(String, &'static str, Value, bool), &'static str> {
        let entry = self.submission(id)?;
        if entry.state.finished() || matches!(entry.state, State::Sending | State::Checking) {
            return Err("not_recoverable");
        }
        let (lookup, params) = recovery::receipt_query(entry).ok_or("no_receipt")?;
        let host = entry.host.clone();
        let needs_rex = recovery::operation(lookup).is_some_and(|(_, rex)| rex);
        let link = self.links.get(&host).ok_or("unknown_host")?;
        link.can_write(lookup, needs_rex)?;
        if lookup == "provisioning.lookup"
            && host != "local"
            && (entry.op != OPEN_LEAD
                || link.project_owner.is_none()
                || link.project_owner.as_deref() != entry.params["projectOwner"].as_str())
        {
            return Err("owner_changed");
        }
        if lookup == run_window::LOOKUP {
            link.can_target(params["effort"].as_str().ok_or("invalid_params")?)?;
            if self.local_run_owner.as_deref() != entry.params["owner"].as_str()
                || entry.params["owner"].as_str().is_none()
            {
                return Err("owner_changed");
            }
        }
        Ok((host, lookup, params, needs_rex))
    }

    pub fn can_check_receipt(&self, id: &str) -> bool {
        self.receipt_target(id).is_ok()
    }

    /// Looks the receipt up on the submission's own host. Sends no write.
    pub fn check_receipt(&mut self, id: &str) -> Result<(), &'static str> {
        let (host, lookup, params, needs_rex) = self.receipt_target(id)?;
        self.update(id, |e| {
            e.state = State::Checking;
            // An earlier lookup's error says nothing once this one is lost.
            e.evidence.take_if(|said| recovery::lookup_failed(said));
        });
        let flight = Flight {
            submission: id.into(),
            needs_rex,
            kind: Kind::Lookup,
        };
        self.send(&host, lookup, &params, flight);
        Ok(())
    }

    /// The operator checked the original target and entered the input again: send it only if it
    /// is exactly what was first sent. The journal cannot supply it.
    pub fn confirm_repeat(&mut self, id: &str, mut params: Value) -> Result<(), &'static str> {
        let entry = self.submission(id)?;
        if entry.state != State::ConfirmRepeat {
            return Err("not_repeatable");
        }
        let (host, op) = (entry.host.clone(), entry.op.clone());
        params
            .as_object_mut()
            .ok_or("invalid_params")?
            .remove("requestId");
        if recovery::digest(id, &host, &op, &params) != entry.digest {
            return Err("input_changed");
        }
        let (class, needs_rex) = recovery::operation(&op).ok_or("not_repeatable")?;
        let link = self.links.get(&host).ok_or("unknown_host")?;
        link.can_write(&op, needs_rex)?;
        if let Some(effort) = params["effort"].as_str() {
            link.can_target(effort)?;
        }
        if class == Class::ReceiptedWrite {
            params["requestId"] = id.into();
        }
        self.update(id, |e| e.state = State::Sending);
        let flight = Flight {
            submission: id.into(),
            needs_rex,
            kind: Kind::Write { repeat: true },
        };
        self.send(&host, &op, &params, flight);
        Ok(())
    }

    /// Forgets a submission the operator has inspected. One in flight stays.
    pub fn dismiss(&mut self, id: &str) -> Result<(), &'static str> {
        if matches!(self.submission(id)?.state, State::Sending | State::Checking) {
            return Err("in_flight");
        }
        let journal = self.journal.as_mut().ok_or("no_journal")?;
        let at = journal.entries.iter().position(|e| e.id == id);
        let entry = journal.entries.remove(at.ok_or("unknown_submission")?);
        // A background save that fails later leaves the record on disk, which reloads as
        // unconfirmed: the cautious side.
        if let Persisted::Done(Err(_)) = journal.persist() {
            journal.entries.push(entry);
            return Err("journal_failed");
        }
        Ok(())
    }

    fn submission(&self, id: &str) -> Result<&Submission, &'static str> {
        self.submissions()
            .iter()
            .find(|e| e.id == id)
            .ok_or("unknown_submission")
    }

    fn entry(&mut self, id: &str) -> Option<&mut Submission> {
        self.journal
            .as_mut()?
            .entries
            .iter_mut()
            .find(|e| e.id == id)
    }

    fn update(&mut self, id: &str, change: impl FnOnce(&mut Submission)) {
        let Some(journal) = self.journal.as_mut() else {
            return;
        };
        if let Some(entry) = journal.entries.iter_mut().find(|e| e.id == id) {
            change(entry);
            // A failed save leaves the older entry on disk, which reloads as unconfirmed.
            let _ = journal.persist();
        }
    }

    fn send(&mut self, host: &str, op: &str, params: &Value, flight: Flight) {
        let link = self.links.get_mut(host).expect("caller found the host");
        link.last_id += 1;
        let frame = link.frame(link.last_id, op, params);
        link.writes.insert(link.last_id, flight);
        self.outgoing.push((host.into(), frame.to_string()));
    }

    /// True when the frame answered, or reported progress on, a write or a lookup.
    pub(super) fn write_frame(&mut self, host: &str, id: u64, frame: &Value) -> bool {
        let Some(link) = self.links.get_mut(host) else {
            return false;
        };
        if !link.writes.contains_key(&id) {
            return false;
        }
        let code = frame["code"].as_str();
        let result = frame.get("result");
        if code.is_none() && result.is_none() {
            if let Some(progress) = frame.get("progress") {
                let submission = link.writes[&id].submission.clone();
                // Nothing durable changes, so the journal is not rewritten.
                if let Some(entry) = self.entry(&submission) {
                    entry.evidence = Some(progress.clone());
                }
            }
            return true;
        }
        let Some(flight) = link.writes.remove(&id) else {
            return true;
        };
        let send_refusals = link.send_refusals;
        let mut approval = false;
        self.update(&flight.submission, |entry| {
            approval = entry.op == APPROVE;
            let state = match (&flight.kind, code) {
                (Kind::Write { .. }, None) => {
                    recovery::answered(entry, result.unwrap_or(&Value::Null))
                }
                // These codes say the command never started. After a repeat, the first
                // dispatch may still have run.
                (
                    Kind::Write { repeat: false },
                    Some(
                        code @ ("busy"
                        | "invalid_request"
                        | "unsupported_operation"
                        | "unsupported_version"),
                    ),
                ) => State::Refused(code.into()),
                // This owner fails a send only before anything reached the worker; it answers
                // `unknown` for any other doubt. An owner that does not say so stays unconfirmed.
                (Kind::Write { repeat: false }, Some(code @ "operation_failed"))
                    if send_refusals && entry.op == "block.send" =>
                {
                    State::Refused(code.into())
                }
                (Kind::Write { .. }, Some(_)) => recovery::lost(entry),
                (Kind::Lookup, None) => recovery::looked_up(entry, result.unwrap_or(&Value::Null)),
                (Kind::Lookup, Some("unsupported_operation" | "unsupported_version")) => {
                    State::InspectTarget
                }
                (Kind::Lookup, Some(_)) => State::CheckReceipt,
            };
            if matches!(state, State::Refused(_)) {
                entry.evidence = frame.get("error").cloned();
            } else if !state.finished() {
                let failed = matches!(flight.kind, Kind::Lookup)
                    .then_some(code)
                    .flatten();
                let before = entry.evidence.take();
                entry.evidence = match (failed, before) {
                    // Only another receipt takes back that it is still running.
                    (Some(_), Some(said)) if recovery::running(entry, &said) => Some(said),
                    (Some(code), _) => recovery::lookup_error(code),
                    (None, before) => result.or_else(|| frame.get("error")).cloned().or(before),
                };
            }
            entry.state = state;
        });
        if approval {
            self.live.changed(); // Whatever the answer says, the request may be gone or another now.
        }
        true
    }

    /// A saved connection was removed or replaced before these writes could leave the client.
    pub(super) fn refuse_undispatched(&mut self, host: &str) -> bool {
        let (retired, held): (Vec<_>, Vec<_>) = std::mem::take(&mut self.held)
            .into_iter()
            .partition(|write| write.host == host);
        self.held = held;
        let refused = !retired.is_empty();
        for write in retired {
            self.update(&write.flight.submission, |entry| {
                entry.state = State::Refused("unavailable".into());
            });
        }
        refused
    }

    /// The host can no longer answer what it was sent. True when something was lost.
    pub(super) fn lose_writes(&mut self, host: &str, only_rex: bool) -> bool {
        let Some(link) = self.links.get_mut(host) else {
            return false;
        };
        let ids: Vec<u64> = link
            .writes
            .iter()
            .filter(|(_, flight)| !only_rex || flight.needs_rex)
            .map(|(id, _)| *id)
            .collect();
        let flights: Vec<Flight> = ids
            .into_iter()
            .filter_map(|id| link.writes.remove(&id))
            .collect();
        let lost = !flights.is_empty();
        for flight in flights {
            self.update(&flight.submission, |entry| {
                entry.state = match flight.kind {
                    Kind::Write { .. } => recovery::lost(entry),
                    Kind::Lookup => State::CheckReceipt,
                };
            });
        }
        lost
    }
}
