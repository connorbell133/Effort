//! Private Setup read-helper v1 contract, independent of Rune elements and the engine wire.
//! Each explicit refresh owns a fresh helper process. The adapter sends only the
//! returned request frames, reads marked replies and stops that process on close or timeout.

use serde_json::{Value, json};
use std::time::{Duration, Instant};

const PROTOCOL: u64 = 1;
pub(super) const ANSWER: &str = "@effort-setup ";
pub(super) const MAX_LINE: usize = 1024;
const HELLO_TIMEOUT: Duration = Duration::from_secs(5);
const READ_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Cli {
    Ready(String),
    Missing,
    Unknown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Authentication {
    Ready,
    Attention,
    Unknown,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GithubReadiness {
    pub cli: Cli,
    pub authentication: Authentication,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Status {
    #[default]
    Idle,
    Checking,
    Checked,
    Incompatible,
    Unavailable,
    TimedOut,
}

#[derive(Clone, Copy)]
enum Phase {
    Hello,
    Github,
}

struct Pending {
    id: u64,
    phase: Phase,
    deadline: Instant,
}

/// Retain the previous result while refreshing, but correlate every reply to the
/// current page lifetime. Keep this state across page visits so request IDs never repeat.
#[derive(Default)]
pub struct ReadState {
    opened: bool,
    next_id: u64,
    pending: Option<Pending>,
    pub result: Option<GithubReadiness>,
    pub status: Status,
}

impl ReadState {
    /// Opening Setup is local metadata only; it sends no account request.
    pub fn open(&mut self) {
        self.opened = true;
    }

    pub fn close(&mut self) {
        self.opened = false;
        self.pending = None;
        self.status = Status::Idle;
    }

    /// Explicit Check again. Ignore another click while a request is pending.
    pub fn refresh(&mut self, now: Instant) -> Option<String> {
        if !self.opened || self.pending.is_some() {
            return None;
        }
        self.status = Status::Checking;
        self.request(Phase::Hello, now)
    }

    fn request(&mut self, phase: Phase, now: Instant) -> Option<String> {
        // The JavaScript helper uses positive safe integers.
        if self.next_id == (1 << 53) - 1 {
            self.status = Status::Unavailable;
            return None;
        }
        self.next_id += 1;
        let (op, budget) = match phase {
            Phase::Hello => ("hello", HELLO_TIMEOUT),
            Phase::Github => ("github", READ_TIMEOUT),
        };
        self.pending = Some(Pending {
            id: self.next_id,
            phase,
            deadline: now + budget,
        });
        Some(format!(
            "{}\n",
            json!({"id": self.next_id, "op": op, "protocol": PROTOCOL})
        ))
    }

    /// A missing helper, failed spawn or closed pipe has no successful evidence.
    /// Scope the failure to the request whose transport stopped.
    pub fn disconnected(&mut self, id: u64) {
        if self.pending.as_ref().is_some_and(|p| p.id == id) {
            self.pending = None;
            self.status = Status::Unavailable;
        }
    }

    pub fn deadline(&self) -> Option<Instant> {
        self.pending.as_ref().map(|p| p.deadline)
    }

    pub(super) fn pending_id(&self) -> Option<u64> {
        self.pending.as_ref().map(|p| p.id)
    }

    pub fn expire(&mut self, now: Instant) -> bool {
        if self.deadline().is_some_and(|deadline| now >= deadline) {
            self.pending = None;
            self.status = Status::TimedOut;
            true
        } else {
            false
        }
    }

    /// Returns the next frame only after a compatible handshake. All other replies
    /// settle the current request or are ignored; no raw helper text enters the state.
    pub fn receive(&mut self, now: Instant, line: &str) -> Option<String> {
        if self.expire(now) || !self.opened {
            return None;
        }
        let pending = self.pending.as_ref()?;
        let frame = line.strip_prefix(ANSWER)?;
        if frame.len() > MAX_LINE {
            return None;
        }
        let value: Value = serde_json::from_str(frame).ok()?;
        if value["id"].as_u64() != Some(pending.id) {
            return None;
        }
        let phase = self.pending.take()?.phase;
        if let Some(error) = value.get("error") {
            self.status = match error.as_str() {
                Some("unsupported-version") => Status::Incompatible,
                Some("timeout") => Status::TimedOut,
                _ => Status::Unavailable,
            };
            return None;
        }
        match phase {
            Phase::Hello => {
                let ok = &value["ok"];
                if ok["protocol"].as_u64() != Some(PROTOCOL)
                    || !ok["ops"].as_array().is_some_and(|ops| {
                        ops.iter().any(|op| op == "hello") && ops.iter().any(|op| op == "github")
                    })
                {
                    self.status = Status::Incompatible;
                    return None;
                }
                self.request(Phase::Github, now)
            }
            Phase::Github => {
                if let Some(readiness) = readiness(&value["ok"]) {
                    self.result = Some(readiness);
                    self.status = Status::Checked;
                } else {
                    self.status = Status::Unavailable;
                }
                None
            }
        }
    }
}

fn readiness(value: &Value) -> Option<GithubReadiness> {
    let cli = &value["cli"];
    let cli = match cli["state"].as_str()? {
        "ready" => {
            let version = cli["version"].as_str()?;
            let parts: Vec<_> = version.strip_prefix('v')?.split('.').collect();
            if !(2..=3).contains(&parts.len())
                || parts.iter().any(|part| {
                    part.is_empty() || part.len() > 6 || !part.bytes().all(|b| b.is_ascii_digit())
                })
            {
                return None;
            }
            Cli::Ready(version.into())
        }
        "missing" if cli["version"].is_null() => Cli::Missing,
        "unknown" if cli["version"].is_null() => Cli::Unknown,
        _ => return None,
    };
    let authentication = match value["authentication"].as_str()? {
        "ready" if matches!(cli, Cli::Ready(_)) => Authentication::Ready,
        "attention" if matches!(cli, Cli::Ready(_)) => Authentication::Attention,
        "unknown" => Authentication::Unknown,
        _ => return None,
    };
    Some(GithubReadiness {
        cli,
        authentication,
    })
}
