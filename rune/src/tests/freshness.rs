//! What the window shows as efforts, sessions and hosts come, go and fail elsewhere. The relay
//! says and answers exactly what each test writes to its pipe, so nothing here waits on a race.

use std::io::Write as _;
use std::path::PathBuf;

use rune::Runtime;
use rune::a11y::Action;
use serde_json::{Value, json};

use super::{act, labelled, node, pump, read, tree};
use crate::Shell;
use crate::model::Target;

/// Answers `ping`; everything else comes from the replies the pipe has set, by operation (and
/// effort for a Board). A line `{"say": FRAME}` is written as is and `{"exit": true}` ends the
/// relay. While `PIPE.down` exists a new relay ends at once. A reply `"hold"` is no answer until a
/// step's `"release"`, which refuses what was held.
const RELAY: &str = r#"
import json, os, sys, threading
pipe, log = sys.argv[1], sys.argv[1] + ".log"
if os.path.exists(pipe + ".down"):
    sys.exit()
replies, held = json.load(open(pipe + ".replies")), []
def say(frame):
    sys.stdout.write(json.dumps(frame) + "\n")
    sys.stdout.flush()
def drive():
    # Its own writer too, so the pipe never ends between two steps.
    with os.fdopen(os.open(pipe, os.O_RDWR), "rb", buffering=0) as lines:
        for line in lines:
            step = json.loads(line)
            replies.update(step.get("replies", {}))
            for frame in step.get("say", []):
                say(frame)
            while step.get("release") and held:
                say({"version": 1, "id": held.pop(0), "code": "operation_failed", "error": "held"})
            with open(pipe + ".steps", "a") as out:
                out.write(".")
            if step.get("exit"):
                os._exit(0)
threading.Thread(target=drive, daemon=True).start()
say({"version": 1, "engine": "typescript", "link": "up"})
for line in sys.stdin:
    request = json.loads(line)
    op = request["op"]
    with open(log, "a") as out:
        out.write(op + "\n")
    if op == "ping":
        ops = replies.get("offers", ["portfolio", "board", "transcript.slice", "screen"])
        say({"id": request["id"], "result": {"runtime": "typescript", "protocol": {"version": 1, "operations": ops}}})
        continue
    effort = request.get("params", {}).get("effort")
    reply = replies.get(f"{op} {effort}", replies.get(op))
    if reply == "hold":
        held.append(request["id"])
        continue
    answer = {"code": "operation_failed", "error": "fixture"} if reply is None else {"result": reply}
    say({"version": 1, "id": request["id"], **answer})
"#;

struct Owner {
    pipe: PathBuf,
}

impl Owner {
    fn start(rt: &mut Runtime<Shell>, name: &str, replies: Value) -> Self {
        let dir = std::env::temp_dir().join(format!("rune-fresh-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let pipe = dir.join("pipe");
        let made = std::process::Command::new("mkfifo").arg(&pipe).status();
        assert!(made.unwrap().success());
        std::fs::write(dir.join("pipe.replies"), replies.to_string()).unwrap();
        let relay = ["python3", "-c", RELAY, pipe.to_str().unwrap()].map(String::from);
        rt.update(|s, _| {
            s.connect(
                vec![("local".into(), relay.to_vec())],
                std::sync::Arc::new(|| {}),
            );
            s.sidebar.scope = None;
        });
        Self { pipe }
    }

    /// Hands the relay one step; it has the step when this returns.
    fn step(&self, step: Value) {
        let steps = self.pipe.with_extension("steps");
        let taken = || std::fs::metadata(&steps).map_or(0, |file| file.len());
        let before = taken();
        let mut pipe = std::fs::OpenOptions::new()
            .write(true)
            .open(&self.pipe)
            .unwrap();
        writeln!(pipe, "{step}").unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        while taken() == before {
            assert!(
                std::time::Instant::now() < deadline,
                "the relay took {step}"
            );
            std::thread::yield_now();
        }
    }

    fn say(&self, frame: Value) {
        let mut frame = frame;
        frame["version"] = json!(1);
        self.step(json!({"say": [frame]}));
    }

    fn asked(&self, op: &str) -> usize {
        let log = std::fs::read_to_string(self.pipe.with_extension("log"));
        let log = log.unwrap_or_default();
        log.lines().filter(|line| *line == op).count()
    }
}

impl Drop for Owner {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(self.pipe.parent().unwrap());
    }
}

fn row(name: &str, inbox: Value) -> Value {
    json!({"name": name, "effort": true, "live": true, "session": name, "inbox": inbox})
}

fn ask(id: &str) -> Value {
    json!({"id": id, "kind": "ask", "block": "block:a", "title": "ASK a", "text": "Which port?",
        "generation": id, "actionable": true})
}

fn done(id: &str) -> Value {
    json!({"id": id, "kind": "done", "block": "block:a", "title": "DONE a", "text": "Finished.",
        "generation": id})
}

fn stamp(sequence: u64) -> Value {
    json!({"host": "local", "epoch": "one", "sequence": sequence, "observedAt": "2026-12-13T10:00:00Z"})
}

fn board(state: &str) -> Value {
    json!({"name": "Atlas", "host": "local", "revision": stamp(1), "inbox": [], "blocks": [
        {"id": "block:a", "name": "Worker a", "state": state, "role": "agent", "transcript": "t"},
    ]})
}

fn replies() -> Value {
    json!({
        "portfolio": [row("Atlas", json!([]))],
        "board Atlas": board("working"),
        "transcript.slice": {"start": 0, "total": 1, "messages": [
            {"id": "m", "role": "assistant", "text": "Kept line"},
        ]},
    })
}

fn a() -> Target {
    Target::worker("local", "Atlas", "block:a")
}

/// A window with Atlas's worker open and its conversation read.
fn opened(name: &str) -> (Runtime<Shell>, Owner) {
    let mut rt = super::window_sized((1280.0, 800.0));
    let owner = Owner::start(&mut rt, name, replies());
    pump(&mut rt, "Atlas", |_| true);
    let start = std::time::Instant::now();
    while read(&mut rt, |s| s.nav.worker(&a()).is_none()) {
        assert!(start.elapsed().as_secs() < 20, "never listed Atlas");
        pump(&mut rt, "a frame", |_| true);
    }
    rt.update(|s, tx| s.open(a(), tx));
    pump(&mut rt, "the conversation", |n| {
        Value::from(n).to_string().contains("Kept line")
    });
    (rt, owner)
}

fn clickable(node: &Value) -> bool {
    let actions = node["actions"].as_array();
    actions.is_some_and(|all| all.iter().any(|action| action == "click"))
}

/// Polls until `done` holds of the window's state.
fn until(rt: &mut Runtime<Shell>, what: &str, mut done: impl FnMut(&Shell) -> bool) {
    let start = std::time::Instant::now();
    // The window's own clock, moved on by the real time spent here: `poll` never sees it go back.
    let from = rt.clock();
    loop {
        let mut met = false;
        let now = rt.clock();
        rt.update(|s, tx| {
            s.poll(now, tx);
            met = done(s);
        });
        rt.frame((from + start.elapsed().as_secs_f64() - now).max(0.0));
        if met {
            return;
        }
        assert!(start.elapsed().as_secs() < 20, "never saw {what}");
        std::thread::yield_now();
    }
}

#[test]
fn an_effort_started_elsewhere_appears_notifies_counts_and_leaves() {
    let (mut rt, owner) = opened("started");
    // Its Board cannot be read, so only its summary says what it needs.
    owner.step(json!({
        "replies": {"portfolio": [row("Atlas", json!([])), row("Borealis", json!([]))]},
        "say": [{"version": 1, "patch": {"summary": row("Borealis", json!([]))}}],
    }));
    until(&mut rt, "Borealis", |s| {
        s.nav.session("local", "Borealis").is_some()
    });
    assert_eq!(read(&mut rt, |s| s.notes.badge), Some(0));

    owner.say(json!({"patch": {"summary": row("Borealis", json!([ask("q1")]))}}));
    until(&mut rt, "its question", |s| s.notes.badge == Some(1));
    let queued = read(&mut rt, |s| s.notes.raised.clone());
    assert_eq!(queued, [Target::worker("local", "Borealis", "block:a")]);
    let listing = Target::session("local", "Borealis");
    let waiting = read(&mut rt, |s| {
        s.dashboard
            .listing(&listing)
            .map(|row| row.signals.actionable())
    });
    assert_eq!(waiting, Some(1), "project attention reads the same row");

    let mut gone = row("Borealis", json!([]));
    gone["live"] = json!(false);
    owner.say(json!({"patch": {"summary": gone}}));
    until(&mut rt, "Borealis ended", |s| {
        s.nav.session("local", "Borealis").is_none()
    });
    assert_eq!(read(&mut rt, |s| s.notes.badge), Some(0));
    assert!(
        read(&mut rt, |s| s.nav.open_target() == Some(&a())),
        "the open worker stays open"
    );
}

#[test]
fn a_plain_session_created_or_renamed_elsewhere_is_listed_after_rex_settles() {
    let (mut rt, owner) = opened("plain");
    let plain = |name: &str| json!({"name": name, "effort": false, "live": true, "session": name});
    let before = owner.asked("portfolio");
    let created = json!({"version": 1, "event": {"event": "session_created", "session": "s2"}});
    owner.step(json!({
        "replies": {"portfolio": [row("Atlas", json!([])), plain("scratch")]},
        "say": [created, created, created],
    }));
    until(&mut rt, "scratch", |s| {
        s.nav.session("local", "scratch").is_some()
    });
    assert_eq!(
        owner.asked("portfolio"),
        before + 1,
        "a burst of events reads the list once"
    );
    owner.step(json!({
        "replies": {"portfolio": [row("Atlas", json!([])), plain("renamed")]},
        "say": [{"version": 1, "event": {"event": "session_label_changed", "session": "s2"}}],
    }));
    until(&mut rt, "the new name", |s| {
        s.nav.session("local", "renamed").is_some() && s.nav.session("local", "scratch").is_none()
    });
}

#[test]
fn a_report_that_arrives_while_the_window_is_hidden_stays_unread_until_it_shows() {
    let (mut rt, owner) = opened("hidden");
    let unread = |s: &Shell| {
        let session = s.nav.session("local", "Atlas").unwrap();
        s.operator.unread_report(session, "block:a")
    };
    let report = |sequence: u64, items: Value| json!({"patch": {"effort": "Atlas", "fields": {"inbox": items}, "revision": stamp(sequence)}});
    let reports = |n: usize| {
        move |s: &Shell| {
            s.nav
                .session("local", "Atlas")
                .is_some_and(|s| s.inbox.len() == n)
        }
    };
    // Closing the window hides it: the app runs on, and nobody has read what comes meanwhile.
    rt.set_live_visible(false);
    owner.say(report(2, json!([done("r1")])));
    until(&mut rt, "the report", reports(1));
    assert!(read(&mut rt, unread));
    assert_eq!(
        read(&mut rt, |s| s.notes.raised.clone()),
        [a()],
        "the open worker's report notifies"
    );
    // Opening it by a link while still hidden reads nothing either.
    rt.update(|s, tx| s.open(a(), tx));
    assert!(read(&mut rt, unread));

    rt.set_live_visible(true);
    until(&mut rt, "it is read once visible", |s| !unread(s));
    // Visible and open: read as it arrives, without a notification.
    owner.say(report(3, json!([done("r1"), done("r2")])));
    until(&mut rt, "the second report", reports(2));
    assert!(!read(&mut rt, unread));
    assert_eq!(
        read(&mut rt, |s| s.notes.raised.clone()),
        [a()],
        "what the visible window has open does not notify"
    );
}

#[test]
fn rex_going_down_keeps_the_last_status_and_says_it_is_not_current() {
    let (mut rt, owner) = opened("rex-down");
    owner.say(json!({"engine": "typescript", "link": "down"}));
    pump(&mut rt, "rex-down", |n| {
        labelled(n, "conversation-status", "rex-down")
    });
    let nodes = tree(&rt);
    let status = read(&mut rt, |s| {
        let session = s.nav.session("local", "Atlas").unwrap();
        session.status_of(&session.workers[0])
    });
    assert_eq!(
        status,
        crate::model::Status::Working,
        "the last Board said so"
    );
    let notice = node(&nodes, &a().key("conversation-away")).expect("the notice");
    assert_eq!(notice["role"], "alert");
    assert!(
        notice["description"]
            .as_str()
            .unwrap()
            .contains("can't reach Rex")
    );
    assert!(node(&nodes, "sessions-error:local").is_some());
    assert!(
        node(&nodes, "sessions-retry:local").is_none(),
        "Rex coming back reads it again"
    );

    owner.say(json!({"engine": "typescript", "link": "up"}));
    pump(&mut rt, "Rex again", |n| {
        labelled(n, "conversation-status", "working") && node(n, "sessions-error:local").is_none()
    });
}

#[test]
fn a_failed_list_read_shows_on_its_host_and_retry_clears_it() {
    let (mut rt, owner) = opened("list-failed");
    let created = json!({"version": 1, "event": {"event": "session_created", "session": "s2"}});
    owner.step(json!({"replies": {"portfolio": null}, "say": [created]}));
    pump(&mut rt, "the failure", |n| {
        node(n, "sessions-error:local").is_some()
    });
    let nodes = tree(&rt);
    let error = node(&nodes, "sessions-error:local").unwrap();
    assert_eq!(error["role"], "alert");
    assert_eq!(error["name"], "Could not list efforts on This Mac");
    let retry = node(&nodes, "sessions-retry:local").unwrap();
    assert!(clickable(&retry) && retry["name"] == "Retry");
    assert!(
        read(&mut rt, |s| s.nav.worker(&a()).is_some()),
        "the last list stays"
    );
    let failed = owner.asked("portfolio");
    // Polling on does not ask again by itself.
    for _ in 0..20 {
        pump(&mut rt, "a frame", |_| true);
    }
    assert_eq!(owner.asked("portfolio"), failed);

    owner.step(json!({"replies": {"portfolio": [row("Atlas", json!([]))]}}));
    act(&mut rt, "sessions-retry:local", Action::Click);
    pump(&mut rt, "the list again", |n| {
        node(n, "sessions-error:local").is_none()
    });
    assert_eq!(owner.asked("portfolio"), failed + 1);
}

#[test]
fn a_host_drop_keeps_the_known_conversation_as_history() {
    let (mut rt, owner) = opened("host-drop");
    rt.update(|s, _| s.drafts.entry(a()).or_default().text = "half a thought".into());
    std::fs::write(owner.pipe.with_extension("down"), "").unwrap();
    owner.step(json!({"exit": true}));
    pump(&mut rt, "the lost host", |n| {
        labelled(n, "conversation-status", "host-unavailable")
    });
    let nodes = tree(&rt);
    assert!(Value::from(nodes.clone()).to_string().contains("Kept line"));
    assert!(node(&nodes, "link-error").is_none());
    let notice = node(&nodes, &a().key("conversation-away")).expect("the notice");
    assert!(
        notice["description"]
            .as_str()
            .unwrap()
            .contains("stopped answering")
    );
    assert_eq!(
        node(&nodes, &a().key("composer")).unwrap()["value"],
        "half a thought"
    );
    assert!(!clickable(&node(&nodes, &a().key("send")).unwrap()));
    assert!(read(&mut rt, |s| s.send_blocked(&a()).is_some()));

    // What the host never reported is still a link error, not an empty conversation.
    rt.update(|s, tx| s.open(Target::worker("local", "Atlas", "block:z"), tx));
    rt.frame(0.0);
    assert!(node(&tree(&rt), "link-error").is_some());
    rt.update(|s, tx| s.open(a(), tx));

    std::fs::remove_file(owner.pipe.with_extension("down")).unwrap();
    pump(&mut rt, "the host again", |n| {
        labelled(n, "conversation-status", "working")
            && node(n, &a().key("conversation-away")).is_none()
    });
}

/// Runs only the frames the window asked for, on its own clock. Each one polls, as in the app.
fn wakes_in(rt: &mut Runtime<Shell>, seconds: f64) -> usize {
    let until = rt.clock() + seconds;
    rt.frame(0.0);
    let mut wakes = 0;
    while let Some(wait) = rt.next_wake().map(|wait| wait.as_secs_f64()) {
        if rt.clock() + wait > until {
            break;
        }
        rt.frame(wait);
        wakes += 1;
        assert!(wakes < 5000, "the window never rests");
    }
    rt.frame((until - rt.clock()).max(0.0));
    wakes
}

#[test]
fn visiting_workers_does_not_leave_the_window_polling_faster() {
    let mut rt = super::window_sized((1280.0, 800.0));
    let mut replies = replies();
    replies["offers"] = json!([
        "portfolio",
        "board",
        "transcript.slice",
        "screen",
        "harness.commands",
        "harness.models",
    ]);
    replies["transcript.slice"] = json!({"messages": []}); // So each shows its screen.
    replies["screen"] = json!("$ ready");
    let worker = |id: &str| json!({"id": id, "name": id, "state": "idle", "role": "agent"});
    let blocks = ["block:a", "block:b", "block:c"].map(worker);
    replies["board Atlas"]["blocks"] = json!(blocks);
    let _owner = Owner::start(&mut rt, "wakes", replies);
    until(&mut rt, "Atlas", |s| s.nav.worker(&a()).is_some());
    rt.update(|s, tx| s.open(a(), tx));
    wakes_in(&mut rt, 10.0);
    let first = wakes_in(&mut rt, 10.0);
    // Four screen reads a second, and a composer read every three.
    assert!((35..60).contains(&first), "{first} wakes for one worker");
    for round in 0..4 {
        for id in ["block:b", "block:c", "block:a"] {
            rt.update(|s, tx| s.open(Target::worker("local", "Atlas", id), tx));
            wakes_in(&mut rt, 0.7 + f64::from(round) * 0.1);
        }
    }
    wakes_in(&mut rt, 10.0);
    let after = wakes_in(&mut rt, 10.0);
    assert!(after <= first + 5, "{first} wakes became {after}");
}

#[test]
fn changes_are_read_again_on_focus_and_when_the_worker_reports_a_change() {
    let mut rt = super::window_sized((1440.0, 900.0));
    let mut answers = replies();
    answers["offers"] = json!(["portfolio", "board", "transcript.slice", "block.diff"]);
    let diff = |path: &str| {
        json!({"status": "ready", "diff": {"source": "checkout", "files": [{"path": path,
            "status": "added", "binary": false, "truncated": false, "additions": 1, "deletions": 0,
            "patch": "@@ -0,0 +1 @@\n+x\n"}]}})
    };
    answers["block.diff"] = diff("first.txt");
    let owner = Owner::start(&mut rt, "changes", answers);
    until(&mut rt, "Atlas", |s| s.nav.worker(&a()).is_some());
    rt.update(|s, tx| s.open(a(), tx));
    let shows = |path: &'static str| {
        move |s: &Shell| {
            let diff = s.changes.of(&a()).0;
            diff.is_some_and(|d| d.files[0].path == path)
        }
    };
    until(&mut rt, "the first diff", shows("first.txt"));
    until(&mut rt, "nothing left to read", |s| !s.changes.stale);
    // Nothing reads it again while nothing happens.
    wakes_in(&mut rt, 1.0);
    let asked = owner.asked("block.diff");
    let idle = wakes_in(&mut rt, 20.0);
    assert!(idle < 5, "{idle} wakes in an idle window");
    assert_eq!(owner.asked("block.diff"), asked);

    owner.step(json!({"replies": {"block.diff": diff("focus.txt")}}));
    rt.window_focus(false);
    rt.frame(0.0);
    assert!(!read(&mut rt, |s| s.changes.stale), "leaving reads nothing");
    rt.window_focus(true);
    until(&mut rt, "the diff on focus", shows("focus.txt"));
    assert_eq!(owner.asked("block.diff"), asked + 1);

    let changed = |block: &str| json!({"version": 1, "event": {"event": "transcript.changed", "effort": "Atlas", "block": block}});
    owner.step(json!({"replies": {"block.diff": diff("event.txt")}, "say": [changed("block:a")]}));
    until(&mut rt, "the diff after a change", shows("event.txt"));
    assert_eq!(owner.asked("block.diff"), asked + 2);

    // Another worker's change is not this one's, and a burst of changes is not a read each.
    let slices = owner.asked("transcript.slice");
    owner.step(json!({"say": [changed("block:z")]}));
    let burst = vec![changed("block:a"); 40];
    owner.step(json!({"say": burst}));
    until(&mut rt, "the conversation again", |_| {
        owner.asked("transcript.slice") > slices
    });
    wakes_in(&mut rt, 2.0);
    until(&mut rt, "nothing left to read", |s| !s.changes.stale);
    let reads = owner.asked("block.diff") - asked - 2;
    assert!((1..=4).contains(&reads), "{reads} reads for one burst");
    // The relay answers in real time, so a late answer may add a wake; a poll would add many.
    quiet(&mut rt, &owner);
    let asked = owner.asked("block.diff");
    let after = wakes_in(&mut rt, 20.0);
    assert!(after < 5, "{after} wakes once it is read");
    quiet(&mut rt, &owner);
    assert_eq!(
        owner.asked("block.diff"),
        asked,
        "an idle window reads no more"
    );
}

/// Polls until the relay has been asked nothing for a third of a second.
fn quiet(rt: &mut Runtime<Shell>, owner: &Owner) {
    let asked = || owner.asked("block.diff") + owner.asked("transcript.slice");
    let (mut last, mut since) = (asked(), std::time::Instant::now());
    until(rt, "the relay at rest", |_| {
        if asked() != last {
            (last, since) = (asked(), std::time::Instant::now());
        }
        since.elapsed().as_millis() > 333
    });
}

/// A `width` point window with worker a's conversation and changes read, and how many diffs that took.
fn with_changes(name: &str, width: f32) -> (Runtime<Shell>, Owner, usize) {
    let mut rt = super::window_sized((width, 900.0));
    let mut answers = replies();
    answers["offers"] = json!(["portfolio", "board", "transcript.slice", "block.diff"]);
    answers["block.diff"] = json!({"status": "ready", "diff": {"source": "checkout", "files": []}});
    let owner = Owner::start(&mut rt, name, answers);
    until(&mut rt, "Atlas", |s| s.nav.worker(&a()).is_some());
    rt.update(|s, tx| s.open(a(), tx));
    until(&mut rt, "the conversation", |_| {
        owner.asked("transcript.slice") > 0
    });
    quiet(&mut rt, &owner);
    let asked = owner.asked("block.diff");
    (rt, owner, asked)
}

/// Worker a's conversation changes `times` times, each read before the next.
fn conversation_changes(rt: &mut Runtime<Shell>, owner: &Owner, times: usize) {
    for _ in 0..times {
        let slices = owner.asked("transcript.slice");
        owner.say(json!({"event": {"event": "transcript.changed", "effort": "Atlas", "block": "block:a"}}));
        until(rt, "the conversation again", |_| {
            owner.asked("transcript.slice") > slices
        });
    }
    quiet(rt, owner);
}

#[test]
fn changes_are_read_only_while_the_workspace_panel_shows() {
    let (mut rt, owner, asked) = with_changes("changes-hidden", 1440.0);
    assert!(asked > 0);
    // The Session tab polls as it mounts; this one does not.
    rt.update(|s, _| s.panel = crate::Panel::Changes);
    rt.frame(0.0);
    // Every frame polls first, so after the one that shows the panel run only frames now due.
    let at_once = |rt: &mut Runtime<Shell>| {
        while rt.next_wake().is_some_and(|wait| wait.is_zero()) {
            rt.frame(0.0);
        }
        assert!(!rt.state.changes.stale, "read as the panel shows");
    };
    let toggle = "right-panel-toggle";

    act(&mut rt, toggle, Action::Click);
    conversation_changes(&mut rt, &owner, 4);
    assert_eq!(owner.asked("block.diff"), asked, "the panel is closed");
    act(&mut rt, toggle, Action::Click);
    at_once(&mut rt);
    quiet(&mut rt, &owner);
    assert_eq!(
        owner.asked("block.diff"),
        asked + 1,
        "opening it reads once"
    );

    rt.update(|s, tx| s.open_settings("settings", tx));
    rt.frame(0.0);
    conversation_changes(&mut rt, &owner, 4);
    assert_eq!(owner.asked("block.diff"), asked + 1, "Settings covers it");
    rt.update(|s, tx| s.close_settings(tx));
    rt.frame(0.0);
    at_once(&mut rt);
    quiet(&mut rt, &owner);
    assert_eq!(
        owner.asked("block.diff"),
        asked + 2,
        "closing it reads once"
    );
}

#[test]
fn a_narrow_windows_closed_sheet_reads_no_changes_until_it_opens() {
    let (mut rt, owner, asked) = with_changes("changes-sheet", 700.0);
    conversation_changes(&mut rt, &owner, 3);
    assert_eq!((asked, owner.asked("block.diff")), (0, 0));
    act(&mut rt, "right-panel-toggle", Action::Click);
    quiet(&mut rt, &owner);
    assert_eq!(owner.asked("block.diff"), 1);
}

#[test]
fn dictation_reads_the_changed_files_once_while_the_panel_is_closed() {
    let (mut rt, owner, asked) = with_changes("changes-mic", 700.0);
    assert_eq!(asked, 0);
    let _mic = super::speak(&mut rt, &a());
    conversation_changes(&mut rt, &owner, 3);
    assert_eq!(
        owner.asked("block.diff"),
        1,
        "its file names are vocabulary"
    );
}

#[test]
fn a_changes_read_that_says_nothing_new_draws_nothing() {
    let (mut rt, owner, _) = with_changes("changes-same", 1440.0);
    // Each read waits for the last one's answer, and no frame runs, so every poll is seen here.
    let drew = |rt: &mut Runtime<Shell>| {
        let mut drew = false;
        for _ in 0..3 {
            let asked = owner.asked("block.diff");
            rt.update(|s, _| s.changes.refresh());
            let start = std::time::Instant::now();
            while owner.asked("block.diff") == asked {
                assert!(start.elapsed().as_secs() < 20, "never read on focus");
                let now = rt.clock();
                rt.update(|s, tx| drew |= s.poll(now, tx));
            }
        }
        drew
    };
    assert!(!drew(&mut rt), "the same diff");
    owner.step(json!({"replies": {"block.diff": null}}));
    assert!(drew(&mut rt), "the first refusal shows");
    quiet(&mut rt, &owner);
    assert!(!drew(&mut rt), "the same refusal");
}

#[test]
fn a_host_that_cannot_read_changes_says_so_once() {
    let mut rt = super::window_sized((1440.0, 900.0));
    let owner = Owner::start(&mut rt, "changes-unsupported", replies());
    until(&mut rt, "Atlas", |s| s.nav.worker(&a()).is_some());
    rt.update(|s, tx| s.open(a(), tx));
    until(&mut rt, "the refusal", |s| {
        s.changes.error.as_deref() == Some("unsupported_operation")
    });
    quiet(&mut rt, &owner);
    for _ in 0..3 {
        let now = rt.clock();
        rt.update(|s, tx| {
            s.changes.refresh();
            assert!(!s.poll(now, tx), "nothing new to draw or to log");
        });
    }
}

#[test]
fn a_reported_change_waits_for_the_changes_read_in_flight() {
    let mut rt = super::window_sized((1440.0, 900.0));
    let mut answers = replies();
    answers["offers"] = json!(["portfolio", "board", "transcript.slice", "block.diff"]);
    answers["block.diff"] = json!("hold");
    let owner = Owner::start(&mut rt, "changes-held", answers);
    until(&mut rt, "Atlas", |s| s.nav.worker(&a()).is_some());
    rt.update(|s, tx| s.open(a(), tx));
    until(&mut rt, "the first read", |_| {
        owner.asked("block.diff") == 1
    });
    for _ in 0..3 {
        rt.window_focus(false);
        rt.window_focus(true);
        rt.frame(0.0);
        for _ in 0..20 {
            pump(&mut rt, "a frame", |_| true);
        }
    }
    assert_eq!(owner.asked("block.diff"), 1, "one at a time");
    assert!(read(&mut rt, |s| s.changes.stale), "the next one is due");
    let empty = json!({"status": "ready", "diff": {"source": null, "files": []}});
    owner.step(json!({"replies": {"block.diff": empty}, "release": true}));
    until(&mut rt, "the read it waited for", |s| {
        s.changes.of(&a()).0.is_some()
    });
    assert_eq!(owner.asked("block.diff"), 2);
}

/// Atlas's Board with a shell, which shows its screen instead of a conversation.
fn shell_board() -> Value {
    let mut home = board("working");
    let shell = json!({"id": "block:s", "name": "Shell", "state": "running", "role": "shell"});
    home["blocks"].as_array_mut().unwrap().push(shell);
    home
}

#[test]
fn a_screen_is_kept_and_not_read_while_its_host_cannot_answer() {
    let mut rt = super::window_sized((1280.0, 800.0));
    let mut answers = replies();
    answers["board Atlas"] = shell_board();
    answers["screen"] = json!("$ make\nlast line");
    let owner = Owner::start(&mut rt, "screen", answers);
    let shell = Target::worker("local", "Atlas", "block:s");
    until(&mut rt, "the shell", |s| s.nav.worker(&shell).is_some());
    rt.update(|s, tx| s.open(shell.clone(), tx));
    let last = |s: &Shell| s.screen(&shell) == (Some("$ make\nlast line"), None);
    let idle = |s: &Shell| s.live.as_ref().unwrap().screen_at.is_none();
    until(&mut rt, "its screen", last);

    owner.say(json!({"engine": "typescript", "link": "down"}));
    until(&mut rt, "Rex gone", |s| {
        s.nav.stale_reason("local").is_some()
    });
    let asked = owner.asked("screen");
    let kept = |rt: &mut Runtime<Shell>| {
        for _ in 0..20 {
            pump(rt, "a frame", |_| true);
        }
        assert!(read(rt, last), "the last screen stays");
        assert!(read(rt, idle), "nothing polls it");
        let nodes = Value::from(tree(rt)).to_string();
        assert!(nodes.contains("last line") && !nodes.contains("Reading the screen"));
    };
    kept(&mut rt);
    assert_eq!(owner.asked("screen"), asked);
    owner.step(json!({"replies": {"screen": "after Rex"},
        "say": [{"version": 1, "engine": "typescript", "link": "up"}]}));
    until(&mut rt, "it is read again", |s| {
        s.screen(&shell).0 == Some("after Rex")
    });

    owner.step(json!({"replies": {"screen": "$ make\nlast line"}}));
    until(&mut rt, "the screen as it was", last);
    std::fs::write(owner.pipe.with_extension("down"), "").unwrap();
    owner.step(json!({"exit": true}));
    until(&mut rt, "the lost host", |s| s.nav.away("local"));
    kept(&mut rt);
    let mut back = replies();
    back["board Atlas"] = shell_board();
    back["screen"] = json!("back");
    std::fs::write(owner.pipe.with_extension("replies"), back.to_string()).unwrap();
    std::fs::remove_file(owner.pipe.with_extension("down")).unwrap();
    until(&mut rt, "the screen after the host is back", |s| {
        s.screen(&shell).0 == Some("back")
    });
}

#[test]
fn a_question_counts_and_notifies_once_while_the_board_cannot_be_read() {
    let (mut rt, owner) = opened("no-board");
    let mut back = replies();
    back["board Atlas"] = Value::Null; // Refused.
    std::fs::write(owner.pipe.with_extension("replies"), back.to_string()).unwrap();
    owner.step(json!({"exit": true}));
    until(&mut rt, "the host gone", |s| s.nav.away("local"));
    until(&mut rt, "the host again", |s| !s.nav.away("local"));
    rt.update(|s, tx| s.open(Target::session("local", "Atlas"), tx));
    owner.say(json!({"patch": {"summary": row("Atlas", json!([ask("q1")]))}}));
    until(&mut rt, "its question", |s| s.notes.badge == Some(1));
    assert!(
        read(&mut rt, |s| s.nav.worker(&a()).is_some()),
        "the last workers stay"
    );
    assert_eq!(read(&mut rt, |s| s.notes.raised.clone()), [a()]);

    let mut home = board("working");
    home["inbox"] = json!([ask("q1")]);
    home["revision"] = stamp(2);
    let created = json!({"version": 1, "event": {"event": "session_created", "session": "s2"}});
    owner.step(json!({"replies": {"board Atlas": home}, "say": [created]}));
    until(&mut rt, "its Board", |s| {
        s.live.as_ref().unwrap().client.has_board("local", "Atlas")
    });
    assert_eq!(read(&mut rt, |s| s.notes.badge), Some(1));
    assert_eq!(
        read(&mut rt, |s| s.notes.raised.clone()),
        [a()],
        "it notifies once"
    );
}

#[test]
fn a_failed_profile_read_says_why_burst_is_off_and_can_be_read_again() {
    let mut rt = super::window_sized((1280.0, 800.0));
    let mut first = replies();
    first["offers"] = json!([
        "portfolio",
        "board",
        "transcript.slice",
        "profiles",
        "burst.check",
        "burst.create"
    ]);
    let owner = Owner::start(&mut rt, "profiles", first);
    let atlas = Target::session("local", "Atlas");
    until(&mut rt, "Atlas", |s| s.nav.worker(&a()).is_some());
    rt.update(|s, tx| s.open(atlas.clone(), tx));
    let (why, burst) = (
        atlas.key("dashboard-burst-unavailable"),
        atlas.key("dashboard-burst"),
    );
    pump(&mut rt, "the reason", |n| node(n, &why).is_some());
    let nodes = tree(&rt);
    let said = node(&nodes, &why).unwrap();
    assert_eq!(said["name"], "Burst is unavailable");
    assert_eq!(
        said["description"],
        "The owner could not read burst profiles."
    );
    let drawn = |rt: &Runtime<Shell>| {
        rt.elements()
            .iter()
            .any(|e| e.text.as_deref() == Some("The owner could not read burst profiles."))
    };
    assert!(drawn(&rt), "seen, not only described");
    assert!(!clickable(&node(&nodes, &burst).unwrap()));
    assert_eq!(
        owner.asked("profiles"),
        1,
        "it does not ask again by itself"
    );

    // An empty list is no better, and says so.
    owner.step(json!({"replies": {"profiles": []}}));
    act(&mut rt, &atlas.key("dashboard-burst-retry"), Action::Click);
    pump(&mut rt, "no profiles", |n| {
        node(n, &why)
            .is_some_and(|w| w["description"] == "The owner has no available burst profiles.")
    });
    owner.step(json!({"replies": {"profiles": [
        {"name": "backend", "agent": "codex", "default": true, "until": "report", "place": "worktree"}]}}));
    act(&mut rt, &atlas.key("dashboard-burst-retry"), Action::Click);
    pump(&mut rt, "Burst", |n| {
        node(n, &burst).is_some_and(|b| clickable(&b))
    });
    assert!(node(&tree(&rt), &why).is_none());
}
