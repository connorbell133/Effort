use rune::SecretString;
use serde_json::{Value, json};

use super::setup_action_client::{ActionClient, Request, Runner};
use super::setup_action_receipt::{Failure, Outcome};
use super::setup_actions::{
    Harness, KeyEditor, OpenTerminal, SavedKey, TerminalAction, TerminalPreview,
};

const SYNTHETIC_KEY: &str = "fixture-native-key-not-a-receipt";

#[derive(Default)]
struct FakeRunner {
    requests: Vec<Value>,
    secret: Option<SecretString>,
    cancelled: Vec<u64>,
    disconnected: bool,
}

impl Runner for FakeRunner {
    fn submit(&mut self, request: Request) -> bool {
        if self.disconnected {
            return false;
        }
        let (header, candidate) = request.into_parts();
        assert!(!header.to_string().contains(SYNTHETIC_KEY));
        self.requests.push(header);
        self.secret = candidate;
        true
    }

    fn cancel(&mut self, id: u64) {
        self.cancelled.push(id);
    }
}

fn client() -> (ActionClient, FakeRunner) {
    (
        ActionClient::new(KeyEditor::new(true, SavedKey::Saved)),
        FakeRunner::default(),
    )
}

fn ready(client: &mut ActionClient, runner: &mut FakeRunner, id: u64) {
    assert!(client.hello(runner));
    assert_eq!(
        runner.requests.last().unwrap(),
        &json!({"id": id, "op": "hello", "protocol": 1})
    );
    let reply = json!({"id":id,"ok":{"protocol":1,"ops":["hello","linear.status","linear.save","linear.remove","linear.refresh","terminal.preview","terminal.open"]}});
    assert_eq!(
        client.receive(&format!("@effort-setup-action {reply}"), runner),
        Some(Ok(Outcome::Ready))
    );
}

#[test]
fn only_explicit_save_hands_candidate_to_runner_and_confirmed_change_can_retry_refresh() {
    let (mut client, mut runner) = client();
    client.enter();
    client.keys().draft().replace_str(SYNTHETIC_KEY);
    assert!(!client.save(&mut runner));
    assert!(runner.requests.is_empty());
    ready(&mut client, &mut runner, 1);
    assert!(runner.secret.is_none());
    assert!(!client.retry_refresh(&mut runner));

    assert!(client.save(&mut runner));
    assert!(client.keys().draft().is_empty());
    assert_eq!(
        runner.requests.last().unwrap(),
        &json!({"id": 2, "op": "linear.save", "protocol": 1})
    );
    assert!(runner.secret.take().unwrap().ct_eq_str(SYNTHETIC_KEY));
    assert!(!client.remove(&mut runner));
    client.close(&mut runner, false);
    assert_eq!(runner.cancelled, [2]);
    client.enter();
    assert!(!client.hello(&mut runner));

    let reply = r#"@effort-setup-action {"id":2,"ok":{"state":"saved","refreshPending":true}}"#;
    assert_eq!(
        client.receive(reply, &mut runner),
        Some(Ok(Outcome::Saved {
            refresh_pending: true
        }))
    );
    assert_eq!(client.keys().saved(), SavedKey::Saved);
    assert!(client.refresh_pending());
    assert!(client.retry_refresh(&mut runner));
    assert_eq!(
        runner.requests.last().unwrap(),
        &json!({"id": 3, "op": "linear.refresh", "protocol": 1})
    );
    assert!(runner.secret.is_none());
    assert_eq!(client.receive(reply, &mut runner), None);
    let reply = r#"@effort-setup-action {"id":3,"ok":{"state":"current"}}"#;
    assert_eq!(
        client.receive(reply, &mut runner),
        Some(Ok(Outcome::Current))
    );
    assert!(!client.refresh_pending());
    assert!(!client.retry_refresh(&mut runner));
}

#[test]
fn malformed_write_waits_for_runner_stop_before_a_new_action() {
    let (mut client, mut runner) = client();
    client.enter();
    ready(&mut client, &mut runner, 1);
    assert!(!client.remove(&mut runner));
    assert!(client.keys().request_remove());
    assert!(client.remove(&mut runner));
    assert_eq!(
        runner.requests.last().unwrap(),
        &json!({"id": 2, "op": "linear.remove", "protocol": 1})
    );
    assert!(runner.secret.is_none());
    let malformed = r#"@effort-setup-action {"id":2,"ok":{"state":"removed","refreshPending":"synthetic-private"}}"#;
    assert_eq!(
        client.receive(malformed, &mut runner),
        Some(Err(Failure::MalformedReply))
    );
    assert_eq!(runner.cancelled, [2]);
    assert!(!client.hello(&mut runner));
    assert!(!client.keys().request_remove());
    assert!(!client.runner_stopped(1));
    assert!(client.runner_stopped(2));
    assert_eq!(client.keys().saved(), SavedKey::Saved);
    assert!(!client.refresh_pending());
    ready(&mut client, &mut runner, 3);
    let late = r#"@effort-setup-action {"id":2,"ok":{"state":"removed","refreshPending":false}}"#;
    assert_eq!(client.receive(late, &mut runner), None);
    assert!(client.keys().request_remove());
    assert!(client.remove(&mut runner));
    let reply = r#"@effort-setup-action {"id":4,"ok":{"state":"removed","refreshPending":false}}"#;
    assert_eq!(
        client.receive(reply, &mut runner),
        Some(Ok(Outcome::Removed {
            refresh_pending: false
        }))
    );
    assert_eq!(client.keys().saved(), SavedKey::None);
}

fn terminal_intent(id: &str) -> OpenTerminal {
    let mut preview = TerminalPreview::default();
    preview.request(id, Harness::Codex, true).unwrap();
    preview.confirm().unwrap()
}

#[test]
fn terminal_open_requires_the_current_acknowledged_preview_and_one_confirmation() {
    let (mut client, mut runner) = client();
    client.enter();
    ready(&mut client, &mut runner, 1);
    let action = TerminalAction::for_row("github-auth", Harness::Codex).unwrap();
    assert!(client.preview(action, &mut runner));
    assert_eq!(
        runner.requests.last().unwrap(),
        &json!({"id": 2, "op": "terminal.preview", "protocol": 1, "action": "github-auth"})
    );
    assert!(!client.open_terminal(terminal_intent("github-auth"), &mut runner));
    client.close(&mut runner, false);
    client.enter();
    let old = r#"@effort-setup-action {"id":2,"ok":{"state":"preview-ready"}}"#;
    assert_eq!(client.receive(old, &mut runner), None);
    assert_eq!(runner.cancelled, [2]);
    assert!(client.preview(action, &mut runner));
    let reply = r#"@effort-setup-action {"id":3,"ok":{"state":"preview-ready"}}"#;
    assert_eq!(
        client.receive(reply, &mut runner),
        Some(Ok(Outcome::PreviewReady))
    );
    assert!(!client.open_terminal(terminal_intent("rex"), &mut runner));
    assert!(client.open_terminal(terminal_intent("github-auth"), &mut runner));
    assert_eq!(
        runner.requests.last().unwrap(),
        &json!({"id": 4, "op": "terminal.open", "protocol": 1, "preview": 3})
    );
    let reply = r#"@effort-setup-action {"id":4,"error":"terminal-unavailable"}"#;
    assert_eq!(
        client.receive(reply, &mut runner),
        Some(Err(Failure::TerminalUnavailable))
    );
    assert!(!client.open_terminal(terminal_intent("github-auth"), &mut runner));
    assert!(client.preview(action, &mut runner));
    assert!(runner.secret.is_none());
}

#[test]
fn runner_refusal_leaves_saved_status_and_requires_a_new_handshake() {
    let (mut client, mut runner) = client();
    client.enter();
    ready(&mut client, &mut runner, 1);
    client.keys().draft().replace_str(SYNTHETIC_KEY);
    runner.disconnected = true;
    assert!(!client.save(&mut runner));
    assert!(client.keys().draft().is_empty());
    assert_eq!(client.keys().saved(), SavedKey::Saved);
    assert_eq!(runner.requests.len(), 1);
    runner.disconnected = false;
    assert!(!client.save(&mut runner));
    ready(&mut client, &mut runner, 3);
}

#[test]
fn explicit_status_and_preview_cancellation_preserve_the_current_helper_session() {
    use super::setup_action_receipt::{Identity, Source};
    let (mut client, mut runner) = client();
    client.enter();
    assert!(!client.ready());
    ready(&mut client, &mut runner, 1);
    assert!(client.ready() && client.can_start());
    client.keys().set_available(true);
    assert!(client.status(&mut runner));
    assert_eq!(client.pending_id(), Some(2));
    assert!(runner.secret.is_none());
    assert_eq!(
        client.receive(r#"@effort-setup-action {"id":2,"ok":{"state":"linear-status","source":"none","identity":"optional"}}"#, &mut runner),
        Some(Ok(Outcome::LinearStatus { source: Source::None, identity: Identity::Optional }))
    );
    assert_eq!(client.editor().saved(), SavedKey::None);
    let action = TerminalAction::for_row("github-auth", Harness::Codex).unwrap();
    assert!(client.preview(action, &mut runner));
    assert!(!client.preview_ready(action));
    assert_eq!(
        client.receive(
            r#"@effort-setup-action {"id":3,"ok":{"state":"preview-ready"}}"#,
            &mut runner
        ),
        Some(Ok(Outcome::PreviewReady))
    );
    assert!(client.preview_ready(action));
    client.cancel_preview(&mut runner);
    assert!(!client.preview_ready(action));
    assert!(!client.open_terminal(terminal_intent("github-auth"), &mut runner));
    client.disconnected();
    assert!(!client.ready() && !client.can_start());
}
