//! A Codex worker's approval requests and its reply as it is written, above the composer. Two hosts
//! each list the same effort and block.

use rune::Runtime;
use rune::a11y::Action;
use serde_json::{Value, json};

use super::{act, keyed, node, pump, tree, window_sized};
use crate::Shell;
use crate::model::Target;

/// `DIR/HOST.live` is what `terminal.live` answers, and a change to it is reported as the engine
/// does; `DIR/HOST.mode` says how the next answer ends (`exit`: no reply). Every answer's
/// parameters are appended to `DIR/HOST.answers`, and every live read to `DIR/HOST.reads`.
const RELAY: &str = r#"
import json, os, sys, threading, time
at, offer = sys.argv[1], json.loads(sys.argv[2])
lock = threading.Lock()
def say(frame):
    with lock:
        print(json.dumps(frame), flush=True)
def text(name):
    with open(at + name) as source:
        return source.read()
def note(name, value):
    with open(at + name, "a") as out:
        out.write(json.dumps(value) + "\n")
def watch():
    shown = text(".live")
    while True:
        time.sleep(0.02)
        now = text(".live")
        if now != shown:
            shown = now
            say({"version": 1, "event": {"event": "effort.terminal_live_changed", "block": "block:a"}})
threading.Thread(target=watch, daemon=True).start()
say({"version": 1, "engine": "typescript", "link": "up"})
for line in sys.stdin:
    request = json.loads(line)
    op, params = request["op"], request.get("params", {})
    answer = lambda result: say({"version": 1, "id": request["id"], "result": result})
    if op == "ping":
        say({"id": request["id"], "result": {"runtime": "typescript", "protocol": {"version": 1, "operations": offer}}})
    elif op == "portfolio":
        answer([{"name": "Atlas", "effort": True, "live": True}])
    elif op == "board":
        answer({"name": "Atlas", "host": "local", "inbox": [], "blocks": [
            {"id": "block:" + w, "name": "Worker " + w.upper(), "role": "agent", "harness": "codex",
             "state": "blocked", "transcript": "t"} for w in "ab"]})
    elif op == "transcript.slice":
        answer({"start": 0, "total": 0, "messages": []})
    elif op == "terminal.live":
        note(".reads", params)
        answer(json.loads(text(".live")) if params["block"] == "block:a" else {"approvals": [], "text": None})
    elif op == "terminal.approve":
        note(".answers", params)
        mode = text(".mode")
        if mode == "exit":
            os._exit(0)
        if mode == "busy":
            say({"version": 1, "id": request["id"], "code": "busy", "error": "busy"})
        else:
            answer({"status": "done", "value": {"applied": mode == "applied"}})
"#;

const LIVE: [&str; 5] = [
    "portfolio",
    "board",
    "transcript.slice",
    "terminal.live",
    "terminal.approve",
];

struct Hosts(std::path::PathBuf);

impl Drop for Hosts {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn on(host: &str) -> Target {
    Target::worker(host, "Atlas", "block:a")
}

fn request(id: Value, command: &str) -> Value {
    json!({"id": id, "kind": "command", "command": command, "cwd": "/work/atlas",
        "reason": "Needs the network", "files": [], "at": "2026-12-16T10:00:00Z"})
}

fn asks(approvals: &[Value], text: Option<&str>) -> Value {
    json!({"approvals": approvals, "text": text})
}

impl Hosts {
    fn new(name: &str, live: &Value) -> Self {
        let dir =
            std::env::temp_dir().join(format!("rune-approvals-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let hosts = Self(dir);
        for host in ["local", "studio"] {
            hosts.live(host, &asks(&[], None));
            hosts.mode(host, "applied");
        }
        hosts.live("local", live);
        hosts
    }

    fn set(&self, file: &str, text: &str) {
        crate::engine::recovery::write_atomic(&self.0.join(file), text.as_bytes()).unwrap();
    }

    fn live(&self, host: &str, live: &Value) {
        self.set(&format!("{host}.live"), &live.to_string());
    }

    fn mode(&self, host: &str, mode: &str) {
        self.set(&format!("{host}.mode"), mode);
    }

    /// A window with the local worker open. This Mac offers `offer`, the other host everything.
    fn open(&self, offer: &[&str]) -> Runtime<Shell> {
        let mut rt = window_sized((1280.0, 800.0));
        let hosts = [("local", offer), ("studio", &LIVE[..])].map(|(host, offer)| {
            let at = self.0.join(host);
            let offer = json!(offer).to_string();
            let argv = ["python3", "-c", RELAY, at.to_str().unwrap(), &offer];
            (host.to_owned(), argv.map(String::from).to_vec())
        });
        let state = self.0.join("state");
        rt.update(|s, _| {
            s.connect_in(hosts.to_vec(), std::sync::Arc::new(|| {}), state);
            s.sidebar.scope = Some(crate::sidebar::Scope::Other);
            for host in ["local", "studio"] {
                let folder = Target::session(host, "Atlas").key("session");
                s.history.set_folder(folder, true);
            }
        });
        pump(&mut rt, "both workers", |n| {
            ["local", "studio"]
                .iter()
                .all(|host| node(n, &on(host).key("worker")).is_some())
        });
        rt.update(|s, tx| s.open(on("local"), tx));
        rt.frame(0.0);
        rt
    }

    fn log(&self, file: &str) -> Vec<Value> {
        std::fs::read_to_string(self.0.join(file))
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }
}

fn choices(nodes: &[Value]) -> Vec<Value> {
    ["accept", "acceptForSession", "decline"]
        .iter()
        .flat_map(|decision| keyed(nodes, &format!("approval-{decision}:")))
        .cloned()
        .collect()
}

/// Presses the one button of `purpose`.
fn press(rt: &mut Runtime<Shell>, purpose: &str) {
    let nodes = tree(rt);
    let found = keyed(&nodes, &format!("{purpose}:"));
    assert_eq!(found.len(), 1, "{purpose}: {found:?}");
    let key = found[0]["key"].as_str().unwrap().to_owned();
    act(rt, &key, Action::Click);
    rt.frame(0.0);
}

fn says(nodes: &[Value], text: &str) -> bool {
    keyed(nodes, "approval-status:")
        .iter()
        .any(|n| n["name"].as_str().unwrap().contains(text))
}

fn shows(nodes: &[Value], text: &str) -> bool {
    nodes
        .iter()
        .any(|n| n["name"].as_str().is_some_and(|name| name.contains(text)))
}

#[test]
fn a_request_shows_its_choices_and_takes_one_answer() {
    let hosts = Hosts::new(
        "answer",
        &asks(&[request(5.into(), "curl example.com")], None),
    );
    let mut rt = hosts.open(&LIVE);
    pump(&mut rt, "the request", |n| choices(n).len() == 3);
    let nodes = tree(&rt);
    let names: Vec<_> = choices(&nodes).iter().map(|n| n["name"].clone()).collect();
    assert_eq!(names, ["Yes", "Yes, don't ask again", "No"]);
    for said in ["Run this command?", "Needs the network", "curl example.com"] {
        assert!(shows(&nodes, said), "{said}");
    }

    press(&mut rt, "approval-acceptForSession");
    assert!(choices(&tree(&rt)).is_empty(), "it cannot be pressed again");
    pump(&mut rt, "the answer", |n| says(n, "Answered."));
    let answers = hosts.log("local.answers");
    assert_eq!(answers.len(), 1);
    let mut answer = answers[0].clone();
    assert!(answer["requestId"].is_string());
    answer.as_object_mut().unwrap().remove("requestId");
    assert_eq!(
        answer,
        json!({"effort": "Atlas", "block": "block:a", "approvalId": 5, "decision": "acceptForSession"})
    );

    hosts.live("local", &asks(&[], None));
    pump(&mut rt, "the request leaving", |n| {
        keyed(n, "approval:").is_empty()
    });
    // A restarted harness may count from the same number: that is a new request.
    hosts.live(
        "local",
        &asks(&[request(5.into(), "curl example.com")], None),
    );
    pump(&mut rt, "the next request", |n| choices(n).len() == 3);
    assert!(hosts.log("studio.answers").is_empty());
}

#[test]
fn a_request_that_changed_gets_no_answer_meant_for_the_earlier_one() {
    let first = request(5.into(), "ls");
    let hosts = Hosts::new("changed", &asks(std::slice::from_ref(&first), None));
    let mut rt = hosts.open(&LIVE);
    pump(&mut rt, "the request", |n| choices(n).len() == 3);
    // The same number now asks something else, and a press for what was drawn before arrives.
    hosts.live("local", &asks(&[request(5.into(), "rm -rf build")], None));
    pump(&mut rt, "the changed request", |n| shows(n, "rm -rf build"));
    rt.update(|s, _| s.answer_approval(&on("local"), &first, "accept"));
    rt.frame(0.0);
    assert_eq!(choices(&tree(&rt)).len(), 3);

    // It closed at the owner between the last read and the answer.
    hosts.mode("local", "closed");
    press(&mut rt, "approval-accept");
    pump(&mut rt, "the closed request", |n| {
        says(n, "no longer open. Nothing was sent.")
    });
    assert!(choices(&tree(&rt)).is_empty());
    assert_eq!(hosts.log("local.answers").len(), 1);
}

#[test]
fn a_refused_answer_can_be_given_again() {
    let hosts = Hosts::new("refused", &asks(&[request("r1".into(), "ls")], None));
    let mut rt = hosts.open(&LIVE);
    hosts.mode("local", "busy");
    pump(&mut rt, "the request", |n| choices(n).len() == 3);
    press(&mut rt, "approval-decline");
    pump(&mut rt, "the refusal", |n| says(n, "Not sent (busy)"));
    hosts.mode("local", "applied");
    press(&mut rt, "approval-decline");
    pump(&mut rt, "the answer", |n| says(n, "Answered."));
    assert_eq!(hosts.log("local.answers").len(), 2);
}

#[test]
fn a_lost_answer_is_never_repeated_and_stays_until_dismissed() {
    let hosts = Hosts::new("lost", &asks(&[request(5.into(), "ls")], None));
    let mut rt = hosts.open(&LIVE);
    hosts.mode("local", "exit");
    pump(&mut rt, "the request", |n| choices(n).len() == 3);
    press(&mut rt, "approval-accept");
    pump(&mut rt, "the lost answer", |n| says(n, "was not confirmed"));
    assert!(choices(&tree(&rt)).is_empty());
    drop(rt);

    // Another launch still knows, whether or not the request is still asked.
    hosts.mode("local", "applied");
    hosts.live("local", &asks(&[], None));
    let mut rt = hosts.open(&LIVE);
    pump(&mut rt, "the kept notice", |n| {
        says(n, "was not confirmed") && keyed(n, "approval:").is_empty()
    });
    hosts.live("local", &asks(&[request(5.into(), "ls")], None));
    pump(&mut rt, "the request again", |n| {
        keyed(n, "approval:").len() == 1 && says(n, "was not confirmed")
    });
    assert!(choices(&tree(&rt)).is_empty());
    assert_eq!(hosts.log("local.answers").len(), 1);
    press(&mut rt, "approval-dismiss");
    assert_eq!(choices(&tree(&rt)).len(), 3);
    assert_eq!(
        hosts.log("local.answers").len(),
        1,
        "dismissing sends nothing"
    );
}

#[test]
fn a_reply_shows_as_it_is_written_and_only_for_its_own_worker() {
    let hosts = Hosts::new("text", &asks(&[], Some("First")));
    let mut rt = hosts.open(&LIVE);
    pump(&mut rt, "the first words", |n| shows(n, "First"));
    hosts.live("local", &asks(&[], Some("First words, then more")));
    pump(&mut rt, "more words", |n| {
        shows(n, "First words, then more")
    });

    rt.update(|s, tx| s.open(on("studio"), tx));
    rt.frame(0.0);
    assert!(!shows(&tree(&rt), "First words"), "a namesake elsewhere");
    let b = Target::worker("local", "Atlas", "block:b");
    rt.update(|s, tx| s.open(b, tx));
    rt.frame(0.0);
    assert!(!shows(&tree(&rt), "First words"));
    rt.update(|s, tx| s.open(on("local"), tx));
    pump(&mut rt, "the words again", |n| shows(n, "First words"));
    // The transcript has the finished reply.
    hosts.live("local", &asks(&[], None));
    pump(&mut rt, "the end", |n| !shows(n, "First words"));
}

#[test]
fn a_host_that_cannot_show_or_take_an_answer_says_so_without_buttons() {
    let hosts = Hosts::new("unsupported", &asks(&[request(5.into(), "ls")], None));
    let mut rt = hosts.open(&LIVE[..4]);
    pump(&mut rt, "the request", |n| {
        says(n, "does not take answers from this app")
    });
    assert!(shows(&tree(&rt), "Run this command?"));
    assert!(choices(&tree(&rt)).is_empty());
    let read = hosts.log("local.reads").len();
    drop(rt);

    let mut rt = hosts.open(&LIVE[..3]);
    let notice = on("local").key("approval-unsupported");
    pump(&mut rt, "the notice", |n| node(n, &notice).is_some());
    assert!(shows(&tree(&rt), "does not show Codex requests"));
    assert_eq!(hosts.log("local.reads").len(), read, "it is not asked");
}
