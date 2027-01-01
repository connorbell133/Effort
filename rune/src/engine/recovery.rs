//! Engine writes: the durable submission journal and what may follow a lost reply. Mirrors the
//! SDK's `recovery.ts` and the desktop's `setupRequests.ts`; recovery classes come from the
//! operation manifest itself.

use std::fs;
use std::io::{ErrorKind, Read as _, Write as _};
use std::os::unix::fs::OpenOptionsExt as _;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use serde_json::{Map, Value, json};
use sha2::{Digest as _, Sha256};

use super::block_live::APPROVE;
use super::run_window;

const BUDGET: usize = 1024 * 1024;

/// The only writes Rune may make this way, each with the fields kept to inspect it. Every other
/// input is private: the journal holds its digest alone. Anything not listed is refused, which
/// keeps terminal input on its attachment and settings payloads off disk.
const JOURNALED: [(&str, &[&str]); 14] = [
    ("block.send", &["effort", "block"]),
    // Which request was answered, never how.
    (APPROVE, &["effort", "block", "approvalId"]),
    ("burst.create", &["effort", "name"]),
    ("notes.append", &["effort"]),
    ("queue.start", &["effort", "name", "expectedQueueId"]),
    (
        "upkeep.apply",
        &[
            "effort",
            "action",
            "block",
            "exactBlock",
            "expected",
            "finishedOnly",
        ],
    ),
    (
        run_window::RUN,
        &["effort", "block", "fence", "owner", "fingerprint"],
    ),
    ("checkout.action", &["effort", "action", "path", "name"]),
    ("effort.create", &["name"]),
    ("effort.init", &["session"]),
    (ASSIGN_PROJECT, &["effort", "session", "project"]),
    ("project.lead.open", &["projectOwner", "expectedProject"]),
    ("verdict.accept", &VERDICT),
    ("verdict.reject", &VERDICT),
];

pub const ASSIGN_PROJECT: &str = "effort.project.assign";

/// Which report a verdict judged. What was missing stays out of the journal.
const VERDICT: [&str; 4] = ["effort", "block", "expectedRound", "expectedDone"];

pub(super) fn verdict(op: &str) -> bool {
    matches!(op, "verdict.accept" | "verdict.reject")
}

pub fn provisioning(op: &str) -> bool {
    matches!(
        op,
        "effort.create" | "effort.init" | ASSIGN_PROJECT | "project.lead.open"
    )
}

pub(super) fn kept(op: &str) -> Option<&'static [&'static str]> {
    JOURNALED
        .iter()
        .find(|(name, _)| *name == op)
        .map(|(_, fields)| *fields)
}

/// Exact retirement's owner preview always returns one SHA-256 resource and fingerprint.
/// Retain that selection so the journal can verify the returned outcome after dispatch.
pub(crate) fn exact_upkeep_resource(params: &Map<String, Value>) -> Option<&str> {
    if params.get("action")?.as_str()? != "retire"
        || !params.get("exactBlock")?.as_bool()?
        || !super::valid_block_id(params.get("block")?.as_str()?)
        || params
            .get("finishedOnly")
            .is_some_and(|value| value != true)
    {
        return None;
    }
    let [resource] = params.get("expected")?.as_array()?.as_slice() else {
        return None;
    };
    let id = resource["id"].as_str()?;
    let fingerprint = resource["fingerprint"].as_str()?;
    if resource.as_object()?.len() != 2
        || !super::valid_fingerprint(id)
        || !super::valid_fingerprint(fingerprint)
    {
        return None;
    }
    Some(id)
}

pub(super) fn inspect_fields(op: &str, params: &Map<String, Value>) -> Value {
    let fields = kept(op).unwrap_or_default();
    let retain_exact = op == "upkeep.apply" && exact_upkeep_resource(params).is_some();
    Value::Object(
        fields
            .iter()
            .filter_map(|&f| {
                if op == "checkout.action"
                    && f == "name"
                    && params.get("action").and_then(Value::as_str) != Some("fork")
                {
                    return None;
                }
                let value = params.get(f)?;
                if op == "upkeep.apply"
                    && matches!(f, "block" | "exactBlock" | "expected" | "finishedOnly")
                {
                    return retain_exact.then(|| (f.to_owned(), value.clone()));
                }
                (value.is_string()
                    || (f == "expectedRound" && value.is_u64())
                    || (f == "approvalId" && value.is_i64()))
                .then(|| (f.to_owned(), value.clone()))
            })
            .collect(),
    )
}

/// Binds the exact inputs to one submission on one host without storing them. Salted by the ID,
/// so equal inputs do not show as equal on disk. An approval's decision is left out: it is one of
/// three, so a digest over it would tell which.
pub(super) fn digest(id: &str, host: &str, op: &str, params: &Value) -> String {
    fn sorted(value: &Value) -> Value {
        match value {
            Value::Object(map) => {
                let mut keys: Vec<_> = map.keys().collect();
                keys.sort();
                keys.into_iter()
                    .map(|k| json!([k, sorted(&map[k])]))
                    .collect()
            }
            Value::Array(items) => json!(["array", items.iter().map(sorted).collect::<Vec<_>>()]),
            other => other.clone(),
        }
    }
    let mut params = params.clone();
    if op == APPROVE
        && let Some(fields) = params.as_object_mut()
    {
        fields.remove("decision");
    }
    let input = json!([id, host, op, sorted(&params)]).to_string();
    Sha256::digest(input)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

static MANIFEST: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../engine/protocol/operations-v1.json"))
        .expect("the checked-in manifest is JSON")
});

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Class {
    Read,
    IdempotentWrite,
    ReceiptedWrite,
    ExternalEffectUncertain,
    LongRunning,
}

/// `(class, needs Rex)`, or nothing for an operation the manifest does not name.
pub fn operation(op: &str) -> Option<(Class, bool)> {
    let entry = &MANIFEST[op];
    let class = match entry["recovery"].as_str()? {
        "read" => Class::Read,
        "idempotent-write" => Class::IdempotentWrite,
        "receipted-write" => Class::ReceiptedWrite,
        "external-effect-uncertain" => Class::ExternalEffectUncertain,
        "long-running" => Class::LongRunning,
        _ => return None,
    };
    Some((class, entry["needsRex"] == true))
}

/// What the operator may do next with one submission.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum State {
    /// Dispatched; its reply has not arrived.
    Sending,
    /// A receipt lookup is in flight.
    Checking,
    /// Lost; look its receipt up on the original host.
    CheckReceipt,
    /// The receipt says it is still running.
    Pending,
    /// The owner holds no receipt. That is not proof it never ran.
    Missing,
    /// Lost; the same request may be repeated once the operator confirms its scope and enters
    /// the same input again.
    ConfirmRepeat,
    /// Lost, or the outcome is unknown: inspect the original target.
    InspectTarget,
    /// Lost while long-running: inspect its progress and resources.
    InspectStatus,
    /// The engine's recorded outcome, which may itself be a failure.
    Settled(Value),
    /// The owner refused the first dispatch without running it.
    Refused(String),
}

impl State {
    pub fn finished(&self) -> bool {
        matches!(self, Self::Settled(_) | Self::Refused(_))
    }
}

/// One durable write: its host, its operation and the identity of its exact inputs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Submission {
    pub id: String,
    pub host: String,
    pub op: String,
    /// The inspect fields only.
    pub params: Value,
    pub digest: String,
    /// The latest launch progress, or the reply or receipt that left this unsettled. Held in
    /// memory only: replies can quote private input.
    pub evidence: Option<Value>,
    pub state: State,
}

impl Submission {
    /// The owner's own words on a write that failed, as one sentence. For display only: what a
    /// failure means comes from its code, never from this text.
    pub fn reason(&self) -> Option<String> {
        let evidence = self.evidence.as_ref()?;
        // An error is its text; an answer that settles nothing carries it as `message`.
        sentence(evidence.as_str().or(evidence["message"].as_str())?)
    }
}

/// An owner's words as one sentence, if it gave any.
pub(super) fn sentence(said: &str) -> Option<String> {
    let said = said.trim();
    let end = if said.ends_with(['.', '!', '?']) {
        ""
    } else {
        "."
    };
    (!said.is_empty()).then(|| format!("{said}{end}"))
}

/// Why nothing was dispatched.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Rejected {
    NotSent(&'static str),
    /// The same write is already unconfirmed; recover or dismiss that one first.
    Unconfirmed(String),
}

/// The lookup that reads an operation's receipt, where the engine keeps one.
pub(super) fn receipt_query(submission: &Submission) -> Option<(&'static str, Value)> {
    if provisioning(&submission.op) {
        return Some(("provisioning.lookup", json!({"requestId": submission.id})));
    }
    let effort = &submission.params["effort"];
    if submission.op == run_window::RUN {
        let fingerprint = &submission.params["fingerprint"];
        return (submission.host == "local"
            && effort.is_string()
            && run_window::valid_fingerprint(fingerprint))
        .then(|| {
            (
                run_window::LOOKUP,
                json!({
                    "effort": effort, "requestId": submission.id, "fingerprint": fingerprint,
                }),
            )
        });
    }
    (submission.op == "burst.create" && effort.is_string()).then(|| {
        (
            "operation.lookup",
            json!({"effort": effort, "requestId": submission.id}),
        )
    })
}

/// Where a dispatched write stands once its reply is gone.
pub(super) fn lost(submission: &Submission) -> State {
    match operation(&submission.op).map(|(class, _)| class) {
        Some(Class::LongRunning) => State::InspectStatus,
        _ if receipt_query(submission).is_some() => State::CheckReceipt,
        _ if submission.op == "notes.append" => State::ConfirmRepeat,
        _ => State::InspectTarget,
    }
}

/// What the write's own reply says happened.
pub(super) fn answered(submission: &Submission, result: &Value) -> State {
    if provisioning(&submission.op) {
        return provisioning_receipt(submission, result);
    }
    let done = match submission.op.as_str() {
        "burst.create" => return receipt_phase(submission, result, result),
        run_window::RUN => {
            return if run_window::output_block(result).is_some() {
                State::Settled(result.clone())
            } else {
                lost(submission)
            };
        }
        "block.send" => result["status"] == "delivered",
        // `applied: false` is an outcome too: that request was no longer open, so nothing was sent.
        APPROVE => result["status"] == "done" && result["value"]["applied"].is_boolean(),
        "notes.append" => result.is_array(),
        "queue.start" => result.is_string(),
        // `verdictCommand` answers with what it recorded: "accepted NAME" or "rejected NAME: …".
        "verdict.accept" => result.as_str().is_some_and(|t| t.starts_with("accepted ")),
        "verdict.reject" => result.as_str().is_some_and(|t| t.starts_with("rejected ")),
        // Exact retirement can settle only the one owner resource the original preview selected.
        "upkeep.apply" if submission.params["exactBlock"] == true => {
            let expected = submission
                .params
                .as_object()
                .and_then(exact_upkeep_resource);
            let resource = result["resources"].as_array().and_then(|resources| {
                let [resource] = resources.as_slice() else {
                    return None;
                };
                Some(resource)
            });
            let valid = result["lines"]
                .as_array()
                .is_some_and(|lines| lines.iter().all(Value::is_string))
                && expected.is_some()
                && resource.is_some_and(|resource| {
                    resource["id"].as_str() == expected
                        && resource["label"].is_string()
                        && matches!(
                            resource["status"].as_str(),
                            Some("applied" | "stale" | "kept" | "failed")
                        )
                });
            if !valid {
                return State::InspectStatus;
            }
            true
        }
        // Its per-resource statuses are the outcome, applied or not.
        "upkeep.apply" => result["lines"].is_array() && result["resources"].is_array(),
        "checkout.action" => {
            let checked_path = if submission.params["action"] == "fork" {
                // Fork returns the new checkout, not the selected source. The owner receipt
                // carries the original parent plus its recorded exact name and new path.
                let source = submission.params["path"].as_str();
                let name = submission.params["name"].as_str();
                let destination = result["path"]
                    .as_str()
                    .filter(|path| path.starts_with('/') && !path.contains('\0'));
                source.is_some()
                    && name.is_some()
                    && destination.is_some()
                    && destination != source
                    && result["parent"] == submission.params["path"]
                    && result["output"]["parent"] == submission.params["path"]
                    && result["output"]["name"] == submission.params["name"]
                    && result["output"]["path"] == result["path"]
                    && result["exitCode"].as_u64() == Some(0)
                    && result["conflicts"].as_array().is_some_and(Vec::is_empty)
            } else {
                result["path"] == submission.params["path"]
            };
            let exact = result["command"] == submission.params["action"]
                && checked_path
                && matches!(result["exitCode"].as_u64(), Some(0 | 1))
                && result["text"].is_string()
                && result["conflicts"]
                    .as_array()
                    .is_some_and(|items| items.iter().all(Value::is_string));
            return if exact {
                State::Settled(result.clone())
            } else {
                State::InspectStatus
            };
        }
        _ => false,
    };
    if done {
        State::Settled(result.clone())
    } else {
        State::InspectTarget
    }
}

/// An owner's error in answer to a lookup, held as evidence. `None` when the code says that the
/// owner was not ready or never had the question, which tells nothing about the submission.
pub(super) fn lookup_error(code: &str) -> Option<Value> {
    matches!(code, "operation_failed" | "host_failed" | "invalid_request")
        .then(|| json!({"lookupError": code}))
}

/// The connected owner answered the last lookup with an error instead of a receipt.
pub fn lookup_failed(evidence: &Value) -> bool {
    evidence["lookupError"].is_string()
}

/// The owner's own receipt last said that this submission is still running.
pub fn running(submission: &Submission, evidence: &Value) -> bool {
    evidence["phase"] == "in_progress" && evidence["requestId"] == submission.id.as_str()
}

/// What a looked-up receipt says. Anything that is not this submission's is never trusted.
pub(super) fn looked_up(submission: &Submission, receipt: &Value) -> State {
    if receipt.is_null() {
        return State::Missing;
    }
    if provisioning(&submission.op) {
        return provisioning_receipt(submission, receipt);
    }
    let result = &receipt["result"];
    if submission.op == run_window::RUN {
        if receipt.as_object().is_none_or(|fields| fields.len() != 6)
            || receipt["operation"] != run_window::RUN
            || receipt["host"] != submission.params["owner"]
            || receipt["effort"] != submission.params["effort"]
            || receipt["requestId"] != submission.id
            || receipt["fingerprint"] != submission.params["fingerprint"]
        {
            return State::CheckReceipt;
        }
        return if result["status"] == "pending"
            && result.as_object().is_some_and(|fields| fields.len() == 1)
        {
            State::Pending
        } else if run_window::output_block(result).is_some() {
            State::Settled(result.clone())
        } else {
            State::CheckReceipt
        };
    }
    if receipt["operation"] != "burst.create" || result["requestId"] != submission.id.as_str() {
        return State::InspectTarget;
    }
    receipt_phase(submission, result, receipt)
}

fn provisioning_receipt(submission: &Submission, receipt: &Value) -> State {
    if receipt["requestId"] != submission.id || receipt["operation"] != submission.op {
        return State::InspectTarget;
    }
    match receipt["phase"].as_str() {
        Some("in_progress") => State::Pending,
        Some("failed") if receipt["message"].is_string() => State::Settled(receipt.clone()),
        Some("complete")
            if receipt["effort"]["host"] == submission.host
                && (submission.host == "local"
                    || receipt["effort"]["orchestrator"]
                        .as_str()
                        .is_some_and(super::valid_block_id))
                && receipt["effort"]["name"]
                    .as_str()
                    .is_some_and(|name| !name.is_empty())
                // An assignment settles only for the effort and project this request named.
                && (submission.op != ASSIGN_PROJECT
                    || (receipt["effort"]["name"] == submission.params["effort"]
                        && receipt["effort"]["project"]["key"] == submission.params["project"])) =>
        {
            State::Settled(receipt.clone())
        }
        Some("uncertain") => State::CheckReceipt,
        _ => State::InspectTarget,
    }
}

fn receipt_phase(submission: &Submission, result: &Value, receipt: &Value) -> State {
    let ours = result["requestId"] == submission.id.as_str()
        && result["effort"] == submission.params["effort"];
    match result["phase"].as_str() {
        _ if !ours => State::InspectTarget,
        Some("in_progress" | "starting" | "queued") => State::Pending,
        Some("started" | "failed") => State::Settled(receipt.clone()),
        _ => State::InspectTarget,
    }
}

/// Unfinished submissions, rewritten atomically before and after every change. One owner at a
/// time: a second would overwrite the first one's records.
pub(super) struct Journal {
    path: PathBuf,
    /// Advisory lock on the sibling `.lock` file, released on drop or process death. The journal
    /// itself is replaced by rename, so a lock on it would not survive the first save.
    _lock: JournalLock,
    pub entries: Vec<Submission>,
    store: Store,
    /// The last snapshot handed to the store.
    generation: u64,
}

/// Writes a snapshot of the journal to disk.
pub type Write = Box<dyn Fn(&Path, &[u8]) -> std::io::Result<()> + Send>;

/// Where [`Journal::persist`] writes. `Now` writes on the caller's thread; `Background` hands the
/// snapshot to one writer thread, which writes them in order (only the latest of a backlog,
/// since each holds every unfinished entry) and reports each generation it made durable.
pub enum Store {
    /// For [`Reads`](super::Reads) used directly, as `tests/recovery.rs` does.
    #[allow(dead_code)]
    Now,
    Background(std::sync::mpsc::Sender<(u64, Vec<u8>)>),
}

/// What [`Journal::persist`] did with the snapshot.
pub(super) enum Persisted {
    Done(std::io::Result<()>),
    /// Durable once the store reports this generation.
    Pending(u64),
}

impl Store {
    /// `write` runs on the writer thread for `path`; `done(generation, written)` after each
    /// write, whose generation also covers the older snapshots it superseded.
    pub fn background(
        path: PathBuf,
        write: Write,
        done: impl Fn(u64, bool) + Send + 'static,
    ) -> Self {
        let (send, snapshots) = std::sync::mpsc::channel::<(u64, Vec<u8>)>();
        std::thread::spawn(move || {
            while let Ok(mut next) = snapshots.recv() {
                while let Ok(newer) = snapshots.try_recv() {
                    next = newer;
                }
                done(next.0, write(&path, &next.1).is_ok());
            }
        });
        Store::Background(send)
    }
}

/// Replaces the journal atomically: a new 0600 file, synced, renamed over the old one.
pub fn write_atomic(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension(new_id()?);
    let written = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)
        .and_then(|mut file| {
            file.write_all(data)?;
            file.sync_all()
        })
        .and_then(|()| fs::rename(&tmp, path));
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    written
}

impl Journal {
    /// Fails on a file it cannot trust, so no write is made that could not be recovered.
    pub fn open(path: PathBuf, store: Store) -> Result<Self, String> {
        let lock = lock(&path, matches!(store, Store::Now))?;
        let mut entries = vec![];
        match fs::read(&path) {
            Ok(bytes) if bytes.len() <= BUDGET => {
                let records: Vec<Value> = serde_json::from_slice(&bytes)
                    .map_err(|e| format!("invalid recovery journal: {e}"))?;
                for record in records {
                    let field = |name: &str| record[name].as_str().map(str::to_owned);
                    let (Some(id), Some(host), Some(op), Some(digest)) =
                        (field("id"), field("host"), field("op"), field("digest"))
                    else {
                        return Err("invalid recovery journal entry".into());
                    };
                    let params = record["params"]
                        .as_object()
                        .filter(|_| kept(&op).is_some())
                        .map(|fields| (inspect_fields(&op, fields), fields.len()))
                        .filter(|(kept, len)| kept.as_object().is_some_and(|k| k.len() == *len))
                        .ok_or("invalid recovery journal entry")?
                        .0;
                    let mut entry = Submission {
                        id,
                        host,
                        op,
                        params,
                        digest,
                        evidence: None,
                        state: State::Sending,
                    };
                    entry.state = lost(&entry);
                    entries.push(entry);
                }
            }
            Ok(_) => return Err("the recovery journal is too large".into()),
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(format!("could not read the recovery journal: {e}")),
        }
        Ok(Self {
            path,
            _lock: lock,
            entries,
            store,
            generation: 0,
        })
    }

    /// Snapshots the unfinished entries. An oversized journal is refused here, at once.
    pub fn persist(&mut self) -> Persisted {
        let records: Vec<Value> = self
            .entries
            .iter()
            .filter(|e| !e.state.finished())
            .map(|e| {
                json!({"id": e.id, "host": e.host, "op": e.op, "params": e.params,
                       "digest": e.digest})
            })
            .collect();
        let data = match serde_json::to_vec(&records) {
            Ok(data) if data.len() <= BUDGET => data,
            Ok(_) => {
                return Persisted::Done(Err(std::io::Error::other(
                    "too many unconfirmed requests",
                )));
            }
            Err(e) => return Persisted::Done(Err(e.into())),
        };
        self.generation += 1;
        match &self.store {
            Store::Now => Persisted::Done(write_atomic(&self.path, &data)),
            Store::Background(writer) => match writer.send((self.generation, data)) {
                Ok(()) => Persisted::Pending(self.generation),
                Err(_) => Persisted::Done(Err(std::io::Error::other("journal writer stopped"))),
            },
        }
    }
}

struct JournalLock {
    file: fs::File,
    synchronous: bool,
}

impl Drop for JournalLock {
    fn drop(&mut self) {
        // A concurrent fork can keep a descriptor alive until exec. Synchronous owners have
        // finished writing when they drop, so release their lock even while that copy is open.
        if self.synchronous {
            let _ = self.file.unlock();
        }
    }
}

fn lock(journal: &Path, synchronous: bool) -> Result<JournalLock, String> {
    let failed = |e| format!("could not lock the recovery journal: {e}");
    if let Some(parent) = journal.parent() {
        fs::create_dir_all(parent).map_err(failed)?;
    }
    let mut path = journal.as_os_str().to_owned();
    path.push(".lock");
    let file = fs::OpenOptions::new()
        .append(true)
        .create(true)
        .mode(0o600)
        .open(path)
        .map_err(failed)?;
    file.try_lock().map_err(|e| match e {
        fs::TryLockError::WouldBlock => {
            "another Effort window owns the recovery journal".to_owned()
        }
        fs::TryLockError::Error(e) => failed(e),
    })?;
    Ok(JournalLock { file, synchronous })
}

fn request_random() -> std::io::Result<u128> {
    let mut bytes = [0u8; 16];
    fs::File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    Ok(u128::from_ne_bytes(bytes))
}

/// Unique across restarts, and within the engine's request ID pattern.
pub(super) fn new_id() -> std::io::Result<String> {
    Ok(format!("rune-{:032x}", request_random()?))
}

pub fn connection_request_id() -> std::io::Result<String> {
    let value = request_random()?;
    Ok(format!(
        "{:08x}-{:04x}-{:04x}-{:04x}-{:012x}",
        value >> 96,
        (value >> 80) & 0xffff,
        ((value >> 64) & 0x0fff) | 0x4000,
        ((value >> 48) & 0x3fff) | 0x8000,
        value & 0xffff_ffff_ffff,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_synchronous_journal_releases_ownership_even_with_an_inherited_descriptor() {
        let dir = std::env::temp_dir().join(new_id().unwrap());
        let path = dir.join("requests.json");
        let journal = Journal::open(path.clone(), Store::Now).unwrap();
        // A fork can keep the same open file description alive until the child execs.
        let inherited = journal._lock.file.try_clone().unwrap();
        let while_owned = Journal::open(path.clone(), Store::Now).map(drop);
        drop(journal);
        let after_drop = Journal::open(path, Store::Now).map(drop);
        drop(inherited);
        fs::remove_dir_all(dir).unwrap();

        assert!(while_owned.is_err());
        assert_eq!(after_drop, Ok(()));
    }
}
