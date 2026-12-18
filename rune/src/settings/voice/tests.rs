//! Settings → Voice: the helper's model list read as the desktop's, then the page in a window
//! with no helper, and with a stand-in helper and engine, driven by accessibility ID. The engine
//! keeps the global `burst.dictation_model` in memory; nothing reads or writes `~/.rex-effort`,
//! Ollama or the network, and no microphone is opened.

use std::path::{Path, PathBuf};

use rune::a11y::Action;
use rune::{Key, Runtime};
use serde_json::{Value, json};

use super::*;
use crate::integrations::dictation::{Found, NO_APP, Ollama};
use crate::model::Target;
use crate::settings::HEADING;
use crate::tests::{act, has_state, node, press, read, rect, tree, window_sized};

#[test]
fn the_helpers_model_list_is_read_as_the_desktops() {
    let ok =
        json!({"default": "whisper", "ollama": {"state": "partial", "names": ["gemma3n:e4b"]}});
    let models = Models::parse(&ok).unwrap();
    assert_eq!(models.ollama, Ollama::Partial);
    assert!(models.offers(WHISPER));
    assert!(models.offers("ollama/gemma3n:e4b"));
    // Only the `ollama/` form of an installed name, never a bare or unknown one.
    assert!(!models.offers("gemma3n:e4b"));
    assert!(!models.offers("ollama/voxtral:mini"));
    for bad in [
        json!({"ollama": {"state": "cloud", "names": []}}),
        json!({"ollama": {"state": "ready", "names": [1]}}),
        json!({"ollama": {"state": "ready"}}),
    ] {
        assert_eq!(Models::parse(&bad), None, "{bad}");
    }
    assert_eq!(label(WHISPER), "Whisper small.en (default)");
    assert_eq!(label("ollama/gemma3n:e4b"), "Ollama · gemma3n:e4b");
}

const UNAVAILABLE: &str = "Voice isn’t available in this client. Dictation runs in the Effort desktop app on the Mac hosting Effort.";

fn open_voice(rt: &mut Runtime<Shell>) {
    act(rt, "settings", Action::Click);
    act(rt, "settings-section-voice", Action::Click);
}

fn name(nodes: &[Value], key: &str) -> String {
    node(nodes, key).expect(key)["name"]
        .as_str()
        .unwrap_or_default()
        .to_owned()
}

fn disabled(nodes: &[Value], key: &str) -> bool {
    has_state(&node(nodes, key).expect(key), "disabled")
}

/// No installed app's helper (the fixture window, and a Mac without Effort): the renderer's
/// unsupported client. Nothing is asked and Refresh and the select are unavailable.
#[test]
fn without_the_helper_voice_says_it_is_unavailable_here() {
    for found in [None, Some(Found::Unavailable(NO_APP))] {
        let mut rt = window_sized((1280.0, 800.0));
        rt.update(|s, _| s.mic.found = found.clone());
        open_voice(&mut rt);
        let nodes = tree(&rt);
        assert_eq!(name(&nodes, HEADING), "Voice");
        let nav = node(&nodes, "settings-section-voice").unwrap();
        assert!(!has_state(&nav, "disabled"), "Voice has a page");
        assert_eq!(name(&nodes, view::STATUS), UNAVAILABLE);
        assert!(disabled(&nodes, view::REFRESH));
        assert!(disabled(&nodes, view::SELECT));
        assert_eq!(name(&nodes, view::SELECT), "Transcription model");
        assert!(node(&nodes, "voice-model-options").is_none());
        // Neither can be pressed.
        assert!(!rt.accessibility_action(view::SELECT, Action::Click, None));
        assert!(!rt.accessibility_action(view::REFRESH, Action::Click, None));
        // Even if the unavailable select is focused for inspection, Return cannot open it.
        let _ = rt.accessibility_action(view::SELECT, Action::Focus, None);
        rt.frame(0.0);
        press(&mut rt, Key::Enter);
        assert!(node(&tree(&rt), "voice-model-options").is_none());
        assert!(read(&mut rt, |s| s.mic.selection.is_none()));
    }
}

/// A stand-in engine: efforts Atlas and Borealis with a worker each, and this Mac's global
/// settings in memory, as `settings.global` and a global `settings.set` answer them (configEdits.ts:
/// the written key's rows, then `effort.config_changed` to every client). Requests go to LOG.
const RELAY: &str = r#"
import json, sys
log, store = sys.argv[1], {"model": "whisper"}
def say(f):
    print(json.dumps(f), flush=True)
def answer(r, result):
    say({"version": 1, "id": r["id"], "result": result})
def row():
    return {"area": "Burst", "key": "burst.dictation_model", "value": store["model"], "source": "global", "problem": ""}
def board(name):
    revision = {"host": "local", "epoch": "e", "sequence": 1, "observedAt": "2026-12-17T10:00:00Z"}
    block = {"id": "block:" + name.lower(), "role": "agent", "name": "Worker " + name, "state": "idle", "now": ""}
    return {"name": name, "host": "local", "revision": revision, "blocks": [block], "inbox": []}
say({"version": 1, "engine": "typescript", "link": "up"})
for line in sys.stdin:
    r = json.loads(line)
    op, params = r["op"], r.get("params", {})
    with open(log, "a") as out:
        out.write(op + " " + json.dumps(params, sort_keys=True, separators=(",", ":")) + "\n")
    if op == "ping":
        ops = ["portfolio", "board", "settings", "settings.global", "settings.set"]
        say({"id": r["id"], "result": {"runtime": "typescript", "protocol": {"version": 1, "operations": ops}}})
    elif op == "portfolio":
        answer(r, [{"name": n, "effort": True, "live": True} for n in ("Atlas", "Borealis")])
    elif op == "board":
        answer(r, board(params["effort"]))
    elif op == "settings":
        answer(r, [{"area": "Effort", "key": "dictation_vocabulary", "value": [], "source": "built-in", "problem": ""}, row()])
    elif op == "settings.global":
        answer(r, [row()])
    elif op == "settings.set" and params["scope"] == {"kind": "global"} and params["key"] == "burst.dictation_model":
        store["model"] = json.loads(params["value"])
        answer(r, [row()])
        say({"version": 1, "event": {"event": "effort.config_changed"}})
    else:
        say({"version": 1, "id": r["id"], "code": "operation_failed", "error": op + " is not offered"})
"#;

/// A stand-in for the installed app's helper: `models` answers what MODELS holds (the shape of
/// `ollamaModels()`), and `state` is ready for Whisper and the models listed there, else
/// unavailable. Each request's op, start and model go to LOG.
const HELPER: &str = r#"
import json, sys
log, models = sys.argv[1], sys.argv[2]
def say(a):
    print("@effort-dictate " + json.dumps(a), flush=True)
for line in sys.stdin:
    r = json.loads(line)
    with open(log, "a") as out:
        out.write("%s %s %s\n" % (r["op"], r.get("start", ""), r.get("model", "")))
    installed = json.load(open(models))
    if r["op"] == "hello":
        say({"id": r["id"], "ok": {"protocol": 1, "ops": ["hello", "state", "models", "transcribe"], "version": "0.1.3"}})
    elif r["op"] == "models":
        say({"id": r["id"], "ok": {"default": "whisper", "ollama": installed}})
    elif r["op"] == "state":
        m = r["model"]
        if m == "whisper" or m[len("ollama/"):] in installed["names"]:
            say({"id": r["id"], "ok": {"state": "ready", "bytes": 1}})
        else:
            say({"id": r["id"], "ok": {"state": "unavailable", "error": "The model is no longer installed locally.", "bytes": 1}})
"#;

/// Ollama as the helper will see it next.
fn ollama(dir: &Path, state: &str, names: &[&str]) {
    let tmp = dir.join("models.tmp");
    std::fs::write(&tmp, json!({"state": state, "names": names}).to_string()).unwrap();
    std::fs::rename(tmp, dir.join("models")).unwrap();
}

fn lines(path: &Path, prefix: &str) -> Vec<String> {
    std::fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .filter(|l| l.starts_with(prefix))
        .map(str::to_owned)
        .collect()
}

/// [`crate::tests::pump`] with the mic's poll, which drives the helper.
fn pump(rt: &mut Runtime<Shell>, what: &str, done: impl Fn(&Shell, &[Value]) -> bool) {
    let start = std::time::Instant::now();
    loop {
        rt.update(|s, tx| {
            let now = start.elapsed().as_secs_f64();
            s.poll(now, tx);
            s.poll_mic(now, tx);
        });
        rt.frame(0.0);
        let nodes = tree(rt);
        if read(rt, |s| done(s, &nodes)) {
            return;
        }
        assert!(start.elapsed().as_secs() < 20, "never saw {what}");
        std::thread::sleep(std::time::Duration::from_millis(2));
    }
}

fn dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn chosen(option: &Value) -> bool {
    has_state(option, "selected") || has_state(option, "checked")
}

fn option_key(model: &str) -> String {
    format!("{}-option:{model}", view::SELECT)
}

/// The desktop's Voice in a live window: the list comes from the installed app's helper, a pick
/// is checked against a fresh list and saved as this Mac's global `burst.dictation_model`, and
/// the composer's mic then dictates with it in every effort. Offline, missing and a model gone
/// since the list was shown say what the desktop says, and write nothing.
#[test]
fn voice_saves_the_global_model_the_mic_dictates_with_in_every_effort() {
    let dir = dir("rune-voice");
    let (relay_log, helper_log) = (dir.join("relay"), dir.join("helper"));
    ollama(&dir, "ready", &["gemma3n:e4b", "voxtral:mini"]);
    let relay = ["python3", "-c", RELAY, relay_log.to_str().unwrap()].map(String::from);
    let helper = [
        "python3",
        "-c",
        HELPER,
        helper_log.to_str().unwrap(),
        dir.join("models").to_str().unwrap(),
    ]
    .map(String::from);
    let mut rt = window_sized((1280.0, 800.0));
    rt.update(|s, _| {
        s.connect(
            vec![("local".into(), relay.to_vec())],
            std::sync::Arc::new(|| {}),
        );
        s.sidebar.scope = Some(crate::sidebar::Scope::Other);
        s.mic.found = Some(Found::Helper(helper.to_vec()));
        s.mic.wake = Some(std::sync::Arc::new(|| {}));
        for effort in ["Atlas", "Borealis"] {
            s.history
                .set_folder(Target::session("local", effort).key("session"), true);
        }
    });
    let atlas = Target::worker("local", "Atlas", "block:atlas");
    let borealis = Target::worker("local", "Borealis", "block:borealis");
    pump(&mut rt, "both workers", |_, n| {
        node(n, &atlas.key("worker")).is_some() && node(n, &borealis.key("worker")).is_some()
    });
    let open = |rt: &mut Runtime<Shell>, t: &Target| {
        let t = t.clone();
        rt.update(move |s, tx| s.open(t, tx));
    };
    open(&mut rt, &atlas);
    pump(&mut rt, "Whisper ready for Atlas", |s, n| {
        s.mic.shown() == Some(&crate::integrations::dictation::Model::Ready)
            && node(n, &atlas.key("dictate")).is_some()
    });
    assert_eq!(lines(&helper_log, "state"), ["state False whisper"]);

    // Opening Voice checks the local models, then offers them.
    open_voice(&mut rt);
    let nodes = tree(&rt);
    assert_eq!(name(&nodes, view::STATUS), "Checking local models…");
    assert!(disabled(&nodes, view::REFRESH) && disabled(&nodes, view::SELECT));
    pump(&mut rt, "the model list", |_, n| !disabled(n, view::SELECT));
    let nodes = tree(&rt);
    assert_eq!(
        name(&nodes, view::STATUS),
        "",
        "ready, with models installed"
    );
    assert!(!disabled(&nodes, view::REFRESH));
    let select = node(&nodes, view::SELECT).unwrap();
    assert!(
        select["description"]
            .as_str()
            .unwrap()
            .contains("now Whisper small.en (default)")
    );

    // The renderer's geometry at 1280 × 800: the `sm` Refresh button and the `w-60` select,
    // which ends at the row's `px-4`.
    let [_, _, _, bh] = rect(&rt, view::REFRESH);
    assert_eq!(bh, 28.0);
    let [rx, _, rw, _] = rect(&rt, "voice-model-row");
    let [sx, _, sw, sh] = rect(&rt, view::SELECT);
    assert_eq!((sw, sh), (240.0, 28.0));
    assert_eq!(sx + sw, rx + rw - 16.0);

    // The options: Whisper (chosen), then each installed model.
    act(&mut rt, view::SELECT, Action::Focus);
    press(&mut rt, Key::Enter);
    assert!(node(&tree(&rt), "voice-model-options").is_some());
    press(&mut rt, Key::Escape);
    assert!(node(&tree(&rt), "voice-model-options").is_none());
    // The same renderer `w-full sm:w-60` container grows below 640pt, with a 32pt
    // trigger and menu rows. Resize the existing page and retain exact focus and draft.
    rt.set_viewport((600.0, 800.0), 1.0);
    for _ in 0..60 {
        rt.frame(1.0 / 60.0);
    }
    let [rx, _, rw, _] = rect(&rt, "voice-model-row");
    let [sx, _, sw, sh] = rect(&rt, view::SELECT);
    assert_eq!((sx - rx, sw, sh), (12.0, rw - 24.0, 32.0));
    assert!(has_state(
        &node(&tree(&rt), view::SELECT).unwrap(),
        "focused"
    ));
    press(&mut rt, Key::Enter);
    assert!(node(&tree(&rt), "voice-model-options").is_some());
    assert_eq!(rect(&rt, "voice-model-options")[2], sw);
    assert_eq!(rect(&rt, &option_key(WHISPER))[3], 32.0);
    press(&mut rt, Key::Escape);
    assert!(node(&tree(&rt), "voice-model-options").is_none());
    rt.set_viewport((1280.0, 800.0), 1.0);
    for _ in 0..60 {
        rt.frame(1.0 / 60.0);
    }
    assert_eq!(rect(&rt, view::SELECT)[2..], [240.0, 28.0]);
    assert!(has_state(
        &node(&tree(&rt), view::SELECT).unwrap(),
        "focused"
    ));
    act(&mut rt, view::SELECT, Action::Focus);
    press(&mut rt, Key::Text(" ".into()));
    assert!(node(&tree(&rt), "voice-model-options").is_some());
    assert!(lines(&relay_log, "settings.set").is_empty());
    let nodes = tree(&rt);
    let options: Vec<String> = nodes
        .iter()
        .filter(|n| {
            n["key"]
                .as_str()
                .is_some_and(|k| k.starts_with(&option_key("")))
        })
        .map(|n| n["name"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(
        options,
        [
            "Whisper small.en (default)",
            "Ollama · gemma3n:e4b",
            "Ollama · voxtral:mini"
        ]
    );
    assert!(chosen(&node(&nodes, &option_key(WHISPER)).unwrap()));

    // A pick is saved to this Mac's global settings, and the mic asks for that model's state.
    let gemma = "ollama/gemma3n:e4b";
    act(&mut rt, &option_key(gemma), Action::Click);
    pump(&mut rt, "the saved model", |s, n| {
        s.mic.selection.as_deref() == Some(gemma)
            && !disabled(n, view::SELECT)
            && s.mic.shown() == Some(&crate::integrations::dictation::Model::Ready)
    });
    let set = |model: &str| {
        format!(
            "settings.set {}",
            json!({"key": MODEL_KEY, "scope": {"kind": "global"}, "value": Value::from(model).to_string()})
        )
    };
    assert_eq!(lines(&relay_log, "settings.set"), [set(gemma)]);
    assert!(lines(&helper_log, "state").contains(&format!("state False {gemma}")));
    assert_eq!(name(&tree(&rt), view::SELECT), "Transcription model");
    let select = node(&tree(&rt), view::SELECT).unwrap();
    assert!(
        select["description"]
            .as_str()
            .unwrap()
            .contains("now Ollama · gemma3n:e4b")
    );

    // A model gone since the list was shown is refused, as the desktop refuses it, and nothing
    // is written.
    ollama(&dir, "ready", &["gemma3n:e4b"]);
    act(&mut rt, view::SELECT, Action::Click);
    act(&mut rt, &option_key("ollama/voxtral:mini"), Action::Click);
    pump(&mut rt, "the refusal", |_, n| name(n, view::STATUS) == GONE);
    assert_eq!(lines(&relay_log, "settings.set").len(), 1);

    // Uninstalled: Refresh says so, and the selection shows as missing and cannot be picked.
    ollama(&dir, "ready", &[]);
    act(&mut rt, view::REFRESH, Action::Click);
    let missing = "No compatible Ollama models are installed. The selected model is unavailable. Choose Whisper or refresh the model list.";
    pump(&mut rt, "the missing model", |_, n| {
        name(n, view::STATUS) == missing
    });
    act(&mut rt, view::SELECT, Action::Click);
    let nodes = tree(&rt);
    let gone = node(&nodes, &option_key(gemma)).unwrap();
    assert!(has_state(&gone, "disabled") && chosen(&gone));
    assert!(!rt.accessibility_action(&option_key(gemma), Action::Click, None));
    assert_eq!(lines(&relay_log, "settings.set").len(), 1);
    // Escape closes the options, not Settings, and the select has focus again.
    press(&mut rt, Key::Escape);
    let nodes = tree(&rt);
    assert!(node(&nodes, "voice-model-options").is_none());
    assert!(has_state(&node(&nodes, view::SELECT).unwrap(), "focused"));

    // Ollama stopped, or too old: the desktop's words.
    for (state, says) in [
        ("offline", "Ollama is unavailable on this Mac."),
        (
            "unsupported",
            "Ollama 0.40 or later is required for dictation.",
        ),
        (
            "partial",
            "Some Ollama models could not be checked. Refresh to retry.",
        ),
    ] {
        ollama(
            &dir,
            state,
            if state == "partial" {
                &["gemma3n:e4b"]
            } else {
                &[]
            },
        );
        act(&mut rt, view::REFRESH, Action::Click);
        pump(&mut rt, state, |_, n| {
            name(n, view::STATUS).starts_with(says) && !disabled(n, view::REFRESH)
        });
    }

    // The selection is this Mac's, not an effort's: Borealis dictates with it too, with no
    // state asked for Whisper again.
    let asked = lines(&helper_log, "state").len();
    act(&mut rt, "settings-back", Action::Click);
    open(&mut rt, &borealis);
    pump(&mut rt, "the mic for Borealis", |s, n| {
        node(n, &borealis.key("dictate")).is_some() && s.mic.selection.as_deref() == Some(gemma)
    });
    assert!(
        lines(&helper_log, "state")[asked..]
            .iter()
            .all(|l| l.ends_with(gemma))
    );

    // Back to Whisper from Voice.
    open_voice(&mut rt);
    pump(&mut rt, "the list again", |_, n| !disabled(n, view::SELECT));
    act(&mut rt, view::SELECT, Action::Click);
    act(&mut rt, &option_key(WHISPER), Action::Click);
    pump(&mut rt, "Whisper saved", |s, _| {
        s.mic.selection.as_deref() == Some(WHISPER)
            && s.mic.shown() == Some(&crate::integrations::dictation::Model::Ready)
    });
    assert_eq!(
        lines(&relay_log, "settings.set"),
        [set(gemma), set(WHISPER)]
    );
    // Every global write went through `settings.set`; no effort's own settings were written.
    assert!(
        lines(&relay_log, "settings.")
            .iter()
            .all(|l| !l.starts_with("settings.unset"))
    );
    std::fs::remove_dir_all(&dir).unwrap();
}
