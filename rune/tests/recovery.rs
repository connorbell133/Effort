//! Failure injection for engine writes: replies are dropped, delayed and mismatched, the owner
//! restarts, and a new client reloads the journal. Every outgoing line is checked.

#![allow(dead_code)]

#[path = "../src/engine/mod.rs"]
mod engine;
#[path = "../src/model.rs"]
mod model;

use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use engine::recovery::{Class, Rejected, State, operation};
use engine::transport::Client;
use engine::{HostStatus, Reads};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const UP: &str = r#"{"version":1,"engine":"typescript","link":"up"}"#;
const DOWN: &str = r#"{"version":1,"engine":"typescript","link":"down"}"#;
const OPS: [&str; 15] = [
    "terminal.approve",
    "burst.create",
    "operation.lookup",
    "notes.append",
    "block.send",
    "queue.start",
    "settings.set",
    "terminal.key",
    "portfolio",
    "upkeep.apply",
    "window.run",
    "window.run.lookup",
    "checkout.action",
    "verdict.accept",
    "verdict.reject",
];

/// A fresh journal path, removed with its directory when dropped.
struct Journal(PathBuf);

impl Journal {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("rune-journal-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        Self(dir.join("requests.json"))
    }
    fn text(&self) -> String {
        fs::read_to_string(&self.0).unwrap_or_default()
    }
}

impl Drop for Journal {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(self.0.parent().unwrap());
    }
}

fn client(journal: &Journal) -> Reads {
    let mut reads = Reads::new(["local".to_owned(), "studio".to_owned()]);
    reads.use_journal(journal.0.clone()).unwrap();
    connect(&mut reads, "local");
    connect(&mut reads, "studio");
    reads
}

fn connect(reads: &mut Reads, host: &str) {
    reads.line(host, UP);
    let ping = sent(reads).pop().expect("a ping").1;
    let protocol = json!({"version": 1, "operations": OPS});
    reply(
        reads,
        host,
        &ping,
        json!({"runtime": "typescript", "protocol": protocol}),
    );
    sent(reads);
}

fn sent(reads: &mut Reads) -> Vec<(String, Value)> {
    reads
        .take_outgoing()
        .into_iter()
        .map(|(host, line)| (host, serde_json::from_str(&line).unwrap()))
        .collect()
}

/// The single frame just queued.
fn one(reads: &mut Reads) -> (String, Value) {
    let mut frames = sent(reads);
    assert_eq!(frames.len(), 1, "{frames:?}");
    frames.pop().unwrap()
}

fn reply(reads: &mut Reads, host: &str, frame: &Value, result: Value) {
    reads.line(
        host,
        &json!({"version": 1, "id": frame["id"], "result": result}).to_string(),
    );
}

fn refuse(reads: &mut Reads, host: &str, frame: &Value, code: &str) {
    reads.line(
        host,
        &json!({"version": 1, "id": frame["id"], "code": code, "error": "no"}).to_string(),
    );
}

fn state(reads: &Reads, id: &str) -> State {
    reads
        .submissions()
        .iter()
        .find(|e| e.id == id)
        .expect(id)
        .state
        .clone()
}

fn burst() -> Value {
    json!({"effort": "Atlas", "task": "Fix it"})
}

#[test]
fn classes_come_from_the_manifest() {
    assert_eq!(
        operation("block.send"),
        Some((Class::ExternalEffectUncertain, true))
    );
    assert_eq!(
        operation("notes.append"),
        Some((Class::ReceiptedWrite, false))
    );
    assert_eq!(operation("queue.start"), Some((Class::LongRunning, true)));
    assert_eq!(operation("nope"), None);
}

#[test]
fn a_failure_before_dispatch_sends_and_journals_nothing() {
    let journal = Journal::new("pre");
    let mut reads = client(&journal);
    let not_sent = |code| Err(Rejected::NotSent(code));
    assert_eq!(
        reads.submit("nowhere", "burst.create", burst()),
        not_sent("unknown_host")
    );
    assert_eq!(
        reads.submit("local", "portfolio", json!({})),
        not_sent("not_a_write")
    );
    reads.line("local", DOWN);
    assert_eq!(
        reads.submit("local", "burst.create", burst()),
        not_sent("unavailable")
    );
    reads.closed("studio");
    assert_eq!(
        reads.submit("studio", "burst.create", burst()),
        not_sent("unavailable")
    );
    assert!(sent(&mut reads).is_empty());
    assert!(reads.submissions().is_empty() && journal.text().is_empty());

    let mut bare = Reads::new(["local".to_owned()]);
    connect(&mut bare, "local");
    assert_eq!(
        bare.submit("local", "burst.create", burst()),
        not_sent("no_journal")
    );

    // A journal that cannot be trusted or written stops the write before it leaves.
    drop(reads);
    fs::write(&journal.0, "{broken").unwrap();
    assert!(bare.use_journal(journal.0.clone()).is_err());
    assert!(bare.use_journal(journal.0.join("child")).is_err());
    assert!(sent(&mut bare).is_empty());
}

#[test]
fn a_write_without_an_answer_is_never_timed_out() {
    let journal = Journal::new("untimed");
    let mut reads = client(&journal);
    let id = reads.submit("local", "burst.create", burst()).unwrap();
    let (host, frame) = one(&mut reads);
    reads.tick(0.0);
    let (updates, _) = reads.tick(1e6);
    assert!(
        !updates
            .iter()
            .any(|u| matches!(u, engine::Update::Submissions))
    );
    assert_eq!(state(&reads, &id), State::Sending);
    assert!(sent(&mut reads).is_empty(), "nothing is sent again");
    reply(&mut reads, &host, &frame, json!({"status": "succeeded"}));
    assert_ne!(state(&reads, &id), State::Sending, "its late answer counts");
}

#[test]
fn a_lost_launch_is_looked_up_on_its_own_host_after_a_restart() {
    let journal = Journal::new("launch");
    let mut reads = client(&journal);
    let id = reads.submit("studio", "burst.create", burst()).unwrap();
    let (host, frame) = one(&mut reads);
    assert_eq!(host, "studio");
    assert_eq!(frame["params"]["requestId"], id.as_str());
    assert!(journal.text().contains(&id), "journaled before the reply");
    drop(reads);

    // Rune restarts, and the operator is now looking at another host.
    let mut reads = client(&journal);
    assert!(sent(&mut reads).is_empty(), "nothing is replayed");
    let entry = reads.submissions()[0].clone();
    assert_eq!(
        (entry.host.as_str(), entry.op.as_str()),
        ("studio", "burst.create")
    );
    assert_eq!(entry.params, json!({"effort": "Atlas"}));
    assert_eq!(entry.state, State::CheckReceipt);
    assert_eq!(reads.confirm_repeat(&id, burst()), Err("not_repeatable"));
    assert_eq!(
        reads.submit("studio", "burst.create", burst()),
        Err(Rejected::Unconfirmed(id.clone()))
    );
    // The same inputs on another host are a different write.
    let other = reads.submit("local", "burst.create", burst()).unwrap();
    assert_ne!(other, id);
    sent(&mut reads);

    let look = |reads: &mut Reads| {
        reads.check_receipt(&id).unwrap();
        assert_eq!(reads.check_receipt(&id), Err("not_recoverable"));
        let (host, frame) = one(reads);
        assert_eq!(host, "studio");
        assert_eq!(frame["op"], "operation.lookup");
        assert_eq!(frame["params"], json!({"effort": "Atlas", "requestId": id}));
        frame
    };
    let receipt = |phase: &str, request: &str| {
        json!({"operation": "burst.create",
               "result": {"phase": phase, "effort": "Atlas", "requestId": request}})
    };
    let frame = look(&mut reads);
    reply(&mut reads, "studio", &frame, Value::Null);
    assert_eq!(state(&reads, &id), State::Missing);
    let frame = look(&mut reads);
    reply(&mut reads, "studio", &frame, receipt("queued", &id));
    assert_eq!(state(&reads, &id), State::Pending);
    let frame = look(&mut reads);
    reply(
        &mut reads,
        "studio",
        &frame,
        receipt("started", "someone-else"),
    );
    assert_eq!(state(&reads, &id), State::InspectTarget);
    look(&mut reads);
    reads.closed("studio");
    assert_eq!(state(&reads, &id), State::CheckReceipt);
    assert_eq!(reads.check_receipt(&id), Err("unavailable"));
    connect(&mut reads, "studio");
    let frame = look(&mut reads);
    reply(&mut reads, "studio", &frame, receipt("failed", &id));
    assert!(matches!(state(&reads, &id), State::Settled(r) if r["result"]["phase"] == "failed"));
    assert!(
        !journal.text().contains(&id),
        "a recorded outcome is finished"
    );
}

#[test]
fn only_a_confirmed_repeat_with_the_same_input_sends_again() {
    let journal = Journal::new("repeat");
    let mut reads = client(&journal);
    let note = json!({"effort": "Atlas", "text": "Line"});
    let id = reads.submit("local", "notes.append", note.clone()).unwrap();
    let first = one(&mut reads).1;
    drop(reads);

    let mut reads = client(&journal);
    assert!(sent(&mut reads).is_empty(), "nothing is replayed");
    assert_eq!(state(&reads, &id), State::ConfirmRepeat);
    let changed = json!({"effort": "Atlas", "text": "Line two"});
    assert_eq!(reads.confirm_repeat(&id, changed), Err("input_changed"));
    assert!(sent(&mut reads).is_empty());

    reads.confirm_repeat(&id, note.clone()).unwrap();
    assert_eq!(
        reads.confirm_repeat(&id, note.clone()),
        Err("not_repeatable")
    );
    assert_eq!(reads.dismiss(&id), Err("in_flight"));
    let again = one(&mut reads).1;
    assert_eq!(again["params"], first["params"]);
    // A refused repeat says nothing about the first dispatch.
    refuse(&mut reads, "local", &again, "busy");
    assert_eq!(state(&reads, &id), State::ConfirmRepeat);
    reads.confirm_repeat(&id, note).unwrap();
    let again = one(&mut reads).1;
    reply(&mut reads, "local", &again, json!([]));
    assert!(matches!(state(&reads, &id), State::Settled(_)));
}

#[test]
fn private_and_terminal_input_never_reaches_the_journal() {
    const MARKER: &str = "s3cret-marker";
    let journal = Journal::new("private");
    let mut reads = client(&journal);
    for (op, params) in [
        ("terminal.key", json!({"effort": "Atlas", "keys": [MARKER]})),
        ("terminal.answer", json!({"label": MARKER})),
        ("settings.set", json!({"key": "token", "value": MARKER})),
    ] {
        assert_eq!(
            reads.submit("local", op, params),
            Err(Rejected::NotSent("not_journaled")),
            "{op}"
        );
    }
    assert!(sent(&mut reads).is_empty() && journal.text().is_empty());

    for (op, params) in [
        (
            "block.send",
            json!({"effort": "Atlas", "text": MARKER, "binding": {"session": MARKER}}),
        ),
        ("notes.append", json!({"effort": "Atlas", "text": MARKER})),
        ("burst.create", json!({"effort": "Atlas", "task": MARKER})),
        (
            "queue.start",
            json!({"effort": "Atlas", "name": "next", "note": MARKER}),
        ),
        (
            "terminal.approve",
            json!({"effort": "Atlas", "block": "block:a", "approvalId": 5, "decision": MARKER}),
        ),
    ] {
        reads.submit("local", op, params).unwrap();
        let frame = one(&mut reads).1;
        assert!(frame.to_string().contains(MARKER), "{op} sends its input");
        // Whatever the engine quotes back stays in memory.
        let progress = json!({"kind": "progress", "text": MARKER});
        reads.line(
            "local",
            &json!({"version": 1, "id": frame["id"], "progress": progress}).to_string(),
        );
        reply(&mut reads, "local", &frame, json!({"message": MARKER}));
    }
    assert_eq!(reads.submissions().len(), 5);
    assert!(journal.text().contains("digest") && !journal.text().contains(MARKER));

    // Nor can an approval's decision be told from its digest: there are only three to try.
    let mut stored = vec![];
    for decision in ["accept", "acceptForSession", "decline"] {
        let journal = Journal::new(&format!("decision-{decision}"));
        let mut reads = client(&journal);
        let id = reads.submit("local", "terminal.approve", json!({"effort": "Atlas", "block": "block:a", "approvalId": 5, "decision": decision})).unwrap();
        let record = serde_json::from_str::<Value>(&journal.text()).unwrap()[0].take();
        for guess in ["accept", "acceptForSession", "decline"] {
            // As `recovery::digest` binds them: the fields sorted, each with its name.
            let fields = json!([
                ["approvalId", 5],
                ["block", "block:a"],
                ["decision", guess],
                ["effort", "Atlas"]
            ]);
            let input = json!([id, "local", "terminal.approve", fields]).to_string();
            let tried: String = Sha256::digest(input)
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect();
            stored.push(record["digest"] == tried);
        }
    }
    assert!(!stored.contains(&true), "{stored:?}");

    // A journal holding anything else is not trusted.
    drop(reads);
    let records = json!([{"id": "a", "host": "local", "op": "block.send",
                          "digest": "d", "params": {"text": MARKER}}]);
    fs::write(&journal.0, records.to_string()).unwrap();
    assert!(Reads::new([]).use_journal(journal.0.clone()).is_err());
}

#[test]
fn an_approval_takes_one_answer_and_a_lost_reply_never_sends_another() {
    let journal = Journal::new("approval");
    let mut reads = client(&journal);
    let answer = |id: Value, decision: &str| json!({"effort": "Atlas", "block": "block:a", "approvalId": id, "decision": decision});
    let id = reads
        .submit("local", "terminal.approve", answer(5.into(), "accept"))
        .unwrap();
    let frame = one(&mut reads).1;
    assert_eq!(frame["params"]["requestId"], id);
    // The other choice is a second answer to the same request; `"5"` is another request.
    let again = reads.submit("local", "terminal.approve", answer(5.into(), "decline"));
    assert_eq!(again, Err(Rejected::Unconfirmed(id.clone())));
    reads
        .submit("local", "terminal.approve", answer("5".into(), "decline"))
        .unwrap();
    let other = one(&mut reads).1;
    // Not open any more: settled, and nothing is left to confirm.
    reply(
        &mut reads,
        "local",
        &other,
        json!({"status": "done", "value": {"applied": false}}),
    );
    drop(reads);

    // The window closed before the first reply.
    let mut reads = client(&journal);
    assert_eq!(state(&reads, &id), State::InspectTarget);
    assert_eq!(reads.submissions().len(), 1);
    assert_eq!(
        reads.submit("local", "terminal.approve", answer(5.into(), "accept")),
        Err(Rejected::Unconfirmed(id.clone()))
    );
    assert!(sent(&mut reads).is_empty());
    reads.dismiss(&id).unwrap();
    for (result, settled) in [
        (json!({"status": "done", "value": {"applied": true}}), true),
        (json!({"status": "in_progress", "message": "Wait"}), false),
    ] {
        let id = reads
            .submit("local", "terminal.approve", answer(5.into(), "accept"))
            .unwrap();
        let frame = one(&mut reads).1;
        reply(&mut reads, "local", &frame, result);
        assert_eq!(matches!(state(&reads, &id), State::Settled(_)), settled);
        assert_eq!(state(&reads, &id) == State::InspectTarget, !settled);
    }
}

#[test]
fn uncertain_effects_stay_for_inspection_without_a_second_dispatch() {
    let journal = Journal::new("uncertain");
    let mut reads = client(&journal);
    let message = json!({"effort": "Atlas", "block": "block:a", "text": "Go"});
    let id = reads
        .submit("local", "block.send", message.clone())
        .unwrap();
    let frame = one(&mut reads).1;
    assert!(frame["params"].get("requestId").is_none());
    reply(
        &mut reads,
        "local",
        &frame,
        json!({"status": "unknown", "message": "Check"}),
    );
    assert_eq!(state(&reads, &id), State::InspectTarget);
    drop(reads);

    let mut reads = client(&journal);
    assert_eq!(state(&reads, &id), State::InspectTarget);
    assert_eq!(reads.check_receipt(&id), Err("no_receipt"));
    assert_eq!(
        reads.confirm_repeat(&id, message.clone()),
        Err("not_repeatable")
    );
    assert_eq!(
        reads.submit("local", "block.send", message.clone()),
        Err(Rejected::Unconfirmed(id.clone()))
    );
    assert!(sent(&mut reads).is_empty());
    reads.dismiss(&id).unwrap();
    assert!(!journal.text().contains(&id));
    reads.submit("local", "block.send", message).unwrap();
}

#[test]
fn a_refusal_is_final_only_when_the_command_never_started() {
    let journal = Journal::new("refusal");
    let mut reads = client(&journal);
    for (code, expected) in [
        ("busy", State::Refused("busy".into())),
        ("operation_failed", State::InspectTarget),
        // The other hosts' relay: an unconfirmed send, and a refusal of the input itself.
        ("host_failed", State::InspectTarget),
        ("invalid_request", State::Refused("invalid_request".into())),
    ] {
        let id = reads
            .submit("local", "block.send", json!({"text": code}))
            .unwrap();
        let frame = one(&mut reads).1;
        refuse(&mut reads, "local", &frame, code);
        assert_eq!(state(&reads, &id), expected);
    }
}

/// Archive's write: sent once with exactly its expected resources; a reply lost while it ran is
/// inspected, never resent, across a restart too, and the same write is refused until dismissed.
#[test]
fn an_archive_lost_while_it_ran_is_never_sent_again() {
    let journal = Journal::new("archive");
    let mut reads = client(&journal);
    let params = json!({"effort": "Atlas", "action": "close",
        "expected": [{"id": "a".repeat(64), "fingerprint": "1".repeat(64)}]});
    let id = reads
        .submit("local", "upkeep.apply", params.clone())
        .unwrap();
    let frame = one(&mut reads).1;
    assert_eq!(frame["op"], "upkeep.apply");
    assert_eq!(frame["params"], params);
    assert!(sent(&mut reads).is_empty(), "one frame");
    // It does not need Rex: the engine keeps running it while Rex is down.
    reads.line("local", DOWN);
    assert_eq!(state(&reads, &id), State::Sending);
    reads.closed("local");
    assert_eq!(state(&reads, &id), State::InspectStatus);
    // A reply after the loss changes nothing.
    reply(
        &mut reads,
        "local",
        &frame,
        json!({"lines": [], "resources": []}),
    );
    assert_eq!(state(&reads, &id), State::InspectStatus);
    connect(&mut reads, "local");
    assert!(sent(&mut reads).is_empty(), "no replay on reconnect");
    drop(reads);

    let mut reads = client(&journal);
    assert_eq!(state(&reads, &id), State::InspectStatus);
    assert!(sent(&mut reads).is_empty(), "no replay after a restart");
    assert_eq!(
        reads.confirm_repeat(&id, params.clone()),
        Err("not_repeatable")
    );
    assert_eq!(
        reads.submit("local", "upkeep.apply", params.clone()),
        Err(Rejected::Unconfirmed(id.clone()))
    );
    reads.dismiss(&id).unwrap();
    reads.submit("local", "upkeep.apply", params).unwrap();
}

#[test]
fn long_running_work_is_inspected_after_a_loss_and_a_restart() {
    let journal = Journal::new("progress");
    let mut reads = client(&journal);
    let id = reads
        .submit("local", "queue.start", json!({"effort": "Atlas"}))
        .unwrap();
    let frame = one(&mut reads).1;
    let progress = json!({"kind": "progress", "text": "Starting 2 of 3"});
    reads.line(
        "local",
        &json!({"version": 1, "id": frame["id"], "progress": progress}).to_string(),
    );
    assert_eq!(state(&reads, &id), State::Sending);
    assert_eq!(reads.submissions()[0].evidence, Some(progress));
    reads.line("local", DOWN);
    assert_eq!(state(&reads, &id), State::InspectStatus);
    // A reply after the loss changes nothing.
    reply(&mut reads, "local", &frame, json!({}));
    assert_eq!(state(&reads, &id), State::InspectStatus);
    drop(reads);

    let mut reads = client(&journal);
    assert_eq!(state(&reads, &id), State::InspectStatus);
    assert_eq!(reads.submissions()[0].evidence, None);
    assert_eq!(
        reads.confirm_repeat(&id, json!({"effort": "Atlas"})),
        Err("not_repeatable")
    );
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn a_second_owner_of_the_journal_fails_closed_until_the_first_is_gone() {
    let journal = Journal::new("lock");
    let mut first = client(&journal);
    let id = first
        .submit("local", "block.send", json!({"text": "Go"}))
        .unwrap();
    let written = journal.text();

    let mut second = Reads::new(["local".to_owned()]);
    connect(&mut second, "local");
    assert!(second.use_journal(journal.0.clone()).is_err());
    assert_eq!(
        second.submit("local", "block.send", json!({"text": "Other"})),
        Err(Rejected::NotSent("no_journal"))
    );
    assert!(sent(&mut second).is_empty());
    assert_eq!(journal.text(), written, "the owner's records are untouched");

    drop(first);
    second.use_journal(journal.0.clone()).unwrap();
    assert_eq!(state(&second, &id), State::InspectTarget);
}

/// The kernel releases the lock of a process that is killed, so a crash never strands it.
#[test]
fn a_killed_owner_releases_the_journal() {
    let journal = Journal::new("crash");
    fs::create_dir_all(journal.0.parent().unwrap()).unwrap();
    let ready = journal.0.with_file_name("ready");
    let mut holder = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "holds_the_journal_until_killed", "--ignored"])
        .env("RUNE_TEST_JOURNAL", &journal.0)
        .stdout(std::process::Stdio::null())
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(20);
    while !ready.exists() {
        assert!(Instant::now() < deadline, "the holder never locked");
        std::thread::sleep(Duration::from_millis(10));
    }
    let mut reads = Reads::new(["local".to_owned()]);
    let refused = reads.use_journal(journal.0.clone());
    holder.kill().unwrap();
    holder.wait().unwrap();
    assert!(refused.is_err());
    reads.use_journal(journal.0.clone()).unwrap();
}

#[test]
#[ignore = "the child process of a_killed_owner_releases_the_journal"]
fn holds_the_journal_until_killed() {
    let Some(path) = std::env::var_os("RUNE_TEST_JOURNAL").map(PathBuf::from) else {
        return;
    };
    let mut reads = Reads::new(["local".to_owned()]);
    reads.use_journal(path.clone()).unwrap();
    fs::write(path.with_file_name("ready"), "").unwrap();
    std::thread::sleep(Duration::from_secs(60));
}

/// A real relay process that commits the write and dies before replying.
#[test]
fn an_owner_that_dies_after_commit_is_not_sent_the_write_again() {
    let journal = Journal::new("relay");
    fs::create_dir_all(journal.0.parent().unwrap()).unwrap();
    let log = journal.0.with_file_name("owner.log");
    let script = format!(
        r#"echo '{UP}'
read ping; id=${{ping#*\"id\":}}; id=${{id%%[,\}}]*}}
echo "{{\"id\":$id,\"result\":{{\"runtime\":\"typescript\",\"protocol\":{{\"version\":1,\"operations\":[\"block.send\"]}}}}}}"
while read line; do case $line in *block.send*) echo "$line" >> '{}'; exit 0;; esac; done"#,
        log.display()
    );
    let argv = vec!["sh".to_owned(), "-c".to_owned(), script];
    let mut client = Client::connect(vec![("local".into(), argv)], || {});
    client.use_journal(journal.0.clone()).unwrap();
    let deadline = Instant::now() + Duration::from_secs(20);
    let ready = |client: &mut Client| loop {
        assert!(Instant::now() < deadline, "no owner");
        let updates = client.wait(Duration::from_secs(1)).unwrap_or_default();
        if updates.iter().any(
            |u| matches!(u, engine::Update::Host { status, .. } if *status == HostStatus::Ready),
        ) {
            break;
        }
    };
    ready(&mut client);
    let id = client
        .submit("local", "block.send", json!({"text": "Go"}))
        .unwrap();
    ready(&mut client);
    assert_eq!(client.submissions()[0].id, id);
    assert_eq!(client.submissions()[0].state, State::InspectTarget);
    assert_eq!(fs::read_to_string(&log).unwrap().lines().count(), 1);
}

/// The journal is written on its own thread: the caller (a key or button handler) never waits on
/// the disk, and a write leaves only after its record is durable. The check holds the writer.
#[test]
fn a_write_waits_for_its_record_without_the_caller_waiting_on_disk() {
    use engine::recovery::{Store, Write, write_atomic};
    use std::sync::{Mutex, mpsc::channel};
    let journal = Journal::new("held");
    let (release, gate) = channel::<bool>();
    let gate = Mutex::new(gate);
    let write: Write = Box::new(move |path, data| match gate.lock().unwrap().recv() {
        Ok(true) => write_atomic(path, data),
        _ => Err(std::io::Error::other("held write failed")),
    });
    let (report, saved) = channel();
    let store = Store::background(journal.0.clone(), write, move |generation, written| {
        let _ = report.send((generation, written));
    });
    let mut reads = Reads::new(["local".to_owned(), "studio".to_owned()]);
    reads.use_store(journal.0.clone(), store).unwrap();
    connect(&mut reads, "local");
    connect(&mut reads, "studio");
    let next = || {
        saved
            .recv_timeout(Duration::from_secs(5))
            .expect("the writer reports")
    };

    let began = Instant::now();
    let id = reads
        .submit("local", "block.send", json!({"text": "Go"}))
        .unwrap();
    assert!(
        began.elapsed() < Duration::from_millis(100),
        "the caller waited on the disk"
    );
    assert_eq!(state(&reads, &id), State::Sending);
    assert!(
        sent(&mut reads).is_empty(),
        "dispatched before its record was durable"
    );
    assert!(journal.text().is_empty());
    release.send(true).unwrap();
    let (generation, written) = next();
    assert!(written && journal.text().contains(&id));
    let updates = reads.saved(generation, written);
    assert!(matches!(updates.as_slice(), [engine::Update::Submissions]));
    let (host, frame) = one(&mut reads);
    assert_eq!(
        (host.as_str(), frame["op"].as_str()),
        ("local", Some("block.send"))
    );

    // A record that cannot be written refuses its write, which is never sent.
    let failed = reads
        .submit("local", "block.send", json!({"text": "Other"}))
        .unwrap();
    release.send(false).unwrap();
    let (generation, written) = next();
    assert!(!written);
    reads.saved(generation, written);
    assert!(sent(&mut reads).is_empty());
    assert_eq!(
        state(&reads, &failed),
        State::Refused("journal_failed".into())
    );

    // The relay went away while the record was written: never dispatched, so known not run.
    let stranded = reads
        .submit("studio", "block.send", json!({"text": "Late"}))
        .unwrap();
    reads.closed("studio");
    // The refusal above queued its own rewrite; the writer may take the two in one round or two.
    for _ in 0..3 {
        release.send(true).unwrap();
        let (generation, written) = next();
        reads.saved(generation, written);
        if state(&reads, &stranded) != State::Sending {
            break;
        }
    }
    assert!(sent(&mut reads).is_empty());
    assert_eq!(
        state(&reads, &stranded),
        State::Refused("unavailable".into())
    );
    // The refusals rewrite the journal too: let those saves through.
    drop(release);
}

fn checkout_action(action: &str) -> Value {
    json!({"effort":"Atlas","action":action,"path":"/fixture/fork","expected":{"main":"/fixture","branch":"feature","head":"private-head","parent":"/fixture","baseCommit":"private-base","fork":"feature"}})
}

#[test]
fn checkout_action_journals_the_owner_and_never_replays_an_uncertain_mutation() {
    let journal = Journal::new("checkout-action-lost");
    let mut reads = client(&journal);
    let params = checkout_action("merge-back");
    let id = reads
        .submit("studio", "checkout.action", params.clone())
        .unwrap();
    let (host, frame) = one(&mut reads);
    assert_eq!(host, "studio");
    assert_eq!(frame["params"], params);
    assert!(frame["params"].get("requestId").is_none());
    let stored: Value = serde_json::from_str(&journal.text()).unwrap();
    assert_eq!(
        stored[0]["params"],
        json!({"effort":"Atlas","action":"merge-back","path":"/fixture/fork"})
    );
    assert!(!journal.text().contains("private-head"));
    reads.line("studio", DOWN);
    assert_eq!(state(&reads, &id), State::InspectStatus);
    assert!(reads.confirm_repeat(&id, params.clone()).is_err());
    assert!(reads.check_receipt(&id).is_err());
    assert!(sent(&mut reads).is_empty());
    drop(reads);
    let mut reads = client(&journal);
    assert_eq!(state(&reads, &id), State::InspectStatus);
    assert!(sent(&mut reads).is_empty());
    assert!(reads.confirm_repeat(&id, params).is_err());
}

#[test]
fn checkout_action_replies_must_match_the_original_action_and_path() {
    let journal = Journal::new("checkout-action-reply");
    let mut reads = client(&journal);
    let id = reads
        .submit("local", "checkout.action", checkout_action("merge-back"))
        .unwrap();
    let (_, frame) = one(&mut reads);
    reply(
        &mut reads,
        "local",
        &frame,
        json!({"command":"abandon","path":"/fixture/fork","exitCode":0,"text":"wrong action","conflicts":[]}),
    );
    assert_eq!(state(&reads, &id), State::InspectStatus);
    assert!(reads.dismiss(&id).is_ok());
    let id = reads
        .submit("local", "checkout.action", checkout_action("merge-back"))
        .unwrap();
    let (_, frame) = one(&mut reads);
    let result = json!({"command":"merge-back","path":"/fixture/fork","exitCode":1,"text":"Owner reported conflicts","conflicts":["fixture.txt"]});
    reply(&mut reads, "local", &frame, result.clone());
    assert_eq!(state(&reads, &id), State::Settled(result));
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn an_owner_selector_that_becomes_ambiguous_revokes_reads_and_writes_until_valid_again() {
    use engine::{Read, Update};
    use model::Target;
    let journal = Journal::new("ambiguous-inventory");
    let mut reads = Reads::new(["local".into(), "studio".into()]);
    reads.use_journal(journal.0.clone()).unwrap();
    let ops: Vec<_> = OPS
        .into_iter()
        .chain(["board", "transcript.slice", "transcript.session"])
        .collect();
    let valid = json!([{"name":"Same", "effort":false,"live":true}]);
    let board = json!({"name":"Same","host":"local","blocks":[{"id":"block:a","name":"Worker A","state":"idle"}]});
    for host in ["local", "studio"] {
        reads.line(host, UP);
        let ping = one(&mut reads).1;
        reply(
            &mut reads,
            host,
            &ping,
            json!({"runtime":"typescript","protocol":{"version":1,"operations":ops}}),
        );
        let portfolio = one(&mut reads).1;
        reply(&mut reads, host, &portfolio, valid.clone());
        let asked = one(&mut reads).1;
        assert_eq!(asked["op"], "board");
        reply(&mut reads, host, &asked, board.clone());
    }
    let target = Target::worker("local", "Same", "block:a");
    reads.select(target.clone());
    let initial = sent(&mut reads);
    for (host, frame) in &initial {
        let data = if frame["op"] == "board" {
            board.clone()
        } else {
            json!({"messages":[]})
        };
        reply(&mut reads, host, frame, data);
    }
    reads.line("local", DOWN);
    reads.line("local", UP);
    let pending = sent(&mut reads);
    let frame = |op: &str| {
        pending
            .iter()
            .find(|(host, frame)| host == "local" && frame["op"] == op)
            .unwrap()
            .1
            .clone()
    };
    let old_board = frame("board");
    let old_transcript = frame("transcript.slice");
    assert!(reads.inspect_session(Some(&target), false).is_empty());
    let (host, old_session) = one(&mut reads);
    assert_eq!(host, "local");
    assert_eq!(old_session["op"], "transcript.session");
    let mut ambiguous = valid.clone();
    ambiguous.as_array_mut().unwrap().push(valid[0].clone());
    let inventory = frame("portfolio");
    let updates = reads.line(
        "local",
        &json!({"version":1,"id":inventory["id"],"result":ambiguous}).to_string(),
    );
    assert!(matches!(&updates[0], Update::Sessions { sessions, .. } if sessions.is_empty()));
    assert!(updates.iter().any(|u| matches!(u, Update::Failed { read: Read::Board { session }, code, .. } if session == "Same" && code == "ambiguous_session")));
    assert!(!updates.iter().any(|u| matches!(u, Update::Workers { .. })));
    for (frame, value) in [
        (old_board.clone(), board.clone()),
        (old_transcript.clone(), json!({"messages":[]})),
        (old_session, Value::Null),
    ] {
        assert!(
            reads
                .line(
                    "local",
                    &json!({"version":1,"id":frame["id"],"result":value}).to_string()
                )
                .is_empty()
        );
    }
    let blocked = reads.select(target.clone());
    assert_eq!(blocked.len(), 3);
    assert!(
        blocked
            .iter()
            .all(|u| matches!(u, Update::Failed { code, .. } if code == "ambiguous_session"))
    );
    assert!(matches!(
        reads.inspect_session(Some(&target), true).as_slice(),
        [Update::Failed { host, read: Read::Session { session, block }, code }]
            if host == "local" && session == "Same" && block == "block:a" && code == "ambiguous_session"
    ));
    assert!(reads.inspect_session(None, false).is_empty());
    let send = json!({"effort":"Same","block":"block:a","text":"Private synthetic draft"});
    assert_eq!(
        reads.submit("local", "block.send", send.clone()),
        Err(Rejected::NotSent("ambiguous_session"))
    );
    assert!(reads.submissions().is_empty());
    assert!(matches!(
        reads.config_set("local", "Same", "fixture", Some("unsubmitted".into())),
        Some(Update::Config {
            reply: engine::config::Reply::Refused { .. },
            ..
        })
    ));
    assert!(sent(&mut reads).is_empty());
    // The independently named studio link keeps its own selector and can send to it.
    let studio = reads.submit("studio", "block.send", send.clone()).unwrap();
    let (host, frame) = one(&mut reads);
    assert_eq!(host, "studio");
    reply(&mut reads, "studio", &frame, json!({"status":"delivered"}));
    assert!(matches!(state(&reads, &studio), State::Settled(_)));
    reads.line("local", DOWN);
    reads.line("local", UP);
    let (host, inventory) = one(&mut reads);
    assert_eq!(host, "local");
    assert_eq!(inventory["op"], "portfolio");
    // A missing selector is still not proven usable.
    reply(&mut reads, "local", &inventory, json!([]));
    assert_eq!(
        reads.submit("local", "block.send", send.clone()),
        Err(Rejected::NotSent("ambiguous_session"))
    );
    assert!(sent(&mut reads).is_empty());
    reads.line("local", DOWN);
    reads.line("local", UP);
    let inventory = one(&mut reads).1;
    let updates = reads.line(
        "local",
        &json!({"version":1,"id":inventory["id"],"result":valid}).to_string(),
    );
    assert!(matches!(&updates[0],Update::Sessions { sessions,.. } if sessions.len()==1));
    assert!(
        !updates.iter().any(|u| matches!(u, Update::Workers { .. })),
        "the stale Board must not mount from cache"
    );
    let fresh = sent(&mut reads);
    assert_eq!(
        fresh.len(),
        2,
        "a fresh Board and transcript for the recovered selection"
    );
    let asked = fresh
        .iter()
        .find(|(_, f)| f["op"] == "board")
        .unwrap()
        .1
        .clone();
    let updates = reads.line(
        "local",
        &json!({"version":1,"id":asked["id"],"result":board}).to_string(),
    );
    assert!(
        matches!(&updates[..],[Update::Workers { host,session,.. }] if host=="local"&&session=="Same")
    );
    reads.submit("local", "block.send", send.clone()).unwrap();
    let (host, frame) = one(&mut reads);
    assert_eq!(host, "local");
    assert_eq!(frame["params"], send);
}

#[test]
fn ambiguity_refuses_a_write_still_waiting_for_its_durable_journal() {
    use engine::recovery::{Store, write_atomic};
    use std::sync::mpsc::channel;
    let journal = Journal::new("ambiguous-held");
    let (report, saved) = channel();
    let store = Store::background(
        journal.0.clone(),
        Box::new(write_atomic),
        move |generation, written| {
            let _ = report.send((generation, written));
        },
    );
    let mut reads = Reads::new(["local".to_owned()]);
    reads.use_store(journal.0.clone(), store).unwrap();
    let valid = json!([{"name":"Same", "effort":false,"live":true}]);
    reads.line("local", UP);
    let ping = one(&mut reads).1;
    reply(
        &mut reads,
        "local",
        &ping,
        json!({"runtime":"typescript","protocol":{"version":1,"operations":OPS}}),
    );
    let inventory = one(&mut reads).1;
    reply(&mut reads, "local", &inventory, valid.clone());
    assert!(sent(&mut reads).is_empty());
    let id = reads
        .submit(
            "local",
            "block.send",
            json!({"effort":"Same", "block":"block:a", "text":"A pending synthetic draft"}),
        )
        .unwrap();
    assert!(sent(&mut reads).is_empty());
    let (generation, written) = saved.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(written);
    // The transport has not processed its journal receipt yet, so this write has not run.
    reads.line("local", DOWN);
    reads.line("local", UP);
    let inventory = one(&mut reads).1;
    reply(&mut reads, "local", &inventory, json!([valid[0], valid[0]]));
    assert_eq!(
        state(&reads, &id),
        State::Refused("ambiguous_session".into())
    );
    reads.line("local", DOWN);
    reads.line("local", UP);
    let inventory = one(&mut reads).1;
    reply(&mut reads, "local", &inventory, valid);
    reads.saved(generation, written);
    assert!(
        sent(&mut reads).is_empty(),
        "a cancelled write cannot revive on recovery"
    );
    assert_eq!(
        state(&reads, &id),
        State::Refused("ambiguous_session".into())
    );
}

#[test]
fn code_run_is_durable_private_and_only_checks_the_original_owner_after_loss() {
    use engine::run_window::{LOOKUP, RUN};
    let journal = Journal::new("code-run");
    let mut reads = client(&journal);
    let target = model::Target::worker("local", "Atlas", "block:source");
    let remote = model::Target::worker("studio", "Atlas", "block:source");
    let command = "fixture-only 雪 e\u{301}\nnext";
    assert!(
        reads
            .submit("local", RUN, json!({ "command": command }))
            .is_err()
    );
    assert!(reads.submit_run(&remote, "fence", command, true).is_err());
    assert!(sent(&mut reads).is_empty());
    let id = reads.submit_run(&target, "fence", command, true).unwrap();
    let (host, request) = one(&mut reads);
    assert_eq!(host, "local");
    assert_eq!(request["op"], RUN);
    assert_eq!(
        request["params"],
        json!({
            "effort":"Atlas","block":"block:source","command":command,"requireCwd":true,"requestId":id,
        })
    );
    assert!(!journal.text().contains("fixture-only"));
    let metadata: Value = serde_json::from_str(&journal.text()).unwrap();
    let fingerprint = &metadata[0]["params"]["fingerprint"];
    let owner = &metadata[0]["params"]["owner"];
    assert_eq!(fingerprint.as_str().unwrap().len(), 64);
    assert_eq!(
        reads.submit_run(&target, "sibling", command, false),
        Err(Rejected::Unconfirmed(id.clone()))
    );
    assert_eq!(
        reads.submit_run(&target, "fence", "changed", true),
        Err(Rejected::Unconfirmed(id.clone()))
    );
    assert!(sent(&mut reads).is_empty());
    drop(reads); // Loss across a window restart. Keep only owner identity and hashes.

    let mut reads = Reads::new(["local".into(), "studio".into()]);
    reads.use_journal(journal.0.clone()).unwrap();
    connect(&mut reads, "local");
    connect(&mut reads, "studio");
    reads.line("local", DOWN);
    assert!(
        sent(&mut reads).is_empty(),
        "reconnect and link-down do not replay Run"
    );
    assert_eq!(state(&reads, &id), State::CheckReceipt);
    assert!(
        reads
            .confirm_repeat(&id, request["params"].clone())
            .is_err()
    );

    let result = json!({
        "status":"done","value":{"session":"session:atlas","block":"block:opened","window":"window:opened"},
    });
    let mut proof = json!({
        "operation":RUN,"effort":"Atlas","requestId":id,"host":owner,
        "fingerprint":fingerprint,"result":result,
    });
    for value in [
        Value::Null,
        json!("{synthetic mismatch}"),
        json!({"status":"pending"}),
        result.clone(),
    ] {
        reads.check_receipt(&id).unwrap();
        let (host, lookup) = one(&mut reads);
        assert_eq!(host, "local");
        assert_eq!(lookup["op"], LOOKUP);
        assert_eq!(
            lookup["params"],
            json!({"effort":"Atlas","requestId":id,"fingerprint":fingerprint})
        );
        reply(&mut reads, "studio", &lookup, proof.clone());
        assert_eq!(state(&reads, &id), State::Checking);
        let (response, expected) = if value.is_null() {
            (Value::Null, State::Missing)
        } else if value.is_string() {
            let mut wrong = proof.clone();
            wrong["host"] = "somewhere-else".into();
            (wrong, State::CheckReceipt)
        } else {
            proof["result"] = value.clone();
            let expected = if value["status"] == "pending" {
                State::Pending
            } else {
                State::Settled(result.clone())
            };
            (proof.clone(), expected)
        };
        reply(&mut reads, "local", &lookup, response);
        assert_eq!(state(&reads, &id), expected);
        assert!(sent(&mut reads).is_empty());
    }
}

#[test]
fn file_save_cannot_dispatch_run_after_the_original_link_ended() {
    use engine::recovery::Store;
    let journal = Journal::new("held-code-run");
    let mut reads = Reads::new(["local".into()]);
    let (send, saved) = std::sync::mpsc::channel();
    reads
        .use_store(journal.0.clone(), Store::Background(send))
        .unwrap();
    connect(&mut reads, "local");
    let target = model::Target::worker("local", "Atlas", "block:source");
    let id = reads
        .submit_run(&target, "fence", "fixture-only", false)
        .unwrap();
    let (generation, _) = saved.recv_timeout(Duration::from_secs(1)).unwrap();
    assert!(sent(&mut reads).is_empty());
    reads.closed("local");
    connect(&mut reads, "local");
    reads.saved(generation, true);
    assert!(matches!(state(&reads, &id), State::Refused(_)));
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn fork_receipt_checks_original_parent_and_named_new_checkout_without_replay() {
    let journal = Journal::new("checkout-fork-reply");
    let mut reads = client(&journal);
    let mut params = checkout_action("fork");
    params["name"] = "fixture-child".into();
    let correct = json!({"command":"fork","path":"/fixture/new-worktree","parent":"/fixture/fork","exitCode":0,"text":"Fixture fork result","conflicts":[],"output":{"path":"/fixture/new-worktree","parent":"/fixture/fork","name":"fixture-child"}});
    for changed in [
        json!({"parent":"/fixture/wrong"}),
        json!({"path":"/fixture/fork"}),
        json!({"output":{"path":"/fixture/new-worktree","parent":"/fixture/fork","name":"wrong"}}),
    ] {
        let id = reads
            .submit("studio", "checkout.action", params.clone())
            .unwrap();
        let (host, frame) = one(&mut reads);
        assert_eq!(host, "studio");
        assert_eq!(frame["params"], params);
        let stored: Value = serde_json::from_str(&journal.text()).unwrap();
        assert_eq!(
            stored[0]["params"],
            json!({"effort":"Atlas","action":"fork","path":"/fixture/fork","name":"fixture-child"})
        );
        assert!(!journal.text().contains("private-head"));
        let mut wrong = correct.clone();
        wrong
            .as_object_mut()
            .unwrap()
            .extend(changed.as_object().unwrap().clone());
        reply(&mut reads, "studio", &frame, wrong);
        assert_eq!(state(&reads, &id), State::InspectStatus);
        assert!(reads.confirm_repeat(&id, params.clone()).is_err());
        assert!(sent(&mut reads).is_empty());
        assert!(reads.dismiss(&id).is_ok());
    }
    let id = reads
        .submit("studio", "checkout.action", params.clone())
        .unwrap();
    let (_, frame) = one(&mut reads);
    reply(&mut reads, "studio", &frame, correct.clone());
    assert_eq!(state(&reads, &id), State::Settled(correct));
    assert!(sent(&mut reads).is_empty());
    assert!(reads.dismiss(&id).is_ok());
    let id = reads
        .submit("studio", "checkout.action", params.clone())
        .unwrap();
    let _ = one(&mut reads);
    reads.line("studio", DOWN);
    assert_eq!(state(&reads, &id), State::InspectStatus);
    drop(reads);
    let mut reads = client(&journal);
    assert_eq!(state(&reads, &id), State::InspectStatus);
    assert!(reads.confirm_repeat(&id, params).is_err());
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn catch_up_conflict_is_settled_for_the_exact_original_owner_path() {
    let journal = Journal::new("checkout-catch-up-conflict");
    let mut reads = client(&journal);
    let id = reads
        .submit("local", "checkout.action", checkout_action("catch-up"))
        .unwrap();
    let (_, frame) = one(&mut reads);
    let result = json!({"command":"catch-up","path":"/fixture/fork","exitCode":1,"text":"Fixture conflict; nothing changed","conflicts":["fixture.txt"]});
    reply(&mut reads, "local", &frame, result.clone());
    assert_eq!(state(&reads, &id), State::Settled(result));
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn exact_retire_journal_guards_scope_and_rejects_wrong_or_empty_resource_outcomes() {
    let journal = Journal::new("exact-retire");
    let mut reads = client(&journal);
    let params = json!({"effort":"Atlas", "action":"retire", "block":"block:a", "exactBlock":true,
        "expected":[{"id":"a".repeat(64),"fingerprint":"f".repeat(64)}]});
    for invalid in [
        json!({"effort":"Atlas", "action":"retire", "block":"block:a"}),
        json!({"effort":"Atlas", "action":"retire", "block":"Worker A", "exactBlock":true, "expected":params["expected"]}),
        json!({"effort":"Atlas", "action":"close", "block":"block:a", "exactBlock":true, "expected":params["expected"]}),
        json!({"effort":"Atlas", "action":"retire", "block":"block:a", "exactBlock":true, "expected":[]}),
    ] {
        assert_eq!(
            reads.submit("local", "upkeep.apply", invalid),
            Err(Rejected::NotSent("invalid_params"))
        );
    }
    assert!(sent(&mut reads).is_empty());
    let id = reads
        .submit("local", "upkeep.apply", params.clone())
        .unwrap();
    let (host, frame) = one(&mut reads);
    assert_eq!(host, "local");
    assert_eq!(frame["params"], params);
    let mut other = params.clone();
    other["block"] = json!("block:b");
    assert_eq!(
        reads.submit("local", "upkeep.apply", other),
        Err(Rejected::Unconfirmed(id.clone()))
    );
    assert_eq!(
        reads.submit(
            "local",
            "upkeep.apply",
            json!({"effort":"Atlas","action":"retire","expected":[]})
        ),
        Err(Rejected::Unconfirmed(id.clone()))
    );
    assert!(sent(&mut reads).is_empty());
    let outcome =
        |resource: &str, status: &str| json!({"id":resource, "label":"Worker", "status":status});
    let result = |resources: Vec<Value>| json!({"lines":["fixture outcome"],"resources":resources});
    let correct = result(vec![outcome(&"a".repeat(64), "applied")]);
    reply(&mut reads, "studio", &frame, correct.clone());
    assert_eq!(state(&reads, &id), State::Sending);
    let remote = reads
        .submit("studio", "upkeep.apply", params.clone())
        .unwrap();
    let (host, remote_frame) = one(&mut reads);
    assert_eq!(host, "studio");
    reply(&mut reads, "studio", &remote_frame, correct.clone());
    assert_eq!(state(&reads, &remote), State::Settled(correct.clone()));
    assert_eq!(state(&reads, &id), State::Sending);
    reply(
        &mut reads,
        "local",
        &frame,
        result(vec![outcome(&"b".repeat(64), "applied")]),
    );
    assert_eq!(state(&reads, &id), State::InspectStatus);
    drop(reads);
    let mut reads = client(&journal);
    assert_eq!(state(&reads, &id), State::InspectStatus);
    assert_eq!(
        reads
            .submissions()
            .iter()
            .find(|e| e.id == id)
            .unwrap()
            .params,
        params
    );
    assert!(sent(&mut reads).is_empty());
    assert_eq!(
        reads.confirm_repeat(&id, params.clone()),
        Err("not_repeatable")
    );
    assert_eq!(
        reads.submit("local", "upkeep.apply", params.clone()),
        Err(Rejected::Unconfirmed(id.clone()))
    );
    reads.dismiss(&id).unwrap();
    for invalid in [
        result(vec![]),
        result(vec![
            outcome(&"a".repeat(64), "applied"),
            outcome(&"b".repeat(64), "applied"),
        ]),
        result(vec![outcome(&"a".repeat(64), "unknown")]),
    ] {
        let id = reads
            .submit("local", "upkeep.apply", params.clone())
            .unwrap();
        let frame = one(&mut reads).1;
        reply(&mut reads, "local", &frame, invalid);
        assert_eq!(state(&reads, &id), State::InspectStatus);
        reads.dismiss(&id).unwrap();
    }
    for status in ["stale", "kept", "failed", "applied"] {
        let id = reads
            .submit("local", "upkeep.apply", params.clone())
            .unwrap();
        let frame = one(&mut reads).1;
        let observed = result(vec![outcome(&"a".repeat(64), status)]);
        reply(&mut reads, "local", &frame, observed.clone());
        assert_eq!(state(&reads, &id), State::Settled(observed));
    }
    assert!(sent(&mut reads).is_empty(), "no automatic retry");
}

#[test]
fn exact_retire_without_remote_apply_capability_never_falls_back_to_this_mac() {
    let journal = Journal::new("exact-retire-unsupported");
    let mut reads = Reads::new(["local".into(), "studio".into()]);
    reads.use_journal(journal.0.clone()).unwrap();
    connect(&mut reads, "local");
    reads.line("studio", UP);
    let ping = one(&mut reads).1;
    reply(
        &mut reads,
        "studio",
        &ping,
        json!({"runtime":"typescript", "protocol":{"version":1,"operations":["portfolio","upkeep.preview"]}}),
    );
    sent(&mut reads);
    let exact = json!({"effort":"Atlas", "action":"retire", "block":"block:a", "exactBlock":true,
        "expected":[{"id":"a".repeat(64), "fingerprint":"f".repeat(64)}]});
    assert_eq!(
        reads.submit("studio", "upkeep.apply", exact),
        Err(Rejected::NotSent("unsupported_operation"))
    );
    assert!(reads.submissions().is_empty());
    assert!(sent(&mut reads).is_empty());
}

fn connect_project(reads: &mut Reads, owner: &str, lookup: bool) {
    reads.line("studio", UP);
    let ping = one(reads).1;
    let mut ops = vec![
        "portfolio",
        "desktop.folders",
        "project.inspect",
        "project.lead.open",
        "effort.create",
        "effort.init",
    ];
    if lookup {
        ops.push("provisioning.lookup");
    }
    reply(
        reads,
        "studio",
        &ping,
        json!({"runtime":"typescript","projectOwner":owner,
        "protocol":{"version":1,"operations":ops}}),
    );
    sent(reads);
}

fn remote_folder() -> Value {
    json!({"host":"studio", "checkout":"/fixture/private-project", "expectedProject":r#"["studio","/fixture"]"#})
}

#[test]
fn peer_project_launch_recovers_only_on_the_original_owner_without_replay() {
    let journal = Journal::new("project-peer");
    let open = "project.lead.open";
    let owner = "a".repeat(64);
    let mut reads = Reads::new(["studio".into()]);
    reads.use_journal(journal.0.clone()).unwrap();
    for (token, lookup) in [("", true), (&owner[..], false), ("NOT-A-TOKEN", true)] {
        connect_project(&mut reads, token, lookup);
        assert!(reads.writable("studio", open).is_err());
        assert!(!reads.offers("studio", "project.inspect"));
        assert!(reads.submit("studio", open, remote_folder()).is_err());
        reads.closed("studio");
    }
    connect_project(&mut reads, &owner, true);
    assert!(reads.offers("studio", "project.inspect"));
    assert!(reads.writable("studio", open).is_ok());
    for op in ["effort.create", "effort.init"] {
        assert!(reads.writable("studio", op).is_err());
        assert!(reads.submit("studio", op, remote_folder()).is_err());
    }
    for (key, bad) in [
        ("checkout", "/a/../repo"),
        ("host", "local"),
        ("expectedProject", r#"["local","/fixture"]"#),
        ("agent", "custom"),
        ("requestId", "forged"),
        ("effort", "other"),
    ] {
        let mut args = remote_folder();
        args[key] = bad.into();
        assert!(reads.submit("studio", open, args).is_err());
    }
    assert!(sent(&mut reads).is_empty());
    let id = reads.submit("studio", open, remote_folder()).unwrap();
    let (host, frame) = one(&mut reads);
    assert_eq!(host, "studio");
    assert_eq!(frame["op"], open);
    let mut expected = remote_folder();
    expected["requestId"] = id.clone().into();
    assert_eq!(frame["params"], expected);
    reads.closed("studio");
    drop(reads);
    assert!(journal.text().contains(&owner));
    // The owning project is what a relaunch lists. The folder that was chosen stays private.
    assert!(journal.text().contains(r#"[\"studio\",\"/fixture\"]"#));
    assert!(!journal.text().contains("private-project"));
    let mut reads = Reads::new(["studio".into()]);
    reads.use_journal(journal.0.clone()).unwrap();
    connect_project(&mut reads, &"b".repeat(64), true);
    assert_eq!(reads.check_receipt(&id), Err("owner_changed"));
    assert!(sent(&mut reads).is_empty());
    reads.closed("studio");
    connect_project(&mut reads, &owner, true);
    assert!(
        matches!(reads.submit("studio",open,remote_folder()), Err(Rejected::Unconfirmed(ref known)) if *known == id)
    );
    // Another folder of the same project is the same Team Lead; another project is not held up.
    let mut other_folder = remote_folder();
    other_folder["checkout"] = "/fixture".into();
    assert_eq!(
        reads.submit("studio", open, other_folder.clone()),
        Err(Rejected::Unconfirmed(id.clone()))
    );
    assert!(sent(&mut reads).is_empty());
    let mut other_project = other_folder;
    other_project["checkout"] = "/other".into();
    other_project["expectedProject"] = r#"["studio","/other"]"#.into();
    assert!(reads.submit("studio", open, other_project).is_ok());
    assert_eq!(one(&mut reads).1["op"], open);
    for receipt in [
        Value::Null,
        json!({"requestId":id,"operation":open,"phase":"complete","effort":{"host":"local","name":"Atlas","orchestrator":"block:lead"}}),
    ] {
        reads.check_receipt(&id).unwrap();
        let (host, lookup) = one(&mut reads);
        assert_eq!(host, "studio");
        assert_eq!(lookup["op"], "provisioning.lookup");
        assert_eq!(lookup["params"], json!({"requestId":id}));
        reply(&mut reads, "studio", &lookup, receipt);
        assert!(!matches!(state(&reads, &id), State::Settled(_)));
        assert!(sent(&mut reads).is_empty());
    }
    reads.check_receipt(&id).unwrap();
    let lookup = one(&mut reads).1;
    let receipt = json!({"requestId":id,"operation":open,"phase":"complete","effort":{"host":"studio","name":"Atlas","orchestrator":"block:lead"}});
    reply(&mut reads, "studio", &lookup, receipt.clone());
    assert_eq!(state(&reads, &id), State::Settled(receipt));
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn an_unconfirmed_lead_guards_its_project_whatever_the_connection_or_journal_format() {
    let journal = Journal::new("project-guard");
    let open = "project.lead.open";
    let mut reads = Reads::new(["studio".into()]);
    reads.use_journal(journal.0.clone()).unwrap();
    connect_project(&mut reads, &"a".repeat(64), true);
    let id = reads.submit("studio", open, remote_folder()).unwrap();
    sent(&mut reads);
    reads.closed("studio");

    // The connection's address was edited: the same host and project, another owner token.
    connect_project(&mut reads, &"b".repeat(64), true);
    let mut other_folder = remote_folder();
    other_folder["checkout"] = "/fixture".into();
    assert_eq!(
        reads.submit("studio", open, other_folder.clone()),
        Err(Rejected::Unconfirmed(id.clone()))
    );
    drop(reads);

    // A journal from before the project was kept still loads, and still stops its exact repeat.
    let mut records: Value = serde_json::from_str(&journal.text()).unwrap();
    let params = records[0]["params"].as_object_mut().unwrap();
    assert!(params.remove("expectedProject").is_some());
    fs::write(&journal.0, records.to_string()).unwrap();
    let mut reads = Reads::new(["studio".into()]);
    reads.use_journal(journal.0.clone()).unwrap();
    connect_project(&mut reads, &"a".repeat(64), true);
    assert_eq!(
        reads.submit("studio", open, remote_folder()),
        Err(Rejected::Unconfirmed(id.clone()))
    );
    // That repeat proved which project it was for, so its other folders are guarded as well.
    assert!(journal.text().contains("expectedProject"));
    assert_eq!(
        reads.submit("studio", open, other_folder),
        Err(Rejected::Unconfirmed(id))
    );
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn pending_remote_project_write_cannot_cross_a_reconnection() {
    use engine::recovery::Store;
    let journal = Journal::new("project-held");
    let mut reads = Reads::new(["studio".into()]);
    let (send, saved) = std::sync::mpsc::channel();
    reads
        .use_store(journal.0.clone(), Store::Background(send))
        .unwrap();
    let owner = "a".repeat(64);
    connect_project(&mut reads, &owner, true);
    let id = reads
        .submit("studio", "project.lead.open", remote_folder())
        .unwrap();
    let (generation, _) = saved.recv_timeout(Duration::from_secs(1)).unwrap();
    assert!(sent(&mut reads).is_empty());
    reads.closed("studio");
    connect_project(&mut reads, &owner, true);
    reads.saved(generation, true);
    assert!(matches!(state(&reads, &id), State::Refused(_)));
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn guarded_retirement_cannot_dispatch_to_an_unnegotiated_or_replaced_owner() {
    use engine::recovery::Store;
    fn connect_guarded(reads: &mut Reads, supported: bool) {
        reads.line("local", UP);
        let ping = sent(reads).pop().unwrap().1;
        let mut operations = OPS.to_vec();
        operations.push("upkeep.preview");
        let mut protocol = json!({"version":1, "operations":operations});
        if supported {
            protocol["upkeepFinishedOnly"] = json!(true);
        }
        reply(
            reads,
            "local",
            &ping,
            json!({"runtime":"typescript","protocol":protocol}),
        );
        sent(reads);
    }
    let journal = Journal::new("held-guarded-retire");
    let mut reads = Reads::new(["local".into()]);
    let (send, saved) = std::sync::mpsc::channel();
    reads
        .use_store(journal.0.clone(), Store::Background(send))
        .unwrap();
    connect_guarded(&mut reads, false);
    let params = json!({"effort":"Atlas","action":"retire","block":"block:a","exactBlock":true,
        "expected":[{"id":"a".repeat(64),"fingerprint":"f".repeat(64)}],"finishedOnly":true});
    assert_eq!(
        reads.submit("local", "upkeep.apply", params.clone()),
        Err(Rejected::NotSent("unsupported_operation"))
    );
    assert!(reads.submissions().is_empty() && sent(&mut reads).is_empty());
    reads.closed("local");
    connect_guarded(&mut reads, true);
    let epoch = reads.finished_retire_epoch("local").unwrap();
    let id = reads
        .submit("local", "upkeep.apply", params.clone())
        .unwrap();
    let (generation, _) = saved.recv_timeout(Duration::from_secs(1)).unwrap();
    assert!(
        reads
            .submissions()
            .iter()
            .any(|entry| entry.id == id && entry.params["finishedOnly"] == true)
    );
    assert!(sent(&mut reads).is_empty());
    reads.closed("local");
    connect_guarded(&mut reads, true);
    assert_ne!(reads.finished_retire_epoch("local"), Some(epoch));
    reads.saved(generation, true);
    assert!(matches!(state(&reads, &id), State::Refused(_)));
    assert!(sent(&mut reads).is_empty());

    // An ordinary reviewed explicit close still works on an older owner.
    // Use a fresh synchronous journal so the refusal's deferred save cannot
    // be mistaken for completion of this later submission.
    let selected_journal = Journal::new("old-owner-selected-retire");
    let mut selected_reads = client(&selected_journal);
    let mut selected = params;
    selected.as_object_mut().unwrap().remove("finishedOnly");
    let next = selected_reads
        .submit("local", "upkeep.apply", selected.clone())
        .unwrap();
    assert!(matches!(state(&selected_reads, &next), State::Sending));
    let (_, frame) = one(&mut selected_reads);
    assert_eq!(frame["op"], "upkeep.apply");
    assert_eq!(frame["params"], selected);
}

fn verdict(round: u64, text: &str) -> Value {
    json!({"effort": "Atlas", "block": "block:a", "text": text, "by": "app", "expectedRound": round,
           "expectedCheckout": "/work/atlas", "expectedDone": "2026-12-13T10:00:00Z"})
}

/// The manifest makes both verdicts external effects without a receipt: a lost one is only ever
/// inspected, and its journal record names the report but not what was missing.
#[test]
fn a_lost_verdict_is_inspected_and_never_sent_again() {
    assert_eq!(
        operation("verdict.accept"),
        Some((Class::ExternalEffectUncertain, false))
    );
    assert_eq!(
        operation("verdict.reject"),
        Some((Class::ExternalEffectUncertain, true))
    );
    let journal = Journal::new("verdict");
    let mut reads = client(&journal);
    let params = verdict(3, "private missing tests");
    let id = reads
        .submit("studio", "verdict.reject", params.clone())
        .unwrap();
    let (host, frame) = one(&mut reads);
    assert_eq!((host.as_str(), &frame["params"]), ("studio", &params));
    let saved = journal.text();
    assert!(
        !saved.contains("private") && !saved.contains("/work/atlas"),
        "{saved}"
    );

    reads.closed("studio");
    assert_eq!(state(&reads, &id), State::InspectTarget);
    connect(&mut reads, "studio");
    assert!(sent(&mut reads).is_empty(), "a reconnect sends nothing");
    // Neither the same verdict nor the other one leaves for that round meanwhile.
    for op in ["verdict.reject", "verdict.accept"] {
        assert_eq!(
            reads.submit("studio", op, params.clone()),
            Err(Rejected::Unconfirmed(id.clone())),
            "{op}"
        );
    }
    // The namesake on another host, and the next round there, are other work.
    reads
        .submit("local", "verdict.accept", verdict(3, ""))
        .unwrap();
    reads
        .submit(
            "studio",
            "verdict.reject",
            verdict(4, "private missing tests"),
        )
        .unwrap();
    drop(reads);

    let reads = client(&journal);
    let entry = reads.submissions().iter().find(|e| e.id == id).unwrap();
    assert_eq!(entry.state, State::InspectTarget);
    assert_eq!(
        entry.params,
        json!({"effort": "Atlas", "block": "block:a", "expectedRound": 3,
               "expectedDone": "2026-12-13T10:00:00Z"})
    );
}

#[test]
fn a_verdict_settles_only_on_the_owners_own_record_of_it() {
    let journal = Journal::new("verdict-answers");
    let mut reads = client(&journal);
    for (round, op, result, settled) in [
        (1, "verdict.accept", json!("accepted Worker A"), true),
        (
            2,
            "verdict.reject",
            json!("rejected Worker A: tests (sent to the block)"),
            true,
        ),
        (
            3,
            "verdict.accept",
            json!("rejected Worker A: tests"),
            false,
        ),
        (4, "verdict.reject", json!({"status": "delivered"}), false),
        (5, "verdict.accept", Value::Null, false),
    ] {
        let id = reads.submit("local", op, verdict(round, "tests")).unwrap();
        let (_, frame) = one(&mut reads);
        reply(&mut reads, "local", &frame, result);
        assert_eq!(
            matches!(state(&reads, &id), State::Settled(_)),
            settled,
            "round {round}"
        );
        if !settled {
            assert_eq!(state(&reads, &id), State::InspectTarget);
        }
    }
    // Refused before it started: known not to have run. Any other error is not.
    for (round, code, want) in [
        (6, "busy", State::Refused("busy".into())),
        (7, "operation_failed", State::InspectTarget),
    ] {
        let id = reads
            .submit("local", "verdict.reject", verdict(round, "tests"))
            .unwrap();
        let (_, frame) = one(&mut reads);
        refuse(&mut reads, "local", &frame, code);
        assert_eq!(state(&reads, &id), want);
    }
}

#[test]
fn without_rex_work_can_be_accepted_but_not_rejected() {
    let journal = Journal::new("verdict-rex-down");
    let mut reads = client(&journal);
    reads.line("local", DOWN);
    sent(&mut reads);
    assert_eq!(reads.writable("local", "verdict.accept"), Ok(()));
    assert_eq!(
        reads.submit("local", "verdict.reject", verdict(1, "tests")),
        Err(Rejected::NotSent("unavailable"))
    );
    assert!(sent(&mut reads).is_empty());
}
