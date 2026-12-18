#[path = "../src/settings/setup_action_receipt.rs"]
mod setup_action_receipt;

use serde_json::Value;
use setup_action_receipt::{Expect, Failure, Outcome, ReceiptReader};

#[test]
fn reads_exact_receipts_from_the_injected_electron_adapter() {
    let frames: Value = serde_json::from_str(include_str!(
        "../../tests/fixtures/rune/settings/setup-action-receipts.json"
    ))
    .unwrap();
    let mut reader = ReceiptReader::default();
    assert!(reader.expect(1, Expect::Hello));
    assert_eq!(reader.receive(r#"@effort-setup-action {"id":1,"ok":{"protocol":1,"ops":["hello","linear.status","linear.save","linear.remove","linear.refresh","terminal.preview","terminal.open"]}}"#), Some(Ok(Outcome::Ready)));
    assert!(reader.expect(2, Expect::Save));
    assert_eq!(
        reader.receive(frames["savedPending"].as_str().unwrap()),
        Some(Ok(Outcome::Saved {
            refresh_pending: true
        }))
    );
    assert!(reader.expect(3, Expect::Refresh));
    assert_eq!(
        reader.receive(frames["refreshed"].as_str().unwrap()),
        Some(Ok(Outcome::Current))
    );
    assert!(reader.expect(4, Expect::Remove));
    assert_eq!(
        reader.receive(frames["removed"].as_str().unwrap()),
        Some(Ok(Outcome::Removed {
            refresh_pending: false
        }))
    );

    let mut reader = ReceiptReader::default();
    assert!(reader.expect(1, Expect::Preview));
    assert_eq!(
        reader.receive(r#"@effort-setup-action {"id":1,"ok":{"state":"preview-ready"}}"#),
        Some(Ok(Outcome::PreviewReady))
    );
    assert!(reader.expect(2, Expect::Save));
    assert_eq!(
        reader.receive(frames["rejected"].as_str().unwrap()),
        Some(Err(Failure::IdentityRejected))
    );
    assert!(reader.expect(3, Expect::Open));
    assert_eq!(
        reader.receive(frames["opened"].as_str().unwrap()),
        Some(Ok(Outcome::Opened))
    );
}

#[test]
fn does_not_project_malformed_matching_reply_text_into_status() {
    for body in [
        r#"{"id":1,"ok":{"state":"saved","refreshPending":"synthetic-private"}}"#,
        r#"{"id":1,"ok":{"state":"saved","refreshPending":false,"value":"synthetic-private"}}"#,
        r#"{"id":1,"ok":{"state":"opened"}}"#,
        r#"{"id":1,"ok":{"state":"saved","refreshPending":false},"error":"synthetic-private"}"#,
        r#"{"id":1,"error":"synthetic-private"}"#,
    ] {
        let mut reader = ReceiptReader::default();
        assert!(reader.expect(1, Expect::Save));
        let outcome = reader.receive(&format!("@effort-setup-action {body}"));
        assert_eq!(outcome, Some(Err(Failure::MalformedReply)));
        assert!(!format!("{outcome:?}").contains("synthetic-private"));
        assert!(reader.expect(2, Expect::Save));
    }
}

#[test]
fn ignores_unrelated_frames_and_late_replies_after_abandoning() {
    let mut reader = ReceiptReader::default();
    assert!(!reader.expect(0, Expect::Save));
    assert!(!reader.expect(1 << 53, Expect::Save));
    assert!(reader.expect(1, Expect::Save));
    assert!(!reader.expect(2, Expect::Save));
    assert!(!reader.abandon(2));
    assert_eq!(
        reader.receive(r#"@effort-setup {"id":1,"ok":{"state":"saved","refreshPending":false}}"#),
        None
    );
    assert_eq!(reader.receive("@effort-setup-action {"), None);
    assert_eq!(
        reader.receive(&format!("@effort-setup-action {}", " ".repeat(1025))),
        None
    );
    assert!(reader.abandon(1));
    assert!(reader.expect(2, Expect::Save));
    assert_eq!(
        reader.receive(
            r#"@effort-setup-action {"id":1,"ok":{"state":"saved","refreshPending":false}}"#
        ),
        None
    );
    let reply = r#"@effort-setup-action {"id":2,"ok":{"state":"saved","refreshPending":false}}"#;
    assert_eq!(
        reader.receive(reply),
        Some(Ok(Outcome::Saved {
            refresh_pending: false
        }))
    );
    assert_eq!(reader.receive(reply), None);
    assert!(!reader.expect(2, Expect::Save));
}

#[test]
fn linear_status_projects_only_consistent_source_and_identity() {
    use setup_action_receipt::{Identity, Source};
    let mut reader = ReceiptReader::default();
    assert!(reader.expect(1, Expect::Status));
    assert_eq!(
        reader.receive(r#"@effort-setup-action {"id":1,"ok":{"state":"linear-status","source":"saved","identity":"ready"}}"#),
        Some(Ok(Outcome::LinearStatus { source: Source::Saved, identity: Identity::Ready }))
    );
    assert!(reader.expect(2, Expect::Status));
    assert_eq!(
        reader.receive(r#"@effort-setup-action {"id":2,"ok":{"state":"linear-status","source":"none","identity":"ready"}}"#),
        Some(Err(Failure::MalformedReply))
    );
    assert!(reader.expect(3, Expect::Status));
    assert_eq!(
        reader.receive(r#"@effort-setup-action {"id":3,"ok":{"state":"linear-status","source":"saved","identity":"ready","key":"fixture-private"}}"#),
        Some(Err(Failure::MalformedReply))
    );
}
