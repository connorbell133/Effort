//! Private Setup read-helper v1 contract, independent of Rune elements and the engine wire.
//! Each read owns a fresh helper process. The adapter sends only the
//! returned request frames, reads marked replies and stops that process on close or timeout.

use crate::model::SetupHarnessKind;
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

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HarnessCommands {
    pub harness: String,
    pub authentication: Option<String>,
    pub skills: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HarnessReadiness {
    pub kind: SetupHarnessKind,
    pub cli: Cli,
    pub authentication: Authentication,
    pub commands: Option<HarnessCommands>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HarnessIdentity {
    pub kind: Option<SetupHarnessKind>,
    pub commands: Option<HarnessCommands>,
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
    Harness(SetupHarnessKind),
    HarnessIdentity(Option<SetupHarnessKind>),
}

#[derive(Clone, Copy, Default)]
enum Probe {
    #[default]
    Github,
    Harness(SetupHarnessKind),
    HarnessIdentity(Option<SetupHarnessKind>),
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
    pub harness_result: Option<HarnessReadiness>,
    pub harness_identity: Option<HarnessIdentity>,
    pub status: Status,
    probe: Probe,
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
        self.refresh_for(Probe::Github, now)
    }

    pub fn refresh_harness(&mut self, kind: SetupHarnessKind, now: Instant) -> Option<String> {
        self.refresh_for(Probe::Harness(kind), now)
    }

    pub fn refresh_harness_identity(
        &mut self,
        kind: Option<SetupHarnessKind>,
        now: Instant,
    ) -> Option<String> {
        self.refresh_for(Probe::HarnessIdentity(kind), now)
    }

    fn refresh_for(&mut self, probe: Probe, now: Instant) -> Option<String> {
        if !self.opened || self.pending.is_some() {
            return None;
        }
        self.probe = probe;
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
            Phase::Harness(_) => ("harness", READ_TIMEOUT),
            Phase::HarnessIdentity(_) => ("harness-identity", HELLO_TIMEOUT),
        };
        self.pending = Some(Pending {
            id: self.next_id,
            phase,
            deadline: now + budget,
        });
        let mut frame = json!({"id": self.next_id, "op": op, "protocol": PROTOCOL});
        match phase {
            Phase::Harness(kind) => frame["kind"] = json!(kind.as_str()),
            Phase::HarnessIdentity(kind) => {
                frame["kind"] = json!(kind.map_or("custom", SetupHarnessKind::as_str))
            }
            _ => {}
        }
        Some(format!("{frame}\n"))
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
                let (op, next) = match self.probe {
                    Probe::Github => ("github", Phase::Github),
                    Probe::Harness(kind) => ("harness", Phase::Harness(kind)),
                    Probe::HarnessIdentity(kind) => {
                        ("harness-identity", Phase::HarnessIdentity(kind))
                    }
                };
                if ok["protocol"].as_u64() != Some(PROTOCOL)
                    || !ok["ops"].as_array().is_some_and(|ops| {
                        ops.iter().any(|op| op == "hello")
                            && ops.iter().any(|offered| offered == op)
                    })
                {
                    self.status = Status::Incompatible;
                    return None;
                }
                self.request(next, now)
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
            Phase::Harness(kind) => {
                if let Some(readiness) = harness_readiness(&value["ok"], kind) {
                    self.harness_result = Some(readiness);
                    self.status = Status::Checked;
                } else {
                    self.status = Status::Unavailable;
                }
                None
            }
            Phase::HarnessIdentity(kind) => {
                if let Some(identity) = harness_identity(&value["ok"], kind) {
                    self.harness_identity = Some(identity);
                    self.status = Status::Checked;
                } else {
                    self.status = Status::Unavailable;
                }
                None
            }
        }
    }
}

fn harness_identity(value: &Value, kind: Option<SetupHarnessKind>) -> Option<HarnessIdentity> {
    if value["kind"].as_str()? != kind.map_or("custom", SetupHarnessKind::as_str) {
        return None;
    }
    let commands = value.get("commands")?;
    Some(HarnessIdentity {
        kind,
        commands: if commands.is_null() {
            None
        } else {
            Some(harness_commands(commands, kind.is_some())?)
        },
    })
}

fn harness_readiness(value: &Value, kind: SetupHarnessKind) -> Option<HarnessReadiness> {
    if value["kind"].as_str()? != kind.as_str() {
        return None;
    }
    let base = readiness(value)?;
    Some(HarnessReadiness {
        kind,
        cli: base.cli,
        authentication: base.authentication,
        commands: harness_identity(value, Some(kind))?.commands,
    })
}

fn harness_commands(value: &Value, standard: bool) -> Option<HarnessCommands> {
    // The helper supplies fixed action strings for identity only. Never dispatch them.
    let object = value.as_object()?;
    if object.len() != if standard { 3 } else { 1 } {
        return None;
    }
    let read = |key: &str| {
        let command = object.get(key)?.as_str()?;
        (!command.is_empty()
            && command.len() <= MAX_LINE
            && !command
                .chars()
                .any(|ch| ch.is_control() && ch != '\n' && ch != '\t'))
        .then(|| command.to_owned())
    };
    Some(HarnessCommands {
        harness: read("harness")?,
        authentication: if standard {
            Some(read("authentication")?)
        } else {
            None
        },
        skills: if standard {
            Some(read("skills")?)
        } else {
            None
        },
    })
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
