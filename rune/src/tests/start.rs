//! A window's first minutes: an engine that is missing, old or slow, and the project it returns to.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use rune::Runtime;
use rune::a11y::Action;
use serde_json::{Value, json};

use super::{act, node, pump, read, tree};
use crate::Shell;
use crate::model::{ProjectRef, Selection, Target};

/// Greets with `greeting` (nothing when it is empty), then answers from the JSON file `$1`, by operation and effort.
/// An operation the file does not name is not answered.
const RELAY: &str = r#"
import json, sys, time
replies = json.load(open(sys.argv[1]))
print(json.dumps(replies.get("greeting", {"version": 1, "engine": "typescript", "link": "up"})), flush=True)
for line in sys.stdin:
    request = json.loads(line)
    op = request["op"]
    if op == "ping":
        result = {"runtime": "typescript", "protocol": {"version": 1,
            "operations": ["portfolio", "board", "transcript.slice", "screen"]}}
    else:
        name = f'{op} {request.get("params", {}).get("effort")}'
        if name not in replies and op not in replies:
            continue
        result = replies.get(name, replies.get(op))
    print(json.dumps({"version": 1, "id": request["id"], "result": result}), flush=True)
"#;

pub(super) struct Dir(PathBuf);

impl Dir {
    pub(super) fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("rune-start-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn relay(&self, replies: Value) -> Vec<String> {
        let path = self.0.join("replies.json");
        std::fs::write(&path, replies.to_string()).unwrap();
        ["python3", "-c", RELAY, path.to_str().unwrap()]
            .map(String::from)
            .to_vec()
    }

    /// An engine that is not there.
    fn uninstalled(&self) -> Vec<String> {
        vec![self.0.join("missing").to_string_lossy().into_owned()]
    }

    /// The path of an engine executable that relays `replies`.
    fn install(&self, replies: Value) -> String {
        use std::os::unix::fs::PermissionsExt;
        let relay = self.relay(replies);
        let (engine, dir) = (self.0.join("engine"), self.0.display());
        std::fs::write(self.0.join("relay.py"), &relay[2]).unwrap();
        let script = format!("#!/bin/sh\nexec python3 '{dir}/relay.py' '{dir}/replies.json'\n");
        std::fs::write(&engine, script).unwrap();
        std::fs::set_permissions(&engine, std::fs::Permissions::from_mode(0o755)).unwrap();
        engine.to_string_lossy().into_owned()
    }

    pub(super) fn state(&self) -> PathBuf {
        self.0.join("state")
    }
}

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub(super) fn launch(local: Vec<String>, state: &Path) -> Runtime<Shell> {
    let mut rt = super::window_sized((1280.0, 800.0));
    let state = state.to_owned();
    rt.update(move |s, _| {
        s.connect_in(vec![("local".into(), local)], Arc::new(|| {}), state);
    });
    rt.frame(0.0);
    rt
}

fn project_key(root: &str) -> String {
    json!(["local", root]).to_string()
}

fn listed(name: &str, root: Option<&str>, asks: usize) -> Value {
    let inbox: Vec<_> = (0..asks)
        .map(|i| {
            json!({"id": format!("q{i}"), "kind": "ask", "block": "block:a", "title": "ASK",
                "text": "Which?", "generation": "1", "actionable": true})
        })
        .collect();
    json!({"name": name, "effort": true, "live": true, "session": name, "inbox": inbox,
        "projectKey": root.map(project_key),
        "projectName": root.map(|root| root.rsplit('/').next().unwrap())})
}

pub(super) fn says(rt: &Runtime<Shell>, key: &str) -> String {
    let node = node(&tree(rt), key).unwrap_or_else(|| panic!("{key} is not drawn"));
    let text = |k: &str| node[k].as_str().unwrap_or("").to_owned();
    format!("{} — {}", text("name"), text("description"))
}

pub(super) fn has(rt: &Runtime<Shell>, key: &str) -> bool {
    node(&tree(rt), key).is_some()
}

#[test]
fn a_missing_engine_is_explained_and_retry_finds_the_one_installed_since() {
    // Which Effort is installed is read from the environment, so the test runs in a process with
    // its own: never this Mac's engine.
    let dir = Dir::new("missing");
    let Some(engine) = std::env::var("RUNE_TEST_INSTALLED").ok() else {
        let engine = dir.install(json!({"portfolio": [listed("Atlas", None, 0)]}));
        let name =
            "tests::start::a_missing_engine_is_explained_and_retry_finds_the_one_installed_since";
        let run = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", name])
            .env("RUNE_TEST_INSTALLED", &engine)
            .env("REX_EFFORT_ENGINE_EXECUTABLE", &engine)
            .output()
            .unwrap();
        let said = String::from_utf8_lossy(&run.stdout);
        assert!(run.status.success() && said.contains("1 passed"), "{said}");
        return;
    };
    let mut rt = launch(dir.uninstalled(), &dir.state());
    pump(&mut rt, "why nothing is listed", |n| {
        node(n, "sessions-error:local").is_some()
    });
    for key in ["sessions-error:local", "engine-error"] {
        let said = says(&rt, key);
        assert!(said.contains("not found on This Mac"), "{said}");
        assert!(said.contains("Install or update Effort"), "{said}");
    }
    assert!(!has(&rt, "conversation-empty") && !has(&rt, "sidebar-note"));

    // Its own attempts only ever start the engine it was launched with, which stays missing: what
    // connects below is Retry, looking for the installed one again.
    let helpers = |rt: &mut Runtime<Shell>| {
        read(rt, |s| {
            let a = Target::worker("local", "Atlas", "block:a");
            let terminal = s.terminal.core.helper.as_ref();
            (
                terminal.and_then(|helper| helper.owner.clone()),
                s.open_rex.refusal(&s.nav, &a)
                    != Some("The local Open in Rex helper is unavailable."),
            )
        })
    };
    assert_eq!(helpers(&mut rt), (None, false));
    rt.update(|s, _| s.live.as_mut().unwrap().installed = Some(Arc::new(|| {})));
    act(&mut rt, "engine-retry", Action::Click);
    assert!(!has(&rt, "engine-error"), "it is connecting again");
    let owner = [engine.as_str(), "serve", "--connect"].map(String::from);
    assert_eq!(helpers(&mut rt), (Some(owner.to_vec()), true));
    pump(&mut rt, "the effort", |n| {
        node(n, "conversation-start").is_some()
    });
    assert!(read(&mut rt, |s| s.nav.session("local", "Atlas").is_some()));
    assert!(!has(&rt, "sessions-error:local"));
}

#[test]
fn an_engine_on_its_way_is_loading_and_not_an_error() {
    let dir = Dir::new("starting");
    let rt = launch(vec!["cat".into()], &dir.state());
    assert!(!has(&rt, "sessions-error:local") && !has(&rt, "engine-error"));
    assert!(says(&rt, "sidebar-note").contains("Connecting to Effort"));
    assert!(says(&rt, "conversation-empty").contains("Connecting to Effort"));
}

#[test]
fn an_older_engine_and_one_that_cannot_start_say_what_to_do() {
    let dir = Dir::new("old");
    let relay = dir.relay(json!({"greeting": {"version": 2, "engine": "python", "link": "up"}}));
    let mut rt = launch(relay, &dir.state());
    pump(&mut rt, "the old engine", |n| {
        node(n, "engine-error").is_some()
    });
    for key in ["sessions-error:local", "engine-error"] {
        let said = says(&rt, key);
        assert!(said.contains("another version"), "{said}");
        assert!(said.contains("Install or update Effort"), "{said}");
    }
    // The old relay is still connected. Retry has to replace it.
    dir.relay(json!({"portfolio": [listed("Atlas", None, 0)]}));
    act(&mut rt, "sessions-retry:local", Action::Click);
    pump(&mut rt, "the updated engine", |n| {
        node(n, "engine-error").is_none() && node(n, "conversation-start").is_some()
    });

    for (code, said) in [
        (75, "still holds its lock"),
        (78, "another version"),
        (3, "ended before it answered"),
    ] {
        let dir = Dir::new(&format!("exit-{code}"));
        let relay = ["sh", "-c", &format!("exit {code}")].map(String::from);
        let mut rt = launch(relay.to_vec(), &dir.state());
        pump(&mut rt, "why it ended", |n| {
            node(n, "engine-error").is_some()
        });
        assert!(says(&rt, "engine-error").contains(said), "{code}");
        assert!(has(&rt, "sessions-retry:local"));
    }
}

#[test]
fn rex_being_down_shows_on_a_window_with_nothing_listed() {
    let dir = Dir::new("rex");
    let relay =
        dir.relay(json!({"greeting": {"version": 1, "engine": "typescript", "link": "down"}}));
    let mut rt = launch(relay, &dir.state());
    pump(&mut rt, "Rex down", |n| node(n, "engine-error").is_some());
    assert!(says(&rt, "engine-error").contains("Open Rex"));
    assert!(says(&rt, "sessions-error:local").contains("Open Rex"));
}

/// Runs the poll that saves the sidebar, as the app does after every handler.
fn save(rt: &mut Runtime<Shell>) {
    rt.update(|s, _| s.save_sidebar_view());
}

#[test]
fn a_relaunch_returns_to_the_last_project_and_a_gone_one_falls_back() {
    let dir = Dir::new("scope");
    let both = json!({"portfolio": [
        listed("Atlas", Some("/w/app"), 0),
        listed("Borealis", Some("/w/site"), 2),
        listed("Loose", None, 1),
    ]});
    let mut rt = launch(dir.relay(both.clone()), &dir.state());
    pump(&mut rt, "the projects", |n| {
        node(n, "conversation-start").is_some()
    });
    assert!(says(&rt, "conversation-start").contains("Choose a project"));
    assert!(says(&rt, "project-scope").contains("Current: Choose a project."));
    assert!(!has(&rt, "session:local:Atlas"));

    act(&mut rt, "start-choose-project", Action::Click);
    let site = ProjectRef::from_key("local", &project_key("/w/site")).unwrap();
    let app = ProjectRef::from_key("local", &project_key("/w/app")).unwrap();
    let option = |project: &ProjectRef| format!("project-open:{}", project.key());
    // What waits for the person shows before a project is chosen.
    let waiting = Target::session("local", &project_key("/w/site")).key("needs-you");
    assert!(says(&rt, &waiting).contains("2 needs you"));
    assert!(says(&rt, &option(&site)).contains("2 needs you."));
    assert!(says(&rt, "sidebar-scope-other").contains("1 needs you."));
    assert!(!says(&rt, &option(&app)).contains("needs you"));
    act(&mut rt, &option(&site), Action::Click);
    save(&mut rt);
    drop(rt);

    let mut rt = launch(dir.relay(both), &dir.state());
    assert!(
        says(&rt, "project-scope").contains("site"),
        "named before its host answers"
    );
    pump(&mut rt, "its effort", |n| {
        node(n, "session:local:Borealis").is_some()
    });
    assert!(!has(&rt, "session:local:Atlas"));
    assert!(says(&rt, "conversation-empty").contains("Select a session"));
    // A link or a notification shows what it opened, not the last launch's project.
    rt.update(|s, tx| s.go(Selection::Open(Target::session("local", "Atlas")), tx));
    rt.frame(0.0);
    assert!(has(&rt, "session:local:Atlas"));
    drop(rt);

    let only = json!({"portfolio": [listed("Atlas", Some("/w/app"), 0)]});
    let mut saved: Value =
        serde_json::from_slice(&std::fs::read(dir.state().join("sidebar.json")).unwrap()).unwrap();
    assert_eq!(
        saved["view"]["scope"],
        json!(["local", project_key("/w/app")]),
        "what was opened is the next launch's project"
    );
    saved["view"]["scope"] = json!(["local", project_key("/w/site")]);
    std::fs::write(dir.state().join("sidebar.json"), saved.to_string()).unwrap();
    let mut rt = launch(dir.relay(only), &dir.state());
    pump(&mut rt, "that the project has gone", |n| {
        node(n, "conversation-start").is_some()
    });
    assert!(says(&rt, "project-scope").contains("Current: Choose a project."));
    drop(rt);

    // A damaged value is no scope.
    saved["view"]["scope"] = json!([7]);
    std::fs::write(dir.state().join("sidebar.json"), saved.to_string()).unwrap();
    let mut rt = launch(dir.uninstalled(), &dir.state());
    assert_eq!(read(&mut rt, |s| s.sidebar.scope.clone()), None);
}

#[test]
fn other_sessions_picked_again_after_a_relaunch_replaces_the_open_efforts_project() {
    let dir = Dir::new("other");
    std::fs::create_dir_all(dir.state()).unwrap();
    let relay = dir.relay(json!({"portfolio": [
        listed("Atlas", Some("/w/app"), 0),
        listed("Loose", None, 0),
    ]}));
    let mut rt = launch(relay.clone(), &dir.state());
    pump(&mut rt, "the projects", |n| {
        node(n, "conversation-start").is_some()
    });
    act(&mut rt, "start-choose-project", Action::Click);
    act(&mut rt, "sidebar-scope-other", Action::Click);
    save(&mut rt);
    drop(rt);

    let mut rt = launch(relay, &dir.state());
    pump(&mut rt, "the unassigned session", |n| {
        node(n, "session:local:Loose").is_some()
    });
    rt.update(|s, tx| s.go(Selection::Open(Target::session("local", "Atlas")), tx));
    rt.frame(0.0);
    assert!(says(&rt, "project-scope").contains("Current: app"));
    assert!(!has(&rt, "session:local:Loose"));

    act(&mut rt, "project-scope", Action::Click);
    act(&mut rt, "sidebar-scope-other", Action::Click);
    assert!(says(&rt, "project-scope").contains("Current: Other sessions"));
    assert!(has(&rt, "session:local:Loose"));
    assert!(!has(&rt, "session:local:Atlas"));
}

#[test]
fn a_link_opened_before_the_list_arrives_shows_its_own_project() {
    let dir = Dir::new("link");
    std::fs::create_dir_all(dir.state()).unwrap();
    let saved = json!({"view": {"scope": ["local", project_key("/w/site")]}});
    std::fs::write(dir.state().join("sidebar.json"), saved.to_string()).unwrap();
    let relay = dir.relay(json!({"portfolio": [
        listed("Atlas", Some("/w/app"), 0),
        listed("Borealis", Some("/w/site"), 0),
    ]}));
    let mut rt = launch(relay, &dir.state());
    rt.update(|s, tx| s.open(Target::session("local", "Atlas"), tx));
    pump(&mut rt, "the linked effort's row", |n| {
        node(n, "session:local:Atlas").is_some()
    });
    assert!(!has(&rt, "session:local:Borealis"));
}

#[test]
fn a_window_with_no_projects_offers_to_add_one() {
    let dir = Dir::new("none");
    let mut rt = launch(dir.relay(json!({})), &dir.state());
    pump(&mut rt, "that the list is read", |n| {
        node(n, "sidebar-note").is_some_and(|n| n["name"] == "Loading projects…")
    });
    drop(rt);
    let mut rt = launch(dir.relay(json!({"portfolio": []})), &dir.state());
    pump(&mut rt, "no projects", |n| {
        node(n, "conversation-start").is_some()
    });
    assert!(says(&rt, "conversation-start").contains("No projects yet"));
    assert!(says(&rt, "sidebar-note").contains("No projects yet"));
    act(&mut rt, "start-add-project", Action::Click);
    assert_eq!(
        read(&mut rt, |s| s.nav.selection.clone()),
        Selection::AddProject
    );
}
