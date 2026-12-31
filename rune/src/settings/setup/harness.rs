//! Optional default-harness metadata from the existing local owner read contracts.
//! A configured command only classifies an installation; it is never executed here.

use std::time::{Duration, Instant};

use rune::{Tx, Waker};

use crate::engine::config::{SettingRow, SetupHarnessKind};
use crate::integrations::setup_read::{HarnessIdentity, HarnessReadiness, Status};
use crate::integrations::setup_read_process::{Adapter, Found};
use crate::wake::Wake;

const TIMEOUT: Duration = Duration::from_secs(5);
const FRESH_ON_OPEN: Duration = Duration::from_secs(10);
const ACTION_FRESHNESS: Duration = Duration::from_secs(60);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Choice {
    pub profile: String,
    pub agent: String,
    pub model: Option<String>,
    pub kind: Option<SetupHarnessKind>,
}

/// Identity of an admitted harness-specific action. It is retained only until
/// the local preview is confirmed or cancelled; any re-read retires it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct ActionIdentity {
    generation: u64,
    choice: Choice,
    command: String,
}

impl ActionIdentity {
    pub(super) fn kind(&self) -> SetupHarnessKind {
        self.choice.kind.expect("verified harness action")
    }
}

fn bounded_name(value: &str) -> bool {
    !value.is_empty() && value.len() <= 256 && !value.chars().any(char::is_control)
}

/// Match the desktop's setupHarnessConfig/setupHarnessKind: standard command name followed by
/// whitespace or an end, never a configured wrapper. Retain profile/agent/model identity to
/// invalidate stale readings, but do not retain a raw configured command.
pub fn choice(rows: &[SettingRow]) -> Option<Choice> {
    let read = |key: &str| {
        let mut values = rows.iter().filter(|row| row.key == key);
        let Some(first) = values.next() else {
            return Some(None);
        };
        values.next().is_none().then_some(first.value.as_str())
    };
    let profile = read("burst.default")?.unwrap_or("");
    if !profile.is_empty() && !bounded_name(profile) {
        return None;
    }
    let agent = read(&format!("burst.profiles.{profile}.agent"))?
        .filter(|v| !v.is_empty())
        .unwrap_or("claude");
    if !bounded_name(agent) {
        return None;
    }
    let declared = read(&format!("burst.agents.{agent}.kind"))?
        .filter(|v| !v.is_empty())
        .unwrap_or(agent);
    let cmd = read(&format!("burst.agents.{agent}.cmd"))?.unwrap_or("");
    let standard = |kind: &str| {
        declared == kind
            && cmd.strip_prefix(kind).is_some_and(|tail| {
                tail.is_empty() || tail.chars().next().is_some_and(char::is_whitespace)
            })
    };
    let kind = if standard("claude") {
        Some(SetupHarnessKind::Claude)
    } else if standard("codex") {
        Some(SetupHarnessKind::Codex)
    } else {
        None
    };
    let model = read(&format!("burst.profiles.{profile}.model"))?
        .filter(|v| bounded_name(v))
        .map(str::to_owned);
    Some(Choice {
        profile: profile.into(),
        agent: agent.into(),
        model,
        kind,
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Pending {
    Settings,
    Skills(SetupHarnessKind),
}

#[derive(Default)]
pub struct State {
    generation: u64,
    pending: Option<(Pending, Instant)>,
    checked: Option<Instant>,
    pub choice: Option<Choice>,
    pub skills: Option<bool>,
    explicit: bool,
    helper: Adapter,
    helper_reads_account: bool,
    pub readiness: Option<HarnessReadiness>,
    pub identity: Option<HarnessIdentity>,
    pub helper_outcome: Status,
}

impl State {
    pub fn begin(&mut self, now: Instant, explicit: bool, invalidated: bool) -> u64 {
        self.generation += 1;
        self.pending = Some((Pending::Settings, now + TIMEOUT));
        self.checked = None;
        if invalidated {
            self.invalidate();
        }
        self.explicit = explicit;
        self.generation
    }

    pub fn clear(&mut self) {
        self.generation += 1;
        self.pending = None;
        self.checked = None;
        self.invalidate();
        self.explicit = false;
    }

    fn invalidate(&mut self) {
        self.close_helper();
        self.choice = None;
        self.skills = None;
        self.readiness = None;
        self.identity = None;
        self.helper_outcome = Status::Idle;
    }

    pub fn close_helper(&mut self) {
        self.helper.close();
        self.explicit = false;
        if self.helper_outcome == Status::Checking {
            self.helper_outcome = if self.readiness.is_some() {
                Status::Checked
            } else {
                Status::Idle
            };
        }
    }

    pub fn pending(&self) -> bool {
        self.pending.is_some() || self.helper.state().status == Status::Checking
    }

    pub(super) fn terminal_identity(&self, id: &str, now: Instant) -> Option<ActionIdentity> {
        if self.pending()
            || matches!(
                self.helper_outcome,
                Status::Unavailable | Status::Incompatible | Status::TimedOut
            )
            || self
                .checked
                .is_none_or(|at| now.saturating_duration_since(at) >= ACTION_FRESHNESS)
        {
            return None;
        }
        let choice = self.choice.as_ref()?;
        let kind = choice.kind?;
        let identity = self
            .identity
            .as_ref()
            .filter(|identity| identity.kind == Some(kind))?;
        let commands = identity.commands.as_ref()?;
        let command = match id {
            "harness-auth" => commands.authentication.as_ref()?,
            "skills" => commands.skills.as_ref()?,
            _ => return None,
        };
        Some(ActionIdentity {
            generation: self.generation,
            choice: choice.clone(),
            command: command.clone(),
        })
    }

    pub fn needs_read(&self, now: Instant) -> bool {
        !self.pending()
            && self
                .checked
                .is_none_or(|at| now.duration_since(at) >= FRESH_ON_OPEN)
    }

    pub fn settings(
        &mut self,
        request: u64,
        rows: Option<&[SettingRow]>,
        now: Instant,
    ) -> Option<SetupHarnessKind> {
        if !self.accepts_settings(request) {
            return None;
        }
        self.pending = None;
        self.checked = Some(now);
        let next = rows.and_then(choice);
        if self.choice != next {
            self.skills = None;
            self.helper.close();
            self.readiness = None;
            self.identity = None;
            self.helper_outcome = Status::Idle;
        }
        self.choice = next;
        let kind = self.choice.as_ref()?.kind?;
        self.pending = Some((Pending::Skills(kind), now + TIMEOUT));
        Some(kind)
    }

    pub fn accepts_settings(&self, request: u64) -> bool {
        request == self.generation && self.pending.is_some_and(|(p, _)| p == Pending::Settings)
    }

    pub fn check_helper(&mut self, found: Found, now: Instant, wake: Waker) {
        let Some(choice) = &self.choice else {
            return;
        };
        if self.helper.state().status == Status::Checking
            || (!self.explicit && self.identity.is_some())
        {
            return;
        }
        let kind = choice.kind;
        self.helper_reads_account = self.explicit && kind.is_some();
        self.helper.open();
        let started = match (self.helper_reads_account, kind) {
            (true, Some(kind)) => self
                .helper
                .refresh_harness(kind, found, now, move || wake()),
            _ => self
                .helper
                .refresh_harness_identity(kind, found, now, move || wake()),
        };
        if started {
            self.settle_helper();
        }
        self.explicit = false;
    }

    fn settle_helper(&mut self) {
        let status = self.helper.state().status;
        if !self.helper_reads_account {
            if status == Status::Checked {
                self.identity = self.helper.state().harness_identity.clone();
            }
            return;
        }
        if status == Status::Checked {
            self.readiness = self.helper.state().harness_result.clone();
            if let Some(readiness) = &self.readiness {
                self.identity = Some(HarnessIdentity {
                    kind: Some(readiness.kind),
                    commands: readiness.commands.clone(),
                });
            }
        } else if status != Status::Checking {
            self.readiness = None;
        }
        self.helper_outcome = status;
    }

    pub fn skills(
        &mut self,
        request: u64,
        kind: SetupHarnessKind,
        result: Option<bool>,
        now: Instant,
    ) {
        if request == self.generation
            && self
                .pending
                .is_some_and(|(p, _)| p == Pending::Skills(kind))
        {
            self.pending = None;
            self.checked = Some(now);
            self.skills = result;
        }
    }

    pub fn poll(&mut self, now: Instant, tx: &mut Tx) -> bool {
        let mut changed = self.helper.poll(now);
        if changed {
            self.settle_helper();
        }
        if let Some(deadline) = self.helper.state().deadline() {
            tx.wake_after(deadline.saturating_duration_since(now));
        }
        if let Some(checked) = self.checked {
            let remaining = ACTION_FRESHNESS.saturating_sub(now.saturating_duration_since(checked));
            if remaining.is_zero() {
                self.checked = None;
                changed = true;
            } else {
                tx.wake_after_key(Wake::SetupHarnessStale.into(), remaining);
            }
        }
        let Some((pending, deadline)) = self.pending else {
            return changed;
        };
        if now < deadline {
            tx.wake_after(deadline - now);
            return changed;
        }
        match pending {
            Pending::Settings => {
                self.settings(self.generation, None, now);
            }
            Pending::Skills(kind) => self.skills(self.generation, kind, None, now),
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::config::{Call, Reply};
    use crate::engine::{Reads, Update};
    use serde_json::json;

    fn row(key: &str, value: &str) -> SettingRow {
        SettingRow {
            key: key.into(),
            value: serde_json::json!(value),
            source: "global".into(),
            problem: String::new(),
            area: "Burst".into(),
        }
    }

    #[test]
    fn exact_profile_selects_standard_harness_and_model_without_executing_commands() {
        let rows = |command: &str, model: &str| {
            vec![
                row("burst.default", "primary"),
                row("burst.profiles.primary.agent", "fixture-codex"),
                row("burst.profiles.primary.model", model),
                row("burst.agents.fixture-codex.kind", "codex"),
                row("burst.agents.fixture-codex.cmd", command),
                row("burst.profiles.other.agent", "claude"),
                row("burst.agents.claude.cmd", "claude"),
            ]
        };
        let standard = choice(&rows("codex --profile ignored", "model-a")).unwrap();
        assert_eq!(standard.kind, Some(SetupHarnessKind::Codex));
        assert_eq!(standard.profile, "primary");
        assert_eq!(standard.agent, "fixture-codex");
        assert_eq!(standard.model.as_deref(), Some("model-a"));
        assert_ne!(standard, choice(&rows("codex", "model-b")).unwrap());
        for custom in ["env codex", "/usr/bin/codex", "codex-wrapper", "claude", ""] {
            assert_eq!(choice(&rows(custom, "model-a")).unwrap().kind, None);
        }
    }

    #[test]
    fn ambiguous_owner_profile_never_falls_back_to_another_standard_harness() {
        let mut rows = vec![
            row("burst.default", "primary"),
            row("burst.profiles.primary.agent", "codex"),
            row("burst.agents.codex.cmd", "codex"),
            row("burst.agents.claude.cmd", "claude"),
        ];
        assert_eq!(choice(&rows).unwrap().kind, Some(SetupHarnessKind::Codex));
        rows.push(row("burst.profiles.primary.agent", "claude"));
        assert!(choice(&rows).is_none());
        rows.pop();
        let mut empty_model = row("burst.profiles.primary.model", "");
        empty_model.value = serde_json::Value::Null;
        rows.push(empty_model);
        let choice = choice(&rows).unwrap();
        assert_eq!(choice.kind, Some(SetupHarnessKind::Codex));
        assert_eq!(choice.model, None);
    }

    #[test]
    fn stale_skill_answer_cannot_follow_the_next_profile_and_unknown_is_not_missing() {
        let now = Instant::now();
        let rows = |profile: &str| {
            vec![
                row("burst.default", profile),
                row(&format!("burst.profiles.{profile}.agent"), "claude"),
                row("burst.agents.claude.cmd", "claude"),
            ]
        };
        let mut state = State::default();
        let first = state.begin(now, false, true);
        assert_eq!(
            state.settings(first, Some(&rows("one")), now),
            Some(SetupHarnessKind::Claude)
        );
        let second = state.begin(now, true, true);
        assert_eq!(
            state.settings(second, Some(&rows("two")), now),
            Some(SetupHarnessKind::Claude)
        );
        state.skills(first, SetupHarnessKind::Claude, Some(true), now);
        state.skills(second, SetupHarnessKind::Codex, Some(true), now);
        assert!(state.pending());
        assert_eq!(state.skills, None);
        state.skills(second, SetupHarnessKind::Claude, None, now);
        assert!(!state.pending());
        assert_eq!(state.skills, None);
        let third = state.begin(now, true, false);
        state.settings(third, Some(&rows("two")), now);
        state.skills(third, SetupHarnessKind::Claude, Some(false), now);
        assert_eq!(state.skills, Some(false));
    }

    #[test]
    fn configured_harness_and_skill_reads_are_generation_bound_to_the_local_owner() {
        let mut reads = Reads::new(["local".into(), "studio".into()]);
        for host in ["local", "studio"] {
            reads.line(host, r#"{"version":1,"engine":"typescript","link":"up"}"#);
            let (recipient, ping) = reads.take_outgoing().pop().unwrap();
            assert_eq!(recipient, host);
            let ping: serde_json::Value = serde_json::from_str(&ping).unwrap();
            reads.line(
                host,
                &json!({"id": ping["id"], "result": {"runtime":"typescript", "protocol": {
                "version":1,"audiences":["app"],"operations":["settings.global","setup.skills"]}}})
                .to_string(),
            );
        }
        assert!(!reads.offers("studio", "setup.skills"));
        assert!(reads.setup_harness_settings(31).is_none());
        let [(host, request)] = reads.take_outgoing().try_into().unwrap();
        let request: serde_json::Value = serde_json::from_str(&request).unwrap();
        assert_eq!(host, "local");
        assert_eq!(request["op"], "settings.global");
        assert_eq!(request["params"], json!({}));
        let replies = reads.line(
            "local",
            &json!({"id":request["id"],"result":[{"key":"burst.default","value":"primary"}]})
                .to_string(),
        );
        assert!(replies.iter().any(|u| matches!(u, Update::Config { host, reply: Reply::HarnessSettings { request: 31, rows }, .. } if host == "local" && rows[0].value == "primary")));
        assert!(reads.setup_skills(31, SetupHarnessKind::Codex).is_none());
        let [(host, request)] = reads.take_outgoing().try_into().unwrap();
        let request: serde_json::Value = serde_json::from_str(&request).unwrap();
        assert_eq!(host, "local");
        assert_eq!(request["op"], "setup.skills");
        assert_eq!(request["params"], json!({"kind":"codex"}));
        let replies = reads.line(
            "local",
            &json!({"id":request["id"],"result":false}).to_string(),
        );
        assert!(replies.iter().any(|u| matches!(u, Update::Config { host, reply: Reply::SetupSkills { request:31, kind:SetupHarnessKind::Codex, available:false }, .. } if host == "local")));
        assert!(reads.setup_skills(32, SetupHarnessKind::Claude).is_none());
        let frame = reads.take_outgoing().pop().unwrap().1;
        let request: serde_json::Value = serde_json::from_str(&frame).unwrap();
        let replies = reads.line(
            "local",
            &json!({"id":request["id"],"result":"yes"}).to_string(),
        );
        assert!(replies.iter().any(|u| matches!(
            u,
            Update::Config {
                reply: Reply::Refused {
                    call: Call::SetupSkills {
                        request: 32,
                        kind: SetupHarnessKind::Claude
                    },
                    ..
                },
                ..
            }
        )));
    }

    #[test]
    fn refreshing_setup_harness_keeps_launch_and_global_settings_replies_distinct() {
        let mut reads = Reads::new(["local".into()]);
        reads.line(
            "local",
            r#"{"version":1,"engine":"typescript","link":"up"}"#,
        );
        let (_, ping) = reads.take_outgoing().pop().unwrap();
        let ping: serde_json::Value = serde_json::from_str(&ping).unwrap();
        reads.line(
            "local",
            &json!({"id":ping["id"],"result":{"runtime":"typescript","protocol":{
                "version":1,"audiences":["app"],"operations":["settings.global","setup.skills"]}}})
            .to_string(),
        );
        assert!(reads.config_global("local").is_none());
        assert!(reads.launch_agents().is_none());
        assert!(reads.setup_harness_settings(31).is_none());
        assert!(reads.setup_harness_settings(32).is_none());
        let requests: Vec<serde_json::Value> = reads
            .take_outgoing()
            .into_iter()
            .map(|(host, frame)| {
                assert_eq!(host, "local");
                let frame: serde_json::Value = serde_json::from_str(&frame).unwrap();
                assert_eq!(frame["op"], "settings.global");
                frame
            })
            .collect();
        assert_eq!(requests.len(), 4);
        let mut answer = |index: usize| {
            reads.line(
                "local",
                &json!({"id":requests[index]["id"],"result":[{"key":"burst.default","value":"fixture"}]})
                    .to_string(),
            )
        };
        assert!(!answer(2).iter().any(|update| matches!(
            update,
            Update::Config {
                reply: Reply::HarnessSettings { .. },
                ..
            }
        )));
        assert!(answer(1).iter().any(|update| matches!(
            update,
            Update::Config {
                reply: Reply::LaunchAgents(_),
                ..
            }
        )));
        assert!(answer(3).iter().any(|update| matches!(
            update,
            Update::Config {
                reply: Reply::HarnessSettings { request: 32, .. },
                ..
            }
        )));
        assert!(answer(0).iter().any(|update| matches!(
            update,
            Update::Config {
                reply: Reply::Global(_),
                ..
            }
        )));
    }
}
