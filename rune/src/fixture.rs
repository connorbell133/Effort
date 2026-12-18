//! Decodes the portable navigation trace (`tests/fixtures/rune/navigation/`) into the model.
//! The fixture is compiled in and versioned, so a malformed one is a build defect and panics.

use std::collections::HashMap;

use serde_json::Value;

use crate::model::{HostState, Navigator, Session, SessionKind, Target, Worker};

pub const NAVIGATION: &str =
    include_str!("../../tests/fixtures/rune/navigation/worker-navigation.json");

pub fn trace() -> Value {
    let trace: Value = serde_json::from_str(NAVIGATION).expect("navigation fixture is JSON");
    assert_eq!(
        trace["version"], 1,
        "unsupported navigation fixture version"
    );
    trace
}

/// The hosts and sessions the trace starts from, with nothing open.
pub fn navigator(trace: &Value) -> Navigator {
    let hosts = array(&trace["hosts"])
        .map(|host| {
            let state = match str(&host["state"]) {
                "available" => HostState::Available,
                "unavailable" => HostState::Unavailable,
                other => panic!("unknown host state {other}"),
            };
            (str(&host["id"]).to_owned(), state)
        })
        .collect();
    let sessions = array(&trace["sessions"])
        .map(|session| Session {
            host: str(&session["host"]).into(),
            id: str(&session["id"]).into(),
            name: str(&session["name"]).into(),
            label: None,
            kind: match str(&session["kind"]) {
                "effort" => SessionKind::Effort,
                "session" => SessionKind::Plain,
                other => panic!("unknown session kind {other}"),
            },
            workers: array(&session["workers"]).map(worker).collect(),
            inbox: vec![],
        })
        .collect();
    Navigator::new(hosts, sessions)
}

pub fn worker(value: &Value) -> Worker {
    Worker {
        id: str(&value["id"]).into(),
        name: str(&value["name"]).into(),
        state: str(&value["state"]).into(),
        accepted: false,
        unfinished: false,
        since: None,
        output: array(&value["output"])
            .map(|line| str(line).into())
            .collect(),
        ..Worker::default()
    }
}

/// A `{host, session, worker}` object; `null` is `None`.
pub fn target(value: &Value) -> Option<Target> {
    if value.is_null() {
        return None;
    }
    Some(Target {
        host: str(&value["host"]).into(),
        session: str(&value["session"]).into(),
        worker: value["worker"].as_str().map(Into::into),
    })
}

pub fn array(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().expect("fixture array").iter()
}

pub fn str(value: &Value) -> &str {
    value.as_str().expect("fixture string")
}

/// Applies `action` if it is a board observation (`insert-worker`, `append-output`) and
/// reports whether it was one. User actions are left to the caller, which drives the UI.
pub fn observe(nav: &mut Navigator, action: &Value) -> bool {
    match str(&action["type"]) {
        "insert-worker" => nav.insert_worker(
            str(&action["host"]),
            str(&action["session"]),
            action["before"].as_str(),
            worker(&action["worker"]),
        ),
        "append-output" => {
            let target = target(&action["target"]).expect("append-output names a worker");
            nav.append_output(&target, str(&action["text"]));
        }
        _ => return false,
    }
    true
}

/// Demonstration metadata the renderer's fixture adapter gives a worker (harness, checkout and
/// model), shown as Effort shows it.
#[derive(Clone, Debug, PartialEq)]
pub struct Presentation {
    /// The harness kind, e.g. `claude`.
    pub harness: String,
    pub checkout_path: String,
    pub checkout_branch: Option<String>,
    pub checkout_role: Option<String>,
    pub model: String,
    pub effort: Option<String>,
}

/// The renderer's fixture adapter (the evidence's `capture-react-parity-source.mjs`) gives every
/// block the desktop sample's first block (`packages/ui/src/shared/fixtures.ts`): Claude Code,
/// the `/demo` checkout as its writer, and the `fixtures.models` Default model at medium effort.
/// Here it is kept to exactly the workers the trace names (its sessions' and the ones its steps
/// insert), so a live target never shows these demonstration values.
pub fn presentation(trace: &Value) -> HashMap<Target, Presentation> {
    let shown = Presentation {
        harness: "claude".into(),
        checkout_path: "/demo".into(),
        checkout_branch: None,
        checkout_role: Some("writer".into()),
        model: "Default".into(),
        effort: Some("medium".into()),
    };
    let listed = array(&trace["sessions"]).flat_map(|session| {
        array(&session["workers"])
            .map(move |w| Target::worker(str(&session["host"]), str(&session["id"]), str(&w["id"])))
    });
    let inserted = array(&trace["steps"])
        .map(|step| &step["action"])
        .filter(|action| action["type"] == "insert-worker")
        .map(|action| {
            Target::worker(
                str(&action["host"]),
                str(&action["session"]),
                str(&action["worker"]["id"]),
            )
        });
    listed
        .chain(inserted)
        .map(|target| (target, shown.clone()))
        .collect()
}
