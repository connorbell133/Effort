//! EFT-403: reading an open conversation back past its latest messages, as the window draws it.

use super::*;

/// Serves 230 messages by the owner's paging rules. While `DIR/hold` exists a page waits for it
/// to go; while `DIR/fail` exists a page is refused. `DIR/say` adds a message.
const RELAY: &str = r#"
import json, os, sys, threading, time
dir = sys.argv[1]
at = lambda name: os.path.exists(os.path.join(dir, name))
lock, total = threading.Lock(), [230]
def say(frame):
    with lock:
        print(json.dumps(frame), flush=True)
def row(i):
    return {"id": "m%d" % i, "role": "assistant" if i % 2 else "user", "text": "Message %d" % i}
def watch():
    while True:
        time.sleep(0.005)
        if at("say"):
            total[0] += 1
            os.remove(os.path.join(dir, "say"))
            say({"version": 1, "event": {"event": "transcript.changed", "effort": "Atlas", "block": "block:a"}})
def slice(request):
    query, n = request["params"]["query"], total[0]
    end = n
    if "before" in query:
        while at("hold"):
            time.sleep(0.005)
        if at("fail"):
            return say({"version": 1, "id": request["id"], "code": "read_failed", "error": "no"})
        end = query["before"]
    start = query["rev"] if query.get("log") == "t" and "before" not in query else max(0, end - query["limit"])
    say({"version": 1, "id": request["id"], "result": {"log": "t", "rev": n, "total": n, "start": start,
         "messages": [row(i) for i in range(start, end)], "changed": []}})
threading.Thread(target=watch, daemon=True).start()
say({"version": 1, "engine": "typescript", "link": "up"})
for line in sys.stdin:
    request = json.loads(line)
    op = request["op"]
    answer = lambda result: say({"version": 1, "id": request["id"], "result": result})
    if op == "ping":
        say({"id": request["id"], "result": {"runtime": "typescript", "protocol": {"version": 1, "operations": ["portfolio", "board", "transcript.slice"]}}})
    elif op == "portfolio":
        answer([{"name": "Atlas", "effort": True, "live": True}])
    elif op == "board":
        answer({"name": "Atlas", "host": "local", "revision": {"host": "local", "epoch": "e", "sequence": 1, "observedAt": "2026-12-16T10:00:00Z"},
                "blocks": [{"id": "block:a", "name": "Worker A", "state": "idle"}]})
    elif op == "transcript.slice":
        threading.Thread(target=slice, args=(request,), daemon=True).start()
"#;

#[test]
fn earlier_messages_load_above_without_moving_the_reader() {
    let dir = std::env::temp_dir().join(format!("rune-earlier-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let touch = |name: &str| std::fs::write(dir.join(name), "").unwrap();
    let relay = ["python3", "-c", RELAY, dir.to_str().unwrap()].map(String::from);
    let mut rt = window_sized((1280.0, 800.0));
    rt.update(|s, _| {
        s.connect(
            vec![("local".into(), relay.to_vec())],
            std::sync::Arc::new(|| {}),
        );
        s.sidebar.scope = Some(crate::sidebar::Scope::Other);
        s.history
            .set_folder(Target::session("local", "Atlas").key("session"), true);
    });
    let a = Target::worker("local", "Atlas", "block:a");
    let log = a.key("transcript");
    let button = a.key("transcript-earlier");
    let status = a.key("transcript-earlier-status");
    let message = |i: usize| format!("{}:row", model::item_key("message", &a, &format!("m{i}")));
    pump(&mut rt, "the board", |n| {
        node(n, &a.key("worker")).is_some()
    });
    open_by_keyboard(&mut rt, &a);
    pump(&mut rt, "the latest messages", |n| {
        node(n, &button).is_some()
    });
    rt.settle_all();
    let has = |rt: &Runtime<Shell>, i: usize| {
        let key = message(i);
        rt.elements()
            .iter()
            .any(|e| e.key.as_deref() == Some(key.as_str()))
    };
    assert!(has(&rt, 229) && has(&rt, 130) && !has(&rt, 129));
    let nodes = tree(&rt);
    let more = node(&nodes, &button).unwrap();
    assert_eq!(
        (&more["role"], &more["name"]),
        (&"button".into(), &"Earlier messages".into())
    );
    assert!(node(&nodes, &a.key("transcript-start")).is_none());

    // Reaching the top reads the page before; the message there does not move when it lands.
    touch("hold");
    rt.update({
        let log = log.clone();
        move |_, tx| tx.scroll_to_instant(log.clone(), 0.0, 0.0)
    });
    pump(&mut rt, "the page being read", |n| {
        node(n, &status).is_some_and(|s| s["name"] == "Loading earlier messages…")
    });
    // Not `settle_all`, which returns a chat to its end.
    rt.frame(1.0);
    let before = rect(&rt, &message(130));
    std::fs::remove_file(dir.join("hold")).unwrap();
    pump(&mut rt, "the page before", |n| node(n, &button).is_some());
    rt.frame(1.0);
    assert!(has(&rt, 30) && !has(&rt, 29) && has(&rt, 229));
    let after = rect(&rt, &message(130));
    assert!((after[1] - before[1]).abs() < 1.0, "{before:?} {after:?}");

    // A new message at the end moves nothing the reader sees.
    touch("say");
    pump(&mut rt, "the new message", |n| {
        n.iter().any(|n| n["name"] == "Message 230")
    });
    rt.frame(1.0);
    let live = rect(&rt, &message(130));
    assert!((live[1] - before[1]).abs() < 1.0, "{before:?} {live:?}");

    // A page that fails says so and waits to be asked again, by keyboard too.
    touch("fail");
    rt.update({
        let log = log.clone();
        move |_, tx| tx.scroll_to_instant(log.clone(), 0.0, 0.0)
    });
    pump(&mut rt, "the failure", |n| {
        node(n, &status).is_some_and(|s| s["name"] == "Earlier messages could not be read.")
    });
    assert_eq!(node(&tree(&rt), &button).unwrap()["name"], "Try again");
    std::fs::remove_file(dir.join("fail")).unwrap();
    act(&mut rt, &button, Action::Focus);
    press(&mut rt, Key::Text(" ".into()));
    let start = a.key("transcript-start");
    pump(&mut rt, "the start of the conversation", |n| {
        node(n, &start).is_some_and(|s| s["name"] == "Start of the conversation")
    });
    assert!(has(&rt, 0) && has(&rt, 230));
    assert!(node(&tree(&rt), &button).is_none());
    std::fs::remove_dir_all(&dir).unwrap();
}
