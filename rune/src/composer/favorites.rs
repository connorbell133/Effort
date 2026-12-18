//! The desktop's single model-favorites list (`burst.model_favorites`) lives on the Local
//! settings owner, even when a picker offers models from a peer. Existing global settings
//! operations carry the list; request IDs correlate our reads independently of Voice's reads.
use std::collections::VecDeque;

use crate::{
    Shell,
    engine::{
        HostStatus, Update,
        composer::Scope,
        config::{Reply, SettingRow},
    },
    model::Target,
};

const KEY: &str = "burst.model_favorites";
const MAX: usize = 200;
const WRITE_UNCONFIRMED: &str = "The favorite change was not confirmed by This Mac.";

fn valid_kind(kind: &str) -> bool {
    let mut bytes = kind.bytes();
    kind.len() <= 32
        && bytes.next().is_some_and(|b| b.is_ascii_lowercase())
        && bytes.all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn valid_model(model: &str) -> bool {
    let mut bytes = model.bytes();
    let word = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
    model.len() <= 200
        && bytes.next().is_some_and(word)
        && bytes.all(|b| word(b) || b".:/[]-".contains(&b))
}

pub(super) fn key(kind: &str, model: &str) -> Option<String> {
    (valid_kind(kind) && valid_model(model)).then(|| format!("{kind}/{model}"))
}

fn list(rows: &[SettingRow]) -> Option<Vec<String>> {
    // An older owner can advertise global settings without exposing this particular key.
    // An absent or unreadable value cannot safely authorize a whole-array replacement.
    let row = rows
        .iter()
        .find(|row| row.key == KEY && row.problem.is_empty())?;
    Some(
        row.value
            .as_array()?
            .iter()
            .filter_map(|value| {
                let (kind, model) = value.as_str()?.split_once('/')?;
                key(kind, model)
            })
            .take(MAX)
            .collect(),
    )
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Intent {
    scope: Scope,
    generation: u64,
    key: String,
    on: bool,
}

impl Intent {
    fn apply(&self, values: &mut Vec<String>) -> bool {
        let other = values.iter().filter(|value| *value != &self.key).count();
        if self.on && other >= MAX {
            return false;
        }
        values.retain(|value| value != &self.key);
        if self.on {
            values.push(self.key.clone());
        }
        true
    }
}

#[derive(Debug)]
enum Operation {
    Read {
        intent: Option<Intent>,
        revision: u64,
    },
    Write(Intent),
}

#[derive(Default)]
pub(super) struct Favorites {
    confirmed: Option<Vec<String>>,
    pending: Option<(u64, Operation)>,
    queue: VecDeque<Intent>,
    ready: Option<Intent>,
    refresh: bool,
    /// Local invalidation counter, incremented on the existing config-changed event. The owner
    /// does not offer an array compare-and-swap; never dispatch using a known stale read.
    revision: u64,
    generation: u64,
    active: bool,
    error: Option<&'static str>,
}

impl Favorites {
    pub(super) fn opened(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        self.active = true;
        self.queue.clear();
        self.ready = None;
        self.refresh = true;
        self.error = None;
    }

    pub(super) fn closed(&mut self) {
        if self.active {
            self.active = false;
            self.generation = self.generation.wrapping_add(1);
            self.queue.clear();
            self.ready = None;
        }
    }

    pub(super) fn visible(&self) -> Option<Vec<String>> {
        let mut list = self.confirmed.clone()?;
        if let Some((_, operation)) = &self.pending {
            match operation {
                Operation::Read {
                    intent: Some(intent),
                    ..
                } if intent.generation == self.generation => {
                    intent.apply(&mut list);
                }
                Operation::Write(intent) => {
                    intent.apply(&mut list);
                }
                Operation::Read { .. } => {}
            }
        }
        if let Some(intent) = &self.ready {
            intent.apply(&mut list);
        }
        for intent in &self.queue {
            intent.apply(&mut list);
        }
        Some(list)
    }

    pub(super) fn unconfirmed_write(&self) -> Option<&'static str> {
        self.error.filter(|error| *error == WRITE_UNCONFIRMED)
    }

    pub(super) fn dismiss_unconfirmed_write(&mut self) {
        if self.unconfirmed_write().is_some() {
            self.error = None;
        }
    }

    /// The picker may display a cached list during a refresh. Expose that state rather than
    /// presenting it as confirmed; a queued toggle still requires its own fresh owner read.
    pub(super) fn status(&self) -> Option<&'static str> {
        if let Some(error) = self.error {
            return Some(error);
        }
        match self.pending.as_ref().map(|(_, operation)| operation) {
            Some(Operation::Write(_)) => Some("Saving model favorites on This Mac…"),
            Some(Operation::Read { .. }) if self.confirmed.is_none() => {
                Some("Reading model favorites from This Mac…")
            }
            Some(Operation::Read { .. }) => Some("Refreshing model favorites from This Mac…"),
            None if self.refresh && self.confirmed.is_some() => {
                Some("Refreshing model favorites from This Mac…")
            }
            None => None,
        }
    }

    pub(super) fn receive(&mut self, update: &Update) {
        match update {
            Update::ConfigChanged { host } if host == "local" => {
                self.revision = self.revision.wrapping_add(1);
                self.refresh = true;
            }
            Update::Host {
                host,
                status: HostStatus::Ready | HostStatus::RexDown,
            } if host == "local" && self.confirmed.is_none() => {
                self.refresh = true;
            }
            Update::Host {
                host,
                status: HostStatus::Disconnected | HostStatus::Unsupported,
            } if host == "local" => {
                let uncertain = matches!(self.pending.as_ref(), Some((_, Operation::Write(_))))
                    || self.error == Some(WRITE_UNCONFIRMED);
                self.confirmed = None;
                self.pending = None;
                self.ready = None;
                self.queue.clear();
                self.refresh = true;
                self.error = Some(if uncertain {
                    WRITE_UNCONFIRMED
                } else {
                    "Model favorites are unavailable on This Mac."
                });
            }
            Update::Config {
                host,
                session,
                id,
                reply,
            } if host == "local" && session.is_empty() => {
                let Some((_, operation)) = self.pending.take_if(|(pending, _)| *pending == *id)
                else {
                    return;
                };
                match (operation, reply) {
                    (Operation::Read { intent, revision }, Reply::Global(rows)) => {
                        if revision != self.revision {
                            // An intervening config event made this answer stale before use.
                            if let Some(intent) =
                                intent.filter(|intent| intent.generation == self.generation)
                            {
                                self.queue.push_front(intent);
                            }
                            self.refresh = true;
                        } else {
                            self.confirmed = list(rows);
                            self.ready = intent.filter(|intent| {
                                self.confirmed.is_some() && intent.generation == self.generation
                            });
                            self.refresh = false;
                            if self.confirmed.is_none() {
                                self.queue.clear();
                                self.error = Some(
                                    "This Mac did not provide a readable model favorites setting.",
                                );
                            } else if self.error != Some(WRITE_UNCONFIRMED) {
                                self.error = None;
                            }
                        }
                    }
                    (Operation::Write(intent), Reply::Written(rows)) => {
                        self.confirmed = list(rows);
                        // A valid owner snapshot can still show that the requested membership
                        // did not land, for example if another client's save won the race.
                        self.error = if self
                            .confirmed
                            .as_ref()
                            .is_some_and(|values| values.contains(&intent.key) == intent.on)
                        {
                            None
                        } else {
                            Some(WRITE_UNCONFIRMED)
                        };
                        // Read back after every save, including any intervening config event.
                        self.refresh = true;
                    }
                    (Operation::Write(_), _) => {
                        self.confirmed = None;
                        self.error = Some(WRITE_UNCONFIRMED);
                        self.refresh = true;
                    }
                    (Operation::Read { .. }, _) => {
                        self.confirmed = None;
                        self.ready = None;
                        self.queue.clear();
                        self.refresh = false;
                        self.error = Some(
                            "This Mac could not provide model favorites. Reopen the picker to retry.",
                        );
                    }
                }
            }
            _ => {}
        }
    }
}

impl Shell {
    pub(super) fn favorite_writable(&self) -> bool {
        self.live.as_ref().is_some_and(|live| {
            live.client.offers("local", "settings.global")
                && live.client.offers("local", "settings.set")
        })
    }

    fn valid_favorite_intent(&self, intent: &Intent) -> bool {
        self.composer.picker
            && self.composer.favorites.generation == intent.generation
            && self.composer.scope.as_ref() == Some(&intent.scope)
            && self.composer_target(&intent.scope.target)
            && self
                .composer
                .available_models(&intent.scope.target)
                .is_some_and(|models| {
                    models
                        .models
                        .iter()
                        .any(|model| key(&models.harness, &model.id).as_ref() == Some(&intent.key))
                })
    }

    pub(super) fn toggle_model_favorite(
        &mut self,
        target: &Target,
        harness: &str,
        model: &str,
        on: bool,
    ) {
        let Some(scope) = self.composer.scope.clone() else {
            return;
        };
        let Some(key) = key(harness, model) else {
            return;
        };
        let intent = Intent {
            scope,
            generation: self.composer.favorites.generation,
            key,
            on,
        };
        if intent.scope.target != *target
            || !self.valid_favorite_intent(&intent)
            || !self.favorite_writable()
        {
            return;
        }
        let Some(mut visible) = self.composer.favorites.visible() else {
            return;
        };
        if self.composer.favorites.queue.len() >= MAX || !intent.apply(&mut visible) {
            self.composer.favorites.error = Some("At most 200 model favorites can be saved.");
            return;
        }
        self.composer.favorites.error = None;
        self.composer.favorites.queue.push_back(intent);
        self.favorites_tick();
    }

    /// Each explicit toggle reads the current Local preference before sending a whole-list write.
    /// Only one such operation is in flight, and uncertainties trigger a read, never a retry of
    /// the write. A selection change retires intentions that have not dispatched yet.
    pub(super) fn favorites_tick(&mut self) -> bool {
        if !self.composer.picker {
            self.composer.favorites.closed();
            return false;
        }
        if self.composer.favorites.pending.is_some() {
            return false;
        }
        if !self
            .live
            .as_ref()
            .is_some_and(|live| live.client.offers("local", "settings.global"))
        {
            let state = &mut self.composer.favorites;
            if !state.refresh {
                return false;
            }
            state.refresh = false;
            if state.confirmed.take().is_some() && state.error.is_none() {
                state.error = Some("Model favorites are unavailable on This Mac.");
            }
            state.ready = None;
            state.queue.clear();
            return true;
        }
        if let Some(intent) = self.composer.favorites.ready.take()
            && self.valid_favorite_intent(&intent)
            && self.favorite_writable()
        {
            if self.composer.favorites.refresh {
                self.composer.favorites.queue.push_front(intent);
            } else if let Some(mut proposed) = self.composer.favorites.confirmed.clone() {
                if !intent.apply(&mut proposed) {
                    self.composer.favorites.error =
                        Some("At most 200 model favorites can be saved.");
                    return true;
                }
                if self.composer.favorites.confirmed.as_ref() != Some(&proposed) {
                    let value = serde_json::json!(proposed).to_string();
                    let (id, refused) = self
                        .live
                        .as_mut()
                        .unwrap()
                        .client
                        .config(|r| r.config_set_global_tracked("local", KEY, value));
                    self.composer.favorites.pending = Some((id, Operation::Write(intent)));
                    if let Some(update) = refused {
                        self.composer.favorites.receive(&update);
                    }
                    return true;
                }
            }
        }
        let mut intent = None;
        while let Some(queued) = self.composer.favorites.queue.pop_front() {
            if self.valid_favorite_intent(&queued) && self.favorite_writable() {
                intent = Some(queued);
                break;
            }
        }
        if intent.is_none() && !self.composer.favorites.refresh {
            return false;
        }
        let revision = self.composer.favorites.revision;
        let (id, refused) = self
            .live
            .as_mut()
            .unwrap()
            .client
            .config(|r| r.config_global_tracked("local"));
        self.composer.favorites.pending = Some((id, Operation::Read { intent, revision }));
        if let Some(update) = refused {
            self.composer.favorites.receive(&update);
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn row(values: Value) -> SettingRow {
        SettingRow {
            key: KEY.into(),
            value: values,
            source: "global".into(),
            problem: String::new(),
            area: "Burst".into(),
        }
    }

    use serde_json::Value;

    fn update(id: u64, reply: Reply) -> Update {
        Update::Config {
            host: "local".into(),
            session: String::new(),
            id,
            reply,
        }
    }

    fn intent(generation: u64, model: &str) -> Intent {
        Intent {
            scope: Scope::new(Target::worker("studio", "Atlas", "block:a"), Some("codex")),
            generation,
            key: key("codex", model).unwrap(),
            on: true,
        }
    }

    #[test]
    fn favorites_match_owner_key_validation_and_limit() {
        assert_eq!(
            list(&[row(json!([
                "claude/opus",
                "codex/namespace/model",
                "Bad/model",
                "claude/--x y",
                "opus",
                3
            ]))])
            .unwrap(),
            ["claude/opus", "codex/namespace/model"]
        );
        assert_eq!(
            key("opencode", "model[1m]"),
            Some("opencode/model[1m]".into())
        );
        assert!(key("codex", "bad model").is_none());
        assert!(list(&[]).is_none());
        assert!(list(&[row(json!(null))]).is_none());
        assert_eq!(list(&[row(json!([]))]), Some(vec![]));
        let mut values = vec!["claude/shared".into(), "opencode/other".into()];
        assert!(intent(1, "shared").apply(&mut values));
        assert_eq!(values, ["claude/shared", "opencode/other", "codex/shared"]);
        assert!(
            Intent {
                on: false,
                ..intent(1, "shared")
            }
            .apply(&mut values)
        );
        assert_eq!(values, ["claude/shared", "opencode/other"]);
        let mut full = (0..MAX).map(|i| format!("claude/m{i}")).collect::<Vec<_>>();
        assert!(!intent(1, "new").apply(&mut full));
        assert_eq!(full.len(), MAX);
    }

    #[test]
    fn read_correlation_revision_and_lost_write_never_replay_an_intent() {
        let mut favorites = Favorites::default();
        favorites.opened();
        favorites.confirmed = Some(vec!["claude/shared".into()]);
        let intent = intent(favorites.generation, "shared");
        favorites.pending = Some((
            10,
            Operation::Read {
                intent: Some(intent.clone()),
                revision: favorites.revision,
            },
        ));
        favorites.receive(&update(9, Reply::Global(vec![row(json!(["codex/stale"]))])));
        assert_eq!(favorites.confirmed.as_ref().unwrap(), &["claude/shared"]);
        favorites.receive(&Update::ConfigChanged {
            host: "local".into(),
        });
        assert_eq!(
            favorites.status(),
            Some("Refreshing model favorites from This Mac…")
        );
        favorites.receive(&update(
            10,
            Reply::Global(vec![row(json!(["codex/stale"]))]),
        ));
        assert!(favorites.ready.is_none());
        assert_eq!(favorites.queue.pop_front(), Some(intent.clone()));
        assert!(favorites.refresh);
        favorites.pending = Some((
            11,
            Operation::Read {
                intent: Some(intent.clone()),
                revision: favorites.revision,
            },
        ));
        favorites.receive(&update(
            11,
            Reply::Global(vec![row(json!(["opencode/other"]))]),
        ));
        assert_eq!(favorites.ready.take(), Some(intent.clone()));
        assert_eq!(favorites.confirmed.as_ref().unwrap(), &["opencode/other"]);
        favorites.pending = Some((12, Operation::Write(intent)));
        assert_eq!(
            favorites.status(),
            Some("Saving model favorites on This Mac…")
        );
        favorites.receive(&update(
            12,
            Reply::Lost {
                call: crate::engine::config::Call::Set { key: KEY.into() },
            },
        ));
        assert!(favorites.confirmed.is_none() && favorites.refresh);
        assert!(
            favorites.pending.is_none() && favorites.ready.is_none() && favorites.queue.is_empty()
        );
        assert_eq!(favorites.status(), Some(WRITE_UNCONFIRMED));
    }

    #[test]
    fn owner_snapshot_without_requested_membership_and_disconnect_keep_uncertainty() {
        let mut favorites = Favorites::default();
        favorites.opened();
        let requested = intent(favorites.generation, "shared");
        favorites.pending = Some((15, Operation::Write(requested.clone())));
        favorites.receive(&update(
            15,
            Reply::Written(vec![row(json!(["claude/other"]))]),
        ));
        assert_eq!(favorites.visible().unwrap(), ["claude/other"]);
        assert_eq!(favorites.status(), Some(WRITE_UNCONFIRMED));
        assert!(favorites.queue.is_empty() && favorites.refresh);
        favorites.pending = Some((16, Operation::Write(requested)));
        favorites.receive(&Update::Host {
            host: "local".into(),
            status: HostStatus::Disconnected,
        });
        assert_eq!(favorites.status(), Some(WRITE_UNCONFIRMED));
        assert!(
            favorites.pending.is_none()
                && favorites.visible().is_none()
                && favorites.queue.is_empty()
        );
    }

    #[test]
    fn retired_picker_intent_does_not_survive_a_b_a() {
        let mut favorites = Favorites::default();
        favorites.opened();
        let old = intent(favorites.generation, "old");
        favorites.pending = Some((
            5,
            Operation::Read {
                intent: Some(old),
                revision: favorites.revision,
            },
        ));
        favorites.closed();
        favorites.opened();
        favorites.receive(&update(
            5,
            Reply::Global(vec![row(json!(["claude/current"]))]),
        ));
        assert!(favorites.ready.is_none());
        assert_eq!(favorites.visible().unwrap(), ["claude/current"]);
    }
}
