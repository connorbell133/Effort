//! Settings and project setup on one host: the `settings`, `settings.global` and `project.config`
//! reads and their writes (`settings.set`, `settings.unset`, `project.config.update`). The
//! manifest classes those writes `idempotent-write`, so they are not journaled. A lost reply is
//! never sent again: the caller reads the saved value back instead. The engine validates every write and its
//! refusal text is shown as is.

use serde_json::{Value, json};

use super::{HostStatus, Reads, Update};
pub use crate::model::SetupHarnessKind;

/// One row of `rex-effort settings` as the effort resolves it (`SettingRow`).
#[derive(Clone, Debug, PartialEq)]
pub struct SettingRow {
    pub key: String,
    pub value: Value,
    /// `effort`, `global`, `project`, `built-in` or empty.
    pub source: String,
    pub problem: String,
    /// The group Settings → Effort shows the row in (`Effort`, `Burst`, …).
    pub area: String,
}

/// `project.config`: the parts of a project's setup this build edits or shows.
#[derive(Clone, Debug, PartialEq)]
pub struct Project {
    pub name: String,
    pub root: String,
    pub host: String,
    pub folders: Vec<String>,
    /// The stored setup's revision. Engines from before EFT-290 send none, and their saves are
    /// not checked.
    pub revision: Option<String>,
}

/// What a call was for. A reply names it, so the caller can tell its own call from an older one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Call {
    Settings,
    /// `settings.global`: what every effort on the host inherits, such as the dictation model.
    Global,
    Project,
    Set {
        key: String,
    },
    Unset {
        key: String,
    },
    Setup,
    Incidents {
        request: u64,
    },
    HarnessSettings {
        request: u64,
    },
    SetupSkills {
        request: u64,
        kind: SetupHarnessKind,
    },
    Inspect {
        request: u64,
    },
    DesktopFolders {
        request: u64,
    },
    ProjectFolders {
        request: u64,
    },
    SessionList {
        request: u64,
    },
    ClosedHandoffSnapshot {
        request: u64,
    },
    EffortProject {
        request: u64,
    },
    LaunchAgents,
    LaunchCatalog {
        kind: String,
    },
}

impl Call {
    fn op(&self) -> &'static str {
        match self {
            Self::Settings => "settings",
            Self::Global => "settings.global",
            Self::Project => "project.config",
            Self::Set { .. } => "settings.set",
            Self::Unset { .. } => "settings.unset",
            Self::Setup => "project.config.update",
            Self::Incidents { .. } => "diagnostics.incidents.read",
            Self::HarnessSettings { .. } => "settings.global",
            Self::SetupSkills { .. } => "setup.skills",
            Self::Inspect { .. } => "project.inspect",
            Self::DesktopFolders { .. } => DESKTOP_FOLDERS,
            Self::ProjectFolders { .. } => PROJECT_FOLDERS,
            Self::SessionList { .. } => "call",
            Self::ClosedHandoffSnapshot { .. } => "handoff.snapshot",
            Self::EffortProject { .. } => EFFORT_PROJECT,
            Self::LaunchAgents => "settings.global",
            Self::LaunchCatalog { .. } => "harness.catalog",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Reply {
    /// Every row as saved now (`settings`).
    Settings(Vec<SettingRow>),
    /// Every row as the host's global settings resolve it (`settings.global`).
    Global(Vec<SettingRow>),
    /// The rows of the key a write changed, as saved now. The engine returns only those.
    Written(Vec<SettingRow>),
    Project(Project),
    /// What a project setup save stored.
    Saved(Project),
    Incidents {
        request: u64,
        summary: Option<IncidentSummary>,
    },
    HarnessSettings {
        request: u64,
        rows: Vec<SettingRow>,
    },
    SetupSkills {
        request: u64,
        kind: SetupHarnessKind,
        available: bool,
    },
    Inspected {
        request: u64,
        key: String,
        root: Option<String>,
        selected: Option<String>,
    },
    DesktopFolders {
        request: u64,
        listing: Value,
    },
    ProjectFolders {
        request: u64,
        listing: Value,
    },
    SessionList {
        request: u64,
        sessions: Vec<(String, String)>,
    },
    ClosedHandoffSnapshot {
        request: u64,
        snapshot: ClosedHandoffSnapshot,
    },
    EffortProject {
        request: u64,
        project: EffortProject,
    },
    LaunchAgents(Vec<SettingRow>),
    LaunchCatalog {
        kind: String,
        models: Vec<(String, String)>,
        efforts: Vec<String>,
    },
    /// The engine refused the call, or this host cannot take it. Nothing was changed.
    Refused {
        call: Call,
        message: String,
    },
    /// The host went away before answering. A write may or may not have been applied: read the
    /// saved value again and never send it again by itself.
    Lost {
        call: Call,
    },
}

/// The owner's saved final document and its recorded time.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ClosedHandoffSnapshot {
    pub text: String,
    pub at: Option<String>,
}

/// `effort.project.inspect`: one effort, and the owner's own choices for it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EffortProject {
    pub effort: String,
    pub session: Option<String>,
    pub projects: Vec<ExistingProject>,
    /// Why the owner would refuse any assignment now, in its words.
    pub problem: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExistingProject {
    pub key: String,
    pub name: String,
    pub root: String,
    /// Covers the effort's association and `joining`: an assignment sends it back.
    pub revision: String,
    /// What joining does to the settings in effect, or why the owner refuses this project.
    pub joining: Result<ProjectEffect, String>,
}

/// The owner's resolved difference; Rune only words it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ProjectEffect {
    pub adopted: Vec<String>,
    pub changed: Vec<SettingChange>,
    pub dropped: Vec<String>,
    pub checkout: Vec<SettingChange>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SettingChange {
    pub key: String,
    pub from: Option<String>,
    pub to: String,
}

/// A call in flight: the effort it is for and what it asked.
pub(super) struct Pending {
    session: String,
    call: Call,
}

#[derive(Clone, Debug, PartialEq)]
pub struct IncidentSummary {
    pub groups: Vec<IncidentGroup>,
    pub evicted: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct IncidentGroup {
    pub code: &'static str,
    pub build: String,
    pub count: u64,
}

/// The operations Settings needs from a host to show each part, and to change it.
pub const READS: [&str; 2] = ["settings", "project.config"];
pub const SETTING_WRITES: [&str; 2] = ["settings.set", "settings.unset"];
pub const SETUP_WRITE: &str = "project.config.update";
/// Rune peer relay only. The local engine registry has no such operation.
pub const DESKTOP_FOLDERS: &str = "desktop.folders";
pub const PROJECT_FOLDERS: &str = "project.folders";
pub const EFFORT_PROJECT: &str = "effort.project.inspect";
/// Answered for the client's own host only, as the gateway's `browserLocalOnly` answers
/// `projectConfig` and `projectConfigUpdate`: no client offers project setup on a connection (EFT-326).
const OWN_HOST_ONLY: [&str; 5] = [
    EFFORT_PROJECT,
    "project.config",
    SETUP_WRITE,
    "diagnostics.incidents.read",
    "setup.skills",
];

impl Reads {
    /// Use the owner's existing global settings operation with an independent Setup generation.
    pub fn setup_harness_settings(&mut self, request: u64) -> Option<Update> {
        if let Some(link) = self.links.get_mut("local") {
            link.config
                .retain(|_, pending| !matches!(pending.call, Call::HarnessSettings { .. }));
        }
        self.config_call("local", "", Call::HarnessSettings { request }, json!({}))
    }

    /// The existing owner-side skill discovery accepts a fixed known harness kind only.
    pub fn setup_skills(&mut self, request: u64, kind: SetupHarnessKind) -> Option<Update> {
        if let Some(link) = self.links.get_mut("local") {
            link.config
                .retain(|_, pending| !matches!(pending.call, Call::SetupSkills { .. }));
        }
        self.config_call(
            "local",
            "",
            Call::SetupSkills { request, kind },
            json!({"kind":kind.as_str()}),
        )
    }

    pub fn launch_agents(&mut self) -> Option<Update> {
        self.config_call("local", "", Call::LaunchAgents, json!({}))
    }

    pub fn launch_catalog(&mut self, kind: &str) -> Option<Update> {
        self.config_call(
            "local",
            "",
            Call::LaunchCatalog { kind: kind.into() },
            json!({"kind": kind}),
        )
    }

    pub fn desktop_folders(
        &mut self,
        host: &str,
        request: u64,
        path: Option<&str>,
    ) -> Option<Update> {
        self.config_call(
            host,
            "",
            Call::DesktopFolders { request },
            json!({"path": path}),
        )
    }

    pub fn project_folders(
        &mut self,
        host: &str,
        request: u64,
        path: Option<&str>,
    ) -> Option<Update> {
        let call = Call::ProjectFolders { request };
        if path.is_some_and(|path| !path.starts_with('/') || path.contains('\0')) {
            return Some(config_update(
                host,
                "",
                0,
                Reply::Refused {
                    call,
                    message: "Choose an absolute folder on this owner.".into(),
                },
            ));
        }
        self.config_call(host, "", call, json!({"path": path}))
    }

    pub fn config_epoch(&self, host: &str, op: &str) -> Option<u64> {
        if !self.offers(host, op) {
            return None;
        }
        Some(self.links[host].epoch)
    }

    pub fn inspect_launch_folder(&mut self, request: u64, folder: &str) -> Option<Update> {
        self.inspect_owner_folder("local", request, folder)
    }

    pub fn inspect_owner_folder(
        &mut self,
        host: &str,
        request: u64,
        folder: &str,
    ) -> Option<Update> {
        self.config_call(
            host,
            "",
            Call::Inspect { request },
            json!({"host":host,"checkout":folder}),
        )
    }

    pub fn list_adoptable_sessions(&mut self, request: u64) -> Option<Update> {
        self.config_call(
            "local",
            "",
            Call::SessionList { request },
            json!({"method":"session.list"}),
        )
    }

    /// Read one registered effort's session, revision and the projects its local owner has.
    pub fn effort_project(&mut self, effort: &str, request: u64) -> Option<Update> {
        self.config_call(
            "local",
            effort,
            Call::EffortProject { request },
            json!({"host":"local","effort":effort}),
        )
    }

    /// Read the existing sanitized desktop preview from the local application relay.
    pub fn setup_incidents(&mut self, request: u64) -> Option<Update> {
        if let Some(link) = self.links.get_mut("local").filter(|link| link.app_audience) {
            link.config
                .retain(|_, pending| !matches!(pending.call, Call::Incidents { .. }));
            return self.config_call(
                "local",
                "",
                Call::Incidents { request },
                json!({"build": env!("CARGO_PKG_VERSION")}),
            );
        }
        Some(config_update(
            "local",
            "",
            0,
            Reply::Incidents {
                request,
                summary: None,
            },
        ))
    }

    /// Read only the exact registered effort's saved final handoff on its owner.
    /// config_call requires the advertised v1 capability even if Rex is down.
    #[allow(dead_code)] // The closed-effort route consumes this registered adapter in its own slice.
    pub fn closed_handoff_snapshot(
        &mut self,
        host: &str,
        effort: &str,
        request: u64,
    ) -> Option<Update> {
        let call = Call::ClosedHandoffSnapshot { request };
        if !valid_handoff_effort(effort) {
            return Some(config_update(
                host,
                effort,
                0,
                Reply::Refused {
                    call,
                    message: "The owner requires an exact registered closed effort name.".into(),
                },
            ));
        }
        self.config_call(host, effort, call, json!({"effort": effort}))
    }

    /// Whether `host` answers `op` now: connected, negotiated, and advertising it. Settings never
    /// needs Rex, so a host whose Rex is down still answers.
    pub fn offers(&self, host: &str, op: &str) -> bool {
        (host != "local" || op != DESKTOP_FOLDERS)
            && (host == "local" || !OWN_HOST_ONLY.contains(&op))
            && self.links.get(host).is_some_and(|link| {
                matches!(link.status, HostStatus::Ready | HostStatus::RexDown)
                    && link.version == 1
                    && link.operations.iter().any(|o| o == op)
            })
    }

    /// Reads the effort's settings or its project's setup. A host that cannot answer is sent
    /// nothing, and the refusal is returned at once.
    pub fn config_read(&mut self, host: &str, session: &str, call: Call) -> Option<Update> {
        debug_assert!(matches!(call, Call::Settings | Call::Project));
        self.config_call(host, session, call, json!({"effort": session}))
    }

    /// Reads `host`'s global settings. The reply names no effort (its session is empty).
    pub fn config_global(&mut self, host: &str) -> Option<Update> {
        self.config_call(host, "", Call::Global, json!({}))
    }

    /// Writes `value` (a JSON text) as `host`'s global value of `key`; the engine takes only the
    /// keys a client may change for every effort (`scopedSettingEditable`). The reply names no
    /// effort.
    pub fn config_set_global(&mut self, host: &str, key: &str, value: String) -> Option<Update> {
        let params = json!({"scope": {"kind": "global"}, "key": key, "value": value});
        self.config_call(host, "", Call::Set { key: key.into() }, params)
    }

    /// Correlate a global read with the caller's local request ID. The wire operation and
    /// reply are identical to `config_global`; other consumers can have global reads in flight.
    pub fn config_global_tracked(&mut self, host: &str) -> (u64, Option<Update>) {
        let refused = self.config_global(host);
        let id = if refused.is_some() {
            0
        } else {
            self.links[host].last_id
        };
        (id, refused)
    }

    /// The corresponding request ID for an existing global settings.set call.
    pub fn config_set_global_tracked(
        &mut self,
        host: &str,
        key: &str,
        value: String,
    ) -> (u64, Option<Update>) {
        let refused = self.config_set_global(host, key, value);
        let id = if refused.is_some() {
            0
        } else {
            self.links[host].last_id
        };
        (id, refused)
    }

    /// Writes `value` (a JSON text, as `rex-effort config set` takes it) as this effort's own
    /// value of `key`, or removes the effort's own value when `value` is `None`.
    pub fn config_set(
        &mut self,
        host: &str,
        session: &str,
        key: &str,
        value: Option<String>,
    ) -> Option<Update> {
        let scope = json!({"kind": "effort", "effort": session});
        match value {
            Some(value) => self.config_call(
                host,
                session,
                Call::Set { key: key.into() },
                json!({"scope": scope, "key": key, "value": value}),
            ),
            None => self.config_call(
                host,
                session,
                Call::Unset { key: key.into() },
                json!({"scope": scope, "key": key}),
            ),
        }
    }

    /// Saves project setup `changes` with the revision the form loaded, so the engine refuses
    /// the save if the setup was saved elsewhere since (EFT-290).
    pub fn config_setup(
        &mut self,
        host: &str,
        session: &str,
        changes: Value,
        revision: Option<&str>,
    ) -> Option<Update> {
        let mut params = json!({"effort": session, "changes": changes});
        if let Some(revision) = revision {
            params["setup_revision"] = revision.into();
        }
        self.config_call(host, session, Call::Setup, params)
    }

    fn config_call(
        &mut self,
        host: &str,
        session: &str,
        call: Call,
        params: Value,
    ) -> Option<Update> {
        if !self.offers(host, call.op()) {
            let message = match self.links.get(host) {
                None => format!("No host named {host}."),
                Some(link) if link.status == HostStatus::Disconnected => {
                    format!("Host {host} is not connected.")
                }
                Some(_) if OWN_HOST_ONLY.contains(&call.op()) => format!(
                    "Project setup for {host} changes on {host} itself, in its Effort app or with rex-effort project-config there."
                ),
                Some(_) => format!("Host {host} does not offer {}.", call.op()),
            };
            return Some(config_update(
                host,
                session,
                0,
                Reply::Refused { call, message },
            ));
        }
        let link = self.links.get_mut(host).expect("offers found the host");
        if link.can_target(session).is_err() {
            return Some(config_update(
                host,
                session,
                0,
                Reply::Refused {
                    call,
                    message:
                        "The owner returned an ambiguous effort selector. Refresh its inventory."
                            .into(),
                },
            ));
        }
        link.last_id += 1;
        let id = link.last_id;
        let frame = link.frame(id, call.op(), &params);
        link.config.insert(
            id,
            Pending {
                session: session.into(),
                call,
            },
        );
        self.outgoing.push((host.into(), frame.to_string()));
        None
    }

    /// The reply to a config call, if `id` was one.
    pub(super) fn config_frame(&mut self, host: &str, id: u64, frame: &Value) -> Option<Update> {
        let pending = self.links.get_mut(host)?.config.remove(&id)?;
        let Pending { session, call } = pending;
        let reply = if frame["code"] == "unconfirmed" {
            // A peer relay's own code: its host did not say whether the change was saved.
            Reply::Lost { call }
        } else if frame.get("code").is_some() {
            let message = frame["error"]
                .as_str()
                .filter(|m| !m.is_empty())
                .or(frame["code"].as_str())
                .unwrap_or("refused")
                .to_owned();
            Reply::Refused { call, message }
        } else {
            let result = &frame["result"];
            let parsed = match call {
                Call::Project => project(result).map(Reply::Project),
                Call::Setup => project(result).map(Reply::Saved),
                Call::Settings => setting_rows(result).map(Reply::Settings),
                Call::Global => setting_rows(result).map(Reply::Global),
                Call::LaunchAgents => setting_rows(result).map(Reply::LaunchAgents),
                Call::ClosedHandoffSnapshot { request } => closed_handoff_snapshot(result)
                    .map(|snapshot| Reply::ClosedHandoffSnapshot { request, snapshot }),
                Call::EffortProject { request } => effort_project(result)
                    .filter(|project| project.effort == session)
                    .map(|project| Reply::EffortProject { request, project }),
                Call::LaunchCatalog { ref kind } => catalog(kind, result),
                Call::Set { .. } | Call::Unset { .. } => setting_rows(result).map(Reply::Written),
                Call::Incidents { request } => Some(Reply::Incidents {
                    request,
                    summary: incident_summary(result),
                }),
                Call::HarnessSettings { request } => {
                    setting_rows(result).map(|rows| Reply::HarnessSettings { request, rows })
                }
                Call::SetupSkills { request, kind } => {
                    result.as_bool().map(|available| Reply::SetupSkills {
                        request,
                        kind,
                        available,
                    })
                }
                Call::Inspect { request } if result["host"] == host => result["key"]
                    .as_str()
                    .filter(|key| !key.trim().is_empty())
                    .map(|key| Reply::Inspected {
                        request,
                        key: key.into(),
                        root: result["root"].as_str().map(str::to_owned),
                        selected: result["selected"].as_str().map(str::to_owned),
                    }),
                Call::Inspect { .. } => None,
                Call::DesktopFolders { request } => Some(Reply::DesktopFolders {
                    request,
                    listing: result.clone(),
                }),
                Call::ProjectFolders { request } if frame["version"] == 1 => {
                    Some(Reply::ProjectFolders {
                        request,
                        listing: result.clone(),
                    })
                }
                Call::ProjectFolders { .. } => None,
                Call::SessionList { request } => result["sessions"].as_array().and_then(|rows| {
                    let sessions = rows
                        .iter()
                        .map(|row| {
                            Some((
                                row["session_id"].as_str()?.to_owned(),
                                row["label"].as_str()?.to_owned(),
                            ))
                        })
                        .collect::<Option<_>>()?;
                    Some(Reply::SessionList { request, sessions })
                }),
            };
            parsed.unwrap_or(Reply::Refused {
                call,
                message: "The engine's answer was not understood.".into(),
            })
        };
        Some(config_update(host, &session, id, reply))
    }

    /// The host's relay ended: every call in flight is reported lost, none is sent again.
    pub(super) fn lose_config(&mut self, host: &str) -> Vec<Update> {
        let Some(link) = self.links.get_mut(host) else {
            return vec![];
        };
        let mut lost: Vec<_> = link.config.drain().collect();
        lost.sort_by_key(|(id, _)| *id);
        lost.into_iter()
            .map(|(id, p)| config_update(host, &p.session, id, Reply::Lost { call: p.call }))
            .collect()
    }
}

/// Exact owner protocol validation, without interpreting punctuation as routing.
pub(crate) fn valid_handoff_effort(effort: &str) -> bool {
    !effort.is_empty()
        && !matches!(effort, "." | "..")
        && !effort.chars().any(|c| matches!(c, '/' | '\\' | '\0'))
}

pub(crate) fn closed_handoff_snapshot(result: &Value) -> Option<ClosedHandoffSnapshot> {
    if result.as_object()?.len() != 3 || result["final"] != true {
        return None;
    }
    let at = match result.get("at")? {
        Value::Null => None,
        Value::String(value) => Some(value.clone()),
        _ => return None,
    };
    let text = result.get("text")?.as_str()?;
    if text.is_empty() || text.encode_utf16().count() > 262_144 {
        return None;
    }
    Some(ClosedHandoffSnapshot {
        text: text.into(),
        at,
    })
}

fn project_effect(value: &Value) -> Option<ProjectEffect> {
    let keys = |name: &str| -> Option<Vec<String>> {
        let rows = value[name].as_array()?.iter();
        rows.map(|key| key.as_str().map(str::to_owned)).collect()
    };
    let changes = |name: &str| -> Option<Vec<SettingChange>> {
        let rows = value[name].as_array()?.iter();
        rows.map(|row| {
            Some(SettingChange {
                key: row["key"].as_str()?.into(),
                from: row["from"].as_str().map(str::to_owned),
                to: row["to"].as_str()?.into(),
            })
        })
        .collect()
    };
    Some(ProjectEffect {
        adopted: keys("adopted")?,
        changed: changes("changed")?,
        dropped: keys("dropped")?,
        checkout: changes("checkout")?,
    })
}

fn effort_project(result: &Value) -> Option<EffortProject> {
    if result["host"] != "local" {
        return None;
    }
    let text = |value: &Value| value.as_str().map(str::to_owned);
    Some(EffortProject {
        effort: text(&result["effort"])?,
        session: text(&result["session"]),
        projects: result["projects"]
            .as_array()?
            .iter()
            .map(|row| {
                Some(ExistingProject {
                    key: text(&row["key"])?,
                    name: text(&row["name"])?,
                    root: text(&row["root"])?,
                    revision: text(&row["revision"])?,
                    joining: match text(&row["problem"]["message"]) {
                        Some(problem) => Err(problem),
                        None => Ok(project_effect(&row["effect"])?),
                    },
                })
            })
            .collect::<Option<_>>()?,
        problem: text(&result["problem"]["message"]),
    })
}

fn catalog(kind: &str, result: &Value) -> Option<Reply> {
    let models = result["models"]
        .as_array()?
        .iter()
        .map(|row| {
            Some((
                row["id"].as_str()?.to_owned(),
                row["label"].as_str()?.to_owned(),
            ))
        })
        .collect::<Option<_>>()?;
    let efforts = result["efforts"]
        .as_array()?
        .iter()
        .map(|level| level.as_str().map(str::to_owned))
        .collect::<Option<_>>()?;
    Some(Reply::LaunchCatalog {
        kind: kind.into(),
        models,
        efforts,
    })
}

fn config_update(host: &str, session: &str, id: u64, reply: Reply) -> Update {
    Update::Config {
        host: host.into(),
        session: session.into(),
        id,
        reply,
    }
}

fn setting_rows(result: &Value) -> Option<Vec<SettingRow>> {
    result
        .as_array()?
        .iter()
        .map(|row| {
            Some(SettingRow {
                key: row["key"].as_str()?.to_owned(),
                value: row.get("value").cloned().unwrap_or(Value::Null),
                source: row["source"].as_str().unwrap_or_default().to_owned(),
                problem: row["problem"].as_str().unwrap_or_default().to_owned(),
                area: row["area"].as_str().unwrap_or_default().to_owned(),
            })
        })
        .collect()
}

fn incident_summary(value: &Value) -> Option<IncidentSummary> {
    if value["version"].as_u64() != Some(1) || value["scope"] != "desktop" {
        return None;
    }
    // Retain only the fields that the local Setup view actually displays.
    const CODES: &[&str] = &[
        "renderer.bootstrap",
        "renderer.error",
        "renderer.rejection",
        "renderer.boundary",
        "electron.renderer-crash",
        "electron.renderer-oom",
        "electron.renderer-killed",
        "electron.renderer-launch-failed",
        "electron.renderer-integrity",
        "electron.renderer-abnormal",
        "electron.renderer-hang",
        "ui.stale-view",
        "ui.notification-failed",
        "ui.recovered",
    ];
    let count = |value: &Value| value.as_u64().filter(|n| *n <= 1_000_000);
    let rows = value["incidents"]
        .as_array()?
        .iter()
        .take(40)
        .filter_map(|group| {
            Some(IncidentGroup {
                code: CODES.iter().copied().find(|code| group["code"] == *code)?,
                build: group["build"]
                    .as_str()
                    .filter(|build| safe_incident_build(build))
                    .unwrap_or("unknown")
                    .into(),
                count: count(&group["count"]).filter(|n| *n != 0)?,
            })
        });
    let mut groups: Vec<IncidentGroup> = Vec::new();
    for row in rows {
        if let Some(group) = groups
            .iter_mut()
            .find(|g| g.code == row.code && g.build == row.build)
        {
            group.count += row.count;
        } else {
            groups.push(row);
        }
    }
    Some(IncidentSummary {
        groups,
        evicted: count(&value["evictedGroups"]).unwrap_or_default(),
    })
}

fn safe_incident_build(build: &str) -> bool {
    let digits = |part: &str, max| {
        !part.is_empty() && part.len() <= max && part.bytes().all(|b| b.is_ascii_digit())
    };
    let (core, suffix) = build
        .split_once('-')
        .map_or((build, None), |(core, suffix)| (core, Some(suffix)));
    core.split('.').count() == 3
        && core.split('.').all(|part| digits(part, 4))
        && suffix.is_none_or(|suffix| {
            let (kind, revision) = suffix
                .split_once('.')
                .map_or((suffix, None), |(kind, revision)| (kind, Some(revision)));
            matches!(kind, "alpha" | "beta" | "rc" | "dev")
                && revision.is_none_or(|revision| digits(revision, 6))
        })
}

fn project(result: &Value) -> Option<Project> {
    Some(Project {
        name: result["name"].as_str()?.to_owned(),
        root: result["root"].as_str().unwrap_or_default().to_owned(),
        host: result["host"].as_str().unwrap_or_default().to_owned(),
        folders: result["folders"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|f| f["path"].as_str().map(str::to_owned))
            .collect(),
        revision: result["setup_revision"].as_str().map(str::to_owned),
    })
}
