// Compiles the standalone contract while the Setup UI is awaiting integration.
#![allow(dead_code)]
#[path = "../src/model.rs"]
mod model;
#[path = "setup_read/process.rs"]
mod process_tests;
#[path = "../src/integrations/setup_read.rs"]
mod setup_read;
#[path = "../src/integrations/setup_read_process.rs"]
mod setup_read_process;

use model::SetupHarnessKind;
use serde_json::{Value, json};
use setup_read::{Authentication, Cli, GithubReadiness, ReadState, Status};
use std::time::{Duration, Instant};

fn fixtures() -> Value {
    serde_json::from_str(include_str!(
        "../../tests/fixtures/rune/setup/github-read-v1.json"
    ))
    .unwrap()
}

fn frame(value: &Value) -> String {
    format!("@effort-setup {value}\n")
}

fn request(frame: String) -> Value {
    serde_json::from_str(&frame).unwrap()
}

fn hello(id: u64) -> String {
    frame(&json!({"id": id, "ok": {"protocol": 1, "ops": ["hello", "github"]}}))
}

fn ready(id: u64) -> String {
    frame(&json!({"id": id, "ok": {
        "cli": {"state": "ready", "version": "v2.74.1"},
        "authentication": "ready"
    }}))
}

fn start_read(state: &mut ReadState, now: Instant) {
    let first = request(state.refresh(now).unwrap());
    assert_eq!(first["op"], "hello");
    let second = request(
        state
            .receive(now, &hello(first["id"].as_u64().unwrap()))
            .unwrap(),
    );
    assert_eq!(second["op"], "github");
}

#[test]
fn harness_capability_is_negotiated_separately_and_only_accepts_the_exact_kind() {
    let now = Instant::now();
    let mut state = ReadState::default();
    state.open();
    let first = request(
        state
            .refresh_harness(SetupHarnessKind::Claude, now)
            .unwrap(),
    );
    assert_eq!(first, json!({"id":1,"op":"hello","protocol":1}));
    assert!(state.receive(now, &hello(1)).is_none());
    assert_eq!(state.status, Status::Incompatible);
    assert!(state.harness_result.is_none());
    state.refresh_harness(SetupHarnessKind::Codex, now).unwrap();
    let second = state
        .receive(
            now,
            &frame(&json!({"id":2,"ok":{"protocol":1,"ops":["hello","github","harness"]}})),
        )
        .unwrap();
    assert_eq!(
        request(second),
        json!({"id":3,"op":"harness","kind":"codex","protocol":1})
    );
    state.receive(now, &frame(&json!({"id":3,"ok":{"kind":"claude","cli":{"state":"ready","version":"v1.2.3"},"authentication":"ready"}})));
    assert_eq!(state.status, Status::Unavailable);
    assert!(state.harness_result.is_none());
    state.refresh_harness(SetupHarnessKind::Codex, now).unwrap();
    state
        .receive(
            now,
            &frame(&json!({"id":4,"ok":{"protocol":1,"ops":["hello","harness"]}})),
        )
        .unwrap();
    let answer = json!({"id":5,"ok":{"kind":"codex","cli":{"state":"ready","version":"v1.2.3"},"authentication":"unknown","commands":{"harness":"fixed install","authentication":"fixed auth","skills":"fixed skills"}}});
    state.receive(now, &frame(&answer));
    let readiness = state.harness_result.unwrap();
    assert_eq!(state.status, Status::Checked);
    assert_eq!(readiness.kind, SetupHarnessKind::Codex);
    assert_eq!(readiness.cli, Cli::Ready("v1.2.3".into()));
    assert_eq!(readiness.authentication, Authentication::Unknown);
    assert_eq!(
        readiness.commands.unwrap().skills.as_deref(),
        Some("fixed skills")
    );
    assert!(state.result.is_none());
}

#[test]
fn identity_only_is_an_independent_capability_and_custom_has_no_auth_or_skill_commands() {
    let now = Instant::now();
    let mut state = ReadState::default();
    state.open();
    state.refresh_harness_identity(None, now).unwrap();
    assert!(
        state
            .receive(
                now,
                &frame(&json!({"id":1,"ok":{"protocol":1,"ops":["hello","harness"]}}))
            )
            .is_none()
    );
    assert_eq!(state.status, Status::Incompatible);
    state.refresh_harness_identity(None, now).unwrap();
    let second = state
        .receive(
            now,
            &frame(&json!({"id":2,"ok":{"protocol":1,"ops":["hello","harness-identity"]}})),
        )
        .unwrap();
    assert_eq!(
        request(second),
        json!({"id":3,"op":"harness-identity","kind":"custom","protocol":1})
    );
    assert_eq!(state.deadline(), Some(now + Duration::from_secs(5)));
    state.receive(
        now,
        &frame(&json!({"id":3,"ok":{"kind":"custom","commands":{"harness":"fixed settings"}}})),
    );
    assert_eq!(state.status, Status::Checked);
    let identity = state.harness_identity.unwrap();
    assert_eq!(identity.kind, None);
    let commands = identity.commands.unwrap();
    assert_eq!(commands.harness, "fixed settings");
    assert_eq!(commands.authentication, None);
    assert_eq!(commands.skills, None);
    assert!(state.harness_result.is_none());
    assert!(state.result.is_none());
}

#[test]
fn fixture_contract_negotiates_and_projects_each_result() {
    let fixture = fixtures();
    let now = Instant::now();
    let cases = [
        ("ready", Cli::Ready("v2.74.1".into()), Authentication::Ready),
        (
            "attention",
            Cli::Ready("v2.74.1".into()),
            Authentication::Attention,
        ),
        ("missing", Cli::Missing, Authentication::Unknown),
        ("unknown", Cli::Unknown, Authentication::Unknown),
    ];
    for (name, cli, authentication) in cases {
        let mut state = ReadState::default();
        assert!(state.refresh(now).is_none());
        state.open();
        assert_eq!(state.status, Status::Idle);
        assert!(state.deadline().is_none());
        assert_eq!(
            request(state.refresh(now).unwrap()),
            fixture["hello"]["request"]
        );
        assert!(state.refresh(now).is_none());
        assert_eq!(
            request(
                state
                    .receive(now, &frame(&fixture["hello"]["reply"]))
                    .unwrap()
            ),
            fixture["github"]["request"]
        );
        assert_eq!(state.deadline(), Some(now + Duration::from_secs(30)));
        assert!(state.refresh(now).is_none());
        assert!(
            state
                .receive(now, &frame(&fixture["github"][name]))
                .is_none()
        );
        assert_eq!(state.status, Status::Checked);
        assert_eq!(
            state.result,
            Some(GithubReadiness {
                cli,
                authentication
            })
        );
        assert!(state.deadline().is_none());
    }
}

#[test]
fn incompatible_or_missing_helper_never_requests_an_account() {
    let now = Instant::now();
    let mut state = ReadState::default();
    state.open();
    assert_eq!(request(state.refresh(now).unwrap())["id"], 1);
    assert!(
        state
            .receive(
                now,
                &frame(&json!({"id": 1, "ok": {"protocol": 2, "ops": ["hello", "github"]}}))
            )
            .is_none()
    );
    assert_eq!(state.status, Status::Incompatible);
    assert!(state.result.is_none());

    assert_eq!(request(state.refresh(now).unwrap())["id"], 2);
    state.disconnected(1);
    assert_eq!(state.status, Status::Checking);
    state.disconnected(2);
    assert_eq!(state.status, Status::Unavailable);
    assert!(state.receive(now, &hello(2)).is_none());
    assert!(state.result.is_none());
}

#[test]
fn timeouts_are_bounded_and_late_replies_never_replace_previous_results() {
    let now = Instant::now();
    let mut state = ReadState::default();
    state.open();
    start_read(&mut state, now);
    state.receive(now, &ready(2));
    let previous = state.result.clone();
    assert!(previous.is_some());

    let hello_started = now + Duration::from_secs(1);
    state.refresh(hello_started);
    assert_eq!(
        state.deadline(),
        Some(hello_started + Duration::from_secs(5))
    );
    let late = hello_started + Duration::from_secs(5);
    assert!(state.receive(late, &hello(3)).is_none());
    assert_eq!(state.status, Status::TimedOut);
    assert_eq!(state.result, previous);

    start_read(&mut state, late);
    let deadline = late + Duration::from_secs(30);
    assert!(!state.expire(deadline - Duration::from_millis(1)));
    assert!(state.expire(deadline));
    assert!(state.receive(deadline, &ready(5)).is_none());
    assert_eq!(state.status, Status::TimedOut);
    assert_eq!(state.result, previous);

    start_read(&mut state, deadline);
    assert!(state.receive(deadline, &ready(5)).is_none());
    assert_eq!(state.status, Status::Checking);
    state.receive(deadline, &frame(&json!({"id": 7, "error": "timeout"})));
    assert_eq!(state.status, Status::TimedOut);
    assert_eq!(state.result, previous);
}

#[test]
fn closed_and_reopened_page_ignores_its_previous_helper() {
    let now = Instant::now();
    let mut state = ReadState::default();
    state.open();
    start_read(&mut state, now);
    state.close();
    assert!(state.receive(now, &ready(2)).is_none());
    assert!(state.refresh(now).is_none());
    state.open();
    assert_eq!(state.status, Status::Idle);
    assert!(state.deadline().is_none());
    let hello_request = request(state.refresh(now).unwrap());
    assert_eq!(hello_request["id"], 3);
    state.receive(now, &ready(2));
    state.disconnected(2);
    assert_eq!(state.status, Status::Checking);
    assert!(state.result.is_none());
    let query = request(state.receive(now, &hello(3)).unwrap());
    assert_eq!(query["id"], 4);
    state.receive(now, &ready(4));
    assert_eq!(state.status, Status::Checked);
    assert_eq!(state.result.unwrap().authentication, Authentication::Ready);
}

#[test]
fn noise_and_unknown_fields_cannot_supply_sensitive_evidence() {
    let now = Instant::now();
    let mut state = ReadState::default();
    state.open();
    assert!(state.receive(now, "@effort-setup {malformed").is_none());
    start_read(&mut state, now);
    assert!(state.receive(now, "diagnostic PRIVATE_TOKEN").is_none());
    assert!(
        state
            .receive(now, &format!("@effort-setup {}", "x".repeat(1025)))
            .is_none()
    );
    state.receive(
        now,
        &frame(&json!({"id": 2, "ok": {
            "cli": {"state": "ready", "version": "v2.74.1-PRIVATE_TOKEN"},
            "authentication": "ready"
        }})),
    );
    assert_eq!(state.status, Status::Unavailable);
    assert!(state.result.is_none());

    start_read(&mut state, now);
    state.receive(
        now,
        &frame(&json!({"id": 4, "ok": {
            "cli": {"state": "missing", "version": null},
            "authentication": "ready"
        }})),
    );
    assert_eq!(state.status, Status::Unavailable);
    assert!(state.result.is_none());

    start_read(&mut state, now);
    state.receive(
        now,
        &frame(&json!({"id": 6, "ok": {
            "cli": {"state": "ready", "version": "v2.74.1", "token": "PRIVATE_TOKEN"},
            "authentication": "ready", "account": "PRIVATE_TOKEN"
        }})),
    );
    assert_eq!(state.status, Status::Checked);
    assert!(!format!("{:?}", state.result).contains("PRIVATE_TOKEN"));
}
