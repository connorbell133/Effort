//! Mirrors the SDK Board cache and the v1 Board stream contract. One observation
//! belongs to one effort on a bound relay. Only full reads can establish an epoch.

use std::collections::HashSet;

use serde_json::Value;

use super::{Rows, WorkerRow, string};
use crate::model::{InboxItem, InboxKind};

/// Each direct owner identifies itself as local. The caller binds it to the UI host.
const OWNER: &str = "local";

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Revision {
    epoch: String,
    sequence: u64,
}

impl Revision {
    fn read(value: Option<&Value>) -> Result<Option<Self>, ()> {
        value
            .map(|value| {
                if value["host"] != OWNER || !value["observedAt"].is_string() {
                    return Err(());
                }
                Ok(Self {
                    epoch: string(&value["epoch"]).ok_or(())?,
                    sequence: value["sequence"]
                        .as_u64()
                        .filter(|&n| n <= 9_007_199_254_740_991)
                        .ok_or(())?,
                })
            })
            .transpose()
    }

    fn covers(&self, next: &Self) -> bool {
        self.epoch == next.epoch && self.sequence >= next.sequence
    }
}

#[derive(Default)]
pub(super) struct Board {
    home: Option<Value>,
    revision: Option<Revision>,
    retired: HashSet<String>,
    /// A reconnect freezes deltas until an authoritative read validates this baseline again.
    reconnecting: Option<Disconnect>,
    /// The ahead-of-base event may arrive while a read is already in flight. If that read
    /// doesn't cover the event, ask again. An unrevisioned gap has no comparable watermark.
    deferred: Option<Option<Revision>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Disconnect {
    Relay,
    Rex,
}

pub(super) enum Patch {
    Ignored,
    Applied(Option<Rows>),
    Refresh(Option<Revision>),
}

impl Board {
    pub(super) fn disconnected(&mut self, reason: Disconnect) {
        if self.reconnecting != Some(Disconnect::Relay) {
            self.reconnecting = Some(reason);
        }
        self.deferred = None;
    }

    pub(super) fn defer(&mut self, revision: Option<Revision>) {
        match (&self.deferred, &revision) {
            (Some(None), _) => {}
            (Some(Some(old)), Some(next)) if old.covers(next) => {}
            _ => self.deferred = Some(revision),
        }
    }

    pub(super) fn take_follow_up(&mut self) -> bool {
        match self.deferred.take() {
            None => false,
            Some(None) => true,
            Some(Some(revision)) => !self.stale(&revision),
        }
    }

    fn stale(&self, revision: &Revision) -> bool {
        self.retired.contains(&revision.epoch)
            || self
                .revision
                .as_ref()
                .is_some_and(|old| old.covers(revision))
    }

    pub(super) fn workers(&self) -> Option<Rows> {
        if self.reconnecting.is_some() {
            return None;
        }
        rows(self.home.as_ref()?)
    }

    pub(super) fn epoch(&self) -> Option<&str> {
        self.revision
            .as_ref()
            .map(|revision| revision.epoch.as_str())
    }

    pub(super) fn matches_snapshot(&self, home: &Value) -> bool {
        self.reconnecting.is_none() && self.home.as_ref() == Some(home)
    }

    pub(super) fn snapshot(
        &mut self,
        effort: &str,
        home: Value,
        legacy_owner: bool,
    ) -> Result<Option<Rows>, ()> {
        if !home["host"].is_string() || !home["name"].is_string() {
            return Err(());
        }
        if home["host"] != OWNER
            || home["name"] != effort
            || home["revision"]["host"]
                .as_str()
                .is_some_and(|host| host != OWNER)
        {
            return Ok(None);
        }
        let next = Revision::read(home.get("revision"))?;
        match (&self.revision, &next) {
            (_, Some(next)) if self.retired.contains(&next.epoch) => return Ok(None),
            (Some(old), Some(next)) if old.covers(next) => {
                if self.reconnecting.is_some() && old == next {
                    self.reconnecting = None;
                    return Ok(self.workers());
                }
                return Ok(None);
            }
            (Some(_), None) if self.reconnecting != Some(Disconnect::Relay) || !legacy_owner => {
                return Ok(None);
            }
            _ => {}
        }

        let rows = rows(&home).ok_or(())?;
        if let Some(old) = self
            .revision
            .take()
            .filter(|old| next.as_ref().is_none_or(|next| next.epoch != old.epoch))
        {
            self.retired.insert(old.epoch);
        }
        self.home = Some(home);
        self.revision = next;
        self.reconnecting = None;
        Ok(Some(rows))
    }

    pub(super) fn patch(&mut self, effort: &str, patch: &Value) -> Patch {
        let summary = patch.get("summary").is_some();
        let key = if summary { "boardRevision" } else { "revision" };
        let raw = patch.get(key);
        if raw
            .and_then(|rev| rev["host"].as_str())
            .is_some_and(|host| host != OWNER)
        {
            return Patch::Ignored;
        }
        let Ok(next) = Revision::read(raw) else {
            return Patch::Refresh(None);
        };
        if next.as_ref().is_some_and(|rev| self.stale(rev)) {
            return Patch::Ignored;
        }
        if summary {
            return if self.home.is_some() && next.is_some() {
                Patch::Refresh(next)
            } else {
                Patch::Ignored
            };
        }
        if let Some(home) = patch.get("home")
            && (home["host"] != OWNER || home["name"] != effort)
        {
            return Patch::Ignored;
        }
        let contiguous = match (&self.revision, &next) {
            (Some(old), Some(next)) => {
                old.epoch == next.epoch && old.sequence.checked_add(1) == Some(next.sequence)
            }
            (None, None) => true,
            _ => false,
        };
        let Some(home) = self
            .home
            .as_ref()
            .filter(|_| contiguous && self.reconnecting.is_none())
        else {
            return Patch::Refresh(next);
        };
        let Some(updated) = apply(home, patch) else {
            return Patch::Refresh(next);
        };
        let rows = if same_content(home, &updated) {
            None
        } else {
            let Some(rows) = rows(&updated) else {
                return Patch::Refresh(next);
            };
            Some(rows)
        };
        self.home = Some(updated);
        self.revision = next;
        Patch::Applied(rows)
    }
}

/// Whether two Boards differ in nothing but when they were made. The dashboard reads more than
/// the rows: pull requests, tasks and work items change on their own.
fn same_content(old: &Value, new: &Value) -> bool {
    let (Some(old), Some(new)) = (old.as_object(), new.as_object()) else {
        return false;
    };
    let made = |key: &&String| matches!(key.as_str(), "revision" | "at");
    old.keys()
        .chain(new.keys())
        .filter(|key| !made(key))
        .all(|key| old.get(key) == new.get(key))
}

fn apply(home: &Value, patch: &Value) -> Option<Value> {
    let revision = patch.get("revision");
    let mut updated = match (
        patch.get("home"),
        patch.get("prs"),
        patch.get("block"),
        patch.get("fields"),
    ) {
        (Some(replacement), None, None, None) if replacement.get("revision") == revision => {
            replacement.clone()
        }
        (None, Some(prs), None, None) if prs.is_array() => {
            let mut updated = home.clone();
            updated["prs"] = prs.clone();
            updated
        }
        (None, None, Some(id), Some(fields)) => {
            let id = id.as_str()?;
            let fields = fields.as_object()?;
            if fields.get("id").is_some_and(|repeated| repeated != id) {
                return None;
            }
            let mut updated = home.clone();
            let block = updated["blocks"]
                .as_array_mut()?
                .iter_mut()
                .find(|row| row["id"] == id)?;
            block.as_object_mut()?.extend(fields.clone());
            updated
        }
        (None, None, None, Some(fields)) => {
            let mut updated = home.clone();
            updated.as_object_mut()?.extend(
                fields
                    .as_object()?
                    .iter()
                    .filter(|(key, _)| !matches!(key.as_str(), "host" | "name" | "revision"))
                    .map(|(key, value)| (key.clone(), value.clone())),
            );
            updated
        }
        _ => return None,
    };
    if let Some(revision) = revision {
        updated["revision"] = revision.clone();
    }
    Some(updated)
}

fn rows(home: &Value) -> Option<Rows> {
    let mut ids = HashSet::new();
    let workers = home["blocks"]
        .as_array()?
        .iter()
        .map(|block| {
            let id = block["id"].as_str()?;
            ids.insert(id).then_some(())?;
            Some(WorkerRow {
                id: id.into(),
                name: string(&block["name"])?,
                state: string(&block["state"])?,
                // `accepted()`: a later send or DONE marks the verdict stale.
                accepted: block["verdict"]["verdict"] == "accepted"
                    && block["verdict"]["stale_at"].is_null(),
                unfinished: block["unfinished"].as_str().is_some_and(|u| !u.is_empty()),
                reported_done: block["reported_done"].as_bool(),
                since: string(&block["since"]),
                role: string(&block["role"]),
                harness: string(&block["harness"]),
                transcript: block["transcript"].as_str().is_some_and(|t| !t.is_empty()),
                cwd: string(&block["cwd"]),
            })
        })
        .collect::<Option<_>>()?;
    Some(Rows {
        workers,
        inbox: inbox(&home["inbox"])?,
        board: home.clone(),
    })
}

/// A missing or null inbox is empty. An item without its identity or kind is not shown, as the
/// renderer cannot key or act on it either.
pub(super) fn inbox(value: &Value) -> Option<Vec<InboxItem>> {
    if value.is_null() {
        return Some(vec![]);
    }
    let items = value.as_array()?.iter().filter_map(|item| {
        let kind = match item["kind"].as_str()? {
            "ask" => InboxKind::Ask,
            "merge" => InboxKind::Merge,
            "done" => InboxKind::Done,
            _ => return None,
        };
        let generation = [&item["generation"], &item["at"]]
            .into_iter()
            .filter_map(Value::as_str)
            .find(|g| !g.is_empty())
            .map(str::to_owned);
        Some(InboxItem {
            id: string(&item["id"])?,
            kind,
            block: string(&item["block"]),
            title: string(&item["title"])?,
            text: string(&item["text"]).unwrap_or_default(),
            generation,
            // A merge decision whose readiness can't be refreshed still shows, but is not counted.
            actionable: item.get("confirmed_at").is_none(),
        })
    });
    Some(items.collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn current_report_completion_survives_board_patches_and_legacy_omission() {
        let home = serde_json::json!({"name": "fixture", "host": "local", "blocks": [
            {"id": "worker", "name": "Worker", "role": "agent", "state": "", "reported_done": true}
        ], "inbox": []});
        assert_eq!(rows(&home).unwrap().workers[0].reported_done, Some(true));
        let cleared = apply(
            &home,
            &serde_json::json!({"block":"worker", "fields":{"reported_done":false}}),
        )
        .unwrap();
        assert_eq!(
            rows(&cleared).unwrap().workers[0].reported_done,
            Some(false)
        );
        let mut legacy = home;
        legacy["blocks"][0]
            .as_object_mut()
            .unwrap()
            .remove("reported_done");
        assert_eq!(rows(&legacy).unwrap().workers[0].reported_done, None);
    }

    #[test]
    fn a_patch_is_published_unless_only_its_time_changed() {
        let mut board = Board::default();
        let home = serde_json::json!({"name": "Atlas", "host": "local", "blocks": [], "inbox": [],
            "at": "10:00", "prs": [], "tasks": []});
        board.snapshot("Atlas", home, true).unwrap().unwrap();
        let mut published = |patch: Value| match board.patch("Atlas", &patch) {
            Patch::Applied(rows) => rows.map(|rows| rows.board),
            _ => panic!("not applied"),
        };
        let quiet = serde_json::json!({"effort": "Atlas", "fields": {"at": "10:01"}});
        assert!(published(quiet).is_none());
        let prs = serde_json::json!({"effort": "Atlas", "prs": [{"number": 7}]});
        assert_eq!(published(prs.clone()).unwrap()["prs"][0]["number"], 7);
        assert!(published(prs).is_none(), "the same pull requests again");
        let tasks = serde_json::json!({"effort": "Atlas", "fields": {"tasks": [{"id": "t"}]}});
        let shown = published(tasks).unwrap();
        assert_eq!(shown["tasks"][0]["id"], "t");
        assert_eq!(shown["at"], "10:01");
    }

    #[test]
    fn sdk_stream_and_snapshot_converge_to_the_same_board() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../engine/protocol/board-stream-v1.fixtures.json"
        ))
        .unwrap();
        let mut board = Board::default();
        let effort = "Shared";
        board
            .snapshot(effort, fixture["snapshots"][0].clone(), false)
            .unwrap()
            .unwrap();

        for event in fixture["events"].as_array().unwrap() {
            if event["host"] != "local" {
                continue;
            }
            if let Some(reply) = event.get("reply") {
                assert_eq!(board.home.as_ref(), Some(&reply["result"]));
                continue;
            }
            if let Some(snapshot) = event.get("snapshot") {
                let legacy = event["fromLegacyReconnect"] == true;
                if legacy {
                    board.disconnected(Disconnect::Relay);
                    board.disconnected(Disconnect::Rex);
                }
                let accepted = board.snapshot(effort, snapshot.clone(), legacy).unwrap();
                assert_eq!(accepted.is_some(), event["outcome"] == "apply");
                continue;
            }
            let patch = &event["message"]["patch"];
            if patch["effort"] != effort && patch["summary"]["name"] != effort {
                continue;
            }
            let before = board.home.clone();
            let outcome = match board.patch(effort, patch) {
                Patch::Applied(_) if board.revision.is_none() => "legacy",
                Patch::Applied(_) => "apply",
                Patch::Ignored => "ignore",
                Patch::Refresh(_) => "refresh",
            };
            assert_eq!(outcome, event["outcome"], "{patch}");
            if matches!(outcome, "ignore" | "refresh") {
                assert_eq!(board.home, before);
            }
        }
    }
}
