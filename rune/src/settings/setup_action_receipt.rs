//! Private action receipts. The GitHub readiness helper uses a different marker
//! and this decoder never receives a credential or Terminal command.

use serde_json::Value;

const MARKER: &str = "@effort-setup-action ";
const MAX_LINE: usize = 1024;
const MAX_ID: u64 = (1 << 53) - 1;
const OPS: [&str; 7] = [
    "hello",
    "linear.status",
    "linear.save",
    "linear.remove",
    "linear.refresh",
    "terminal.preview",
    "terminal.open",
];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Expect {
    Hello,
    Status,
    Save,
    Remove,
    Refresh,
    Preview,
    Open,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Source {
    Saved,
    Environment,
    None,
    Unavailable,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Identity {
    Ready,
    Attention,
    Unknown,
    Optional,
}

#[derive(Debug, Eq, PartialEq)]
pub enum Outcome {
    Ready,
    LinearStatus { source: Source, identity: Identity },
    Saved { refresh_pending: bool },
    Removed { refresh_pending: bool },
    Current,
    RefreshPending,
    PreviewReady,
    Opened,
}

#[derive(Debug, Eq, PartialEq)]
pub enum Failure {
    InvalidRequest,
    UnsupportedVersion,
    UnsupportedOperation,
    NotNegotiated,
    ActivationRequired,
    StaleRequest,
    Busy,
    Cancelled,
    IdentityRejected,
    ChangeUnverified,
    UnsupportedAction,
    PreviewRequired,
    TerminalUnavailable,
    MalformedReply,
}

impl Failure {
    fn decode(error: &Value) -> Self {
        match error.as_str() {
            Some("invalid-request") => Self::InvalidRequest,
            Some("unsupported-version") => Self::UnsupportedVersion,
            Some("unsupported-operation") => Self::UnsupportedOperation,
            Some("not-negotiated") => Self::NotNegotiated,
            Some("activation-required") => Self::ActivationRequired,
            Some("stale-request") => Self::StaleRequest,
            Some("busy") => Self::Busy,
            Some("cancelled") => Self::Cancelled,
            Some("identity-rejected") => Self::IdentityRejected,
            Some("change-unverified") => Self::ChangeUnverified,
            Some("unsupported-action") => Self::UnsupportedAction,
            Some("preview-required") => Self::PreviewRequired,
            Some("terminal-unavailable") => Self::TerminalUnavailable,
            _ => Self::MalformedReply,
        }
    }
}

#[derive(Default)]
pub struct ReceiptReader {
    last_id: u64,
    pending: Option<(u64, Expect)>,
}

impl ReceiptReader {
    pub fn expect(&mut self, id: u64, kind: Expect) -> bool {
        if self.pending.is_some() || id <= self.last_id || id > MAX_ID {
            return false;
        }
        self.last_id = id;
        self.pending = Some((id, kind));
        true
    }

    /// A closed or timed-out request is no longer eligible to change the page.
    pub fn abandon(&mut self, id: u64) -> bool {
        if self.pending.is_some_and(|(pending, _)| pending == id) {
            self.pending = None;
            return true;
        }
        false
    }

    /// Ignore other channels and replies without this request ID. A malformed
    /// reply for the current ID settles without passing through any of its text.
    pub fn receive(&mut self, line: &str) -> Option<Result<Outcome, Failure>> {
        let (id, kind) = self.pending?;
        let body = line.strip_prefix(MARKER)?;
        if body.len() > MAX_LINE {
            return None;
        }
        let frame: Value = serde_json::from_str(body).ok()?;
        if frame["id"].as_u64() != Some(id) {
            return None;
        }
        self.pending = None;
        let result = match (frame.get("ok"), frame.get("error"), frame.as_object()) {
            (Some(ok), None, Some(fields)) if fields.len() == 2 => decode(kind, ok),
            (None, Some(error), Some(fields)) if fields.len() == 2 => {
                return Some(Err(Failure::decode(error)));
            }
            _ => None,
        };
        Some(result.ok_or(Failure::MalformedReply))
    }
}

fn decode(kind: Expect, ok: &Value) -> Option<Outcome> {
    let count = ok.as_object()?.len();
    if kind == Expect::Hello {
        let ops = ok["ops"].as_array()?;
        return (count == 2
            && ok["protocol"] == 1
            && ops.len() == OPS.len()
            && ops
                .iter()
                .zip(OPS)
                .all(|(actual, expected)| actual == expected))
        .then_some(Outcome::Ready);
    }
    let state = ok["state"].as_str()?;
    if (kind, state, count) == (Expect::Status, "linear-status", 3) {
        let (source, identity) = match (ok["source"].as_str()?, ok["identity"].as_str()?) {
            ("saved", "ready") => (Source::Saved, Identity::Ready),
            ("saved", "attention") => (Source::Saved, Identity::Attention),
            ("environment", "ready") => (Source::Environment, Identity::Ready),
            ("environment", "attention") => (Source::Environment, Identity::Attention),
            ("none", "optional") => (Source::None, Identity::Optional),
            ("unavailable", "unknown") => (Source::Unavailable, Identity::Unknown),
            _ => return None,
        };
        return Some(Outcome::LinearStatus { source, identity });
    }
    match (kind, state, count) {
        (Expect::Save, "saved", 2) => Some(Outcome::Saved {
            refresh_pending: ok["refreshPending"].as_bool()?,
        }),
        (Expect::Remove, "removed", 2) => Some(Outcome::Removed {
            refresh_pending: ok["refreshPending"].as_bool()?,
        }),
        (Expect::Refresh, "current", 1) => Some(Outcome::Current),
        (Expect::Refresh, "refresh-pending", 1) => Some(Outcome::RefreshPending),
        (Expect::Preview, "preview-ready", 1) => Some(Outcome::PreviewReady),
        (Expect::Open, "opened", 1) => Some(Outcome::Opened),
        _ => None,
    }
}
