//! What the conversation and composer say when a message cannot be sent, fails, or may have
//! arrived, and where its text goes. Two hosts each list the same effort and block.

use rune::Runtime;
use rune::a11y::Action;
use serde_json::{Value, json};

use super::{act, element, keyed, node, pump, read, tree, window_sized};
use crate::Shell;
use crate::model::Target;
use crate::theme::Palette;

/// `DIR/HOST.mode` says how the next send ends: `ok`, `exit` (no reply), `unknown`, else the owner's error.
/// Every send's parameters are appended to `DIR/HOST.sends`. A relay does not start while
/// `DIR/HOST.down` exists, and one says Rex is down while `DIR/HOST.rexless` does.
const RELAY: &str = r#"
import json, os, sys
at, offer = sys.argv[1], json.loads(sys.argv[2])
if os.path.exists(at + ".down"):
    sys.exit()
messages = []
def say(frame):
    print(json.dumps(frame), flush=True)
say({"version": 1, "engine": "typescript", "link": "down" if os.path.exists(at + ".rexless") else "up"})
for line in sys.stdin:
    request = json.loads(line)
    op, params = request["op"], request.get("params", {})
    answer = lambda result: say({"version": 1, "id": request["id"], "result": result})
    if op == "ping":
        say({"id": request["id"], "result": {"runtime": "typescript", "protocol": {"version": 1, **offer}}})
    elif op == "portfolio":
        answer([{"name": "Atlas", "effort": True, "live": True}])
    elif op == "board":
        answer({"name": "Atlas", "host": "local", "inbox": [], "blocks": [
            {"id": "block:a", "name": "Worker A", "role": "agent", "state": "idle", "transcript": "t"}]})
    elif op == "transcript.slice":
        answer({"start": 0, "total": len(messages), "messages": messages})
    elif op == "block.send":
        with open(at + ".sends", "a") as out:
            out.write(json.dumps(params) + "\n")
        with open(at + ".mode") as source:
            mode = source.read()
        if mode == "exit":
            os._exit(0)
        if mode == "landed":
            messages.append({"id": "m1", "role": "user", "text": params["text"]})
            say({"version": 1, "event": {"event": "transcript.changed", "effort": "Atlas", "block": "block:a"}})
        if mode == "ok":
            answer({"status": "delivered", "message": "Sent"})
        elif mode == "unknown":
            answer({"status": "unknown", "message": "Rex did not answer"})
        else:
            say({"version": 1, "id": request["id"], "code": "operation_failed", "error": mode})
"#;

const READS: [&str; 3] = ["portfolio", "board", "transcript.slice"];
const GONE: &str = "The block is no longer in Atlas.";

struct Hosts(std::path::PathBuf);

impl Drop for Hosts {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn on(host: &str) -> Target {
    Target::worker(host, "Atlas", "block:a")
}

impl Hosts {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("rune-sends-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn set(&self, file: &str, text: &str) {
        std::fs::write(self.0.join(file), text).unwrap();
    }

    /// A window with the local worker open; both owners offer `offer`.
    fn open(&self, offer: Value) -> Runtime<Shell> {
        let mut rt = window_sized((1280.0, 800.0));
        let hosts = ["local", "studio"].map(|host| {
            let at = self.0.join(host);
            let argv = [
                "python3",
                "-c",
                RELAY,
                at.to_str().unwrap(),
                &offer.to_string(),
            ];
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

    fn sends(&self, host: &str) -> usize {
        std::fs::read_to_string(self.0.join(format!("{host}.sends")))
            .map_or(0, |log| log.lines().count())
    }
}

fn offer(refusals: bool) -> Value {
    let ops = [&READS[..], &["block.send"]].concat();
    let mut offer = json!({ "operations": ops });
    if refusals {
        offer["sendRefusals"] = true.into();
    }
    offer
}

fn write(rt: &mut Runtime<Shell>, host: &str, text: &str) {
    rt.update(|s, _| s.drafts.entry(on(host)).or_default().text = text.into());
    rt.frame(0.0);
}

fn draft(rt: &mut Runtime<Shell>, host: &str) -> String {
    read(rt, |s| {
        s.drafts
            .get(&on(host))
            .map_or(String::new(), |d| d.text.clone())
    })
}

fn send(rt: &mut Runtime<Shell>, text: &str) {
    write(rt, "local", text);
    act(rt, &on("local").key("send"), Action::Click);
}

/// The one delivery notice in the conversation.
fn notice(rt: &Runtime<Shell>) -> Option<Value> {
    let nodes = tree(rt);
    let found = keyed(&nodes, "delivery:");
    assert!(found.len() < 2, "{found:?}");
    found.first().map(|n| (*n).clone())
}

fn noticed(rt: &mut Runtime<Shell>, what: &str) -> String {
    pump(rt, what, |n| {
        keyed(n, "delivery:").iter().any(|d| d["name"] != "Sending")
    });
    let notice = notice(rt).unwrap();
    format!(
        "{}: {}",
        notice["name"].as_str().unwrap(),
        notice["description"].as_str().unwrap()
    )
}

fn dismiss(rt: &mut Runtime<Shell>) {
    let nodes = tree(rt);
    let key = keyed(&nodes, "delivery-dismiss:")[0]["key"].clone();
    act(rt, key.as_str().unwrap(), Action::Click);
    assert_eq!(notice(rt), None);
}

#[test]
fn an_owner_that_says_nothing_was_sent_gives_the_reason_and_the_text_back() {
    let hosts = Hosts::new("refused");
    let mut rt = hosts.open(offer(true));
    hosts.set("local.mode", GONE);
    send(&mut rt, "Ship it");
    let error = on("local").key("send-error");
    pump(&mut rt, "the refusal", |n| node(n, &error).is_some());
    assert_eq!(
        node(&tree(&rt), &error).unwrap()["name"],
        format!("Not sent. {GONE}")
    );
    assert_eq!(notice(&rt), None, "nothing is left to confirm");
    assert_eq!(draft(&mut rt, "local"), "Ship it");
    assert_eq!(draft(&mut rt, "studio"), "");
    assert_eq!(hosts.sends("local"), 1, "it is not sent again by itself");

    // The same words may go again at once: the first ones are known not to have arrived.
    act(&mut rt, &on("local").key("send"), Action::Click);
    pump(&mut rt, "the second attempt", |_| hosts.sends("local") == 2);
}

#[test]
fn a_refused_text_waits_beside_a_newer_draft() {
    let hosts = Hosts::new("kept");
    let mut rt = hosts.open(offer(true));
    hosts.set("local.mode", GONE);
    send(&mut rt, "Ship it");
    write(&mut rt, "local", "A newer thought");
    let said = noticed(&mut rt, "the refusal");
    assert_eq!(said, format!("Not sent: Not sent. {GONE}"));
    let nodes = tree(&rt);
    assert_eq!(keyed(&nodes, "pending:")[0]["name"], "Ship it");
    // Emptying the composer does not make it appear there by itself.
    write(&mut rt, "local", "");
    pump(&mut rt, "another poll", |_| true);
    assert_eq!(draft(&mut rt, "local"), "");
    dismiss(&mut rt);
    assert_eq!(draft(&mut rt, "local"), "Ship it");
    assert_eq!(hosts.sends("local"), 1);
}

#[test]
fn a_refused_text_is_not_dismissed_while_the_composer_holds_another() {
    let hosts = Hosts::new("occupied");
    let mut rt = hosts.open(offer(true));
    hosts.set("local.mode", GONE);
    send(&mut rt, "Ship it");
    write(&mut rt, "local", "A newer thought");
    noticed(&mut rt, "the refusal");
    let key = keyed(&tree(&rt), "delivery-dismiss:")[0]["key"].clone();
    let key = key.as_str().unwrap();
    let button = node(&tree(&rt), key).unwrap();
    let why = "Send or clear what is in the composer before dismissing this.";
    assert!(button["description"].as_str().unwrap().ends_with(why));
    assert!(element(&rt, key).disabled);
    assert!(rt.elements().iter().any(|e| {
        e.text
            .as_deref()
            .is_some_and(|t| t == format!("Not sent. {GONE} {why}"))
    }));
    // Nor by any other way to it.
    let id = read(&mut rt, |s| s.operator.sent[0].id.clone());
    rt.update(|s, _| s.dismiss_delivery(&id));
    rt.frame(0.0);
    assert_eq!(keyed(&tree(&rt), "pending:")[0]["name"], "Ship it");
    assert_eq!(draft(&mut rt, "local"), "A newer thought");

    write(&mut rt, "local", "");
    assert!(!element(&rt, key).disabled);
    dismiss(&mut rt);
    assert_eq!(draft(&mut rt, "local"), "Ship it");
    assert_eq!(hosts.sends("local"), 1);
}

#[test]
fn an_owner_that_cannot_say_whether_it_arrived_is_quoted() {
    let hosts = Hosts::new("unknown");
    let mut rt = hosts.open(offer(true));
    hosts.set("local.mode", "unknown");
    send(&mut rt, "Ship it");
    let said = noticed(&mut rt, "the doubt");
    assert!(
        said.starts_with(
            "Delivery not confirmed: Delivery not confirmed. Rex did not answer. Check Worker A's"
        ),
        "{said}"
    );
    assert_eq!(draft(&mut rt, "local"), "");
    assert_eq!(hosts.sends("local"), 1);
}

#[test]
fn an_unconfirmed_send_says_why_and_dismissing_returns_its_text_to_that_worker_only() {
    let hosts = Hosts::new("unconfirmed");
    // An owner from before `sendRefusals`: its error may follow a delivery.
    let mut rt = hosts.open(offer(false));
    hosts.set("local.mode", GONE);
    send(&mut rt, "Ship it");
    let said = noticed(&mut rt, "the failure");
    assert!(
        said.starts_with(&format!(
            "Delivery not confirmed: Delivery not confirmed. {GONE} Check Worker A's"
        )),
        "{said}"
    );
    assert_eq!(draft(&mut rt, "local"), "");
    // Looking at its namesake on another host meanwhile changes nothing about whose text it is.
    rt.update(|s, tx| s.open(on("studio"), tx));
    rt.frame(0.0);
    assert_eq!(notice(&rt), None);
    let id = read(&mut rt, |s| s.operator.sent[0].id.clone());
    rt.update(|s, _| s.dismiss_delivery(&id));
    assert_eq!(draft(&mut rt, "local"), "Ship it");
    assert_eq!(draft(&mut rt, "studio"), "");
    assert_eq!((hosts.sends("local"), hosts.sends("studio")), (1, 0));

    // A composer that holds something keeps it, after the returned text, and the caret's place.
    rt.update(|s, tx| s.open(on("local"), tx));
    rt.frame(0.0);
    send(&mut rt, "Ship it");
    noticed(&mut rt, "the second failure");
    write(&mut rt, "local", "A newer thought");
    rt.update(|s, _| s.drafts.get_mut(&on("local")).unwrap().set_caret(7));
    dismiss(&mut rt);
    assert_eq!(draft(&mut rt, "local"), "Ship it\n\nA newer thought");
    assert_eq!(
        read(&mut rt, |s| s.drafts[&on("local")].focus),
        "Ship it\n\nA newer".len()
    );
    assert_eq!(hosts.sends("local"), 2);

    // The same words typed again are not doubled.
    send(&mut rt, "Ship it");
    noticed(&mut rt, "the third failure");
    write(&mut rt, "local", "Ship it");
    dismiss(&mut rt);
    assert_eq!(draft(&mut rt, "local"), "Ship it");
    assert_eq!(hosts.sends("local"), 3);

    // Files attached with nothing typed stay, and the text comes back alone.
    send(&mut rt, "Ship it");
    noticed(&mut rt, "the fourth failure");
    let file = hosts.0.join("notes.txt");
    std::fs::write(&file, "notes").unwrap();
    let file = crate::integrations::attachments::Attachment::pick(1, file).unwrap();
    rt.update(|s, _| {
        s.attachments.insert(on("local"), vec![file]);
    });
    rt.frame(0.0);
    assert_eq!(read(&mut rt, |s| s.attachments[&on("local")].len()), 1);
    dismiss(&mut rt);
    assert_eq!(draft(&mut rt, "local"), "Ship it");
    assert_eq!(read(&mut rt, |s| s.attachments[&on("local")].len()), 1);
}

#[test]
fn an_unconfirmed_send_from_before_a_relaunch_says_its_text_was_not_kept() {
    let hosts = Hosts::new("relaunched");
    let mut rt = hosts.open(offer(true));
    hosts.set("local.mode", "unknown");
    let row = |rt: &Runtime<Shell>| node(&tree(rt), &on("local").key("worker")).unwrap();
    let before = row(&rt);
    send(&mut rt, "Ship it");
    noticed(&mut rt, "the doubt");
    // The sidebar marks no unconfirmed send, so a relaunch has no mark to bring back.
    assert_eq!(row(&rt)["description"], before["description"]);
    drop(rt);

    let mut rt = hosts.open(offer(true));
    noticed(&mut rt, "the restored notice");
    assert!(
        keyed(&tree(&rt), "pending:").is_empty(),
        "no bubble without its text"
    );
    let shown = rt
        .elements()
        .into_iter()
        .filter_map(|e| e.text)
        .find(|t| t.starts_with("Delivery not confirmed"))
        .expect("the notice is drawn");
    assert_eq!(
        shown,
        "Delivery not confirmed for a message sent before Effort restarted. Its text was not kept. Check Worker A's conversation or terminal for it before sending it again."
    );
    assert_eq!(notice(&rt).unwrap()["description"], shown);
    dismiss(&mut rt);
    assert_eq!(hosts.sends("local"), 1);
}

#[test]
fn dismissing_a_send_the_conversation_shows_does_not_offer_it_again() {
    let hosts = Hosts::new("landed");
    let mut rt = hosts.open(offer(false));
    hosts.set("local.mode", "landed");
    send(&mut rt, "Ship it");
    noticed(&mut rt, "the failure");
    pump(&mut rt, "the recorded line", |n| {
        n.iter()
            .filter(|n| {
                n["name"] == "Ship it"
                    && n["key"]
                        .as_str()
                        .is_some_and(|k| !k.starts_with("pending:"))
            })
            .count()
            > 0
    });
    dismiss(&mut rt);
    assert_eq!(draft(&mut rt, "local"), "");
}

#[test]
fn a_blocked_send_is_drawn_disabled_and_says_why() {
    let reason = on("local").key("send-blocked");
    let all = offer(true);
    let reads = json!({"operations": READS});
    for (name, offer, why) in [
        ("away", &all, "Host local is not connected to Rex."),
        ("rexless", &all, "Host local is not connected to Rex."),
        ("journal", &all, "Sending is off: "),
        (
            "unsupported",
            &reads,
            "The engine on host local does not accept messages from this app.",
        ),
    ] {
        let hosts = Hosts::new(name);
        if name == "journal" {
            // Something that is not a file is where the journal goes.
            std::fs::create_dir_all(hosts.0.join("state/requests.json")).unwrap();
        }
        hosts.set("local.mode", "exit");
        let mut rt = hosts.open(offer.clone());
        if matches!(name, "away" | "rexless") {
            write(&mut rt, "local", "First");
            rt.frame(0.0);
            let (nodes, p) = (tree(&rt), Palette::new(false));
            assert!(
                node(&nodes, &reason).is_none(),
                "{name}: nothing is wrong yet"
            );
            assert_eq!(element(&rt, &on("local").key("send")).fill, p.fg, "{name}");
            hosts.set(
                &format!("local.{}", if name == "away" { "down" } else { name }),
                "",
            );
            act(&mut rt, &on("local").key("send"), Action::Click);
        }
        write(&mut rt, "local", "Ship it");
        pump(&mut rt, name, |n| node(n, &reason).is_some());
        let shown = element(&rt, &reason);
        let said = shown.text.clone().unwrap();
        assert!(said.starts_with(why), "{name}: {said}");
        let send = element(&rt, &on("local").key("send"));
        let p = Palette::new(false);
        assert_eq!(send.fill, p.fg.alpha(0.12), "{name}");
        assert!(send.disabled, "{name}");
        // The reason is inside the composer's card, above the draft.
        let card = element(&rt, &on("local").key("composer-row")).rect;
        let field = element(&rt, &on("local").key("composer")).rect;
        assert!(shown.rect[1] >= card[1] && shown.rect[1] + shown.rect[3] <= field[1]);
        assert!(shown.rect[0] + shown.rect[2] <= card[0] + card[2]);

        let before = hosts.sends("local");
        act(&mut rt, &on("local").key("composer"), Action::Focus);
        super::press(&mut rt, rune::Key::Enter);
        assert_eq!(
            draft(&mut rt, "local"),
            "Ship it",
            "{name}: Return keeps the draft"
        );
        assert_eq!(hosts.sends("local"), before, "{name}");
    }
}
