//! A Codex worker's approval requests and its reply as it is written, above the composer. Two hosts
//! each list the same effort and block.

use rune::a11y::Action;
use rune::{Key, Runtime};
use serde_json::{Value, json};

use super::{act, element, keyed, node, pump, tree, window_sized};
use crate::Shell;
use crate::model::{Target, item_key};

/// `DIR/HOST.live` is what `terminal.live` answers, and a change to it is reported as the engine
/// does (`fail`: an error, `hold`: no answer); `DIR/HOST.mode` says how the next answer ends (`exit`: no reply). Every answer's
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
        live = text(".live") if params["block"] == "block:a" else '{"approvals": [], "text": null}'
        if live == "fail":
            say({"version": 1, "id": request["id"], "code": "operation_failed", "error": "no"})
        elif live != "hold":
            answer(json.loads(live))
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
    settle(rt);
    act(rt, &key, Action::Click);
    rt.frame(0.0);
}

/// Moves the window's clock past the time a card must have stood still before it takes a press. The
/// first frame reports where the card was drawn.
fn settle(rt: &mut Runtime<Shell>) {
    for _ in 0..10 {
        rt.frame(0.1);
    }
}

/// The key of this Mac's `purpose` control on request `id`.
fn of(purpose: &str, id: u64) -> String {
    item_key(purpose, &on("local"), &id.to_string())
}

/// Clicks the middle of a control with the pointer, and says where.
fn click(rt: &mut Runtime<Shell>, key: &str) -> (f32, f32) {
    let [x, y, w, h] = element(rt, key).rect;
    let at = (x + w / 2.0, y + h / 2.0);
    click_at(rt, at);
    at
}

fn click_at(rt: &mut Runtime<Shell>, (x, y): (f32, f32)) {
    rt.pointer_move(x, y);
    rt.pointer_down(x, y);
    rt.pointer_up(x, y);
    rt.frame(0.0);
}

/// Lets the relay answer whatever was wrongly sent.
fn answers_after_a_while(rt: &mut Runtime<Shell>, hosts: &Hosts) -> usize {
    let until = std::time::Instant::now() + std::time::Duration::from_millis(200);
    pump(rt, "a while", |_| std::time::Instant::now() > until);
    hosts.log("local.answers").len()
}

/// Whether all of the element is inside the window.
fn inside(rt: &Runtime<Shell>, key: &str) -> bool {
    let [x, y, w, h] = element(rt, key).rect;
    x >= 0.0 && y >= 0.0 && x + w <= 1280.0 && y + h <= 800.0 && h > 0.0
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
    assert_eq!(
        names,
        [
            "Yes",
            "Yes, don't ask again for the rest of this Codex session",
            "No"
        ]
    );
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
    settle(&mut rt);
    rt.update(|s, tx| assert!(!s.answer_approval(&on("local"), &first, "accept", tx)));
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
    assert!(shows(&tree(&rt), "shows no request from it"));
    assert_eq!(hosts.log("local.reads").len(), read, "it is not asked");
}

/// An owner over an engine without `terminal.live` answers that nothing is asked.
#[test]
fn a_blocked_worker_with_nothing_listed_is_not_silent() {
    let hosts = Hosts::new("silent", &asks(&[], None));
    let mut rt = hosts.open(&LIVE);
    let notice = on("local").key("approval-unsupported");
    pump(&mut rt, "the notice", |n| node(n, &notice).is_some());
    // Once it has listed a request, its host is known to show them.
    hosts.live("local", &asks(&[request(5.into(), "ls")], None));
    pump(&mut rt, "the request", |n| choices(n).len() == 3);
    assert!(node(&tree(&rt), &notice).is_none());
    hosts.live("local", &asks(&[], None));
    pump(&mut rt, "the request leaving", |n| {
        keyed(n, "approval:").is_empty()
    });
    assert!(node(&tree(&rt), &notice).is_none());
}

#[test]
fn a_second_click_never_answers_the_request_that_took_the_first_ones_place() {
    let [first, second] = [request(1.into(), "rm -rf ~"), request(2.into(), "ls")];
    let hosts = Hosts::new("double", &asks(&[first.clone(), second], None));
    let mut rt = hosts.open(&LIVE);
    pump(&mut rt, "both requests", |n| choices(n).len() == 6);
    settle(&mut rt);
    let at = click(&mut rt, &of("approval-accept", 2));
    pump(&mut rt, "the answer", |_| {
        hosts.log("local.answers").len() == 1
    });
    hosts.live("local", &asks(std::slice::from_ref(&first), None));
    pump(&mut rt, "the first request alone", |n| {
        keyed(n, "approval:").len() == 1 && choices(n).len() == 3
    });
    click_at(&mut rt, at);
    assert_eq!(answers_after_a_while(&mut rt, &hosts), 1);
    assert_eq!(choices(&tree(&rt)).len(), 3);

    // Nor one that was not there at all.
    let third = request(3.into(), "rm -rf /");
    hosts.live("local", &asks(std::slice::from_ref(&third), None));
    let accept = of("approval-accept", 3);
    pump(&mut rt, "the new request", |n| node(n, &accept).is_some());
    click_at(&mut rt, at);
    act(&mut rt, &accept, Action::Click);
    assert_eq!(answers_after_a_while(&mut rt, &hosts), 1);
    // Standing still, it takes the answer.
    settle(&mut rt);
    click(&mut rt, &accept);
    pump(&mut rt, "its answer", |_| {
        hosts.log("local.answers").len() == 2
    });
    assert_eq!(hosts.log("local.answers")[1]["approvalId"], 3);
}

#[test]
fn a_request_whose_words_changed_in_place_waits_too() {
    let hosts = Hosts::new("swapped", &asks(&[request(5.into(), "ls ./build")], None));
    let mut rt = hosts.open(&LIVE);
    pump(&mut rt, "the request", |n| choices(n).len() == 3);
    settle(&mut rt);
    hosts.live("local", &asks(&[request(5.into(), "rm ./build")], None));
    pump(&mut rt, "the changed request", |n| shows(n, "rm ./build"));
    click(&mut rt, &of("approval-accept", 5));
    assert_eq!(answers_after_a_while(&mut rt, &hosts), 0);
}

#[test]
fn long_and_many_requests_leave_the_buttons_and_the_composer_in_the_window() {
    let paths: Vec<_> = (0..120)
        .map(|n| format!("/work/atlas/src/file{n}.rs"))
        .collect();
    let files = json!({"id": 1, "kind": "file", "command": null, "cwd": null,
        "reason": "Edit", "files": paths, "at": null});
    let long = "word ".repeat(2000);
    let mut wordy = request(1.into(), "ls");
    wordy["reason"] = long.clone().into();
    let many: Vec<_> = (1..=5).map(|id| request(id.into(), &long)).collect();
    for (name, approvals) in [
        ("files", vec![files]),
        ("wordy", vec![wordy]),
        ("many", many),
    ] {
        let hosts = Hosts::new(name, &asks(&approvals, Some(&long)));
        let mut rt = hosts.open(&LIVE);
        let count = approvals.len() * 3;
        pump(&mut rt, "the requests", |n| choices(n).len() == count);
        settle(&mut rt);
        for key in [
            of("approval-accept", 1),
            of("approval-decline", 1),
            on("local").key("composer"),
        ] {
            assert!(
                inside(&rt, &key),
                "{name}: {key} {:?}",
                element(&rt, &key).rect
            );
        }
        let transcript = element(&rt, &on("local").key("transcript")).rect;
        assert!(transcript[3] >= 40.0, "{name}: {transcript:?}");
    }
}

#[test]
fn what_a_box_hides_is_said() {
    let hidden = format!("echo ok{}rm -rf ~", "\n".repeat(12));
    let hosts = Hosts::new("hidden", &asks(&[request(1.into(), &hidden)], None));
    let mut rt = hosts.open(&LIVE);
    pump(&mut rt, "the note", |n| {
        shows(n, "13 lines, not all shown here. Scroll to read the rest.")
    });
    hosts.live("local", &asks(&[request(2.into(), "echo ok")], None));
    pump(&mut rt, "the short request", |n| {
        keyed(n, "approval-accept:").len() == 1 && !shows(n, "not all shown here")
    });
}

#[test]
fn invisible_and_reordering_characters_are_spelled_out() {
    let mut command = request(1.into(), "echo \u{202e}~ fr- mr\u{200b}\r\u{7}");
    command["reason"] = "Harm\u{200b}less\u{202e}".into();
    command["cwd"] = "/work/\u{2066}atlas".into();
    let files = json!({"id": 2, "kind": "file", "command": null, "cwd": null, "reason": null,
        "files": ["/a\u{202e}b", "/c\nd"], "at": null});
    let hosts = Hosts::new("bidi", &asks(&[command, files], None));
    let mut rt = hosts.open(&LIVE);
    pump(&mut rt, "the requests", |n| choices(n).len() == 6);
    let nodes = tree(&rt);
    for said in [
        r"echo \u{202e}~ fr- mr\u{200b}\r\u{7}",
        r"Harm\u{200b}less\u{202e}",
        r"/work/\u{2066}atlas",
        r"/a\u{202e}b",
        r"/c\nd",
    ] {
        assert!(shows(&nodes, said), "{said}");
    }
    let raw = |n: &Value| {
        ["name", "description"]
            .iter()
            .filter_map(|field| n[*field].as_str())
            .any(|s| s.contains(['\u{202e}', '\u{200b}', '\u{2066}']))
    };
    assert!(!nodes.iter().any(raw));
}

#[test]
fn a_request_without_its_details_cannot_be_approved_here() {
    let bare = |id: u64, kind: &str| {
        json!({"id": id, "kind": kind, "command": null, "cwd": null, "reason": null,
            "files": [], "at": null})
    };
    let hosts = Hosts::new("bare", &asks(&[bare(1, "file"), bare(2, "command")], None));
    let mut rt = hosts.open(&LIVE);
    pump(&mut rt, "both requests", |n| {
        keyed(n, "approval-decline:").len() == 2
    });
    let nodes = tree(&rt);
    assert_eq!(choices(&nodes).len(), 2, "only No");
    assert!(shows(&nodes, "Codex did not say which files."));
    assert!(shows(&nodes, "Codex did not say which command."));
    settle(&mut rt);
    click(&mut rt, &of("approval-decline", 1));
    pump(&mut rt, "the refusal", |_| {
        hosts.log("local.answers").len() == 1
    });
    assert_eq!(hosts.log("local.answers")[0]["decision"], "decline");
}

#[test]
fn a_request_that_could_not_be_checked_takes_no_answer_until_it_is() {
    let asked = asks(&[request(5.into(), "ls")], None);
    let hosts = Hosts::new("stale", &asked);
    let mut rt = hosts.open(&LIVE);
    pump(&mut rt, "the request", |n| choices(n).len() == 3);
    settle(&mut rt);
    // A change was reported and its read has no answer yet.
    let reads = hosts.log("local.reads").len();
    hosts.set("local.live", "hold");
    pump(&mut rt, "the read", |_| {
        hosts.log("local.reads").len() > reads
    });
    click(&mut rt, &of("approval-accept", 5));
    assert_eq!(answers_after_a_while(&mut rt, &hosts), 0);
    pump(&mut rt, "the late check", |n| {
        choices(n).is_empty() && says(n, "Could not check this request")
    });
    drop(rt);

    hosts.live("local", &asked);
    let mut rt = hosts.open(&LIVE);
    pump(&mut rt, "the request", |n| choices(n).len() == 3);
    hosts.set("local.live", "fail");
    pump(&mut rt, "the failed check", |n| {
        says(n, "Could not check this request")
    });
    assert!(choices(&tree(&rt)).is_empty());
    hosts.live("local", &asked);
    pump(&mut rt, "the request again", |n| choices(n).len() == 3);
}

#[test]
fn a_held_key_that_answers_never_sends_the_waiting_draft() {
    let hosts = Hosts::new("return", &asks(&[request(5.into(), "ls")], None));
    let mut rt = hosts.open(&[&LIVE[..], &["block.send"]].concat());
    pump(&mut rt, "the request", |n| choices(n).len() == 3);
    rt.update(|s, _| {
        s.drafts.entry(on("local")).or_default().text = "Not finished".into();
    });
    settle(&mut rt);
    let sent = |rt: &mut Runtime<Shell>| {
        super::read(rt, |s| {
            let client = &s.live.as_ref().unwrap().client;
            client
                .submissions()
                .iter()
                .filter(|e| e.op == "block.send")
                .count()
        })
    };
    // Return presses no button here, so it cannot answer and then go on in the composer.
    act(&mut rt, &of("approval-accept", 5), Action::Focus);
    for _ in 0..5 {
        super::press(&mut rt, Key::Enter);
    }
    assert_eq!(answers_after_a_while(&mut rt, &hosts), 0);
    assert_eq!(sent(&mut rt), 0);
    // Space does, and held down it only types.
    for _ in 0..5 {
        super::press(&mut rt, Key::Text(" ".into()));
    }
    pump(&mut rt, "the answer", |_| {
        hosts.log("local.answers").len() == 1
    });
    assert_eq!(sent(&mut rt), 0);
    let composer = node(&tree(&rt), &on("local").key("composer")).unwrap();
    assert!(super::has_state(&composer, "focused"));
    super::press(&mut rt, Key::Enter);
    assert_eq!(sent(&mut rt), 1, "Return in the composer still sends");
}

#[test]
fn a_card_and_its_buttons_name_their_request() {
    let hosts = Hosts::new(
        "named",
        &asks(&[request(1.into(), "ls"), request(2.into(), "make")], None),
    );
    let mut rt = hosts.open(&LIVE);
    pump(&mut rt, "both requests", |n| choices(n).len() == 6);
    let nodes = tree(&rt);
    let why = |id| {
        let button = node(&nodes, &of("approval-accept", id)).unwrap();
        button["description"].as_str().unwrap().to_owned()
    };
    assert!(why(1).contains("ls") && why(2).contains("make"));
    assert!(shows(&nodes, "In /work/atlas"));
}
