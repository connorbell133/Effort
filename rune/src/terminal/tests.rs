//! The Worker view's terminal against a stand-in host and a stand-in helper process, driven by
//! accessibility ID: what the toggle offers, which worker an attachment is for, and that input
//! reaches only the attachment it was typed into.

use std::path::{Path, PathBuf};

use rune::a11y::Action;
use rune::{Key, KeyEvent, Runtime, TextEdit};
use serde_json::{Value, json};

use super::core::Helper;
use crate::Shell;
use crate::model::Target;
use crate::tests::{act, has_state, labelled, node, tree, window_sized};

/// One host with Atlas: workers A and B running, C exited. `argv[1]` lists extra operations.
/// While the file `argv[2]` exists the host is down: the relay ends and a new one waits.
const RELAY: &str = r#"
import json, os, sys, threading, time
extra = sys.argv[1].split(",") if sys.argv[1] else []
down = sys.argv[2] if len(sys.argv) > 2 else None
while down and os.path.exists(down):
    time.sleep(0.05)
def watch():
    while not os.path.exists(down):
        time.sleep(0.05)
    os._exit(0)
if down:
    threading.Thread(target=watch, daemon=True).start()
def say(frame):
    print(json.dumps(frame), flush=True)
say({"version": 1, "engine": "typescript", "link": "up"})
for line in sys.stdin:
    request = json.loads(line)
    answer = lambda result: say({"version": 1, "id": request["id"], "result": result})
    op = request["op"]
    if op == "ping":
        ops = ["portfolio", "board", "transcript.slice", "block.send"] + extra
        say({"id": request["id"], "result": {"runtime": "typescript", "protocol": {"version": 1, "operations": ops, "audiences": ["app"]}}})
    elif op == "portfolio":
        answer([{"name": "Atlas", "effort": True, "live": True}])
    elif op == "board":
        states = {"a": "working", "b": "idle", "c": "exited"}
        answer({"name": "Atlas", "host": "local", "revision": {"host": "local", "epoch": "e", "sequence": 1, "observedAt": "2026-12-17T10:00:00Z"},
                "blocks": [{"id": "block:" + w, "name": "Worker " + w.upper(), "state": s} for w, s in states.items()]})
    elif op == "transcript.slice":
        answer({"messages": []})
"#;

/// The helper's contract (`scripts/terminal/bridge.mjs`): it reports the exact target it
/// attached to and one frame, then records every command it is sent.
const HELPER: &str = r#"
import json, os, sys
log, host, effort, session, block, token = sys.argv[1:7]
def record(entry):
    with open(log, "a") as out:
        out.write(json.dumps(entry) + "\n")
record({"argv": [host, effort, session, block, token], "pid": os.getpid(),
        "owner": json.loads(os.environ.get("RUNE_TERMINAL_OWNER", "null"))})
def say(event):
    print(json.dumps(dict(event, token=token)), flush=True)
say({"kind": "ready", "host": host, "effort": effort, "session": "session:proof", "block": block, "owned": False})
say({"kind": "frame", "cols": 20, "rows": 4, "background": 0x1d1f21, "lines": [{"y": 0, "text": block + " ready", "runs": []}]})
for line in sys.stdin:
    record(json.loads(line))
"#;

fn scratch(name: &str) -> PathBuf {
    let path = std::env::temp_dir().join(format!("rune-terminal-{name}-{}", std::process::id()));
    let _ = std::fs::remove_file(&path);
    path
}

fn records(log: &Path) -> Vec<Value> {
    std::fs::read_to_string(log)
        .unwrap_or_default()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect()
}

/// A live window on the stand-in host, with Atlas's folder open.
fn live(extra: &str, helper: Option<&Path>) -> Runtime<Shell> {
    live_until(extra, helper, None)
}

/// As `live`, with a host that is down while `down` exists.
fn live_until(extra: &str, helper: Option<&Path>, down: Option<&Path>) -> Runtime<Shell> {
    let mut relay = ["python3", "-c", RELAY, extra].map(String::from).to_vec();
    relay.extend(down.map(|d| d.to_string_lossy().into_owned()));
    let mut rt = window_sized((1280.0, 800.0));
    rt.update(|s, _| {
        s.connect(vec![("local".into(), relay)], std::sync::Arc::new(|| {}));
        s.sidebar.scope = Some(crate::sidebar::Scope::Other);
        s.terminal.core.wake = Some(std::sync::Arc::new(|| {}));
        s.terminal.core.helper = helper.map(|log| Helper {
            argv: ["python3", "-c", HELPER, &log.to_string_lossy()]
                .map(String::from)
                .to_vec(),
            owner: Some(vec!["the-window's-owner-relay".into()]),
        });
        s.history
            .set_folder(Target::session("local", "Atlas").key("session"), true);
    });
    rt
}

/// Frames the window until `done`, as the app's poll does.
fn pump(rt: &mut Runtime<Shell>, what: &str, done: impl Fn(&[Value]) -> bool) {
    let start = std::time::Instant::now();
    loop {
        rt.update(|s, tx| {
            s.poll(start.elapsed().as_secs_f64(), tx);
            s.poll_terminal(tx);
        });
        rt.frame(0.0);
        if done(&tree(rt)) {
            return;
        }
        assert!(start.elapsed().as_secs() < 20, "never saw {what}");
        std::thread::yield_now();
    }
}

fn open(rt: &mut Runtime<Shell>, target: &Target) {
    let target = target.clone();
    rt.update(move |s, tx| s.open(target, tx));
    rt.frame(0.0);
}

fn description(nodes: &[Value], key: &str) -> String {
    node(nodes, key).unwrap_or_else(|| panic!("{key}"))["description"]
        .as_str()
        .unwrap()
        .to_owned()
}

fn clickable(node: &Value) -> bool {
    node["actions"]
        .as_array()
        .is_some_and(|a| a.contains(&json!("click")))
}

fn alive(pid: u64) -> bool {
    std::process::Command::new("/bin/kill")
        .args(["-0", &pid.to_string()])
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

#[test]
fn the_terminal_attaches_to_the_open_local_worker_only_and_chat_returns_to_its_draft() {
    let log = scratch("attach");
    let mut rt = live("terminal.attach", Some(&log));
    let a = Target::worker("local", "Atlas", "block:a");
    let b = Target::worker("local", "Atlas", "block:b");
    pump(&mut rt, "the board", |n| {
        node(n, &a.key("worker")).is_some()
    });
    open(&mut rt, &a);
    rt.update(|s, _| {
        s.drafts.insert(a.clone(), TextEdit::new("kept for A"));
    });

    let nodes = tree(&rt);
    let group = node(&nodes, &a.key("conversation-view")).expect("the toggle");
    assert_eq!(
        (group["role"].as_str(), group["name"].as_str()),
        (Some("group"), Some("Conversation view"))
    );
    let terminal = node(&nodes, &a.key("terminal")).unwrap();
    assert_eq!(terminal["name"], "Terminal");
    assert!(clickable(&terminal), "{terminal}");
    assert_eq!(
        description(&nodes, &a.key("terminal")),
        "Shows the live Rex terminal of Worker A in Atlas on host local. Typing there goes to this worker on this host only."
    );
    assert!(has_state(
        &node(&nodes, &a.key("terminal-chat")).unwrap(),
        "checked"
    ));

    act(&mut rt, &a.key("terminal"), Action::Click);
    pump(&mut rt, "A's grid", |n| {
        node(n, &a.key("terminal-input")).is_some_and(|g| has_state(&g, "focused"))
    });
    let nodes = tree(&rt);
    assert!(
        node(&nodes, &a.key("composer")).is_none(),
        "the terminal covers the chat"
    );
    assert!(has_state(
        &node(&nodes, &a.key("terminal")).unwrap(),
        "checked"
    ));
    assert_eq!(
        node(&nodes, &a.key("terminal-surface")).unwrap()["name"],
        "Worker A live terminal"
    );
    assert!(description(&nodes, &a.key("terminal")).ends_with("Attached; press to type in it."));
    let first = records(&log);
    let token = first[0]["argv"][4].as_str().unwrap().to_owned();
    // The exact host, effort and block; the owner resolves the Rex session. The window's own owner.
    assert_eq!(
        first[0]["argv"],
        json!(["local", "Atlas", "", "block:a", token])
    );
    assert_eq!(first[0]["owner"], json!(["the-window's-owner-relay"]));

    rt.key(KeyEvent {
        key: Key::Text("x".into()),
        mods: Default::default(),
    });
    rt.frame(0.0);
    pump(&mut rt, "A's input", |_| {
        records(&log).iter().any(|r| r["type"] == "text")
    });
    let typed: Vec<_> = records(&log).into_iter().skip(1).collect();
    assert_eq!(
        typed[0],
        json!({"type": "focus", "focused": true, "token": token})
    );
    assert!(typed.contains(&json!({"type": "text", "data": "x", "token": token})));

    // The keys a pager or an editor needs reach it as the desktop's DOM codes.
    let keys = [
        (Key::Home, "Home"),
        (Key::End, "End"),
        (Key::PageUp, "PageUp"),
        (Key::PageDown, "PageDown"),
        (Key::Insert, "Insert"),
        (Key::Delete, "Delete"),
    ];
    for (key, _) in &keys {
        rt.key(KeyEvent {
            key: key.clone(),
            mods: Default::default(),
        });
    }
    let codes = |log: &Path| -> Vec<Value> {
        let keys = records(log).into_iter().filter(|r| r["type"] == "key");
        keys.map(|r| r["data"]["code"].clone()).collect()
    };
    pump(&mut rt, "the keys", |_| codes(&log).len() == keys.len());
    assert_eq!(codes(&log), keys.map(|(_, code)| Value::from(code)));

    // Another worker retires A's helper; B never chose its terminal, so nothing attaches.
    let pid = first[0]["pid"].as_u64().unwrap();
    open(&mut rt, &b);
    pump(&mut rt, "B's chat", |n| {
        node(n, &b.key("composer")).is_some()
    });
    let start = std::time::Instant::now();
    while alive(pid) {
        assert!(start.elapsed().as_secs() < 10, "A's helper still runs");
        std::thread::yield_now();
    }
    let before = records(&log).len();
    rt.update(|_, tx| tx.focus(b.key("composer"), false));
    rt.frame(0.0);
    rt.key(KeyEvent {
        key: Key::Text("y".into()),
        mods: Default::default(),
    });
    pump(&mut rt, "B's draft", |_| true);
    assert_eq!(records(&log).len(), before, "B's typing reached a terminal");
    assert!(has_state(
        &node(&tree(&rt), &b.key("terminal-chat")).unwrap(),
        "checked"
    ));

    // Back on A, its chosen terminal attaches afresh without taking focus, and nothing is sent.
    open(&mut rt, &a);
    pump(&mut rt, "A restored", |n| {
        node(n, &a.key("terminal-input")).is_some()
    });
    let fresh = records(&log);
    let restored = fresh.iter().rfind(|r| r["argv"].is_array()).unwrap();
    assert_ne!(restored["argv"][4], json!(token));
    assert!(!has_state(
        &node(&tree(&rt), &a.key("terminal-input")).unwrap(),
        "focused"
    ));
    assert_eq!(
        fresh.last(),
        Some(restored),
        "a restored terminal was sent input"
    );

    // Chat retires it and puts the caret back in A's own draft.
    act(&mut rt, &a.key("terminal-chat"), Action::Click);
    let nodes = tree(&rt);
    assert!(node(&nodes, &a.key("terminal-surface")).is_none());
    let composer = node(&nodes, &a.key("composer")).unwrap();
    assert!(has_state(&composer, "focused"), "{composer}");
    assert_eq!(composer["value"], "kept for A");
}

#[test]
fn a_host_that_goes_away_ends_the_attachment_and_only_reconnect_attaches_again() {
    let log = scratch("host-lost");
    let down = scratch("host-lost-down");
    let mut rt = live_until("terminal.attach", Some(&log), Some(&down));
    let a = Target::worker("local", "Atlas", "block:a");
    pump(&mut rt, "the board", |n| {
        node(n, &a.key("worker")).is_some()
    });
    open(&mut rt, &a);
    act(&mut rt, &a.key("terminal"), Action::Click);
    pump(&mut rt, "A's grid", |n| {
        node(n, &a.key("terminal-input")).is_some_and(|g| has_state(&g, "focused"))
    });
    let pid = records(&log)[0]["pid"].as_u64().unwrap();

    // The host goes away: the window says so, the grid is gone and A's helper is retired.
    std::fs::write(&down, "").unwrap();
    pump(&mut rt, "the lost host", |n| {
        labelled(n, "conversation-status", "host-unavailable")
    });
    assert!(node(&tree(&rt), &a.key("terminal-input")).is_none());
    let start = std::time::Instant::now();
    while alive(pid) {
        assert!(start.elapsed().as_secs() < 10, "A's helper still runs");
        std::thread::yield_now();
    }

    // It returns: the terminal says it ended and offers Reconnect; nothing attaches by itself.
    std::fs::remove_file(&down).unwrap();
    pump(&mut rt, "Reconnect", |n| {
        node(n, &a.key("terminal-reconnect")).is_some_and(|r| clickable(&r))
    });
    let nodes = tree(&rt);
    assert!(node(&nodes, &a.key("terminal-input")).is_none());
    assert_eq!(
        node(&nodes, &a.key("terminal-status")).unwrap()["name"],
        "The connection to host local ended."
    );
    let attached = |log: &Path| records(log).iter().filter(|r| r["argv"].is_array()).count();
    assert_eq!(attached(&log), 1, "attached again by itself");

    // Reconnect attaches A afresh with a new token, and nothing is replayed.
    act(&mut rt, &a.key("terminal-reconnect"), Action::Click);
    pump(&mut rt, "A reattached", |n| {
        node(n, &a.key("terminal-input")).is_some_and(|g| has_state(&g, "focused"))
    });
    let after = records(&log);
    let fresh = after.iter().rfind(|r| r["argv"].is_array()).unwrap();
    assert_eq!(fresh["argv"][3], "block:a");
    assert_ne!(fresh["argv"][4], records(&log)[0]["argv"][4]);
    let since: Vec<_> = after.iter().skip_while(|r| *r != fresh).skip(1).collect();
    assert!(since.iter().all(|r| r["type"] == "focus"), "{since:?}");
}

#[test]
fn a_helper_lost_before_its_host_still_waits_for_reconnect() {
    let log = scratch("helper-lost-first");
    let down = scratch("helper-lost-first-down");
    let mut rt = live_until("terminal.attach", Some(&log), Some(&down));
    let a = Target::worker("local", "Atlas", "block:a");
    pump(&mut rt, "the board", |n| {
        node(n, &a.key("worker")).is_some()
    });
    open(&mut rt, &a);
    act(&mut rt, &a.key("terminal"), Action::Click);
    pump(&mut rt, "A's grid", |n| {
        node(n, &a.key("terminal-input")).is_some()
    });

    // An owner that dies takes the helper's connection too, and that loss can be seen first.
    let pid = records(&log)[0]["pid"].to_string();
    std::process::Command::new("kill")
        .arg(&pid)
        .status()
        .unwrap();
    pump(&mut rt, "the lost helper", |n| {
        node(n, &a.key("terminal-reconnect")).is_some()
    });
    std::fs::write(&down, "").unwrap();
    pump(&mut rt, "the lost host", |n| {
        labelled(n, "conversation-status", "host-unavailable")
    });

    std::fs::remove_file(&down).unwrap();
    pump(&mut rt, "the terminal again", |n| {
        node(n, &a.key("terminal-reconnect")).is_some_and(|r| clickable(&r))
            || node(n, &a.key("terminal-input")).is_some()
    });
    assert!(node(&tree(&rt), &a.key("terminal-input")).is_none());
    let attached = records(&log)
        .iter()
        .filter(|r| r["argv"].is_array())
        .count();
    assert_eq!(attached, 1, "attached again by itself");
}

#[test]
fn reconnect_focus_survives_a_first_frame_before_the_focus_request_is_committed() {
    let log = scratch("reconnect-focus");
    let mut rt = live("terminal.attach", Some(&log));
    let a = Target::worker("local", "Atlas", "block:a");
    pump(&mut rt, "the board", |n| {
        node(n, &a.key("worker")).is_some()
    });
    open(&mut rt, &a);
    act(&mut rt, &a.key("terminal"), Action::Click);
    pump(&mut rt, "A's grid", |n| {
        node(n, &a.key("terminal-input")).is_some()
    });
    let old = records(&log)[0]["argv"][4].as_str().unwrap().to_owned();

    let fail = |rt: &mut Runtime<Shell>| {
        rt.update(|s, _| {
            s.terminal.core.fail("Synthetic disconnect.");
            // The fixture helper remains alive but sends no events. Deliver the verified
            // first frame at an exact transaction boundary, rather than racing a subprocess.
            s.terminal.core.helper.as_mut().unwrap().argv =
                ["python3", "-c", "import sys\nfor line in sys.stdin: pass"]
                    .map(String::from)
                    .to_vec();
        });
        rt.frame(0.0);
        act(rt, &a.key("terminal-reconnect"), Action::Focus);
    };
    let first_frame = |s: &mut Shell, tx: &mut rune::Tx| {
        let core = &mut s.terminal.core;
        let token = core.token().unwrap().to_owned();
        assert_ne!(token, old);
        // A previous attachment cannot claim the focus intent or publish a grid.
        assert!(!core.receive(json!({"kind":"frame","token":old,"lines":[]}), tx));
        assert!(core.receive(json!({"kind":"ready","token":token,"host":"local","effort":"Atlas","session":"session:proof","block":"block:a"}), tx));
        assert!(core.receive(json!({"kind":"frame","token":token,"cols":20,"rows":4,"background":0x1d1f21,"lines":[{"y":0,"text":"block:a ready","runs":[]}]}), tx));
    };

    fail(&mut rt);
    // Rune may run poll after the Reconnect handler and before its focus request commits.
    rt.update(|s, tx| {
        assert_eq!(tx.focused(), Some(a.key("terminal-reconnect").as_str()));
        s.reconnect_terminal(&a, tx);
        first_frame(s, tx);
    });
    rt.frame(0.0);
    let grid = node(&tree(&rt), &a.key("terminal-input")).unwrap();
    assert!(
        has_state(&grid, "focused"),
        "first frame lost Reconnect focus: {grid}"
    );

    // If the user moved focus while the next attachment connected, the first frame
    // must not take it back from that other control.
    fail(&mut rt);
    rt.update(|s, tx| s.reconnect_terminal(&a, tx));
    rt.frame(0.0);
    act(&mut rt, &a.key("terminal-chat"), Action::Focus);
    rt.update(|s, tx| first_frame(s, tx));
    rt.frame(0.0);
    let nodes = tree(&rt);
    assert!(has_state(
        &node(&nodes, &a.key("terminal-chat")).unwrap(),
        "focused"
    ));
    assert!(!has_state(
        &node(&nodes, &a.key("terminal-input")).unwrap(),
        "focused"
    ));
}

#[test]
fn the_toggle_says_why_it_cannot_attach_and_stays_away_from_other_workers() {
    let log = scratch("offer");
    let a = Target::worker("local", "Atlas", "block:a");
    let c = Target::worker("local", "Atlas", "block:c");

    // An engine that does not advertise `terminal.attach`.
    let mut rt = live("", Some(&log));
    pump(&mut rt, "the board", |n| {
        node(n, &a.key("worker")).is_some()
    });
    open(&mut rt, &a);
    let nodes = tree(&rt);
    let terminal = node(&nodes, &a.key("terminal")).unwrap();
    assert!(
        !clickable(&terminal) && has_state(&terminal, "disabled"),
        "{terminal}"
    );
    assert!(
        description(&nodes, &a.key("terminal"))
            .ends_with("Unavailable: The engine on host local does not offer live terminals.")
    );
    assert!(!rt.accessibility_action(&a.key("terminal"), Action::Click, None));

    // An exited worker has no live terminal: no toggle, as in the renderer.
    open(&mut rt, &c);
    let nodes = tree(&rt);
    assert!(node(&nodes, &c.key("conversation-view")).is_none());
    assert!(node(&nodes, &c.key("terminal-chat")).is_none());

    // A window without the helper says so, and starts nothing.
    let mut rt = live("terminal.attach", None);
    pump(&mut rt, "the board", |n| {
        node(n, &a.key("worker")).is_some()
    });
    open(&mut rt, &a);
    assert!(description(&tree(&rt), &a.key("terminal")).contains("cannot run its terminal helper"));
    assert!(records(&log).is_empty(), "a helper started");

    // The fixture has no engine: the composer's peek stays as it was, not connected.
    let fixture = window_sized((1280.0, 800.0));
    let nodes = tree(&fixture);
    assert!(nodes.iter().all(|n| {
        !n["key"]
            .as_str()
            .unwrap_or("")
            .starts_with("conversation-view:")
    }));
}
