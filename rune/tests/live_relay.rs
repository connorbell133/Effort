//! Live check against an installed relay: one existing worker, then an engine restart.
//! Ignored by default. Use a disposable session and a private `REX_EFFORT_HOME` and
//! `REX_EFFORT_STATE`, because it kills the owner that `RUNE_LIVE_OWNER_SOCKET` names:
//!
//! RUNE_LIVE_EFFORT=… RUNE_LIVE_BLOCK=block:… RUNE_LIVE_OWNER_SOCKET=$REX_EFFORT_STATE/serve.sock \
//!   cargo test --locked --test live_relay -- --ignored --nocapture

#![allow(dead_code)]

#[path = "../src/engine/mod.rs"]
mod engine;
#[path = "../src/model.rs"]
mod model;

use std::time::{Duration, Instant};

use engine::transport::{Client, installed_relay};
use engine::{HostStatus, Update};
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
                Update::Workers { workers, .. } => {
                    worker = workers.into_iter().find(|w| w.id == block);
                }
                Update::Transcript {
                    target,
                    messages: m,
                } => {
                    assert_eq!(target.worker.as_deref(), Some(block));
                    messages = Some(m);
                }
                Update::Failed { read, code, .. } => eprintln!("failed {read:?}: {code}"),
                Update::Sessions { .. } => {}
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

#[test]
#[ignore = "needs a live worker and a private Effort owner"]
fn reads_one_live_worker_and_recovers_from_an_engine_restart() {
    let block = var("RUNE_LIVE_BLOCK");
    let mut client = Client::connect(vec![("local".into(), installed_relay())], || {});
    client.select(Target::worker("local", &var("RUNE_LIVE_EFFORT"), &block));
    let before = read_worker(&mut client, &block);
    println!("before {before}");

    let listener = std::process::Command::new("lsof")
        .args(["-t", &var("RUNE_LIVE_OWNER_SOCKET")])
        .output()
        .unwrap();
    let owner: u32 = String::from_utf8_lossy(&listener.stdout)
        .trim()
        .parse()
        .expect("exactly one process on the owner socket");
    let killed = std::process::Command::new("kill")
        .arg(owner.to_string())
        .status()
        .unwrap();
    assert!(killed.success());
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
    let after = read_worker(&mut client, &block);
    println!("after  {after}");
    assert_eq!(after, before);
}
