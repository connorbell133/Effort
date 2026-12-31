//! Drives the engine client with controlled frames: replies are delivered in the order the test
//! chooses, and every outgoing line is checked.
//!
//! The modules are included by path because the package is one binary crate.

#![allow(dead_code)]

#[path = "../src/engine/mod.rs"]
mod engine;
#[path = "../src/model.rs"]
mod model;

use std::time::{Duration, Instant};

use engine::transport::Client;
use engine::{Earlier, HostStatus, Read, Reads, Rows, Update};
use model::Target;
use serde_json::{Value, json};

const UP: &str = r#"{"version":1,"engine":"typescript","link":"up"}"#;
const DOWN: &str = r#"{"version":1,"engine":"typescript","link":"down"}"#;
const ALL: [&str; 4] = ["portfolio", "board", "transcript.slice", "screen"];

/// Everything sent so far, checked to be a read.
fn sent(reads: &mut Reads) -> Vec<(String, Value)> {
    let sent: Vec<(String, Value)> = reads
        .take_outgoing()
        .into_iter()
        .map(|(host, line)| (host, serde_json::from_str(&line).unwrap()))
        .collect();
    for (_, frame) in &sent {
        let op = frame["op"].as_str().unwrap();
        assert!(
            matches!(
                op,
                "ping"
                    | "upkeep.preview"
                    | "block.diff"
                    | "transcript.session"
                    | "harness.commands"
                    | "harness.models"
                    | "effort.diagnosis"
                    | "project.folders"
                    | "profiles"
                    | "burst.check"
                    | "archived.report"
                    | "file.find"
                    | "file.read"
            ) || ALL.contains(&op),
            "{op} is not a read this view may send"
        );
    }
    sent
}

fn id_of(sent: &[(String, Value)], op: &str) -> u64 {
    let mut found = sent.iter().filter(|(_, f)| f["op"] == op);
    let id = found.next().expect(op).1["id"].as_u64().unwrap();
    assert!(found.next().is_none(), "{op} was sent twice");
    id
}

fn reply(reads: &mut Reads, host: &str, id: u64, result: Value) -> Vec<Update> {
    reads.line(
        host,
        &json!({"version": 1, "id": id, "result": result}).to_string(),
    )
}

/// Greets and negotiates; returns the reads the host was then sent.
fn connect(reads: &mut Reads, host: &str, operations: &[&str]) -> Vec<(String, Value)> {
    reads.line(host, UP);
    let ping = id_of(&sent(reads), "ping");
    let protocol = json!({"version": 1, "operations": operations, "audiences": ["app"]});
    reply(
        reads,
        host,
        ping,
        json!({"runtime": "typescript", "protocol": protocol, "archiveTranscriptScope": true}),
    );
    sent(reads)
}

fn slice(text: &str) -> Value {
    json!({"messages": [{"id": "m", "role": "user", "text": text}]})
}

fn texts(updates: &[Update]) -> Vec<&str> {
    updates
        .iter()
        .filter_map(|u| match u {
            Update::Transcript { messages, .. } => Some(messages[0].text.as_str()),
            _ => None,
        })
        .collect()
}

#[test]
fn a_late_reply_for_an_earlier_selection_never_lands() {
    let mut reads = Reads::new(["local".to_owned()]);
    connect(&mut reads, "local", &ALL);
    let a = Target::worker("local", "Atlas", "block:a");
    let b = Target::worker("local", "Atlas", "block:b");
    let ask = |reads: &mut Reads, target: &Target| {
        reads.select(target.clone());
        id_of(&sent(reads), "transcript.slice")
    };
    let first = ask(&mut reads, &a);
    let middle = ask(&mut reads, &b);
    let last = ask(&mut reads, &a);

    assert_eq!(
        texts(&reply(&mut reads, "local", last, slice("final"))),
        ["final"]
    );
    assert!(reply(&mut reads, "local", middle, slice("b")).is_empty());
    assert!(reply(&mut reads, "local", first, slice("oldest")).is_empty());

    // A session-only selection sends no transcript read, and still retires the worker's.
    let open = ask(&mut reads, &b);
    reads.select(Target::session("local", "Atlas"));
    assert!(reply(&mut reads, "local", open, slice("left")).is_empty());
}

#[test]
fn a_retired_selection_neither_succeeds_nor_fails_into_the_view() {
    let mut reads = Reads::new(["local".to_owned()]);
    connect(&mut reads, "local", &ALL);
    let ask = |reads: &mut Reads, block: &str| {
        reads.select(Target::worker("local", "Atlas", block));
        id_of(&sent(reads), "transcript.slice")
    };
    let failed_blocks = |updates: &[Update]| -> Vec<String> {
        updates
            .iter()
            .filter_map(|u| match u {
                Update::Failed {
                    read: Read::Transcript { block, .. },
                    ..
                } => Some(block.clone()),
                _ => None,
            })
            .collect()
    };
    let retired_a = ask(&mut reads, "block:a");
    let retired_b = ask(&mut reads, "block:b");
    ask(&mut reads, "block:a");

    let refusal = json!({"version": 1, "id": retired_b, "code": "operation_failed", "error": "no"});
    assert!(reads.line("local", &refusal.to_string()).is_empty());
    assert!(reply(&mut reads, "local", retired_a, slice("late")).is_empty());

    ask(&mut reads, "block:b");
    ask(&mut reads, "block:c");
    // Only the open conversation's read is reported lost.
    assert_eq!(failed_blocks(&reads.closed("local")), ["block:c"]);
}

/// Waits until `done` accepts an update.
fn until(client: &mut Client, done: impl Fn(&Update) -> bool) {
    let deadline = Instant::now() + Duration::from_secs(20);
    while !client
        .wait(Duration::from_secs(5))
        .unwrap_or_default()
        .iter()
        .any(&done)
    {
        assert!(Instant::now() < deadline, "the update never came");
    }
}

#[test]
fn a_stalled_owner_blocks_neither_selection_nor_shutdown() {
    // Negotiates, records its pid, then never reads again.
    let pid_file = std::env::temp_dir().join(format!("rune-stalled-{}", std::process::id()));
    let script = format!(
        r#"echo $$ > '{}'
        echo '{{"version":1,"engine":"typescript","link":"up"}}'
        read ping
        echo '{{"id":1,"result":{{"runtime":"typescript"}}}}'
        exec sleep 60"#,
        pid_file.display()
    );
    let relay = ["sh", "-c", &script].map(String::from).to_vec();
    let mut client = Client::connect(vec![("local".into(), relay)], || {});
    until(&mut client, |u| {
        matches!(
            u,
            Update::Host {
                status: HostStatus::Ready,
                ..
            }
        )
    });

    // Far more than a pipe holds; a write on this thread would hang for the full minute.
    let started = Instant::now();
    for _ in 0..5_000 {
        client.select(Target::worker("local", "Atlas", "block:a"));
    }
    drop(client);
    assert!(started.elapsed() < Duration::from_secs(30));

    let pid = std::fs::read_to_string(&pid_file).unwrap();
    std::fs::remove_file(pid_file).unwrap();
    let alive = std::process::Command::new("kill")
        .args(["-0", pid.trim()])
        .stderr(std::process::Stdio::null())
        .status()
        .unwrap();
    assert!(!alive.success(), "the relay outlived its client");
}

fn screens(updates: &[Update]) -> Vec<(&Target, &str)> {
    updates
        .iter()
        .filter_map(|u| match u {
            Update::Screen { target, text } => Some((target, text.as_str())),
            _ => None,
        })
        .collect()
}

/// `useScreenState` over the desktop's `screen` read: one request at a time, and a capture asked
/// for one worker never shows after the window moved to another, even while it is held.
#[test]
fn a_screen_is_read_for_its_selection_alone_one_at_a_time() {
    let mut reads = Reads::new(["local".to_owned()]);
    connect(&mut reads, "local", &ALL);
    let a = Target::worker("local", "Atlas", "block:a");
    let b = Target::worker("local", "Atlas", "block:b");
    reads.select(a.clone());
    sent(&mut reads);
    assert!(reads.read_screen().is_empty());
    let asked = sent(&mut reads);
    let held = id_of(&asked, "screen");
    assert_eq!(
        asked[0].1["params"],
        json!({"block": "block:a", "bytes": 65536})
    );
    // While A's capture is held, nothing more is asked for A.
    reads.read_screen();
    assert!(
        sent(&mut reads).is_empty(),
        "a second read while one is in flight"
    );
    reads.select(b.clone());
    sent(&mut reads);
    // A's answer may never come, so B does not wait for it. If it comes, it is dropped.
    reads.read_screen();
    let b_read = id_of(&sent(&mut reads), "screen");
    assert!(reply(&mut reads, "local", held, json!("A's screen")).is_empty());
    let tall: Vec<String> = (0..450).map(|i| format!("line {i}")).collect();
    let updates = reply(&mut reads, "local", b_read, json!(tall.join("\n")));
    let shown = screens(&updates);
    assert_eq!(shown.len(), 1);
    assert_eq!(shown[0].0, &b);
    // The desktop keeps the last 400 lines.
    assert!(shown[0].1.starts_with("line 50\n") && shown[0].1.ends_with("line 449"));
    // Back on A, then away before its reply: nothing lands, and its failure is not reported.
    reads.select(a);
    reads.read_screen();
    let late = id_of(&sent(&mut reads), "screen");
    reads.select(b);
    assert!(reply(&mut reads, "local", late, json!("late")).is_empty());
    reads.read_screen();
    let failing = id_of(&sent(&mut reads), "screen");
    reads.select(Target::session("local", "Atlas"));
    sent(&mut reads); // the session's Board
    let code = json!({"version": 1, "id": failing, "code": "unavailable"}).to_string();
    assert!(reads.line("local", &code).is_empty());
    assert!(reads.read_screen().is_empty() && sent(&mut reads).is_empty());
}

/// A host that does not offer `screen` is never sent one: the view hears so once per ask.
#[test]
fn a_host_without_screen_is_not_asked_for_one() {
    let mut reads = Reads::new(["local".to_owned()]);
    connect(
        &mut reads,
        "local",
        &["portfolio", "board", "transcript.slice"],
    );
    reads.select(Target::worker("local", "Atlas", "block:a"));
    sent(&mut reads);
    let updates = reads.read_screen();
    assert!(matches!(&updates[..],
        [Update::Failed { read: Read::Screen { .. }, code, .. }] if code == "unsupported_operation"));
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn an_unknown_or_unavailable_host_is_sent_nothing() {
    let mut reads = Reads::new(["local".to_owned(), "studio".to_owned()]);
    connect(&mut reads, "local", &ALL);
    for host in ["studio", "nowhere"] {
        assert!(
            reads
                .select(Target::worker(host, "Atlas", "block:a"))
                .is_empty()
        );
        assert!(
            sent(&mut reads).is_empty(),
            "{host} or its namesake was asked"
        );
    }
    // The selection made while a host was away is read when it arrives.
    reads.select(Target::worker("studio", "Atlas", "block:a"));
    let asked = connect(&mut reads, "studio", &ALL);
    assert!(asked.iter().all(|(host, _)| host == "studio"));
    id_of(&asked, "transcript.slice");
}

#[test]
fn inventory_follows_the_portfolio_and_only_advertised_operations_are_sent() {
    let mut reads = Reads::new(["local".to_owned()]);
    let asked = connect(&mut reads, "local", &["portfolio", "board"]);
    assert_eq!(asked[0].1["audience"], "app");
    let portfolio = id_of(&asked, "portfolio");
    reply(
        &mut reads,
        "local",
        portfolio,
        json!([{"name": "Atlas", "effort": true, "live": true},
               {"name": "Gone", "effort": true, "live": false}]),
    );
    let asked = sent(&mut reads);
    let board = id_of(&asked, "board");
    assert_eq!(asked[0].1["params"], json!({"effort": "Atlas"}));
    let updates = reply(
        &mut reads,
        "local",
        board,
        json!({"name": "Atlas", "host": "local", "blocks": [{"id": "block:a", "name": "A", "state": "working"}]}),
    );
    assert!(
        matches!(&updates[..], [Update::Workers { rows: Rows { workers, .. }, .. }] if workers[0].state == "working")
    );

    let updates = reads.select(Target::worker("local", "Atlas", "block:a"));
    assert!(
        matches!(&updates[..], [Update::Failed { code, .. }] if code == "unsupported_operation")
    );
    let board = id_of(&sent(&mut reads), "board");
    let updates = reply(&mut reads, "local", board, json!({}));
    assert!(matches!(&updates[..], [Update::Failed { code, .. }] if code == "invalid_result"));
}

#[test]
fn rex_down_keeps_transcripts_and_a_reconnect_reads_afresh() {
    let mut reads = Reads::new(["local".to_owned()]);
    let asked = connect(&mut reads, "local", &ALL);
    let portfolio = id_of(&asked, "portfolio");
    let updates = reads.line("local", DOWN);
    assert!(updates.contains(&Update::Failed {
        host: "local".into(),
        read: Read::Portfolio,
        code: "unavailable".into()
    }));
    reads.select(Target::worker("local", "Atlas", "block:a"));
    let lost = id_of(&sent(&mut reads), "transcript.slice");

    let updates = reads.closed("local");
    assert!(updates.contains(&Update::Host {
        host: "local".into(),
        status: HostStatus::Disconnected
    }));
    assert!(sent(&mut reads).is_empty());

    let asked = connect(&mut reads, "local", &ALL);
    let ops: Vec<_> = asked.iter().map(|(_, f)| f["op"].clone()).collect();
    assert_eq!(ops, ["portfolio", "board", "transcript.slice"]);
    let fresh = id_of(&asked, "transcript.slice");
    assert!(fresh > lost && fresh > portfolio);
    assert!(reply(&mut reads, "local", lost, slice("stale")).is_empty());

    // A change event re-reads the open conversation once the read in flight has landed.
    changed_a(&mut reads);
    reads.tick(0.0);
    assert!(sent(&mut reads).is_empty());
    assert_eq!(
        texts(&reply(&mut reads, "local", fresh, slice("older"))),
        ["older"]
    );
    reads.tick(0.0);
    let changed = id_of(&sent(&mut reads), "transcript.slice");
    assert_eq!(
        texts(&reply(&mut reads, "local", changed, slice("newer"))),
        ["newer"]
    );
}

#[test]
fn the_client_starts_the_relay_again_after_it_ends() {
    // A relay that greets, answers the ping and exits.
    let script = r#"echo '{"version":1,"engine":"typescript","link":"up"}'
        read ping
        id=${ping#*\"id\":}; id=${id%%,*}; id=${id%\}}
        echo "{\"id\":$id,\"result\":{\"runtime\":\"typescript\"}}""#;
    let relay = ["sh", "-c", script].map(String::from).to_vec();
    let mut client = Client::connect(vec![("local".into(), relay)], || {});
    let mut seen = vec![];
    let deadline = Instant::now() + Duration::from_secs(20);
    while seen.len() < 4 {
        assert!(Instant::now() < deadline, "only saw {seen:?}");
        for update in client.wait(Duration::from_secs(5)).unwrap_or_default() {
            if let Update::Host { status, .. } = update {
                seen.push(status);
            }
        }
    }
    use HostStatus::{Disconnected, Ready};
    assert_eq!(seen[..4], [Ready, Disconnected, Ready, Disconnected]);
}

fn board_stamp(epoch: &str, sequence: u64) -> Value {
    json!({"host": "local", "epoch": epoch, "sequence": sequence, "observedAt": "2026-12-13T10:00:00Z"})
}

fn board(epoch: &str, sequence: u64, state: &str) -> Value {
    json!({
        "host": "local", "name": "Atlas",
        "revision": board_stamp(epoch, sequence),
        "blocks": [
            {"id": "block:a", "name": "Worker A", "state": state},
            {"id": "block:b", "name": "Worker B", "state": "idle"}
        ]
    })
}

fn patch(reads: &mut Reads, host: &str, patch: Value) -> Vec<Update> {
    reads.line(host, &json!({"version": 1, "patch": patch}).to_string())
}

#[test]
fn board_stream_recovers_from_a_gap_and_retires_the_previous_epoch() {
    let mut reads = Reads::new(["local".into(), "studio".into()]);
    for (host, epoch) in [("local", "a"), ("studio", "s")] {
        connect(&mut reads, host, &ALL);
        reads.select(Target::session(host, "Atlas"));
        let baseline = id_of(&sent(&mut reads), "board");
        reply(&mut reads, host, baseline, board(epoch, 4, "idle"));
    }
    let change = |epoch, sequence, fields| json!({"effort": "Atlas", "block": "block:a", "revision": board_stamp(epoch, sequence), "fields": fields});
    let updates = patch(
        &mut reads,
        "local",
        change("a", 5, json!({"state": "working"})),
    );
    assert!(
        matches!(&updates[..], [Update::Workers { host, rows: Rows { workers, .. }, .. }]
        if host == "local" && workers[0].name == "Worker A" && workers[0].state == "working"
            && workers[1].state == "idle")
    );
    let updates = patch(
        &mut reads,
        "local",
        change("a", 6, json!({"name": "Renamed"})),
    );
    assert!(
        matches!(&updates[..], [Update::Workers { rows: Rows { workers, .. }, .. }]
        if workers[0].name == "Renamed" && workers[0].state == "working")
    );
    assert!(
        patch(
            &mut reads,
            "local",
            change("a", 5, json!({"state": "stale"}))
        )
        .is_empty()
    );
    assert!(sent(&mut reads).is_empty());

    assert!(patch(&mut reads, "local", change("a", 9, json!({"state": "gap"}))).is_empty());
    let asked = sent(&mut reads);
    assert_eq!(asked[0].0, "local");
    let resync = id_of(&asked, "board");
    assert_eq!(asked[0].1["params"]["effort"], "Atlas");
    let updates = reply(&mut reads, "local", resync, board("a", 9, "blocked"));
    assert!(
        matches!(&updates[..], [Update::Workers { rows: Rows { workers, .. }, .. }] if workers[0].state == "blocked")
    );

    reads.select(Target::session("local", "Atlas"));
    let held = id_of(&sent(&mut reads), "board");
    reads.closed("local");
    let asked = connect(&mut reads, "local", &ALL);
    let restored = id_of(&asked, "board");
    let updates = reply(&mut reads, "local", restored, board("b", 1, "restarted"));
    assert!(
        matches!(&updates[..], [Update::Workers { rows: Rows { workers, .. }, .. }] if workers[0].state == "restarted")
    );
    assert!(reply(&mut reads, "local", held, board("a", 10, "late transport")).is_empty());
    reads.select(Target::session("local", "Atlas"));
    let current_request = id_of(&sent(&mut reads), "board");
    assert!(
        reply(
            &mut reads,
            "local",
            current_request,
            board("a", 11, "retired epoch")
        )
        .is_empty()
    );
    assert!(
        patch(
            &mut reads,
            "local",
            change("a", 12, json!({"state": "retired"}))
        )
        .is_empty()
    );
    let updates = patch(
        &mut reads,
        "local",
        change("b", 2, json!({"name": "Current"})),
    );
    assert!(
        matches!(&updates[..], [Update::Workers { rows: Rows { workers, .. }, .. }]
        if workers[0].name == "Current" && workers[0].state == "restarted")
    );
    let updates = patch(
        &mut reads,
        "studio",
        change("s", 5, json!({"name": "Remote"})),
    );
    assert!(
        matches!(&updates[..], [Update::Workers { host, rows: Rows { workers, .. }, .. }]
        if host == "studio" && workers[0].name == "Remote" && workers[0].state == "idle")
    );
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn a_gap_seen_during_an_older_board_read_is_resynced_if_its_reply_misses_the_gap() {
    let mut reads = Reads::new(["local".into()]);
    connect(&mut reads, "local", &ALL);
    let target = Target::session("local", "Atlas");
    reads.select(target.clone());
    let first = id_of(&sent(&mut reads), "board");
    reply(&mut reads, "local", first, board("a", 4, "idle"));

    reads.select(target);
    let in_flight = id_of(&sent(&mut reads), "board");
    let mut foreign = board_stamp("foreign", 99);
    foreign["host"] = "studio".into();
    assert!(patch(&mut reads, "local", json!({
        "effort": "Atlas", "block": "block:a", "fields": {"state": "foreign"}, "revision": foreign
    })).is_empty());

    for seq in [8, 9] {
        assert!(patch(&mut reads, "local", json!({
            "effort": "Atlas", "block": "block:a", "fields": {"state": "blocked"}, "revision": board_stamp("a", seq)
        })).is_empty());
    }
    assert!(
        sent(&mut reads).is_empty(),
        "the in-flight read may still cover the gap"
    );
    reply(&mut reads, "local", in_flight, board("a", 8, "working"));
    let refresh = id_of(&sent(&mut reads), "board");
    let updates = reply(&mut reads, "local", refresh, board("a", 9, "blocked"));
    assert!(
        matches!(&updates[..], [Update::Workers { rows: Rows { workers, .. }, .. }] if workers[0].state == "blocked")
    );
    assert!(sent(&mut reads).is_empty());
}

/// Archive's dry run is read on the effort's own host, with exactly the `close` params, and its
/// reply carries every resource's id and fingerprint. A host without it is asked nothing.
#[test]
fn archive_preview_is_read_on_its_own_host_with_close_params() {
    let ops = ["portfolio", "board", "upkeep.preview"];
    let mut reads = Reads::new(["local".to_owned(), "studio".to_owned()]);
    connect(&mut reads, "local", &ops);
    connect(&mut reads, "studio", &["portfolio", "board"]);
    sent(&mut reads);
    assert!(
        reads
            .read_preview(&Target::session("local", "Atlas"), "close")
            .is_empty()
    );
    let asked = sent(&mut reads);
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0].0, "local");
    assert_eq!(
        asked[0].1["params"],
        json!({"effort": "Atlas", "action": "close"})
    );
    let id = id_of(&asked, "upkeep.preview");
    let (a, f) = ("a".repeat(64), "f".repeat(64));
    let updates = reply(
        &mut reads,
        "local",
        id,
        json!({"lines": ["would close Worker A (agent)"], "resources": [{"id": a, "fingerprint": f, "label": "Atlas"}]}),
    );
    assert!(matches!(&updates[..],
        [Update::Preview { host, session, action, lines, resources, block: None, finished_only: false }]
            if host == "local" && session == "Atlas" && *action == "close" && lines.len() == 1 && resources.len() == 1 && resources[0].id == a && resources[0].fingerprint == f && resources[0].label == "Atlas"));
    let updates = reads.read_preview(&Target::session("studio", "Atlas"), "close");
    assert!(matches!(&updates[..],
        [Update::Failed { read: Read::Preview { .. }, code, .. }] if code == "unsupported_operation"));
    assert!(sent(&mut reads).is_empty(), "studio or local was asked");
    // A reply missing a fingerprint is not a preview.
    reads.read_preview(&Target::session("local", "Atlas"), "close");
    let id = id_of(&sent(&mut reads), "upkeep.preview");
    let updates = reply(
        &mut reads,
        "local",
        id,
        json!({"lines": [], "resources": [{"id": a}]}),
    );
    assert!(matches!(&updates[..],
        [Update::Failed { read: Read::Preview { .. }, code, .. }] if code == "invalid_result"));
}

fn diffs(updates: &[Update]) -> Vec<(&Target, bool, Option<&str>)> {
    updates
        .iter()
        .filter_map(|u| match u {
            Update::Diff {
                target,
                recorded,
                diff,
            } => Some((target, *recorded, diff["source"].as_str())),
            _ => None,
        })
        .collect()
}

fn ready(source: &str) -> Value {
    json!({"status": "ready", "diff": {"source": source, "base": null, "branch": null, "files": [], "note": null}})
}

#[test]
fn changes_are_read_for_the_open_worker_alone_on_its_own_host() {
    let mut reads = Reads::new(["local".to_owned(), "studio".to_owned()]);
    let ops = ["portfolio", "board", "transcript.slice", "block.diff"];
    connect(&mut reads, "local", &ops);
    connect(&mut reads, "studio", &ops);
    let a = Target::worker("local", "Atlas", "block:a");
    let namesake = Target::worker("studio", "Atlas", "block:a");

    reads.select(a.clone());
    sent(&mut reads);
    assert!(reads.read_diff(false).0);
    let first = sent(&mut reads);
    assert_eq!(first[0].0, "local");
    assert_eq!(
        first[0].1["params"],
        json!({"effort": "Atlas", "block": "block:a", "recorded": false})
    );
    // One read of a comparison at a time; the other comparison is its own.
    assert!(!reads.read_diff(false).0);
    assert!(reads.read_diff(true).0);
    let recorded = sent(&mut reads);

    reads.select(namesake.clone());
    sent(&mut reads);
    assert!(reads.read_diff(false).0);
    let second = sent(&mut reads);
    assert_eq!(second[0].0, "studio");

    // The earlier selection's answers, late: neither lands.
    let id = |sent: &[(String, Value)]| id_of(sent, "block.diff");
    assert_eq!(
        reply(&mut reads, "local", id(&first), ready("checkout")),
        []
    );
    assert_eq!(reply(&mut reads, "local", id(&recorded), ready("jj")), []);
    assert_eq!(
        diffs(&reply(&mut reads, "studio", id(&second), ready("checkout"))),
        [(&namesake, false, Some("checkout"))]
    );

    // A PR that could not be read is a note, not a source; a missing block is a failure.
    reads.read_diff(false);
    let pr = id(&sent(&mut reads));
    let failed = json!({"status": "unavailable", "reason": "read_failed", "diff": {"source": "pr", "base": "u", "branch": null, "files": [], "note": "n"}});
    assert_eq!(
        diffs(&reply(&mut reads, "studio", pr, failed)),
        [(&namesake, false, None)]
    );
    reads.read_diff(false);
    let gone = id(&sent(&mut reads));
    let missing = json!({"status": "unavailable", "reason": "block_unavailable", "diff": {"source": null, "base": null, "branch": null, "files": [], "note": "Block missing."}});
    assert!(matches!(
        &reply(&mut reads, "studio", gone, missing)[..],
        [Update::Failed { code, .. }] if code == "block_unavailable"
    ));

    // A host that is gone is asked nothing, and no other host's namesake is asked for it.
    reads.closed("studio");
    assert!(!reads.read_diff(false).0);
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn transcript_tool_results_reuse_the_pending_call_id() {
    use model::transcript_tool::ResultState;

    let fixture: Value =
        serde_json::from_str(include_str!("../../tests/fixtures/rune/tool-rows.json")).unwrap();
    let mut reads = Reads::new(["local".into()]);
    connect(&mut reads, "local", &ALL);
    let target = Target::worker("local", "Atlas", "block:a");
    reads.select(target.clone());
    let pending = id_of(&sent(&mut reads), "transcript.slice");
    let first = reply(
        &mut reads,
        "local",
        pending,
        json!({"messages": fixture["messages"]}),
    );
    let [
        Update::Transcript {
            target: observed,
            messages,
            ..
        },
    ] = first.as_slice()
    else {
        panic!("expected one transcript for {target:?}: {first:?}");
    };
    assert_eq!(observed, &target);
    let pending = &messages[4];
    assert_eq!(pending.tool.as_ref().unwrap().result, ResultState::Pending);
    assert!(messages[3].tool.is_none());
    assert_eq!(
        messages[5].tool.as_ref().unwrap().detail(),
        "Recorded legacy input."
    );

    changed_a(&mut reads);
    reads.tick(0.0);
    let refreshed = id_of(&sent(&mut reads), "transcript.slice");
    let mut updated = fixture["messages"].clone();
    updated[4] = fixture["result"].clone();
    let result = reply(&mut reads, "local", refreshed, json!({"messages": updated}));
    let [
        Update::Transcript {
            target: observed,
            messages,
            ..
        },
    ] = result.as_slice()
    else {
        panic!("expected one updated transcript for {target:?}: {result:?}");
    };
    assert_eq!(observed, &target);
    assert_eq!(messages[4].id, pending.id);
    let tool = messages[4].tool.as_ref().unwrap();
    assert_eq!(tool.result, ResultState::Finished);
    assert!(tool.detail().ends_with("Found one example phrase."));
}

#[test]
fn harness_discovery_is_exact_and_stale_a_b_a_is_discarded() {
    use engine::composer::Scope;
    let mut reads = Reads::new(["local".into(), "studio".into()]);
    let ops = [
        "portfolio",
        "board",
        "transcript.slice",
        "harness.commands",
        "harness.models",
    ];
    connect(&mut reads, "local", &ops);
    connect(&mut reads, "studio", &ops);
    let a = Scope::new(Target::worker("local", "Atlas", "block:a"), Some("codex"));
    let b = Scope::new(Target::worker("studio", "Atlas", "block:a"), None);
    let mut held = vec![];
    for scope in [&a, &b, &a] {
        reads.select(scope.target.clone());
        sent(&mut reads);
        assert!(reads.read_composer(scope, true, true).is_empty());
        let requested = sent(&mut reads);
        assert_eq!(requested.len(), 2);
        for (host, frame) in &requested {
            assert_eq!(host, &scope.target.host);
            assert_eq!(
                frame["params"],
                json!({"block":"block:a","harness":scope.harness})
            );
        }
        held.push((
            scope.clone(),
            id_of(&requested, "harness.models"),
            id_of(&requested, "harness.commands"),
        ));
        assert!(reads.read_composer(scope, true, true).is_empty());
        assert!(sent(&mut reads).is_empty());
    }
    let (scope, models, commands) = held.pop().unwrap();
    let result = json!({"harness":"codex","models":[],"efforts":[],"fast":false,"current":{"model":null,"effort":null,"fast":null}});
    assert!(
        matches!(&reply(&mut reads, &scope.target.host, models, result.clone())[..], [Update::ComposerModels { scope: got, models: Some(_) }] if got == &a)
    );
    assert!(
        matches!(&reply(&mut reads, &scope.target.host, commands, json!([]))[..], [Update::ComposerCommands { scope: got, commands }] if got == &a && commands.is_empty())
    );
    for (scope, models, commands) in held {
        assert!(reply(&mut reads, &scope.target.host, models, result.clone()).is_empty());
        assert!(reply(&mut reads, &scope.target.host, commands, json!([])).is_empty());
    }
    // An old owner does not receive unsupported discovery operations.
    reads.line("studio", DOWN);
    let mut old = Reads::new(["studio".into()]);
    connect(&mut old, "studio", &ALL);
    old.select(b.target.clone());
    sent(&mut old);
    assert_eq!(old.read_composer(&b, true, true).len(), 2);
    assert!(sent(&mut old).is_empty());
}

#[test]
fn owner_inventory_never_aliases_two_same_host_selectors() {
    let mut reads = Reads::new(["local".into(), "studio".into()]);
    for host in ["local", "studio"] {
        let asked = connect(&mut reads, host, &["portfolio", "board"]);
        let portfolio = id_of(&asked, "portfolio");
        // A configured effort takes precedence over a plain Rex label when name is equal.
        // Neither of two plain rows with an identical selector can be addressed independently.
        let updates = reply(
            &mut reads,
            host,
            portfolio,
            json!([
                {"name":"Atlas", "effort":false,"live":true,"session":"Alias"},
                {"name":"Atlas", "effort":true,"live":true,"session":"Atlas", "projectKey":"project"},
                {"name":"Separate", "effort":false,"live":true,"session":"Separate"},
                {"name":"Ambiguous", "effort":false,"live":true},
                {"name":"Ambiguous", "effort":false,"live":true},
                {"name":"Duplicate", "effort":true,"live":true},
                {"name":"Duplicate", "effort":true,"live":true}
            ]),
        );
        let [
            Update::Sessions {
                host: result_host,
                sessions,
            },
            Update::Failed {
                host: error_host,
                read: Read::Portfolio,
                code,
            },
            Update::Failed {
                read: Read::Board { session: ambiguous },
                code: ambiguous_code,
                ..
            },
            Update::Failed {
                read: Read::Board { session: duplicate },
                code: duplicate_code,
                ..
            },
        ] = updates.as_slice()
        else {
            panic!("{updates:?}")
        };
        assert_eq!(result_host, host);
        assert_eq!(error_host, host);
        assert_eq!(code, "ambiguous_session");
        assert_eq!(
            (ambiguous.as_str(), ambiguous_code.as_str()),
            ("Ambiguous", "ambiguous_session")
        );
        assert_eq!(
            (duplicate.as_str(), duplicate_code.as_str()),
            ("Duplicate", "ambiguous_session")
        );
        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0].id, "Atlas");
        assert!(sessions[0].effort);
        assert_eq!(sessions[0].label.as_deref(), Some("Atlas"));
        assert_eq!(sessions[1].id, "Separate");
        assert!(!sessions[1].effort);
        let frames = sent(&mut reads);
        assert_eq!(frames.len(), 2);
        assert!(
            frames
                .iter()
                .all(|(on, frame)| on == host && frame["op"] == "board")
        );
        assert_eq!(frames[0].1["params"], json!({"effort":"Atlas"}));
        assert_eq!(frames[1].1["params"], json!({"effort":"Separate"}));
    }
}

#[test]
fn archived_transcript_is_scoped_and_independent_of_live_selection() {
    let mut reads = Reads::new(["local".into(), "studio".into()]);
    connect(&mut reads, "local", &ALL);
    connect(&mut reads, "studio", &ALL);
    let local = Target::worker("local", "Atlas", "block:a");
    let studio = Target::worker("studio", "Atlas", "block:a");
    reads.select(local.clone());
    let live = id_of(&sent(&mut reads), "transcript.slice");
    assert!(reads.read_archive_transcript(&studio, 1).is_empty());
    let requests = reads.take_outgoing();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].0, "studio");
    let frame: Value = serde_json::from_str(&requests[0].1).unwrap();
    assert_eq!(frame["op"], "transcript.slice");
    assert_eq!(frame["archiveTranscript"], true);
    assert_eq!(
        frame["params"],
        json!({"effort":"Atlas", "block":"block:a", "query":{"limit":100}})
    );
    let first = frame["id"].as_u64().unwrap();
    reads.cancel_archive_transcript();
    assert!(reply(&mut reads, "studio", first, slice("old archive")).is_empty());
    let updates = reply(&mut reads, "local", live, slice("live transcript"));
    assert_eq!(texts(&updates), ["live transcript"]);
    reads.read_archive_transcript(&studio, 2);
    let second = id_of(&sent(&mut reads), "transcript.slice");
    let markdown = "Studio archive\n\n```text\nsynthetic example\n```";
    let updates = reply(
        &mut reads,
        "studio",
        second,
        json!({
            "start": 0,
            "messages": [
                {"id": "archived-prose", "role": "assistant", "text": markdown},
                {"id": "archived-tool", "role": "tool", "text": "Read",
                 "tool": {"name": "Read", "input": {"path": "example.txt"},
                          "done": true, "output": "Synthetic archived result"}},
            ],
        }),
    );
    let [
        Update::ArchiveTranscript {
            target,
            generation: 2,
            messages,
        },
    ] = updates.as_slice()
    else {
        panic!("expected the current archive reply, got {updates:?}");
    };
    assert_eq!(*target, studio);
    assert_eq!(messages.len(), 2);
    assert_eq!(messages[0].text, markdown);
    assert_eq!(messages[1].id, "archived-tool");
    assert!(
        messages[1]
            .tool
            .as_ref()
            .unwrap()
            .detail()
            .ends_with("Synthetic archived result")
    );
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn an_old_peer_relay_cannot_downgrade_an_archive_to_a_block_only_read() {
    let mut reads = Reads::new(["studio".into()]);
    reads.line("studio", UP);
    let ping = id_of(&sent(&mut reads), "ping");
    reply(
        &mut reads,
        "studio",
        ping,
        json!({"runtime":"typescript", "protocol":{"version":1,"operations":ALL}}),
    );
    sent(&mut reads);
    let target = Target::worker("studio", "Atlas", "block:a");
    let updates = reads.read_archive_transcript(&target, 1);
    assert!(
        matches!(&updates[..], [Update::Failed { host, read: Read::ArchiveTranscript { target: refused, generation: 1 }, code }] if host == "studio" && *refused == target && code == "unsupported_operation")
    );
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn archived_report_uses_only_its_explicit_owner_and_discards_retired_reads() {
    let mut reads = Reads::new(["local".into(), "studio".into(), "attic".into()]);
    let capable = ["portfolio", "board", "archived.report"];
    connect(&mut reads, "local", &capable);
    connect(&mut reads, "attic", &["portfolio", "board"]);
    connect(&mut reads, "studio", &capable);
    let studio = Target::worker("studio", "Atlas", "block:helper");
    let path = "/fixture/report #%.md";
    let payload = json!({"kind":"text","path":path,"text":"# Fixture","truncated":false});
    assert!(reads.archive_report_support("studio").unwrap().1.is_some());
    // The same namesake under Local travels only over the existing owner link, even with Rex down.
    let local = Target::worker("local", "Atlas", "block:helper");
    reads.line("local", DOWN);
    assert!(reads.read_archive_report(&local, path, 1).is_empty());
    let outgoing = sent(&mut reads);
    let local_id = id_of(&outgoing, "archived.report");
    assert_eq!(outgoing[0].0, "local");
    assert_eq!(outgoing[0].1["audience"], "app");
    assert_eq!(
        outgoing[0].1["params"],
        json!({"effort":"Atlas","block":"block:helper","path":path})
    );
    let local_reply = reply(&mut reads, "local", local_id, payload.clone());
    assert!(
        matches!(&local_reply[..], [Update::ArchiveReport { target, generation:1, .. }] if target == &local)
    );

    let attic = Target::worker("attic", "Atlas", "block:helper");
    assert!(matches!(
        reads.read_archive_report(&attic, path, 1).as_slice(),
        [Update::Failed { host, code, .. }] if host == "attic" && code == "unsupported_operation"
    ));
    assert!(sent(&mut reads).is_empty());
    reads.read_archive_report(&studio, path, 2);
    let old = sent(&mut reads);
    let old_id = id_of(&old, "archived.report");
    assert_eq!(old[0].0, studio.host);
    assert_eq!(
        old[0].1["params"],
        json!({"effort":"Atlas","block":"block:helper","path":path})
    );
    assert!(reply(&mut reads, "attic", old_id, payload.clone()).is_empty());

    let first_epoch = reads.archive_report_support("studio").unwrap().1.unwrap();
    reads.closed("studio");
    connect(&mut reads, "studio", &capable);
    assert_ne!(
        reads.archive_report_support("studio").unwrap().1,
        Some(first_epoch)
    );
    reads.read_archive_report(&studio, path, 3);
    let new_id = id_of(&sent(&mut reads), "archived.report");
    assert_ne!(old_id, new_id);
    assert!(reply(&mut reads, "studio", old_id, payload.clone()).is_empty());
    let updates = reply(&mut reads, "studio", new_id, payload.clone());
    assert!(
        matches!(&updates[..], [Update::ArchiveReport { target, generation: 3, report: Some(report), .. }]
        if target == &studio && report.path == path && report.text == "# Fixture")
    );
    reads.read_archive_report(&studio, path, 4);
    let closed = id_of(&sent(&mut reads), "archived.report");
    reads.cancel_archive_report();
    assert!(reply(&mut reads, "studio", closed, payload).is_empty());
}

#[test]
fn local_archive_report_requires_a_negotiated_app_link() {
    let mut reads = Reads::new(["local".into()]);
    reads.line("local", UP);
    let ping = id_of(&sent(&mut reads), "ping");
    reply(
        &mut reads,
        "local",
        ping,
        json!({
            "runtime":"typescript", "protocol":{"version":1,"operations":["archived.report"]}
        }),
    );
    sent(&mut reads);
    let target = Target::worker("local", "Atlas", "block:helper");
    assert!(
        matches!(reads.read_archive_report(&target, "/fixture/report.md", 1).as_slice(),
        [Update::Failed { code, .. }] if code == "unsupported_operation")
    );
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn different_upkeep_dry_runs_carry_the_original_action_and_skip_groups() {
    let mut reads = Reads::new(["local".into()]);
    connect(
        &mut reads,
        "local",
        &["portfolio", "board", "upkeep.preview"],
    );
    sent(&mut reads);
    reads.read_preview(&Target::session("local", "Atlas"), "sweep");
    let sweep = sent(&mut reads);
    let sweep_id = id_of(&sweep, "upkeep.preview");
    reads.read_preview(&Target::session("local", "Atlas"), "retire");
    let retire = sent(&mut reads);
    let retire_id = id_of(&retire, "upkeep.preview");
    assert_eq!(
        sweep[0].1["params"],
        json!({"effort":"Atlas", "action":"sweep"})
    );
    assert_eq!(
        retire[0].1["params"],
        json!({"effort":"Atlas", "action":"retire"})
    );
    let result = json!({"lines": ["would retire Worker A"], "resources": [{"id": "a".repeat(64), "fingerprint": "f".repeat(64), "label": "Worker A", "skipKey": "Worker A"}]});
    let updates = reply(&mut reads, "local", retire_id, result.clone());
    assert!(
        matches!(&updates[..], [Update::Preview { action, resources, .. }] if *action == "retire" && resources[0].skip_key.as_deref() == Some("Worker A"))
    );
    let updates = reply(&mut reads, "local", sweep_id, result);
    assert!(matches!(&updates[..], [Update::Preview { action, .. }] if *action == "sweep"));
}

#[test]
fn doctor_is_read_only_and_sent_to_the_local_owner_only() {
    let mut reads = Reads::new(["local".into(), "studio".into()]);
    let offers = ["portfolio", "board", "effort.diagnosis"];
    connect(&mut reads, "local", &offers);
    connect(&mut reads, "studio", &offers);
    sent(&mut reads);
    let refused = reads.read_preview(&Target::session("studio", "Atlas"), "doctor");
    assert!(
        matches!(&refused[..], [Update::Failed { host, read: Read::Preview { action, .. }, code }] if host == "studio" && *action == "doctor" && code == "local_only")
    );
    assert!(sent(&mut reads).is_empty());
    reads.read_preview(&Target::session("local", "Atlas"), "doctor");
    let asked = sent(&mut reads);
    assert_eq!(asked[0].1["params"], json!({"effort":"Atlas"}));
    let id = id_of(&asked, "effort.diagnosis");
    let updates = reply(
        &mut reads,
        "local",
        id,
        json!({"session":"Atlas", "problems":["Fixture warning"]}),
    );
    assert!(
        matches!(&updates[..], [Update::Preview { host, action, lines, resources, .. }] if host == "local" && *action == "doctor" && lines == &["Fixture warning"] && resources.is_empty())
    );
}

#[test]
fn burst_reads_are_owner_scoped_and_refused_plans_cannot_be_ready() {
    let mut reads = Reads::new(["local".into(), "studio".into()]);
    let operations = ["portfolio", "board", "profiles", "burst.check"];
    connect(&mut reads, "local", &operations);
    connect(&mut reads, "studio", &operations);
    sent(&mut reads);
    reads.burst_profiles("studio", "Atlas");
    let asked = sent(&mut reads);
    assert_eq!(asked[0].0, "studio");
    assert_eq!(asked[0].1["params"], json!({"effort":"Atlas"}));
    let id = id_of(&asked, "profiles");
    let updates = reply(
        &mut reads,
        "studio",
        id,
        json!([{"name":"backend","agent":"codex","default":true}]),
    );
    assert!(
        matches!(&updates[..], [Update::BurstProfiles {host, session, profiles}] if host == "studio" && session == "Atlas" && profiles[0].name == "backend")
    );
    reads.burst_check("studio", "Atlas", engine::BurstSpec::automatic("backend"));
    let asked = sent(&mut reads);
    assert_eq!(asked[0].0, "studio");
    assert_eq!(
        asked[0].1["params"],
        json!({"effort":"Atlas","profile":"backend"})
    );
    let id = id_of(&asked, "burst.check");
    let updates = reply(
        &mut reads,
        "studio",
        id,
        json!({
            "skills": [{"name":"test-skill","available":false,"path":"/skill","source":"/skill","reason":"Unavailable"}],
            "unavailable": ["test-skill"],
            "discoverable": [],
            "layout":{"policy":"automatic","checkout":"/fixture","role":"writer","refused":"Owner refusal"}
        }),
    );
    assert!(
        matches!(&updates[..], [Update::BurstChecked {host, session, spec, checked}] if host == "studio" && session == "Atlas" && spec.profile == "backend" && checked.problems.contains(&"Owner refusal".to_owned()) && !checked.ready(&[]))
    );
}

#[test]
fn ambiguous_owner_rejects_dashboard_reads_and_drops_their_late_answers() {
    let mut reads = Reads::new(["local".into(), "studio".into()]);
    let ops = [
        "portfolio",
        "board",
        "upkeep.preview",
        "effort.diagnosis",
        "profiles",
        "burst.check",
    ];
    let local = connect(&mut reads, "local", &ops);
    let studio = connect(&mut reads, "studio", &ops);
    assert!(
        reads
            .read_preview(&Target::session("local", "Same"), "sweep")
            .is_empty()
    );
    assert!(
        reads
            .read_preview(&Target::session("local", "Same"), "doctor")
            .is_empty()
    );
    assert!(reads.burst_profiles("local", "Same").is_empty());
    assert!(
        reads
            .burst_check("local", "Same", engine::BurstSpec::automatic("backend"))
            .is_empty()
    );
    let pending = sent(&mut reads);
    assert_eq!(pending.len(), 4);
    let ambiguous = json!([{"name":"Same","effort":true,"live":true},{"name":"Same","effort":true,"live":true}]);
    let updates = reply(&mut reads, "local", id_of(&local, "portfolio"), ambiguous);
    assert!(updates.iter().any(|u|matches!(u,Update::Failed{read:Read::Board{session},code,..} if session=="Same"&&code=="ambiguous_session")));
    for (host, frame) in pending {
        assert_eq!(host, "local");
        assert!(reply(&mut reads, &host, frame["id"].as_u64().unwrap(), json!({})).is_empty());
    }
    for updates in [
        reads.read_preview(&Target::session("local", "Same"), "sweep"),
        reads.read_preview(&Target::session("local", "Same"), "doctor"),
        reads.burst_profiles("local", "Same"),
        reads.burst_check("local", "Same", engine::BurstSpec::automatic("backend")),
    ] {
        assert!(
            matches!(updates.as_slice(),[Update::Failed{host,code,..}] if host=="local"&&code=="ambiguous_session")
        );
    }
    assert!(sent(&mut reads).is_empty());
    reply(
        &mut reads,
        "studio",
        id_of(&studio, "portfolio"),
        json!([{"name":"Same","effort":true,"live":true}]),
    );
    sent(&mut reads);
    assert!(reads.burst_profiles("studio", "Same").is_empty());
    assert!(
        reads
            .burst_check("studio", "Same", engine::BurstSpec::automatic("backend"))
            .is_empty()
    );
    let independent = sent(&mut reads);
    assert_eq!(independent.len(), 2);
    assert!(independent.iter().all(|(h, _)| h == "studio"));
}

#[test]
fn exact_retire_previews_keep_block_and_host_identity_even_when_replies_arrive_out_of_order() {
    let mut reads = Reads::new(["local".into(), "studio".into(), "limited".into()]);
    for host in ["local", "studio"] {
        connect(&mut reads, host, &["portfolio", "board", "upkeep.preview"]);
    }
    connect(&mut reads, "limited", &["portfolio", "board"]);
    let a = Target::worker("local", "Atlas", "block:a");
    let b = Target::worker("local", "Atlas", "block:b");
    let namesake = Target::worker("studio", "Atlas", "block:a");
    let mut requests = vec![];
    for target in [&a, &b, &namesake] {
        reads.read_preview(target, "retire");
        let frame = sent(&mut reads);
        assert_eq!(frame.len(), 1);
        assert_eq!(frame[0].0, target.host);
        assert_eq!(
            frame[0].1["params"],
            json!({"effort":"Atlas", "action":"retire", "block":target.worker, "exactBlock":true})
        );
        requests.push((target, id_of(&frame, "upkeep.preview")));
    }
    for (target, id) in requests.into_iter().rev() {
        let result = json!({"lines":["would retire Worker"], "resources":[{"id":"a".repeat(64), "fingerprint":"f".repeat(64), "label":"Worker"}]});
        let update = reply(&mut reads, &target.host, id, result);
        assert!(
            matches!(&update[..], [Update::Preview { host, session, block, action, .. }]
            if host == &target.host && session == &target.session && block == &target.worker && *action == "retire")
        );
    }
    let invalid = reads.read_preview(&a, "close");
    assert!(matches!(&invalid[..], [Update::Failed { code, .. }] if code == "invalid_params"));
    let invalid = reads.read_preview(&Target::worker("local", "Atlas", "Worker A"), "retire");
    assert!(matches!(&invalid[..], [Update::Failed { code, .. }] if code == "invalid_params"));
    let limited = reads.read_preview(&Target::worker("limited", "Atlas", "block:a"), "retire");
    assert!(
        matches!(&limited[..], [Update::Failed { host, code, .. }] if host == "limited" && code == "unsupported_operation")
    );
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn archived_and_live_composer_reads_survive_only_their_own_generations() {
    use engine::composer::Scope;
    let mut reads = Reads::new(["local".into(), "studio".into()]);
    let ops = [
        "portfolio",
        "board",
        "transcript.slice",
        "harness.commands",
        "harness.models",
    ];
    connect(&mut reads, "local", &ops);
    connect(&mut reads, "studio", &ops);
    let a = Scope::new(Target::worker("local", "Atlas", "block:a"), Some("codex"));
    let b = Scope::new(Target::worker("studio", "Atlas", "block:a"), Some("codex"));
    // Archive and live chat may contain the same bare block ID on a namesake host. Their
    // read keys must remain distinct even when opening the archive while composer reads wait.
    reads.select(a.target.clone());
    let live_a = id_of(&sent(&mut reads), "transcript.slice");
    assert!(reads.read_composer(&a, true, true).is_empty());
    let first_a = sent(&mut reads);
    assert!(reads.read_archive_transcript(&b.target, 1).is_empty());
    let archive_b = sent(&mut reads);
    assert_eq!(archive_b.len(), 1);
    assert_eq!(archive_b[0].0, "studio");
    assert_eq!(archive_b[0].1["archiveTranscript"], true);
    assert_eq!(
        archive_b[0].1["params"],
        json!({"effort":"Atlas","block":"block:a","query":{"limit":100}})
    );
    let archive_b_id = id_of(&archive_b, "transcript.slice");
    reads.select(b.target.clone());
    let live_b = id_of(&sent(&mut reads), "transcript.slice");
    reads.read_composer(&b, true, true);
    let held_b = sent(&mut reads);
    assert_ne!(archive_b_id, live_b);
    // Moving live selection must not retire an independently admitted archive read.
    assert!(
        matches!(&reply(&mut reads,"studio",archive_b_id,slice("archived studio"))[..], [Update::ArchiveTranscript { target,generation:1,messages }] if *target==b.target && messages[0].text=="archived studio")
    );
    // Cancel and replace the archive while a live model/commands reply is still pending.
    reads.read_archive_transcript(&b.target, 2);
    let retired_archive = id_of(&sent(&mut reads), "transcript.slice");
    reads.cancel_archive_transcript();
    reads.read_archive_transcript(&a.target, 3);
    let archive_a = sent(&mut reads);
    assert_eq!(archive_a[0].0, "local");
    assert_eq!(archive_a[0].1["params"]["block"], "block:a");
    let archive_a_id = id_of(&archive_a, "transcript.slice");
    reads.select(a.target.clone());
    let final_live_a = id_of(&sent(&mut reads), "transcript.slice");
    reads.read_composer(&a, true, true);
    let final_a = sent(&mut reads);
    let catalog = |model: &str| json!({"harness":"codex","models":[{"id":model,"label":model,"description":"fixture"}],"efforts":[],"fast":false,"current":{"model":model,"effort":null,"fast":null}});
    assert!(
        matches!(&reply(&mut reads,"local",id_of(&final_a,"harness.models"),catalog("final-a"))[..], [Update::ComposerModels{scope,models:Some(m)}] if *scope==a && m.current_model.as_deref()==Some("final-a"))
    );
    assert!(
        matches!(&reply(&mut reads,"local",id_of(&final_a,"harness.commands"),json!([]))[..], [Update::ComposerCommands{scope,commands}] if *scope==a && commands.is_empty())
    );
    assert!(
        reply(
            &mut reads,
            "studio",
            retired_archive,
            slice("retired archive")
        )
        .is_empty()
    );
    assert!(reply(&mut reads, "local", live_a, slice("retired live A")).is_empty());
    assert!(reply(&mut reads, "studio", live_b, slice("retired live B")).is_empty());
    for (scope, requests) in [(&a, first_a), (&b, held_b)] {
        assert!(
            reply(
                &mut reads,
                &scope.target.host,
                id_of(&requests, "harness.models"),
                catalog("retired")
            )
            .is_empty()
        );
        assert!(
            reply(
                &mut reads,
                &scope.target.host,
                id_of(&requests, "harness.commands"),
                json!([])
            )
            .is_empty()
        );
    }
    assert!(
        matches!(&reply(&mut reads,"local",archive_a_id,slice("archived local"))[..], [Update::ArchiveTranscript{target,generation:3,messages}] if *target==a.target && messages[0].text=="archived local")
    );
    let live = reply(&mut reads, "local", final_live_a, slice("final live A"));
    assert_eq!(texts(&live), ["final live A"]);
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn ambiguous_owner_revokes_composer_and_archive_reads_without_affecting_namesake_host() {
    use engine::composer::Scope;
    let mut reads = Reads::new(["local".into(), "studio".into()]);
    let ops = [
        "portfolio",
        "board",
        "transcript.slice",
        "harness.commands",
        "harness.models",
        "transcript.session",
    ];
    let local_inventory = id_of(&connect(&mut reads, "local", &ops), "portfolio");
    connect(&mut reads, "studio", &ops);
    let a = Scope::new(Target::worker("local", "Atlas", "block:a"), Some("codex"));
    let b = Scope::new(Target::worker("studio", "Atlas", "block:a"), Some("codex"));
    reads.select(a.target.clone());
    let live = id_of(&sent(&mut reads), "transcript.slice");
    reads.read_composer(&a, true, true);
    let composer = sent(&mut reads);
    reads.inspect_session(Some(&a.target), false);
    let inspector = id_of(&sent(&mut reads), "transcript.session");
    reads.read_archive_transcript(&a.target, 1);
    let archive = id_of(&sent(&mut reads), "transcript.slice");
    reads.read_archive_transcript(&b.target, 2);
    let peer_archive = id_of(&sent(&mut reads), "transcript.slice");
    // Also abandon a read queued for this owner but not yet handed to its transport.
    reads.read_archive_transcript(&a.target, 3);
    let valid = json!([{"name":"Atlas","effort":true,"live":true}]);
    let ambiguous = json!([valid[0].clone(), valid[0].clone()]);
    let updates = reply(&mut reads, "local", local_inventory, ambiguous);
    assert!(matches!(&updates[0], Update::Sessions { sessions, .. } if sessions.is_empty()));
    assert!(updates.iter().any(|update| matches!(update, Update::Failed { read: Read::Board { session }, code, .. } if session=="Atlas" && code=="ambiguous_session")));
    assert!(
        sent(&mut reads).is_empty(),
        "ambiguous queued archive must not leave the client"
    );
    let catalog = json!({"harness":"codex","models":[],"efforts":[],"fast":false,"current":{"model":null,"effort":null,"fast":null}});
    assert!(
        reply(
            &mut reads,
            "local",
            id_of(&composer, "harness.models"),
            catalog.clone()
        )
        .is_empty()
    );
    assert!(
        reply(
            &mut reads,
            "local",
            id_of(&composer, "harness.commands"),
            json!([])
        )
        .is_empty()
    );
    assert!(reply(&mut reads, "local", live, slice("ambiguous live")).is_empty());
    assert!(reply(&mut reads, "local", archive, slice("ambiguous archive")).is_empty());
    assert!(reply(&mut reads, "local", inspector, Value::Null).is_empty());
    assert!(
        matches!(&reads.inspect_session(Some(&a.target), true)[..], [Update::Failed { read: Read::Session { .. }, code, .. }] if code == "ambiguous_session")
    );
    let refused = reads.read_composer(&a, true, true);
    assert_eq!(refused.len(), 2);
    assert!(
        refused
            .iter()
            .all(|update| matches!(update,Update::Failed{code,..} if code=="ambiguous_session"))
    );
    assert!(
        matches!(&reads.read_archive_transcript(&a.target,4)[..],[Update::Failed{code,..}] if code=="ambiguous_session")
    );
    assert!(sent(&mut reads).is_empty());
    assert!(
        matches!(&reply(&mut reads,"studio",peer_archive,slice("peer archive"))[..],[Update::ArchiveTranscript{target,generation:2,messages}] if *target==b.target && messages[0].text=="peer archive")
    );
    reads.select(b.target.clone());
    sent(&mut reads);
    reads.read_composer(&b, true, true);
    let peer = sent(&mut reads);
    reads.inspect_session(Some(&b.target), false);
    let peer_inspector = id_of(&sent(&mut reads), "transcript.session");
    assert!(
        matches!(&reply(&mut reads, "studio", peer_inspector, json!({"harness":"codex","tokens":[],"compactions":[],"subagents":[]}))[..], [Update::Session { target, .. }] if *target == b.target)
    );
    assert!(peer.iter().all(|(host, _)| host == "studio"));
    assert!(
        matches!(&reply(&mut reads,"studio",id_of(&peer,"harness.models"),catalog.clone())[..],[Update::ComposerModels{scope,..}] if *scope==b)
    );
    // A later unique owner inventory is required to admit the local selector again.
    reads.line("local", DOWN);
    reads.line("local", UP);
    let inventory = id_of(&sent(&mut reads), "portfolio");
    reply(&mut reads, "local", inventory, valid);
    sent(&mut reads);
    reads.select(a.target.clone());
    sent(&mut reads);
    assert!(reads.read_composer(&a, true, true).is_empty());
    let recovered = sent(&mut reads);
    assert_eq!(recovered.len(), 2);
    assert!(recovered.iter().all(|(host, _)| host == "local"));
    assert!(
        matches!(&reply(&mut reads,"local",id_of(&recovered,"harness.models"),catalog)[..],[Update::ComposerModels{scope,..}] if *scope==a)
    );
}

#[test]
fn harness_session_reads_retire_by_inspector_and_selection() {
    let mut reads = Reads::new(["local".into(), "studio".into(), "old".into()]);
    let operations: Vec<_> = ALL.into_iter().chain(["transcript.session"]).collect();
    for host in ["local", "studio"] {
        connect(&mut reads, host, &operations);
    }
    connect(&mut reads, "old", &ALL);
    let read = |reads: &mut Reads, target: &Target| {
        reads.select(target.clone());
        assert!(
            sent(reads)
                .iter()
                .all(|(_, frame)| frame["op"] != "transcript.session")
        );
        assert!(reads.inspect_session(Some(target), false).is_empty());
        let frames = sent(reads);
        assert_eq!(frames[0].0, target.host);
        assert_eq!(
            frames[0].1["params"],
            json!({"effort": target.session, "block": target.worker})
        );
        id_of(&frames, "transcript.session")
    };
    let a = Target::worker("local", "Atlas", "block:a");
    let b = Target::worker("local", "Atlas", "block:b");
    let namesake = Target::worker("studio", "Atlas", "block:a");
    let a1 = read(&mut reads, &a);
    let b1 = read(&mut reads, &b);
    let a2 = read(&mut reads, &a);
    assert!(reply(&mut reads, "local", a1, Value::Null).is_empty());
    assert!(reply(&mut reads, "local", b1, Value::Null).is_empty());
    assert!(reply(&mut reads, "studio", a2, Value::Null).is_empty());
    assert_eq!(
        reply(&mut reads, "local", a2, Value::Null),
        vec![Update::Session {
            target: a.clone(),
            details: Value::Null
        }]
    );

    reads.inspect_session(Some(&a), true);
    let closed = id_of(&sent(&mut reads), "transcript.session");
    reads.inspect_session(None, false);
    assert!(reply(&mut reads, "local", closed, Value::Null).is_empty());
    let peer = read(&mut reads, &namesake);
    let details = json!({"harness":"codex","model":"Peer fixture","tokens":[],"compactions":[],"subagents":[]});
    assert_eq!(
        reply(&mut reads, "studio", peer, details.clone()),
        vec![Update::Session {
            target: namesake,
            details
        }]
    );
    let old = Target::worker("old", "Atlas", "block:a");
    reads.select(old.clone());
    sent(&mut reads);
    assert!(
        matches!(reads.inspect_session(Some(&old), false).as_slice(),
        [Update::Failed { host, code, read: Read::Session { .. }}]
        if host == "old" && code == "unsupported_operation")
    );
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn an_ambiguous_owner_inventory_retires_the_local_report_and_blocks_new_reads() {
    let mut reads = Reads::new(["local".into(), "studio".into()]);
    let operations = ["portfolio", "board", "archived.report"];
    let requests = connect(&mut reads, "local", &operations);
    let portfolio = id_of(&requests, "portfolio");
    connect(&mut reads, "studio", &operations);
    let local = Target::worker("local", "Atlas", "block:helper");
    let studio = Target::worker("studio", "Atlas", "block:helper");
    let path = "/fixture/report.md";
    assert!(reads.read_archive_report(&local, path, 1).is_empty());
    let pending = id_of(&sent(&mut reads), "archived.report");
    let duplicate = json!({"name":"Atlas", "effort":true, "live":true});
    let updates = reply(
        &mut reads,
        "local",
        portfolio,
        json!([duplicate, duplicate]),
    );
    assert!(updates.iter().any(|update| matches!(update,
        Update::Failed { host, read: Read::Board { session }, code }
        if host == "local" && session == "Atlas" && code == "ambiguous_session"
    )));
    let late = json!({"kind":"text","path":path,"text":"retired fixture","truncated":false});
    assert!(reply(&mut reads, "local", pending, late).is_empty());
    assert!(
        matches!(reads.read_archive_report(&local, path, 2).as_slice(),
        [Update::Failed { code, .. }] if code == "ambiguous_session")
    );
    assert!(sent(&mut reads).is_empty());
    assert!(reads.read_archive_report(&studio, path, 3).is_empty());
    assert_eq!(sent(&mut reads)[0].0, "studio");
}

#[test]
fn archive_and_inspector_reads_retire_independently() {
    let mut reads = Reads::new(["local".into(), "studio".into()]);
    connect(
        &mut reads,
        "local",
        &[
            "portfolio",
            "board",
            "transcript.slice",
            "transcript.session",
        ],
    );
    let studio_ops: Vec<_> = ALL.into_iter().chain(["archived.report"]).collect();
    connect(&mut reads, "studio", &studio_ops);
    let live_a = Target::worker("local", "Atlas", "block:a");
    let live_b = Target::worker("local", "Atlas", "block:b");
    let archive = Target::worker("studio", "Atlas", "block:a");
    let path = "/fixture/report.md";
    let report = json!({"kind":"text","path":path,"text":"# Fixture","truncated":false});

    reads.select(live_a.clone());
    sent(&mut reads);
    reads.inspect_session(Some(&live_a), false);
    let old_session = id_of(&sent(&mut reads), "transcript.session");
    reads.read_archive_transcript(&archive, 1);
    let archive_id = id_of(&sent(&mut reads), "transcript.slice");
    assert!(reads.read_archive_report(&archive, path, 1).is_empty());
    let report_id = id_of(&sent(&mut reads), "archived.report");

    reads.select(live_b.clone());
    sent(&mut reads);
    reads.inspect_session(Some(&live_b), false);
    let new_session = id_of(&sent(&mut reads), "transcript.session");
    assert!(reply(&mut reads, "local", old_session, Value::Null).is_empty());
    assert!(matches!(
        &reply(&mut reads, "studio", archive_id, slice("Archive survives live navigation"))[..],
        [Update::ArchiveTranscript { target, generation: 1, .. }] if *target == archive
    ));

    assert!(matches!(
        &reply(&mut reads, "studio", report_id, report.clone())[..],
        [Update::ArchiveReport { target, generation: 1, .. }] if *target == archive
    ));

    reads.read_archive_transcript(&archive, 2);
    let retired_archive = id_of(&sent(&mut reads), "transcript.slice");
    reads.cancel_archive_transcript();
    assert!(
        reply(
            &mut reads,
            "studio",
            retired_archive,
            slice("Retired archive")
        )
        .is_empty()
    );
    assert!(reads.read_archive_report(&archive, path, 2).is_empty());
    let retired_report = id_of(&sent(&mut reads), "archived.report");
    reads.cancel_archive_report();
    assert!(reply(&mut reads, "studio", retired_report, report).is_empty());
    assert_eq!(
        reply(&mut reads, "local", new_session, Value::Null),
        [Update::Session {
            target: live_b,
            details: Value::Null
        }]
    );
}

#[test]
fn conversation_file_reads_keep_owner_epoch_selection_and_canonical_path() {
    let mut reads = Reads::new(["local".into(), "studio".into(), "attic".into()]);
    let file_ops: Vec<_> = ALL.into_iter().chain(["file.find", "file.read"]).collect();
    connect(&mut reads, "local", &ALL);
    connect(&mut reads, "studio", &file_ops);
    connect(&mut reads, "attic", &file_ops);
    let a = Target::worker("studio", "Atlas", "block:a");
    let b = Target::worker("attic", "Atlas", "block:a");
    let local = Target::worker("local", "Atlas", "block:a");
    reads.select(local.clone());
    sent(&mut reads);
    assert_eq!(reads.live_file_owner(&local).1, None);

    reads.select(a.clone());
    sent(&mut reads);
    let first_epoch = reads.live_file_owner(&a).1.unwrap();
    let lookup = Read::FileLookup {
        target: a.clone(),
        paths: vec!["./sample.md".into()],
        generation: 1,
    };
    assert!(reads.live_file(lookup, first_epoch).is_empty());
    let frames = sent(&mut reads);
    assert_eq!(frames[0].0, "studio");
    assert_eq!(
        frames[0].1["params"],
        json!({"effort":"Atlas","block":"block:a","paths":["./sample.md"]})
    );
    let id = id_of(&frames, "file.find");
    assert!(reply(&mut reads, "attic", id, json!(["/owner/sample.md"])).is_empty());
    let paths = reply(&mut reads, "studio", id, json!(["/owner/sample.md"]));
    assert!(
        matches!(&paths[..], [Update::FileLookup { target, generation: 1, paths }]
        if *target == a && paths == &[Some("/owner/sample.md".into())])
    );

    let read = Read::LiveFile {
        target: a.clone(),
        path: "/owner/sample.md".into(),
        generation: 2,
    };
    assert!(reads.live_file(read.clone(), first_epoch).is_empty());
    let id = id_of(&sent(&mut reads), "file.read");
    assert!(matches!(&reply(&mut reads, "studio", id,
        json!({"path":"/owner/other.md","kind":"text","text":"Different","truncated":false}))[..],
        [Update::Failed { code, .. }] if code == "invalid_result"));

    assert!(reads.live_file(read.clone(), first_epoch).is_empty());
    let old = id_of(&sent(&mut reads), "file.read");
    reads.select(b);
    sent(&mut reads);
    let valid = json!({"path":"/owner/sample.md","kind":"text","text":"Fixture","truncated":false});
    assert!(reply(&mut reads, "studio", old, valid.clone()).is_empty());
    reads.closed("studio");
    connect(&mut reads, "studio", &file_ops);
    reads.select(a.clone());
    sent(&mut reads);
    let current = reads.live_file_owner(&a).1.unwrap();
    assert_ne!(current, first_epoch);
    assert!(matches!(
        &reads.live_file(read.clone(), first_epoch)[..],
        [Update::Failed { .. }]
    ));
    assert!(sent(&mut reads).is_empty());
    assert!(reads.live_file(read, current).is_empty());
    let new = id_of(&sent(&mut reads), "file.read");
    assert!(matches!(&reply(&mut reads, "studio", new, valid)[..],
        [Update::LiveFile { target, generation: 2, content: Some((text, false)), .. }]
        if *target == a && text == "Fixture"));
}

#[test]
fn private_folder_read_is_negotiated_and_reconnect_cannot_deliver_an_old_reply() {
    use engine::config::{Call, PROJECT_FOLDERS, Reply};

    let mut reads = Reads::new(["local".into(), "studio".into()]);
    assert!(matches!(
        reads.project_folders("local", 1, None),
        Some(Update::Config {
            reply: Reply::Refused { .. },
            ..
        })
    ));
    assert!(sent(&mut reads).is_empty());

    reads.line("local", DOWN);
    let hello = id_of(&sent(&mut reads), "ping");
    reply(
        &mut reads,
        "local",
        hello,
        json!({"runtime": "typescript", "protocol": {
            "version": 1, "operations": [PROJECT_FOLDERS], "audiences": ["app"]
        }}),
    );
    assert_eq!(reads.config_epoch("local", PROJECT_FOLDERS), Some(hello));
    assert!(matches!(
        reads.project_folders("local", 2, Some("relative")),
        Some(Update::Config {
            reply: Reply::Refused { .. },
            ..
        })
    ));
    assert!(sent(&mut reads).is_empty());

    let path = "/Users/fixture/Atlas:100%@studio";
    assert!(reads.project_folders("local", 3, Some(path)).is_none());
    let outgoing = sent(&mut reads);
    let first_id = id_of(&outgoing, PROJECT_FOLDERS);
    assert_eq!(
        outgoing,
        vec![(
            "local".into(),
            json!({
                "id": first_id, "version": 1, "op": PROJECT_FOLDERS, "audience": "app",
                "params": {"path": path}
            })
        )]
    );
    let listing = json!({
        "path": path, "parent": "/Users/fixture", "home": "/Users/fixture",
        "repo": true, "folders": []
    });
    assert!(reply(&mut reads, "studio", first_id, listing.clone()).is_empty());

    let lost = reads.closed("local");
    assert!(lost.iter().any(|update| matches!(update,
        Update::Config { host, reply: Reply::Lost { call: Call::ProjectFolders { request: 3 } }, .. }
            if host == "local"
    )));
    assert_eq!(reads.config_epoch("local", PROJECT_FOLDERS), None);
    assert!(sent(&mut reads).is_empty());
    connect(&mut reads, "local", &[PROJECT_FOLDERS]);
    assert!(
        reads
            .config_epoch("local", PROJECT_FOLDERS)
            .is_some_and(|epoch| epoch > hello)
    );
    assert!(reads.project_folders("local", 4, None).is_none());
    let outgoing = sent(&mut reads);
    let second_id = id_of(&outgoing, PROJECT_FOLDERS);
    assert_eq!(outgoing[0].1["params"], json!({"path": null}));
    assert!(reply(&mut reads, "local", first_id, listing).is_empty());

    let denial = reads.line(
        "local",
        &json!({
            "version": 1, "id": second_id, "code": "operation_failed", "error": "fixture denial"
        })
        .to_string(),
    );
    assert!(matches!(denial.as_slice(), [Update::Config {
        host, reply: Reply::Refused { call: Call::ProjectFolders { request: 4 }, .. }, ..
    }] if host == "local"));
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn conditional_retirement_requires_a_current_negotiated_owner() {
    let mut reads = Reads::new(["local".into(), "studio".into()]);
    let ops = ["portfolio", "board", "upkeep.preview", "upkeep.apply"];
    let target = Target::worker("studio", "Atlas", "block:a");
    connect(&mut reads, "studio", &ops);
    assert!(reads.finished_retire_epoch("studio").is_none());
    assert!(matches!(&reads.read_finished_preview(&target)[..],
        [Update::Failed { code, .. }] if code == "unsupported_operation"));
    assert!(sent(&mut reads).is_empty());
    assert!(reads.read_preview(&target, "retire").is_empty());
    let ordinary = sent(&mut reads);
    assert_eq!(
        ordinary[0].1["params"],
        json!({"effort":"Atlas","action":"retire","block":"block:a","exactBlock":true})
    );
    reads.closed("studio");
    reads.line("studio", UP);
    let ping = id_of(&sent(&mut reads), "ping");
    reply(
        &mut reads,
        "studio",
        ping,
        json!({
            "runtime":"typescript", "protocol":{"version":1,"operations":ops,"upkeepFinishedOnly":true}
        }),
    );
    sent(&mut reads);
    let epoch = reads.finished_retire_epoch("studio").unwrap();
    assert!(reads.finished_retire_epoch("local").is_none());
    assert!(reads.read_finished_preview(&target).is_empty());
    let guarded = sent(&mut reads);
    assert_eq!(guarded[0].0, "studio");
    assert_eq!(
        guarded[0].1["params"],
        json!({"effort":"Atlas","action":"retire","block":"block:a","exactBlock":true,"finishedOnly":true})
    );
    let id = id_of(&guarded, "upkeep.preview");
    let result = json!({"lines":["would close"],"resources":[{"id":"a".repeat(64),"fingerprint":"f".repeat(64),"label":"A"}]});
    assert!(matches!(&reply(&mut reads,"studio",id,result)[..],
        [Update::Preview { finished_only: true, host, .. }] if host=="studio"));
    reads.closed("studio");
    connect(&mut reads, "studio", &ops);
    assert_ne!(reads.finished_retire_epoch("studio"), Some(epoch));
    assert!(matches!(&reads.read_finished_preview(&target)[..],
        [Update::Failed { code, .. }] if code == "unsupported_operation"));
    assert!(sent(&mut reads).is_empty());
}

fn effort(name: &str, live: bool) -> Value {
    json!({"name": name, "effort": true, "live": live, "session": name, "needs_you": 0, "inbox": []})
}

/// Names of the live sessions in the last inventory among `updates`.
fn listed(updates: &[Update]) -> Option<Vec<&str>> {
    updates.iter().rev().find_map(|update| match update {
        Update::Sessions { sessions, .. } => Some(
            sessions
                .iter()
                .filter(|row| row.live)
                .map(|row| row.id.as_str())
                .collect(),
        ),
        _ => None,
    })
}

/// A connected host that listed Atlas and answered its Board.
fn listing_atlas(host: &str) -> Reads {
    let mut reads = Reads::new([host.to_owned()]);
    let first = id_of(&connect(&mut reads, host, &ALL), "portfolio");
    reply(&mut reads, host, first, json!([effort("Atlas", true)]));
    let read = id_of(&sent(&mut reads), "board");
    reply(&mut reads, host, read, board("one", 1, "working"));
    reads
}

fn event(reads: &mut Reads, host: &str, event: Value) -> Vec<Update> {
    reads.line(host, &json!({"version": 1, "event": event}).to_string())
}

#[test]
fn an_effort_started_or_ended_elsewhere_is_listed_from_its_summary() {
    let mut reads = listing_atlas("local");
    let updates = patch(
        &mut reads,
        "local",
        json!({"summary": effort("Borealis", true)}),
    );
    assert_eq!(listed(&updates).unwrap(), ["Atlas", "Borealis"]);
    // Its Board is read, and the list is read once more: a new name may be a rename.
    let asked = sent(&mut reads);
    let portfolio = id_of(&asked, "portfolio");
    assert_eq!(asked.iter().filter(|(_, f)| f["op"] == "board").count(), 1);
    assert_eq!(
        asked.iter().find(|(_, f)| f["op"] == "board").unwrap().1["params"]["effort"],
        "Borealis"
    );
    let updates = reply(
        &mut reads,
        "local",
        portfolio,
        json!([effort("Borealis", true)]),
    );
    assert_eq!(listed(&updates).unwrap(), ["Borealis"]);

    let updates = patch(
        &mut reads,
        "local",
        json!({"summary": effort("Borealis", false)}),
    );
    assert_eq!(listed(&updates).unwrap(), Vec::<&str>::new());
    assert!(sent(&mut reads).is_empty(), "an ended effort reads nothing");
}

#[test]
fn a_summary_updates_attention_without_reading_any_board_again() {
    let mut reads = listing_atlas("local");
    let mut row = effort("Atlas", true);
    row["problems"] = json!(["Rex lost a block"]);
    row["needs_you"] = json!(1);
    row["inbox"] = json!([{"id": "q", "kind": "ask", "block": "block:a", "title": "ASK a", "text": "Which?", "at": "2026-12-13T10:00:00Z", "actionable": true}]);
    let updates = patch(&mut reads, "local", json!({"summary": row}));
    let Some(Update::Sessions { sessions, .. }) = updates.first() else {
        panic!("{updates:?}");
    };
    assert_eq!(sessions[0].signals.problems, ["Rex lost a block"]);
    assert_eq!(sessions[0].signals.actionable(), 1);
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn list_refreshes_are_coalesced_and_a_summary_outlives_an_older_reply() {
    let mut reads = listing_atlas("local");
    for _ in 0..5 {
        reads.refresh_portfolio("local");
    }
    let first = id_of(&sent(&mut reads), "portfolio");
    // It arrives while the read runs, so that reply may have been computed before it.
    let updates = patch(
        &mut reads,
        "local",
        json!({"summary": effort("Atlas", false)}),
    );
    assert_eq!(listed(&updates).unwrap(), Vec::<&str>::new());
    let updates = reply(&mut reads, "local", first, json!([effort("Atlas", true)]));
    assert_eq!(listed(&updates).unwrap(), Vec::<&str>::new());
    let second = id_of(&sent(&mut reads), "portfolio");
    // The queued read was asked for after the summary, so its answer stands.
    let updates = reply(&mut reads, "local", second, json!([effort("Cirrus", true)]));
    assert_eq!(listed(&updates).unwrap(), ["Cirrus"]);
    assert!(
        sent(&mut reads).iter().all(|(_, f)| f["op"] == "board"),
        "five refreshes read twice"
    );
}

#[test]
fn a_failed_list_read_keeps_the_list_and_runs_only_the_refresh_already_queued() {
    let mut reads = listing_atlas("local");
    reads.refresh_portfolio("local");
    reads.refresh_portfolio("local");
    let first = id_of(&sent(&mut reads), "portfolio");
    let refused =
        |id| json!({"version": 1, "id": id, "code": "operation_failed", "error": "x"}).to_string();
    let updates = reads.line("local", &refused(first));
    assert!(
        matches!(
            &updates[..],
            [Update::Failed {
                read: Read::Portfolio,
                ..
            }]
        ),
        "{updates:?}"
    );
    let second = id_of(&sent(&mut reads), "portfolio");
    reads.line("local", &refused(second));
    assert!(
        sent(&mut reads).is_empty(),
        "a failure is not retried on its own"
    );
    let updates = patch(
        &mut reads,
        "local",
        json!({"summary": effort("Atlas", true)}),
    );
    assert_eq!(listed(&updates).unwrap(), ["Atlas"]);
}

#[test]
fn rex_session_events_ask_for_the_list_and_a_disconnect_forgets_them() {
    let mut reads = listing_atlas("local");
    for name in [
        "session_created",
        "session_destroyed",
        "session_label_changed",
    ] {
        // Rex tells the client before the engine has listed its sessions again, so the read
        // waits for the caller's settle time instead of leaving at once.
        assert!(event(&mut reads, "local", json!({"event": name, "session": "s2"})).is_empty());
        assert!(sent(&mut reads).is_empty());
        assert_eq!(reads.take_unsettled(), ["local"], "{name}");
        assert!(reads.take_unsettled().is_empty());
    }
    event(
        &mut reads,
        "local",
        json!({"event": "block_state_changed", "session": "s1", "block": "block:a"}),
    );
    assert!(
        reads.take_unsettled().is_empty(),
        "the engine patches the Board for these"
    );
    event(
        &mut reads,
        "local",
        json!({"event": "session_created", "session": "s3"}),
    );
    reads.closed("local");
    assert!(reads.take_unsettled().is_empty());
}

#[test]
fn a_plain_session_has_no_patches_so_each_list_reads_its_board() {
    let mut reads = listing_atlas("local");
    reads.refresh_portfolio("local");
    let id = id_of(&sent(&mut reads), "portfolio");
    let mut plain = effort("scratch", true);
    plain["effort"] = json!(false);
    let updates = reply(
        &mut reads,
        "local",
        id,
        json!([effort("Atlas", true), plain]),
    );
    assert_eq!(listed(&updates).unwrap(), ["Atlas", "scratch"]);
    let asked = sent(&mut reads);
    assert_eq!(
        asked.len(),
        1,
        "Atlas keeps the Board its patches maintain: {asked:?}"
    );
    assert_eq!(asked[0].1["params"]["effort"], "scratch");
}

#[test]
fn a_host_relay_says_when_its_list_changed() {
    let mut reads = listing_atlas("studio");
    event(&mut reads, "studio", json!({"event": "portfolio.changed"}));
    let first = id_of(&sent(&mut reads), "portfolio");
    event(&mut reads, "studio", json!({"event": "portfolio.changed"}));
    event(&mut reads, "studio", json!({"event": "portfolio.changed"}));
    assert!(sent(&mut reads).is_empty());
    reply(&mut reads, "studio", first, json!([effort("Atlas", true)]));
    let second = id_of(&sent(&mut reads), "portfolio");
    let updates = reply(&mut reads, "studio", second, json!([]));
    assert_eq!(listed(&updates).unwrap(), Vec::<&str>::new());
    assert!(sent(&mut reads).is_empty());
}

fn changed_a(reads: &mut Reads) {
    let event = json!({"event": "transcript.changed", "effort": "Atlas", "block": "block:a"});
    let frame = json!({"version": 1, "event": event}).to_string();
    assert!(reads.line("local", &frame).is_empty());
}

/// The one transcript read sent since the last look, if any.
fn tail(reads: &mut Reads) -> Option<u64> {
    let sent = sent(reads);
    let all: Vec<_> = sent
        .iter()
        .filter(|(_, f)| f["op"] == "transcript.slice")
        .collect();
    assert!(all.len() < 2, "two reads at once");
    Some(all.first()?.1["id"].as_u64().unwrap())
}

#[test]
fn a_streaming_conversation_is_read_at_a_steady_rate_up_to_its_last_change() {
    let mut reads = Reads::new(["local".to_owned()]);
    connect(&mut reads, "local", &ALL);
    reads.select(Target::worker("local", "Atlas", "block:a"));
    let first = tail(&mut reads).unwrap();
    reply(&mut reads, "local", first, slice("start"));

    // Ten changes a second for ten seconds; the owner takes 100 ms over each read.
    let (mut asked, mut flight, mut newest_read) = (0, None, 0);
    for step in 0..=1000_u32 {
        let now = f64::from(step) / 100.0;
        if let Some((id, at, seen)) = flight
            && now >= at
        {
            reply(&mut reads, "local", id, slice("more"));
            newest_read = seen;
            flight = None;
        }
        if step % 10 == 0 {
            changed_a(&mut reads);
        }
        reads.tick(now);
        if let Some(id) = tail(&mut reads) {
            assert!(flight.is_none(), "a read while one is in flight");
            flight = Some((id, now + 0.1, step));
            asked += 1;
        }
    }
    assert!((35..=41).contains(&asked), "{asked} reads in ten seconds");
    // The last change came at 10 s, after what was read so far.
    if let Some((id, _, seen)) = flight {
        reply(&mut reads, "local", id, slice("almost"));
        newest_read = seen;
    }
    if newest_read < 1000 {
        let (_, next) = reads.tick(10.01);
        let next = next.expect("the last change is still to be read");
        assert!(next <= 10.26, "{next}");
        reads.tick(next);
        let last = tail(&mut reads).expect("the last change is read");
        reply(&mut reads, "local", last, slice("end"));
    }
    // Then nothing more: only the unanswered Board and list are still timed.
    let (updates, next) = reads.tick(20.0);
    assert!(updates.is_empty() && tail(&mut reads).is_none());
    assert_eq!(next, Some(30.0));
}

/// A lost or refused read of the last change must not leave the conversation quietly old.
#[test]
fn a_failed_read_of_the_last_change_is_tried_again() {
    let mut reads = Reads::new(["local".to_owned()]);
    connect(&mut reads, "local", &ALL);
    reads.select(Target::worker("local", "Atlas", "block:a"));
    let first = tail(&mut reads).unwrap();
    reply(&mut reads, "local", first, slice("start"));
    let refuse = |reads: &mut Reads, id: u64| {
        let line = json!({"version": 1, "id": id, "code": "operation_failed"});
        reads.line("local", &line.to_string());
    };
    changed_a(&mut reads);
    reads.tick(1.0);
    let id = tail(&mut reads).unwrap();
    refuse(&mut reads, id);
    // Not at once, and another change does not hurry it.
    reads.tick(1.5);
    changed_a(&mut reads);
    assert_eq!(reads.tick(2.0).1, Some(2.5));
    assert_eq!(tail(&mut reads), None);
    reads.tick(2.5);
    let id = tail(&mut reads).expect("the change is read again");
    reply(&mut reads, "local", id, slice("end"));
    reads.tick(10.0);
    assert_eq!(tail(&mut reads), None, "answered: nothing left to read");

    // An owner that keeps refusing is not asked forever; the next change starts over.
    changed_a(&mut reads);
    let mut asked = 0;
    for second in 11..400 {
        reads.tick(f64::from(second));
        if let Some(id) = tail(&mut reads) {
            asked += 1;
            refuse(&mut reads, id);
        }
    }
    assert_eq!(asked, 7);
    changed_a(&mut reads);
    reads.tick(400.0);
    let id = tail(&mut reads).expect("the next change is read");

    // An answer that cannot be used is a failure too, with the same growing waits.
    reply(&mut reads, "local", id, json!("nonsense"));
    let mut asked = vec![];
    for second in 401..800 {
        reads.tick(f64::from(second));
        if let Some(id) = tail(&mut reads) {
            asked.push(second);
            reply(&mut reads, "local", id, json!("nonsense"));
        }
    }
    assert_eq!(asked, [402, 405, 410, 419, 436, 467]);
}

#[test]
fn a_change_does_not_outlive_its_selection_or_connection() {
    let mut reads = Reads::new(["local".to_owned()]);
    connect(&mut reads, "local", &ALL);
    let select = |reads: &mut Reads, block: &str| {
        reads.select(Target::worker("local", "Atlas", block));
        tail(reads).unwrap()
    };
    select(&mut reads, "block:a");
    changed_a(&mut reads);
    // B's own first read is all B needs, also while A's is still out.
    let b = select(&mut reads, "block:b");
    reply(&mut reads, "local", b, slice("b"));
    reads.tick(0.0);
    assert!(tail(&mut reads).is_none(), "A's change read B");
    // A change to a worker that is not open reads nothing.
    changed_a(&mut reads);
    reads.tick(1.0);
    assert!(tail(&mut reads).is_none());

    let a = select(&mut reads, "block:a");
    changed_a(&mut reads);
    reads.closed("local");
    reads.tick(2.0);
    assert!(tail(&mut reads).is_none(), "asked a closed relay");
    let again = connect(&mut reads, "local", &ALL);
    let fresh = id_of(&again, "transcript.slice");
    assert!(fresh > a);
    reply(&mut reads, "local", fresh, slice("fresh"));
    reads.tick(2.0);
    assert!(tail(&mut reads).is_none(), "the reconnect already read it");
}

#[test]
fn a_read_without_an_answer_ends_and_a_late_answer_is_dropped() {
    let mut reads = Reads::new(["local".to_owned()]);
    connect(&mut reads, "local", &ALL);
    reads.select(Target::worker("local", "Atlas", "block:a"));
    let lost = tail(&mut reads).unwrap();
    reads.read_screen();
    let screen = id_of(&sent(&mut reads), "screen");
    let (updates, next) = reads.tick(5.0);
    assert!(updates.is_empty());
    assert_eq!(next, Some(15.0), "the screen gives up first");
    let ended = |updates: &[Update]| -> Vec<&'static str> {
        updates
            .iter()
            .map(|u| match u {
                Update::Failed { read, code, .. } if code == "timed_out" => read.op(),
                other => panic!("{other:?}"),
            })
            .collect()
    };
    let (updates, _) = reads.tick(15.0);
    assert_eq!(ended(&updates), ["screen"]);
    reads.read_screen();
    assert!(id_of(&sent(&mut reads), "screen") > screen);
    assert!(reply(&mut reads, "local", screen, json!("late")).is_empty());

    // What changed while the lost read held the conversation is read soon after it ends.
    changed_a(&mut reads);
    reads.tick(34.9);
    assert!(tail(&mut reads).is_none());
    let (updates, _) = reads.tick(35.0);
    assert!(ended(&updates).contains(&"transcript.slice"));
    reads.tick(36.0);
    let again = tail(&mut reads).expect("the change is read");
    assert!(reply(&mut reads, "local", lost, slice("late")).is_empty());
    let shown = reply(&mut reads, "local", again, slice("now"));
    assert_eq!(texts(&shown), ["now"]);
}

#[test]
fn a_first_list_that_failed_is_asked_for_again_ever_less_often() {
    let mut reads = Reads::new(["local".to_owned()]);
    let asked = connect(&mut reads, "local", &ALL);
    let refuse = |reads: &mut Reads, id: u64| {
        let refused = json!({"version": 1, "id": id, "code": "operation_failed"}).to_string();
        reads.line("local", &refused);
    };
    refuse(&mut reads, id_of(&asked, "portfolio"));
    let (mut now, mut waits) = (0.0, vec![]);
    while let (_, Some(at)) = reads.tick(now) {
        waits.push(at - now);
        now = at;
        reads.tick(now);
        let id = id_of(&sent(&mut reads), "portfolio");
        refuse(&mut reads, id);
    }
    assert_eq!(
        waits,
        [1.0, 2.0, 4.0, 8.0, 16.0, 30.0],
        "then Retry is left"
    );
    assert!(sent(&mut reads).is_empty());

    // Retry works, and once there is a list a later failure waits for it again.
    reads.refresh_portfolio("local");
    let id = id_of(&sent(&mut reads), "portfolio");
    reply(&mut reads, "local", id, json!([effort("Atlas", true)]));
    let board = id_of(&sent(&mut reads), "board");
    reply(
        &mut reads,
        "local",
        board,
        json!({"name": "Atlas", "blocks": []}),
    );
    reads.refresh_portfolio("local");
    let id = id_of(&sent(&mut reads), "portfolio");
    refuse(&mut reads, id);
    assert_eq!(reads.tick(now).1, None);
}

#[test]
fn a_peers_summaries_read_neither_its_list_nor_its_boards() {
    let mut reads = listing_atlas("studio");
    let plain = |name: &str| {
        let mut row = effort(name, true);
        row["effort"] = json!(false);
        row
    };
    let rows = json!([effort("Atlas", true), plain("one"), plain("two")]);
    let changed = |reads: &mut Reads| {
        event(reads, "studio", json!({"event": "portfolio.changed"}));
        let list = id_of(&sent(reads), "portfolio");
        reply(reads, "studio", list, rows.clone());
        sent(reads)
    };
    let answer = |reads: &mut Reads, asked: Vec<(String, Value)>| {
        for (_, frame) in asked {
            let mut home = board("one", 1, "working");
            home["name"] = frame["params"]["effort"].clone();
            reply(reads, "studio", frame["id"].as_u64().unwrap(), home);
        }
    };
    let first = changed(&mut reads);
    assert_eq!(first.len(), 2, "new plain sessions: {first:?}");
    answer(&mut reads, first);
    for needs in 1..=10 {
        let mut row = effort("Atlas", true);
        row["needs_you"] = json!(needs);
        patch(&mut reads, "studio", json!({"summary": row}));
    }
    assert!(sent(&mut reads).is_empty());
    // A name the list does not have reads the list, but no plain Board that is already held.
    patch(
        &mut reads,
        "studio",
        json!({"summary": effort("Borealis", true)}),
    );
    let asked = sent(&mut reads);
    let list = id_of(&asked, "portfolio");
    let new: Vec<_> = asked
        .into_iter()
        .filter(|(_, f)| f["op"] == "board")
        .collect();
    assert_eq!(new.len(), 1, "only Borealis: {new:?}");
    answer(&mut reads, new);
    let mut now = rows.as_array().unwrap().clone();
    now.push(effort("Borealis", true));
    reply(&mut reads, "studio", list, json!(now));
    assert!(sent(&mut reads).is_empty());
    // The owner's own notice reads each plain Board once.
    let again = changed(&mut reads);
    assert_eq!(again.len(), 2, "{again:?}");
}

#[test]
fn a_plain_boards_own_patch_does_not_read_it_again() {
    let mut reads = listing_atlas("studio");
    // Each read of a plain Board publishes at least its new time.
    let updates = patch(
        &mut reads,
        "studio",
        json!({"effort": "Atlas", "fields": {"at": "later"}, "revision": board_stamp("one", 2)}),
    );
    assert!(updates.is_empty(), "{updates:?}");
    assert!(sent(&mut reads).is_empty());
}

#[test]
fn a_doubled_name_is_an_error_only_while_the_list_has_it() {
    let mut reads = listing_atlas("local");
    let list = |reads: &mut Reads, rows: Value| {
        reads.refresh_portfolio("local");
        let id = id_of(&sent(reads), "portfolio");
        reply(reads, "local", id, rows);
        sent(reads);
    };
    let twice = json!([effort("Atlas", true), effort("Atlas", true)]);
    let refused = |reads: &mut Reads| {
        let updates = reads.refresh_board(&Target::session("local", "Atlas"));
        matches!(&updates[..], [Update::Failed { code, .. }] if code == "ambiguous_session")
    };
    list(&mut reads, twice.clone());
    assert_eq!(reads.list_error("local"), Some("ambiguous_session"));
    // Both renamed or closed: nothing to act on, and the old name still routes nowhere.
    list(&mut reads, json!([effort("Borealis", true)]));
    assert_eq!(reads.list_error("local"), None);
    assert!(refused(&mut reads));
    // Also after a reconnect.
    list(&mut reads, twice);
    reads.closed("local");
    let id = id_of(&connect(&mut reads, "local", &ALL), "portfolio");
    reply(&mut reads, "local", id, json!([effort("Borealis", true)]));
    assert_eq!(reads.list_error("local"), None);
    assert!(refused(&mut reads));
}

/// One transcript as the owner serves it (`chatSlice`): `log`, numbered messages, and the
/// revision each was born and last changed at.
struct Transcript {
    log: &'static str,
    rows: Vec<(u64, u64, String)>,
    rev: u64,
}

impl Transcript {
    fn new(log: &'static str, count: usize) -> Self {
        let rows = (0..count).map(|i| (1, 1, format!("{log} {i}"))).collect();
        Self { log, rows, rev: 1 }
    }

    fn say(&mut self, count: usize) {
        self.rev += 1;
        for _ in 0..count {
            let text = format!("{} {}", self.log, self.rows.len());
            self.rows.push((self.rev, self.rev, text));
        }
    }

    fn change(&mut self, i: usize, text: &str) {
        self.rev += 1;
        self.rows[i] = (self.rows[i].0, self.rev, text.to_owned());
    }

    fn answer(&self, query: &Value) -> Value {
        let total = self.rows.len();
        let row = |i: usize| {
            json!({"id": format!("m{i}"), "role": if i.is_multiple_of(2) { "user" } else { "assistant" },
                   "text": self.rows[i].2})
        };
        let known = query["log"] == self.log;
        let (start, changed) = match query["before"].as_u64() {
            None if known => {
                let since = query["rev"].as_u64().unwrap();
                let start = total - self.rows.iter().rev().take_while(|r| r.0 > since).count();
                let changed = (0..start)
                    .filter(|i| self.rows[*i].1 > since)
                    .map(|i| json!([i, row(i)]))
                    .collect();
                (start..total, changed)
            }
            before => {
                let end = before.filter(|_| known).map_or(total, |b| b as usize);
                let limit = query["limit"].as_u64().unwrap() as usize;
                (end.saturating_sub(limit)..end, vec![])
            }
        };
        json!({"log": self.log, "rev": self.rev, "total": total, "start": start.start,
               "messages": start.map(row).collect::<Vec<_>>(), "changed": changed,
               "continuity": {"history": "h", "offset": total, "digest": "d"}})
    }
}

/// The one transcript read just sent, as `(id, query)`.
fn asked(reads: &mut Reads) -> (u64, Value) {
    let sent = sent(reads);
    let id = id_of(&sent, "transcript.slice");
    let frame = sent.iter().find(|(_, f)| f["id"] == id).unwrap();
    (id, frame.1["params"]["query"].clone())
}

/// What the window shows after `updates`: the texts, and the number of the first.
fn window(updates: &[Update]) -> Option<(u64, Vec<String>)> {
    updates.iter().rev().find_map(|u| match u {
        Update::Transcript { messages, page, .. } => {
            assert_eq!(page.whole, page.start == 0);
            assert_eq!(page.records.len(), messages.len());
            Some((
                page.start as u64,
                messages.iter().map(|m| m.text.clone()).collect(),
            ))
        }
        _ => None,
    })
}

fn numbered(log: &str, range: std::ops::Range<usize>) -> Option<(u64, Vec<String>)> {
    Some((
        range.start as u64,
        range.map(|i| format!("{log} {i}")).collect(),
    ))
}

/// `block:a` changes, and its tail is read as soon as it may be.
fn changed(reads: &mut Reads) {
    changed_a(reads);
    if let (_, Some(at)) = reads.tick(0.0)
        && at < 10.0
    {
        reads.tick(at);
    }
}

/// `a` open on `transcript`, with its first read answered.
fn conversation(transcript: &Transcript) -> (Reads, Target) {
    let mut reads = Reads::new(["local".to_owned()]);
    connect(&mut reads, "local", &ALL);
    let a = Target::worker("local", "Atlas", "block:a");
    reads.select(a.clone());
    let (id, query) = asked(&mut reads);
    assert_eq!(query, json!({"limit": 100}));
    let total = transcript.rows.len();
    let updates = reply(&mut reads, "local", id, transcript.answer(&query));
    assert_eq!(
        window(&updates),
        numbered(transcript.log, total.saturating_sub(100)..total)
    );
    (reads, a)
}

/// EFT-403: page after page to the first message, while new and changed messages keep landing.
#[test]
fn earlier_pages_join_without_gaps_or_duplicates_and_live_updates_keep_arriving() {
    let mut log = Transcript::new("t", 250);
    let (mut reads, a) = conversation(&log);
    assert_eq!(reads.earlier(&a), Some(Earlier::Offered));
    assert!(reads.read_earlier().is_empty());
    let (page, query) = asked(&mut reads);
    assert_eq!(
        (&query["before"], &query["log"]),
        (&json!(150), &json!("t"))
    );
    assert_eq!(reads.earlier(&a), Some(Earlier::Loading));
    reads.read_earlier();
    assert!(sent(&mut reads).is_empty(), "one page at a time");

    // A message arrives and one inside the page changes before the page itself does.
    let early = log.answer(&query);
    log.say(3);
    log.change(60, "edited");
    changed(&mut reads);
    let (live, query) = asked(&mut reads);
    assert_eq!((&query["rev"], &query["start"]), (&json!(1), &json!(150)));
    let updates = reply(&mut reads, "local", live, log.answer(&query));
    assert_eq!(window(&updates), numbered("t", 150..253));
    let updates = reply(&mut reads, "local", page, early);
    assert_eq!(window(&updates), numbered("t", 50..253));
    assert_eq!(reads.earlier(&a), Some(Earlier::Offered));
    // The page was read before that change, so the change is asked for again.
    let (again, query) = asked(&mut reads);
    assert_eq!(query["rev"], 1);
    let updates = reply(&mut reads, "local", again, log.answer(&query));
    let (start, texts) = window(&updates).unwrap();
    assert_eq!((start, texts.len()), (50, 203));
    assert_eq!((texts[9].as_str(), texts[10].as_str()), ("t 59", "edited"));

    reads.read_earlier();
    let (page, query) = asked(&mut reads);
    let updates = reply(&mut reads, "local", page, log.answer(&query));
    let (start, texts) = window(&updates).unwrap();
    assert_eq!((start, texts.len()), (0, 253));
    assert_eq!(reads.earlier(&a), None, "the start of the conversation");
    reads.read_earlier();
    assert!(sent(&mut reads).is_empty());
    // A changed message keeps its place and everything around it.
    log.change(0, "first, edited");
    changed(&mut reads);
    let (live, query) = asked(&mut reads);
    let (start, texts) = window(&reply(&mut reads, "local", live, log.answer(&query))).unwrap();
    assert_eq!((start, texts.len()), (0, 253));
    assert_eq!(
        (texts[0].as_str(), texts[1].as_str()),
        ("first, edited", "t 1")
    );
}

#[test]
fn a_failed_page_can_be_asked_for_again() {
    let log = Transcript::new("t", 120);
    let (mut reads, a) = conversation(&log);
    reads.read_earlier();
    let (page, _) = asked(&mut reads);
    let updates = reads.line(
        "local",
        &json!({"version": 1, "id": page, "code": "read_failed", "error": "no"}).to_string(),
    );
    assert!(matches!(
        &updates[..],
        [Update::Failed {
            read: Read::EarlierTranscript { before: 20, .. },
            ..
        }]
    ));
    assert_eq!(reads.earlier(&a), Some(Earlier::Failed));
    reads.read_earlier();
    let (page, query) = asked(&mut reads);
    assert_eq!(reads.earlier(&a), Some(Earlier::Loading));
    let updates = reply(&mut reads, "local", page, log.answer(&query));
    assert_eq!(window(&updates), numbered("t", 0..120));

    // A host that cannot be asked says so at once.
    let (mut reads, a) = conversation(&log);
    reads.closed("local");
    reads.read_earlier();
    assert!(sent(&mut reads).is_empty());
    assert_eq!(reads.earlier(&a), Some(Earlier::Failed));
}

/// Switching workers, losing the connection, or a new transcript retires the page in flight.
#[test]
fn a_late_page_never_lands_in_another_conversation() {
    let log = Transcript::new("t", 250);
    let (mut reads, a) = conversation(&log);
    let b = Target::worker("local", "Atlas", "block:b");
    let ask = |reads: &mut Reads| {
        reads.read_earlier();
        asked(reads)
    };
    // Away and back: neither B nor the fresh A takes it.
    let (late, query) = ask(&mut reads);
    let answer = log.answer(&query);
    reads.select(b.clone());
    let (other, _) = asked(&mut reads);
    assert_eq!(reads.earlier(&a), None);
    assert!(reply(&mut reads, "local", late, answer.clone()).is_empty());
    let bee = Transcript::new("b", 3);
    let updates = reply(
        &mut reads,
        "local",
        other,
        bee.answer(&json!({"limit": 100})),
    );
    assert_eq!(window(&updates), numbered("b", 0..3));
    reads.select(a.clone());
    let (id, query) = asked(&mut reads);
    assert_eq!(query, json!({"limit": 100}));
    reply(&mut reads, "local", id, log.answer(&query));

    // Choosing the same worker again retires it too, and offers the page once more.
    let (late, _) = ask(&mut reads);
    reads.select(a.clone());
    let (id, query) = asked(&mut reads);
    assert!(reply(&mut reads, "local", late, answer.clone()).is_empty());
    assert_eq!(reads.earlier(&a), Some(Earlier::Offered));
    reply(&mut reads, "local", id, log.answer(&query));

    // A reconnect: the page is lost, and the conversation is read again from what is held.
    let (late, _) = ask(&mut reads);
    reads.closed("local");
    assert_eq!(reads.earlier(&a), Some(Earlier::Failed));
    let frames = connect(&mut reads, "local", &ALL);
    let id = id_of(&frames, "transcript.slice");
    assert!(reply(&mut reads, "local", late, answer.clone()).is_empty());
    let mut kept = log.answer(&json!({"limit": 100}));
    kept["log"] = "restarted".into();
    kept["restored"] = true.into();
    let updates = reply(&mut reads, "local", id, kept);
    assert_eq!(window(&updates), numbered("t", 150..250));

    // A new transcript while the page is out: the old page is dropped.
    let mut new = Transcript::new("n", 130);
    let (late, _) = ask(&mut reads);
    changed(&mut reads);
    let (id, query) = asked(&mut reads);
    let updates = reply(&mut reads, "local", id, new.answer(&query));
    assert_eq!(window(&updates), numbered("n", 30..130));
    assert_eq!(window(&reply(&mut reads, "local", late, answer)), None);
    let (id, query) = asked(&mut reads);
    assert_eq!(query["log"], "n");
    new.say(1);
    let updates = reply(&mut reads, "local", id, new.answer(&query));
    assert_eq!(window(&updates).unwrap().1.last().unwrap(), "n 130");

    // The page itself answers from a newer transcript: read that one's end instead.
    let newest = Transcript::new("z", 110);
    let (late, query) = ask(&mut reads);
    assert_eq!(
        window(&reply(&mut reads, "local", late, newest.answer(&query))),
        None
    );
    let (id, query) = asked(&mut reads);
    let updates = reply(&mut reads, "local", id, newest.answer(&query));
    assert_eq!(window(&updates), numbered("z", 10..110));
}

/// EFT-408 with EFT-403: a page and the live tail each have their own request and time limit.
#[test]
fn a_lost_page_ends_while_the_tail_keeps_being_read() {
    let mut log = Transcript::new("t", 250);
    let (mut reads, a) = conversation(&log);
    reads.read_earlier();
    let (lost, query) = asked(&mut reads);
    let late = log.answer(&query);
    reads.tick(0.0);
    log.say(1);
    changed_a(&mut reads);
    reads.tick(1.0);
    let (live, query) = asked(&mut reads);
    let updates = reply(&mut reads, "local", live, log.answer(&query));
    assert_eq!(window(&updates), numbered("t", 150..251));
    assert_eq!(reads.earlier(&a), Some(Earlier::Loading));

    let (updates, _) = reads.tick(30.0);
    assert!(updates.iter().any(|u| matches!(u,
        Update::Failed { read: Read::EarlierTranscript { .. }, code, .. } if code == "timed_out")));
    assert_eq!(reads.earlier(&a), Some(Earlier::Failed));
    assert!(reply(&mut reads, "local", lost, late).is_empty());
    reads.read_earlier();
    let (page, query) = asked(&mut reads);
    let updates = reply(&mut reads, "local", page, log.answer(&query));
    assert_eq!(window(&updates), numbered("t", 50..251));
}

#[test]
fn a_page_that_lands_during_a_tail_read_loses_no_change() {
    let mut log = Transcript::new("t", 250);
    let (mut reads, _) = conversation(&log);
    reads.read_earlier();
    let (page, query) = asked(&mut reads);
    let early = log.answer(&query);
    // A row of that page changes, and the tail moves past the change.
    log.change(60, "edited");
    changed(&mut reads);
    let (live, query) = asked(&mut reads);
    reply(&mut reads, "local", live, log.answer(&query));
    log.say(1);
    changed(&mut reads);
    let (live, query) = asked(&mut reads);
    let overtaken = log.answer(&query);
    // The page asks from before the change, in place of the tail read in flight.
    reply(&mut reads, "local", page, early);
    let (again, query) = asked(&mut reads);
    assert_eq!(query["rev"], 1);
    assert!(reply(&mut reads, "local", live, overtaken).is_empty());
    let updates = reply(&mut reads, "local", again, log.answer(&query));
    let (start, texts) = window(&updates).unwrap();
    assert_eq!((start, texts.len()), (50, 201));
    assert_eq!(texts[10], "edited");
}

/// A reader at the start of a long conversation keeps it as messages arrive.
#[test]
fn new_messages_do_not_push_out_the_start_of_a_long_conversation_one_by_one() {
    let mut log = Transcript::new("t", 2150);
    let (mut reads, a) = conversation(&log);
    while reads.earlier(&a).is_some() {
        reads.read_earlier();
        let (id, query) = asked(&mut reads);
        reply(&mut reads, "local", id, log.answer(&query));
    }
    let mut start = None;
    for more in 1..=101 {
        log.say(1);
        changed_a(&mut reads);
        reads.tick(more as f64);
        let (id, query) = asked(&mut reads);
        let updates = reply(&mut reads, "local", id, log.answer(&query));
        start = window(&updates).map(|(start, _)| start);
        if more <= 100 {
            assert_eq!(start, Some(0), "after {more}");
        }
    }
    // Memory stays bounded: a page's worth goes at once.
    assert_eq!(start, Some(101));
}

/// Only what the reader asked for is held, and leaving lets it go.
#[test]
fn a_conversation_holds_its_tail_until_it_is_paged_back() {
    let mut log = Transcript::new("t", 100);
    let (mut reads, a) = conversation(&log);
    let live = |reads: &mut Reads, log: &Transcript| {
        changed(reads);
        let (id, query) = asked(reads);
        window(&reply(reads, "local", id, log.answer(&query)))
    };
    log.say(30);
    assert_eq!(live(&mut reads, &log), numbered("t", 30..130));
    reads.read_earlier();
    let (id, query) = asked(&mut reads);
    let updates = reply(&mut reads, "local", id, log.answer(&query));
    assert_eq!(window(&updates), numbered("t", 0..130));
    log.say(2000);
    assert_eq!(live(&mut reads, &log), numbered("t", 130..2130));
    assert_eq!(reads.earlier(&a), Some(Earlier::Offered));
    let left = reads.select(Target::session("local", "Atlas"));
    assert_eq!(window(&left), numbered("t", 2030..2130));

    // A reply that would leave a gap is not joined: the end is read again.
    let log = Transcript::new("t", 100);
    let (mut reads, _) = conversation(&log);
    changed(&mut reads);
    let (id, query) = asked(&mut reads);
    let mut gap = log.answer(&query);
    gap["start"] = 105.into();
    gap["total"] = 105.into();
    assert_eq!(window(&reply(&mut reads, "local", id, gap)), None);
    assert_eq!(asked(&mut reads).1, json!({"limit": 100}));
}
