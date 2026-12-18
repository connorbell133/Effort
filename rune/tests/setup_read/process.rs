use super::setup_read::{Authentication, Cli, Status};
use super::setup_read_process::{Adapter, Found, find};
use crate::model::SetupHarnessKind;
use serde_json::Value;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::{Duration, Instant};

static SEQUENCE: AtomicUsize = AtomicUsize::new(0);
const FIXTURE: &str = include_str!("../../../tests/fixtures/rune/setup/helper-process.py");
const DESKTOP_ID: &str = "com.connorbell133.effort";
const SCRIPT: &str = "Resources/app/out/main/setup-read-helper.js";

struct Stage {
    folder: PathBuf,
}

impl Stage {
    fn new() -> Self {
        let folder = std::env::temp_dir().join(format!(
            "setup read {} {}",
            std::process::id(),
            SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&folder).unwrap();
        Self { folder }
    }

    fn app(&self, name: &str, identity: &str, version: &str, mode: Option<&str>) -> PathBuf {
        let apps = self.folder.join(name);
        let contents = apps.join("Effort.app/Contents");
        let runtime = contents.join("MacOS/Effort");
        fs::create_dir_all(runtime.parent().unwrap()).unwrap();
        fs::write(
            &runtime,
            "#!/bin/sh\n[ \"$ELECTRON_RUN_AS_NODE\" = 1 ] || exit 91\n[ \"$#\" = 1 ] || exit 92\nexec python3 \"$1\"\n",
        )
        .unwrap();
        fs::set_permissions(&runtime, fs::Permissions::from_mode(0o755)).unwrap();
        fs::write(
            contents.join("Info.plist"),
            format!(
                "<plist version=\"1.0\"><dict><key>CFBundleIdentifier</key><string>{identity}</string><key>CFBundleShortVersionString</key><string>{version}</string></dict></plist>"
            ),
        )
        .unwrap();
        if let Some(mode) = mode {
            let script = contents.join(SCRIPT);
            fs::create_dir_all(script.parent().unwrap()).unwrap();
            fs::write(&script, FIXTURE).unwrap();
            fs::write(script.parent().unwrap().join("mode"), mode).unwrap();
        }
        apps
    }
}

impl Drop for Stage {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.folder).unwrap();
    }
}

fn desktop(contents: &Path) -> bool {
    Command::new("/usr/bin/plutil")
        .args(["-extract", "CFBundleIdentifier", "raw", "-o", "-"])
        .arg(contents.join("Info.plist"))
        .output()
        .is_ok_and(|out| {
            out.status.success() && String::from_utf8_lossy(&out.stdout).trim() == DESKTOP_ID
        })
}

fn records(apps: &Path) -> PathBuf {
    apps.join("Effort.app/Contents")
        .join(SCRIPT)
        .parent()
        .unwrap()
        .to_path_buf()
}

fn requests(apps: &Path) -> Vec<Value> {
    fs::read_to_string(records(apps).join("requests.jsonl"))
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

fn pids(apps: &Path) -> Vec<u32> {
    serde_json::from_str(&fs::read_to_string(records(apps).join("pids.json")).unwrap()).unwrap()
}

fn has_child(apps: &Path) -> bool {
    fs::read_to_string(records(apps).join("pids.json"))
        .ok()
        .and_then(|value| serde_json::from_str::<Vec<u32>>(&value).ok())
        .is_some_and(|pids| pids.len() == 2)
}

fn assert_stopped(apps: &Path, expected: usize) {
    let pids = pids(apps);
    assert_eq!(pids.len(), expected);
    for pid in pids {
        // A just-killed descendant may briefly be a zombie awaiting its reaper.
        let status = Command::new("/bin/ps")
            .args(["-o", "stat=", "-p", &pid.to_string()])
            .output()
            .unwrap();
        let status = String::from_utf8_lossy(&status.stdout);
        assert!(
            status.trim().is_empty() || status.trim().starts_with('Z'),
            "owned fixture {pid} still running"
        );
    }
}

fn wake(send: &Sender<()>) -> impl Fn() + Send + 'static {
    let send = send.clone();
    move || {
        let _ = send.send(());
    }
}

fn until(
    adapter: &mut Adapter,
    receive: &Receiver<()>,
    now: Instant,
    condition: impl Fn(&Adapter) -> bool,
) {
    let start = Instant::now();
    loop {
        adapter.poll(now);
        if condition(adapter) {
            break;
        }
        receive
            .recv_timeout(Duration::from_secs(5).saturating_sub(start.elapsed()))
            .expect("synthetic helper did not reach its receipt");
    }
}

#[test]
fn installed_discovery_prefers_the_first_correct_desktop_and_checks_the_helper_path() {
    let stage = Stage::new();
    let foreign = stage.app("unrelated", "com.example.other", "99.0.0", Some("ready"));
    let older = stage.app("old copy", DESKTOP_ID, "0.1.0", None);
    let current = stage.app("new copy", DESKTOP_ID, "0.1.4", Some("ready"));
    assert_eq!(find(std::slice::from_ref(&foreign), desktop), Found::NoApp);
    assert_eq!(
        find(&[foreign.clone(), older, current.clone()], desktop),
        Found::NoHelper
    );
    let contents = current.join("Effort.app/Contents");
    assert_eq!(
        find(&[foreign, current], desktop),
        Found::Helper {
            runtime: contents.join("MacOS/Effort"),
            script: contents.join(SCRIPT),
        }
    );
}

#[test]
fn only_explicit_harness_read_sends_fixed_kind_and_reaps_its_process_group() {
    let stage = Stage::new();
    let apps = stage.app("harness app", DESKTOP_ID, "0.1.4", Some("harness"));
    let now = Instant::now();
    let (send, receive) = channel();
    let mut adapter = Adapter::default();
    adapter.open();
    assert!(!records(&apps).join("pids.json").exists());
    assert!(adapter.refresh_harness(
        SetupHarnessKind::Codex,
        find(std::slice::from_ref(&apps), desktop),
        now,
        wake(&send)
    ));
    until(&mut adapter, &receive, now, |a| {
        a.state().status == Status::Checked
    });
    assert_eq!(
        requests(&apps),
        vec![
            serde_json::json!({"id":1,"op":"hello","protocol":1}),
            serde_json::json!({"id":2,"op":"harness","kind":"codex","protocol":1})
        ]
    );
    assert_eq!(
        adapter.state().harness_result.as_ref().unwrap().cli,
        Cli::Ready("v1.2.3".into())
    );
    assert_eq!(
        adapter
            .state()
            .harness_result
            .as_ref()
            .unwrap()
            .authentication,
        Authentication::Unknown
    );
    assert_stopped(&apps, 2);
}

#[test]
fn metadata_only_harness_identity_starts_no_account_check_and_reaps_its_process_group() {
    let stage = Stage::new();
    let apps = stage.app(
        "identity app",
        DESKTOP_ID,
        "0.1.4",
        Some("harness-identity"),
    );
    let now = Instant::now();
    let (send, receive) = channel();
    let mut adapter = Adapter::default();
    adapter.open();
    assert!(adapter.refresh_harness_identity(
        None,
        find(std::slice::from_ref(&apps), desktop),
        now,
        wake(&send)
    ));
    until(&mut adapter, &receive, now, |a| {
        a.state().status == Status::Checked
    });
    assert_eq!(
        requests(&apps),
        vec![
            serde_json::json!({"id":1,"op":"hello","protocol":1}),
            serde_json::json!({"id":2,"op":"harness-identity","kind":"custom","protocol":1})
        ]
    );
    assert!(adapter.state().harness_result.is_none());
    assert_eq!(
        adapter
            .state()
            .harness_identity
            .as_ref()
            .unwrap()
            .commands
            .as_ref()
            .unwrap()
            .harness,
        "fixed settings"
    );
    assert_stopped(&apps, 2);
}

#[test]
fn one_explicit_read_uses_the_installed_runtime_and_cleans_up_its_group_on_success() {
    let stage = Stage::new();
    // App version is deliberately old; its actual helper's negotiated protocol decides.
    let apps = stage.app("ready app", DESKTOP_ID, "0.0.1", Some("ready"));
    let now = Instant::now();
    let (send, receive) = channel();
    let mut adapter = Adapter::default();
    assert!(!adapter.refresh(find(std::slice::from_ref(&apps), desktop), now, wake(&send)));
    adapter.open();
    assert!(!records(&apps).join("pids.json").exists());
    assert!(adapter.refresh(find(std::slice::from_ref(&apps), desktop), now, wake(&send)));
    assert!(!adapter.refresh(find(std::slice::from_ref(&apps), desktop), now, wake(&send)));
    until(&mut adapter, &receive, now, |a| {
        a.state().status == Status::Checked
    });
    assert_eq!(
        adapter.state().result.as_ref().unwrap().cli,
        Cli::Ready("v2.74.1".into())
    );
    assert_eq!(
        adapter.state().result.as_ref().unwrap().authentication,
        Authentication::Ready
    );
    let requests = requests(&apps);
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[0]["op"], "hello");
    assert_eq!(requests[1]["op"], "github");
    assert_eq!(requests[1]["protocol"], 1);
    assert_stopped(&apps, 2);
}

#[test]
fn a_present_but_incompatible_helper_is_reaped_without_an_account_read() {
    let stage = Stage::new();
    let apps = stage.app("incompatible", DESKTOP_ID, "99.0.0", Some("incompatible"));
    let now = Instant::now();
    let (send, receive) = channel();
    let mut adapter = Adapter::default();
    adapter.open();
    adapter.refresh(find(std::slice::from_ref(&apps), desktop), now, wake(&send));
    until(&mut adapter, &receive, now, |a| {
        a.state().status == Status::Incompatible
    });
    assert_eq!(requests(&apps).len(), 1);
    assert!(adapter.state().result.is_none());
    assert_stopped(&apps, 1);
}

#[test]
fn handshake_and_read_deadlines_reap_the_exact_helper_and_its_waiting_command() {
    let stage = Stage::new();
    let now = Instant::now();
    for (mode, budget) in [("hang-hello", 5), ("hang-read", 30)] {
        let apps = stage.app(mode, DESKTOP_ID, "0.1.4", Some(mode));
        let (send, receive) = channel();
        let mut adapter = Adapter::default();
        adapter.open();
        adapter.refresh(find(std::slice::from_ref(&apps), desktop), now, wake(&send));
        until(&mut adapter, &receive, now, |a| {
            a.state().deadline() == Some(now + Duration::from_secs(budget)) && has_child(&apps)
        });
        let deadline = adapter.state().deadline().unwrap();
        assert!(adapter.poll(deadline));
        assert_eq!(adapter.state().status, Status::TimedOut);
        assert!(adapter.state().result.is_none());
        assert_stopped(&apps, 2);
    }
}

#[test]
fn closing_and_reopening_discards_the_old_process_and_stale_marked_reply() {
    let stage = Stage::new();
    let first = stage.app("first", DESKTOP_ID, "0.1.4", Some("hang-read"));
    let second = stage.app("second", DESKTOP_ID, "0.1.4", Some("stale"));
    let now = Instant::now();
    let (send, receive) = channel();
    let mut adapter = Adapter::default();
    adapter.open();
    adapter.refresh(
        find(std::slice::from_ref(&first), desktop),
        now,
        wake(&send),
    );
    until(&mut adapter, &receive, now, |a| {
        a.state().deadline() == Some(now + Duration::from_secs(30)) && has_child(&first)
    });
    adapter.close();
    assert_stopped(&first, 2);
    adapter.open();
    assert_eq!(adapter.state().status, Status::Idle);
    assert!(adapter.state().result.is_none());
    adapter.refresh(
        find(std::slice::from_ref(&second), desktop),
        now,
        wake(&send),
    );
    until(&mut adapter, &receive, now, |a| {
        a.state().status == Status::Checked
    });
    assert_eq!(requests(&second)[1]["id"], 4);
    assert_eq!(
        adapter.state().result.as_ref().unwrap().authentication,
        Authentication::Ready
    );
    assert_stopped(&second, 2);
}

#[test]
fn missing_spawn_failure_and_eof_settle_without_a_successful_result() {
    let stage = Stage::new();
    let apps = stage.app("exit", DESKTOP_ID, "0.1.4", Some("exit"));
    let now = Instant::now();
    let (send, receive) = channel();
    let mut adapter = Adapter::default();
    adapter.open();
    adapter.refresh(Found::NoHelper, now, wake(&send));
    assert_eq!(adapter.state().status, Status::Unavailable);
    adapter.refresh(
        Found::Helper {
            runtime: stage.folder.join("missing"),
            script: records(&apps).join("setup-read-helper.js"),
        },
        now,
        wake(&send),
    );
    assert_eq!(adapter.state().status, Status::Unavailable);
    adapter.refresh(find(std::slice::from_ref(&apps), desktop), now, wake(&send));
    until(&mut adapter, &receive, now, |a| {
        a.state().status == Status::Unavailable
    });
    assert_eq!(requests(&apps).len(), 1);
    assert!(adapter.state().result.is_none());
    assert_stopped(&apps, 1);
}

#[test]
fn dropping_an_adapter_with_an_active_helper_also_reaps_its_group() {
    let stage = Stage::new();
    let apps = stage.app("drop", DESKTOP_ID, "0.1.4", Some("hang-read"));
    let now = Instant::now();
    let (send, receive) = channel();
    let mut adapter = Adapter::default();
    adapter.open();
    adapter.refresh(find(std::slice::from_ref(&apps), desktop), now, wake(&send));
    until(&mut adapter, &receive, now, |a| {
        a.state().deadline() == Some(now + Duration::from_secs(30)) && has_child(&apps)
    });
    drop(adapter);
    assert_stopped(&apps, 2);
}
