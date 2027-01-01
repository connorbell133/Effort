//! Live check against an installed engine: one existing worker, then an engine restart.
//! Ignored by default. The test starts both owners itself and stops only those processes; its
//! relay is attach-only. Point `REX_EFFORT_HOME` and `REX_EFFORT_STATE` at a private stage with
//! no owner running, and `RUNE_LIVE_ENGINE` at the installed `rex-effort-engine`:
//!
//! RUNE_LIVE_ENGINE=… RUNE_LIVE_EFFORT=… RUNE_LIVE_BLOCK=block:… \
//!   cargo test --locked --test live_relay -- --ignored --nocapture

#![allow(dead_code)]

#[path = "../src/engine/mod.rs"]
mod engine;
#[path = "../src/model.rs"]
mod model;

use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use engine::transport::Client;
use engine::{HostStatus, Rows, Update};
use model::Target;
use serde_json::{Value, json};

fn var(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("set {name}"))
}

/// Reads until the worker's row and conversation have both arrived after `Ready`.
fn read_worker(client: &mut Client, block: &str) -> Value {
    let deadline = Instant::now() + Duration::from_secs(60);
    let (mut ready, mut worker, mut messages) = (false, None, None);
    loop {
        assert!(
            Instant::now() < deadline,
            "no view: {worker:?} {messages:?}"
        );
        for update in client.wait(Duration::from_secs(5)).unwrap_or_default() {
            match update {
                Update::Host { status, .. } => ready = status == HostStatus::Ready,
                Update::Workers {
                    rows: Rows { workers, .. },
                    ..
                } => {
                    worker = workers.into_iter().find(|w| w.id == block);
                }
                Update::Transcript {
                    target,
                    messages: m,
                    ..
                } => {
                    assert_eq!(target.worker.as_deref(), Some(block));
                    messages = Some(m);
                }
                Update::Failed { read, code, .. } => eprintln!("failed {read:?}: {code}"),
                Update::Session { .. }
                | Update::Sessions { .. }
                | Update::Screen { .. }
                | Update::Live { .. }
                | Update::Preview { .. }
                | Update::RetireBatchBoard { .. }
                | Update::BurstProfiles { .. }
                | Update::BurstChecked { .. }
                | Update::Archived { .. }
                | Update::ArchiveTranscript { .. }
                | Update::ArchiveReport { .. }
                | Update::Diff { .. }
                | Update::Submissions
                | Update::Config { .. }
                | Update::ConfigChanged { .. }
                | Update::ConnectionInventory(_)
                | Update::PeerSetupReply { .. }
                | Update::ConnectionReply { .. }
                | Update::Connection { .. }
                | Update::PeerTopology { .. }
                | Update::FileLookup { .. }
                | Update::LiveFile { .. }
                | Update::BurstCheckSaid { .. }
                | Update::ComposerCommands { .. }
                | Update::OwnerFound
                | Update::ComposerModels { .. } => {}
            }
        }
        if let (true, Some(w), Some(m)) = (ready, &worker, &messages) {
            return json!({
                "host": "local", "block": w.id, "name": w.name, "state": w.state,
                "messages": m.iter().map(|m| json!([m.id, m.role, m.text])).collect::<Vec<_>>(),
            });
        }
    }
}

/// An owner this test started, so the only one it may stop.
struct Owner(Child);

impl Owner {
    fn start(engine: &str) -> Self {
        let child = Command::new(engine)
            .args(["serve", "--daemon"])
            .stdin(Stdio::null())
            .spawn()
            .expect("start the private owner");
        Self(child)
    }

    fn assert_running(&mut self) {
        let exited = self.0.try_wait().unwrap();
        assert!(
            exited.is_none(),
            "this test's owner is not the one serving: {exited:?}"
        );
    }
}

impl Drop for Owner {
    fn drop(&mut self) {
        // TERM lets the owner release its socket. The pid is ours until `wait` reaps it.
        let _ = Command::new("kill").arg(self.0.id().to_string()).status();
        let _ = self.0.wait();
    }
}

/// Refuses to run against the Effort state a person uses.
fn assert_private_state() {
    let state = std::fs::canonicalize(var("REX_EFFORT_STATE")).expect("REX_EFFORT_STATE exists");
    let usual = std::path::Path::new(&var("HOME")).join(".local/state/rex-effort");
    assert_ne!(Some(&state), std::fs::canonicalize(usual).ok().as_ref());
    assert!(
        std::os::unix::net::UnixStream::connect(state.join("serve.sock")).is_err(),
        "an owner is already serving this stage"
    );
}

#[test]
#[ignore = "needs a live worker and a private Effort stage"]
fn reads_one_live_worker_and_recovers_from_an_engine_restart() {
    assert_private_state();
    let (engine, block) = (var("RUNE_LIVE_ENGINE"), var("RUNE_LIVE_BLOCK"));
    let mut owner = Owner::start(&engine);
    let relay = [engine.as_str(), "serve", "--connect-only"].map(String::from);
    let mut client = Client::connect(vec![("local".into(), relay.to_vec())], || {});
    client.select(Target::worker("local", &var("RUNE_LIVE_EFFORT"), &block));
    let before = read_worker(&mut client, &block);
    println!("before {before}");

    owner.assert_running();
    drop(owner);
    let deadline = Instant::now() + Duration::from_secs(60);
    'lost: loop {
        assert!(
            Instant::now() < deadline,
            "the client never saw the owner go"
        );
        for update in client.wait(Duration::from_secs(5)).unwrap_or_default() {
            if matches!(update, Update::Host { status, .. } if status == HostStatus::Disconnected) {
                break 'lost;
            }
        }
    }
    let mut owner = Owner::start(&engine);
    let after = read_worker(&mut client, &block);
    println!("after  {after}");
    owner.assert_running();
    assert_eq!(after, before);
}
