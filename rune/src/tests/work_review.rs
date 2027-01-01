//! Accept work and Reject work on a completion report, against a scripted owner that records every
//! verdict it is asked for and answers as `verdictCommand` does.

use super::*;

/// `LOG.board` is the owner's effort home, watched and patched in; `LOG.mode` says how the next
/// verdict ends. Each verdict's parameters are appended to `LOG`.
const REVIEW_RELAY: &str = r#"
import json, os, sys, threading, time
log, operations = sys.argv[1], json.loads(sys.argv[2])
lock, epoch, seq = threading.Lock(), "e%d" % os.getpid(), [1]
def say(frame):
    with lock:
        print(json.dumps(frame), flush=True)
def text(path):
    with open(log + path) as source:
        return source.read()
def revision():
    return {"host": "local", "epoch": epoch, "sequence": seq[0], "observedAt": "2026-12-16T10:00:00Z"}
def home():
    return dict(json.loads(text(".board")), name="Atlas", host="local", revision=revision())
def watch():
    shown = text(".board")
    while True:
        time.sleep(0.02)
        now = text(".board")
        if now != shown:
            shown = now
            seq[0] += 1
            say({"version": 1, "patch": {"effort": "Atlas", "home": home(), "revision": revision()}})
threading.Thread(target=watch, daemon=True).start()
say({"version": 1, "engine": "typescript", "link": "up"})
for line in sys.stdin:
    request = json.loads(line)
    op, params = request["op"], request.get("params", {})
    answer = lambda result: say({"version": 1, "id": request["id"], "result": result})
    if op == "ping":
        say({"id": request["id"], "result": {"runtime": "typescript", "protocol": {"version": 1, "operations": operations}}})
    elif op == "portfolio":
        answer([{"name": "Atlas", "effort": True, "live": True}])
    elif op == "board":
        answer(home())
    elif op == "transcript.slice":
        answer({"messages": []})
    elif op.startswith("verdict."):
        with open(log, "a") as out:
            out.write(json.dumps([op, params]) + "\n")
        mode = text(".mode")
        if mode == "exit":
            os._exit(0)
        if mode == "ok":
            answer(("accepted " if op == "verdict.accept" else "rejected ") + "Worker A")
        elif mode.startswith("refuse "):
            say({"version": 1, "id": request["id"], "code": "invalid_request", "error": mode[7:]})
        else:
            say({"version": 1, "id": request["id"], "code": "operation_failed", "error": mode})
"#;

const DONE: &str = "2026-12-16T09:00:00Z";
const EXACT: [&str; 2] = ["verdict.accept", "verdict.reject"];

struct Owner {
    log: std::path::PathBuf,
    rt: Runtime<Shell>,
}

impl Drop for Owner {
    fn drop(&mut self) {
        for suffix in ["", ".board", ".mode"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", self.log.display()));
        }
    }
}

fn board(round: Value, verdict: Value, reported: Option<&str>) -> Value {
    let inbox: Vec<Value> = reported
        .map(|at| {
            serde_json::json!({"id": "done:block:a", "kind": "done", "at": at, "block": "block:a",
                "title": "DONE Worker A", "text": "All green"})
        })
        .into_iter()
        .collect();
    let mut a = serde_json::json!({"id": "block:a", "name": "Worker A", "role": "agent", "state": "done",
        "cwd": "/work/atlas/src", "checkout": "/work/atlas", "verdict": verdict});
    if round.is_u64() {
        a["work_round"] = round;
    }
    serde_json::json!({"blocks": [
        a,
        {"id": "block:b", "name": "Worker B", "role": "agent", "state": "idle", "work_round": 1},
    ], "inbox": inbox})
}

impl Owner {
    fn start(name: &str, operations: &[&str], home: Value) -> Self {
        let log = std::env::temp_dir().join(format!("rune-review-{name}-{}", std::process::id()));
        let _ = std::fs::remove_file(&log);
        let mut owner = Self {
            log,
            rt: window_sized((1280.0, 800.0)),
        };
        owner.board(home);
        owner.mode("ok");
        let mut offered = vec!["portfolio", "board", "transcript.slice"];
        offered.extend(operations);
        let relay = [
            "python3",
            "-c",
            REVIEW_RELAY,
            owner.log.to_str().unwrap(),
            &serde_json::json!(offered).to_string(),
        ]
        .map(String::from);
        owner.rt.update(|s, _| {
            s.connect(
                vec![("local".into(), relay.to_vec())],
                std::sync::Arc::new(|| {}),
            );
            s.sidebar.scope = Some(crate::sidebar::Scope::Other);
            s.history
                .set_folder(Target::session("local", "Atlas").key("session"), true);
        });
        // Worker B is open, so nothing here depends on the judged conversation being shown.
        let b = Target::worker("local", "Atlas", "block:b");
        pump(&mut owner.rt, "the board", |n| {
            node(n, &b.key("worker")).is_some()
        });
        open_by_keyboard(&mut owner.rt, &b);
        owner.rt.update(|s, _| s.panel = Panel::Inbox);
        owner.rt.frame(0.0);
        owner
    }

    fn file(&self, suffix: &str, text: &str) {
        let path = std::path::PathBuf::from(format!("{}{suffix}", self.log.display()));
        crate::engine::recovery::write_atomic(&path, text.as_bytes()).unwrap();
    }

    fn board(&self, home: Value) {
        self.file(".board", &home.to_string());
    }

    fn mode(&self, mode: &str) {
        self.file(".mode", mode);
    }

    fn asked(&self) -> Vec<Value> {
        std::fs::read_to_string(&self.log)
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    fn see(&mut self, what: &str, done: impl Fn(&[Value]) -> bool) -> Vec<Value> {
        pump(&mut self.rt, what, done);
        tree(&self.rt)
    }

    fn write(&mut self, missing: &str) {
        act(&mut self.rt, &a("work-reject"), Action::Click);
        self.rt.frame(0.0);
        assert!(has_state(
            &node(&tree(&self.rt), &a("work-reject-text")).unwrap(),
            "focused"
        ));
        assert!(self.rt.accessibility_action(
            &a("work-reject-text"),
            Action::SetValue,
            Some(rune::a11y::ActionData::Value(missing.into()))
        ));
        self.rt.frame(0.0);
    }
}

fn a(purpose: &str) -> String {
    Target::worker("local", "Atlas", "block:a").key(purpose)
}

fn says(nodes: &[Value], text: &str) -> bool {
    node(nodes, &a("work-review-status"))
        .is_some_and(|n| n["name"].as_str().unwrap().contains(text))
}

fn verdicts<'a>(nodes: &'a [Value], purpose: &str) -> Vec<&'a Value> {
    let prefix = format!("{}:", a(purpose));
    keyed(nodes, &prefix)
}

#[test]
fn accepting_binds_to_the_exact_report_and_leaves_with_it() {
    let mut owner = Owner::start("accept", &EXACT, board(3.into(), Value::Null, Some(DONE)));
    let nodes = tree(&owner.rt);
    let accept = node(&nodes, &a("work-accept")).unwrap();
    assert_eq!(accept["name"], "Accept work");
    assert_eq!(accept["role"], "button");
    let why = accept["description"].as_str().unwrap();
    assert!(
        ["Worker A", "Atlas", "local"]
            .iter()
            .all(|w| why.contains(w)),
        "{why}"
    );
    assert!(
        node(
            &nodes,
            &Target::worker("local", "Atlas", "block:b").key("work-accept")
        )
        .is_none()
    );

    act(&mut owner.rt, &a("work-accept"), Action::Click);
    let report = keyed(&tree(&owner.rt), "inbox-item:")[0].clone();
    assert!(has_state(&report, "focused"), "{report}");
    // A second press before the answer has nothing to press.
    assert!(node(&tree(&owner.rt), &a("work-accept")).is_none());
    owner.see("the acceptance", |n| says(n, "Work accepted"));
    assert_eq!(
        owner.asked(),
        [serde_json::json!(["verdict.accept", {
            "effort": "Atlas", "block": "block:a", "text": "", "by": "app", "expectedRound": 3,
            "expectedCheckout": "/work/atlas", "expectedDone": DONE}])]
    );
    // The owner's Board drops the judged report, and its verdict goes with it.
    owner.board(board(3.into(), Value::Null, None));
    let nodes = owner.see("the report leaving", |n| keyed(n, "inbox-item:").is_empty());
    assert!(node(&nodes, &a("work-review-status")).is_none());
    // The next report is new work to judge.
    let next = "2026-12-16T11:00:00Z";
    owner.board(board(4.into(), Value::Null, Some(next)));
    owner.see("the next report", |n| node(n, &a("work-accept")).is_some());
}

#[test]
fn an_unsent_rejection_keeps_its_text_for_an_explicit_retry() {
    let mut owner = Owner::start("unsent", &EXACT, board(3.into(), Value::Null, Some(DONE)));
    owner.mode("The rejection was recorded but never sent.");
    act(&mut owner.rt, &a("work-reject"), Action::Click);
    owner.rt.frame(0.0);
    let nodes = tree(&owner.rt);
    assert!(has_state(
        &node(&nodes, &a("work-reject-send")).unwrap(),
        "disabled"
    ));
    act(&mut owner.rt, &a("work-reject-cancel"), Action::Click);
    owner.write("No tests");
    act(&mut owner.rt, &a("work-reject-send"), Action::Click);
    let nodes = owner.see("the failure", |n| !verdicts(n, "work-verdict").is_empty());
    // Until the Board answers for it, the window only knows it is not confirmed.
    let line = verdicts(&nodes, "work-verdict")[0]["name"]
        .as_str()
        .unwrap();
    assert!(line.contains("not confirmed") && line.contains("recorded but never sent"));
    assert!(node(&nodes, &a("work-reject-send")).is_none());

    // `putVerdict` advanced the round when it recorded the rejection.
    let unsent = serde_json::json!({"verdict": "rejected", "text": "No tests", "round": 3, "done": DONE,
        "delivery": "not_sent", "at": "2026-12-16T09:30:00Z", "by": "app"});
    owner.board(board(4.into(), unsent.clone(), Some(DONE)));
    let nodes = owner.see("the retry", |n| node(n, &a("work-reject-send")).is_some());
    assert!(says(&nodes, "recorded but never sent"));
    assert!(verdicts(&nodes, "work-verdict").is_empty());
    let kept = node(&nodes, &a("work-reject-text")).unwrap();
    assert!(
        kept.to_string().contains("No tests") && has_state(&kept, "disabled"),
        "{kept}"
    );
    assert_eq!(owner.asked().len(), 1, "nothing is retried by itself");

    owner.mode("Rex did not confirm the rejection.");
    act(&mut owner.rt, &a("work-reject-send"), Action::Click);
    let mut unknown = unsent;
    unknown["delivery"] = "unknown".into();
    owner.board(board(4.into(), unknown, Some(DONE)));
    let nodes = owner.see("the unknown delivery", |n| says(n, "Rex did not confirm"));
    for control in ["work-accept", "work-reject", "work-reject-send"] {
        assert!(node(&nodes, &a(control)).is_none(), "{control}");
    }
    let asked = owner.asked();
    assert_eq!(asked.len(), 2);
    assert_eq!(asked[1][1]["text"], "No tests");
    assert_eq!(asked[1][1]["expectedRound"], 4);
    assert_eq!(asked[1][1]["expectedDone"], DONE);
    // Only the retry's record is left; the one it replaced went with it.
    assert_eq!(
        read(&mut owner.rt, |s| s
            .live
            .as_ref()
            .unwrap()
            .client
            .submissions()
            .len()),
        1
    );
}

#[test]
fn a_refused_verdict_says_why_and_leaves_the_controls_usable() {
    let mut owner = Owner::start("refused", &EXACT, board(3.into(), Value::Null, Some(DONE)));
    let why = "Worker A's checkout changed. Check the Board and try again.";
    owner.mode(&format!("refuse {why}"));
    act(&mut owner.rt, &a("work-accept"), Action::Click);
    let nodes = owner.see("the refused acceptance", |n| says(n, why));
    assert!(says(&nodes, "Could not record verdict."));
    assert!(verdicts(&nodes, "work-verdict").is_empty(), "no Dismiss");
    assert!(node(&nodes, &a("work-accept")).is_some());

    // A refused rejection keeps what was typed, and the same press works once the owner agrees.
    owner.write("No tests");
    act(&mut owner.rt, &a("work-reject-send"), Action::Click);
    let nodes = owner.see("the refused rejection", |n| {
        says(n, why) && node(n, &a("work-reject-send")).is_some()
    });
    assert!(
        node(&nodes, &a("work-reject-text"))
            .unwrap()
            .to_string()
            .contains("No tests")
    );
    owner.mode("ok");
    act(&mut owner.rt, &a("work-reject-send"), Action::Click);
    owner.see("the rejection", |n| says(n, "Rejection sent"));
    assert_eq!(owner.asked().len(), 3);
}

#[test]
fn a_rejection_the_board_says_was_sent_shows_as_sent() {
    let sent = serde_json::json!({"verdict": "rejected", "text": "No tests", "round": 3, "done": DONE,
        "delivery": "sent", "at": "2026-12-16T09:30:00Z", "by": "app"});
    let mut owner = Owner::start("sent", &EXACT, board(3.into(), Value::Null, Some(DONE)));
    // This window's own answer was lost; the Board then says what became of it.
    owner.mode("The host did not confirm the command before its deadline.");
    owner.write("No tests");
    act(&mut owner.rt, &a("work-reject-send"), Action::Click);
    owner.see("the lost answer", |n| {
        !verdicts(n, "work-verdict").is_empty()
    });
    owner.board(board(4.into(), sent, Some(DONE)));
    let nodes = owner.see("the sent rejection", |n| says(n, "Rejection sent"));
    assert!(verdicts(&nodes, "work-verdict").is_empty());
    // Forgetting the lost answer does not bring the controls back.
    let dismiss = verdicts(&nodes, "work-verdict-dismiss")[0]["key"].clone();
    act(&mut owner.rt, dismiss.as_str().unwrap(), Action::Click);
    let nodes = tree(&owner.rt);
    assert!(says(&nodes, "Rejection sent"));
    for control in ["work-accept", "work-reject", "work-reject-send"] {
        assert!(node(&nodes, &a(control)).is_none(), "{control}");
    }
    assert_eq!(owner.asked().len(), 1);
}

#[test]
fn a_lost_verdict_is_shown_until_dismissed_and_never_repeated() {
    let mut owner = Owner::start("lost", &EXACT, board(3.into(), Value::Null, Some(DONE)));
    owner.mode("exit");
    owner.write("No tests");
    press(&mut owner.rt, Key::Enter);
    owner.see("the lost verdict", |n| {
        !verdicts(n, "work-verdict").is_empty()
    });
    owner.mode("ok");
    // The owner had recorded it: its report is gone, and the record still has a place.
    owner.board(board(4.into(), Value::Null, None));
    let nodes = owner.see("the reconnected board", |n| {
        keyed(n, "inbox-item:").is_empty() && !verdicts(n, "work-verdict").is_empty()
    });
    assert_eq!(owner.asked().len(), 1);
    let dismiss = verdicts(&nodes, "work-verdict-dismiss")[0]["key"]
        .as_str()
        .unwrap()
        .to_owned();
    act(&mut owner.rt, &dismiss, Action::Click);
    assert!(verdicts(&tree(&owner.rt), "work-verdict").is_empty());
    assert_eq!(owner.asked().len(), 1, "dismissing sends nothing");
}

#[test]
fn a_report_that_changed_is_not_judged_by_an_earlier_view_of_it() {
    let mut owner = Owner::start("stale", &EXACT, board(3.into(), Value::Null, Some(DONE)));
    owner.write("No tests");
    let next = "2026-12-16T11:00:00Z";
    owner.board(board(4.into(), Value::Null, Some(next)));
    // The text was about the earlier report, so the new one starts from its own buttons.
    owner.see("the newer report", |n| {
        node(n, &a("work-accept")).is_some() && node(n, &a("work-reject-text")).is_none()
    });
    assert!(owner.asked().is_empty());
    act(&mut owner.rt, &a("work-accept"), Action::Click);
    owner.see("the acceptance", |n| says(n, "Work accepted"));
    assert_eq!(owner.asked()[0][1]["expectedRound"], 4);
    assert_eq!(owner.asked()[0][1]["expectedDone"], next);
}

#[test]
fn an_owner_without_exact_verdicts_shows_no_control() {
    for (name, operations, round) in [
        ("old", &[][..], Value::from(3)),
        ("roundless", &EXACT[..], Value::Null),
    ] {
        let owner = Owner::start(name, operations, board(round, Value::Null, Some(DONE)));
        let nodes = tree(&owner.rt);
        assert_eq!(keyed(&nodes, "inbox-item:").len(), 1, "{name}");
        assert!(keyed(&nodes, "work-").is_empty(), "{name}");
    }
}

/// The narrowest inspector (`min-w-80`), a sheet over a small window: every line of the reason and
/// what to do about it stays inside it.
#[test]
fn an_unconfirmed_verdict_wraps_inside_the_narrowest_panel() {
    let mut owner = Owner::start("narrow", &EXACT, board(3.into(), Value::Null, Some(DONE)));
    owner.mode("Worker A's checkout changed from the one this report was made in. Check the Board and try again.");
    act(&mut owner.rt, &a("work-accept"), Action::Click);
    owner.see("the failure", |n| !verdicts(n, "work-verdict").is_empty());
    owner.rt.set_viewport((761.0, 800.0), 1.0);
    owner.rt.update(|s, _| s.sheet_open = true);
    owner.rt.frame(1.0);
    owner.rt.frame(1.0);
    // Once with its report, once at the top of the Inbox after the report has gone.
    for gone in [false, true] {
        if gone {
            owner.board(board(4.into(), Value::Null, None));
            owner.see("the report leaving", |n| keyed(n, "inbox-item:").is_empty());
        }
        let nodes = tree(&owner.rt);
        let key = verdicts(&nodes, "work-verdict")[0]["key"].clone();
        let notice = element(&owner.rt, key.as_str().unwrap()).rect;
        assert!(notice[2] <= 320.0, "{notice:?}");
        let line = owner
            .rt
            .elements()
            .into_iter()
            .find(|e| {
                e.text
                    .as_deref()
                    .is_some_and(|t| t.contains("was not confirmed"))
            })
            .unwrap();
        let said = line.text.unwrap();
        assert!(
            said.ends_with("Check the worker before recording another verdict."),
            "{said}"
        );
        let [x, y, w, h] = line.rect;
        // Inside the notice's own `ps-9 pe-2.5`, and tall enough to have wrapped.
        assert!(
            x >= notice[0] + 36.0 && x + w <= notice[0] + notice[2] - 10.0 + 0.5,
            "{x} {w} in {notice:?}"
        );
        assert!(x + w <= 761.0 && h > 40.0, "{h} tall");
        assert!(y + h <= notice[1] + notice[3] + 0.5);
    }
}

#[test]
fn the_dashboard_judges_an_unread_report_beside_the_inbox() {
    let mut owner = Owner::start(
        "dashboard",
        &EXACT,
        board(3.into(), Value::Null, Some(DONE)),
    );
    let scope = Target::session("local", "Atlas");
    let section = scope.key("dashboard-unread-reports");
    let inbox: Vec<_> = tree(&owner.rt)
        .iter()
        .filter_map(|n| n["key"].as_str().map(str::to_owned))
        .filter(|k| k.starts_with("inbox-") || k.starts_with("work-"))
        .collect();
    owner.rt.update({
        let scope = scope.clone();
        move |s, tx| s.open(scope, tx)
    });
    owner.rt.frame(0.0);
    let nodes = tree(&owner.rt);
    assert_eq!(node(&nodes, &section).unwrap()["name"], "Unread reports, 1");
    let item = model::item_key("dashboard-inbox-item", &scope, "done:block:a");
    assert_eq!(node(&nodes, &item).unwrap()["name"], "DONE Worker A");
    // Nothing here answers to an Inbox control's name.
    assert!(inbox.contains(&a("work-accept")));
    assert!(inbox.iter().all(|k| node(&nodes, k).is_none()), "{inbox:?}");

    // Rejecting from here is the same verdict on the same report.
    owner.mode("Worker A's checkout changed. Check the Board and try again.");
    act(&mut owner.rt, &a("dashboard-work-reject"), Action::Click);
    owner.rt.frame(0.0);
    assert!(owner.rt.accessibility_action(
        &a("dashboard-work-reject-text"),
        Action::SetValue,
        Some(rune::a11y::ActionData::Value("No tests".into()))
    ));
    owner.rt.frame(0.0);
    act(
        &mut owner.rt,
        &a("dashboard-work-reject-send"),
        Action::Click,
    );
    assert!(has_state(
        &node(&tree(&owner.rt), &item).unwrap(),
        "focused"
    ));
    let nodes = owner.see("the failure", |n| {
        !verdicts(n, "dashboard-work-verdict").is_empty()
    });
    let said = verdicts(&nodes, "dashboard-work-verdict")[0]["name"].to_string();
    assert!(said.contains("checkout changed"), "{said}");
    assert_eq!(
        owner.asked(),
        [serde_json::json!(["verdict.reject", {
            "effort": "Atlas", "block": "block:a", "text": "No tests", "by": "app", "expectedRound": 3,
            "expectedCheckout": "/work/atlas", "expectedDone": DONE}])]
    );
    // The report leaves; what was not confirmed keeps its place until dismissed.
    owner.board(board(4.into(), Value::Null, None));
    let nodes = owner.see("the report leaving", |n| node(n, &item).is_none());
    let dismiss = verdicts(&nodes, "dashboard-work-verdict-dismiss")[0]["key"].clone();
    act(&mut owner.rt, dismiss.as_str().unwrap(), Action::Click);
    assert!(
        node(&tree(&owner.rt), &section).is_none(),
        "nothing to judge"
    );
    assert_eq!(owner.asked().len(), 1);

    // A report read on this Mac is not unread.
    owner.board(board(4.into(), Value::Null, Some("2026-12-16T11:00:00Z")));
    owner.see("the next report", |n| node(n, &section).is_some());
    let read = model::item_key("dashboard-inbox-read", &scope, "done:block:a");
    act(&mut owner.rt, &read, Action::Click);
    assert!(node(&tree(&owner.rt), &section).is_none());
}
