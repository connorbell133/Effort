//! Exercise the private owner contract without connecting to an owner or registering actions.

use std::collections::BTreeMap;

use serde_json::{Value, json};

use super::editor::{Change, Intent, Password, SavedHost};

const READ: &str = "hosts.connections.read";
const EDIT: &str = "hosts.connections.edit";
const LOOKUP: &str = "hosts.connections.lookup";

struct Row {
    url: Option<String>,
    revision: u64,
    password_present: bool,
}

struct Snapshot {
    owner_id: String,
    rows: BTreeMap<String, Row>,
}

#[derive(Debug, PartialEq, Eq)]
enum Outcome {
    Committed,
    Conflict,
    PasswordRejected,
    LimitReached,
    OwnerUnavailable,
    Unconfirmed,
}

enum EditResult {
    Resolved(Outcome),
    Lookup(Pending),
}

// Retain only public identification after dispatch; the edit and its credential cannot be replayed.
struct Pending {
    owner_id: String,
    request_id: String,
    name: String,
    expected_revision: u64,
}

type Call<'a> = dyn FnMut(&str, Value) -> Option<Value> + 'a;

fn revision(value: &Value) -> Option<u64> {
    value.as_u64().filter(|n| *n <= 9_007_199_254_740_991)
}

impl Snapshot {
    fn read(call: &mut Call<'_>) -> Option<Self> {
        let response = call(READ, json!({}))?;
        if response["status"] != "ready" || response.as_object()?.len() != 3 {
            return None;
        }
        let owner_id = response["ownerId"].as_str()?.to_owned();
        let mut rows = BTreeMap::new();
        for row in response["rows"].as_array()? {
            if row.as_object()?.len() != 4 {
                return None;
            }
            let url = match &row["url"] {
                Value::Null if row.get("url").is_some() => None,
                url => Some(url.as_str()?.to_owned()),
            };
            let row_revision = revision(&row["revision"])?;
            let password_present = row["passwordPresent"].as_bool()?;
            if (url.is_none() && password_present)
                || rows
                    .insert(
                        row["name"].as_str()?.to_owned(),
                        Row {
                            url,
                            revision: row_revision,
                            password_present,
                        },
                    )
                    .is_some()
            {
                return None;
            }
        }
        Some(Self { owner_id, rows })
    }

    fn saved_host(&self, name: &str) -> Option<SavedHost> {
        let row = self.rows.get(name)?;
        Some(SavedHost {
            name: name.to_owned(),
            address: row.url.clone()?,
            password_saved: row.password_present,
        })
    }

    /// Use the snapshot from when the editor opened. The caller supplies the canonical origin
    /// and a freshly minted request ID when the user confirms.
    fn submit(
        &self,
        intent: Intent,
        request_id: String,
        canonical_origin: Option<&str>,
        call: &mut Call<'_>,
    ) -> EditResult {
        let existing = self.saved_host(&intent.name);
        let matches_saved_host = |host: &SavedHost| {
            existing.as_ref().is_some_and(|row| {
                row.name == host.name
                    && row.address == host.address
                    && row.password_saved == host.password_saved
            })
        };
        let kind = match &intent.change {
            Change::Add if existing.is_none() => "add",
            Change::Edit(host) if matches_saved_host(host) => "edit",
            Change::Remove(host) if matches_saved_host(host) => "remove",
            _ => return EditResult::Resolved(Outcome::Conflict),
        };
        let pending = Pending {
            owner_id: self.owner_id.clone(),
            request_id,
            expected_revision: self.rows.get(&intent.name).map_or(0, |row| row.revision),
            name: intent.name,
        };
        let action = if kind == "remove" {
            json!({ "kind": kind })
        } else {
            let Some(url) = canonical_origin else {
                return EditResult::Resolved(Outcome::Unconfirmed);
            };
            let credential = match intent.password {
                Password::Keep => json!({ "kind": "keep" }),
                Password::Forget => json!({ "kind": "forget" }),
                Password::Replace(secret) => {
                    secret.expose_secret(|value| json!({ "kind": "change", "value": value.trim() }))
                }
            };
            json!({ "kind": kind, "url": url, "credential": credential })
        };
        let reply = call(
            EDIT,
            json!({
                "ownerId": pending.owner_id, "requestId": pending.request_id,
                "name": pending.name, "expectedRevision": pending.expected_revision, "action": action,
            }),
        );
        match reply.as_ref().and_then(|reply| pending.outcome(reply)) {
            Some(outcome) => EditResult::Resolved(outcome),
            None => EditResult::Lookup(pending),
        }
    }
}

impl Pending {
    fn outcome(&self, reply: &Value) -> Option<Outcome> {
        let size = reply.as_object()?.len();
        match (reply["status"].as_str()?, size) {
            ("disabled" | "wrong_owner", 1) => Some(Outcome::OwnerUnavailable),
            ("request_id_reused", 1) => Some(Outcome::Unconfirmed),
            ("known", 2) => {
                let receipt = &reply["receipt"];
                if receipt.as_object()?.len() != 6
                    || receipt["version"] != 1
                    || receipt["ownerId"] != self.owner_id
                    || receipt["requestId"] != self.request_id
                    || receipt["name"] != self.name
                {
                    return None;
                }
                let revision = revision(&receipt["revision"])?;
                match receipt["outcome"].as_str()? {
                    "committed" if self.expected_revision.checked_add(1) == Some(revision) => {
                        Some(Outcome::Committed)
                    }
                    "conflict" => Some(Outcome::Conflict),
                    "password_rejected" => Some(Outcome::PasswordRejected),
                    "limit_reached" => Some(Outcome::LimitReached),
                    _ => None,
                }
            }
            _ => None,
        }
    }

    fn lookup(&self, call: &mut Call<'_>) -> Outcome {
        let reply = call(
            LOOKUP,
            json!({ "ownerId": self.owner_id, "requestId": self.request_id }),
        );
        reply
            .as_ref()
            .and_then(|reply| self.outcome(reply))
            .unwrap_or(Outcome::Unconfirmed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rune::SecretInput;

    const OWNER: &str = "11111111-1111-4111-8111-111111111111";
    const REQUEST: &str = "22222222-2222-4222-8222-222222222222";
    const ORIGIN: &str = "http://127.0.0.1:12345";

    fn fixture(source: &str) -> Value {
        serde_json::from_str(source).unwrap()
    }

    fn ready(rows: Value) -> Snapshot {
        Snapshot::read(&mut |op, params| {
            assert_eq!((op, params), (READ, json!({})));
            Some(json!({ "status": "ready", "ownerId": OWNER, "rows": rows }))
        })
        .unwrap()
    }

    fn add(password: Password) -> Intent {
        Intent {
            change: Change::Add,
            name: "studio".into(),
            address: ORIGIN.into(),
            password,
        }
    }

    #[test]
    fn accepted_wire_fixtures_recover_a_lost_edit_reply() {
        let read = fixture(include_str!(
            "../../../../engine/protocol/local-host-connections-read-v1.fixtures.json"
        ));
        let edit = fixture(include_str!(
            "../../../../engine/protocol/local-host-connections-edit-v1.fixtures.json"
        ));
        let lookup = fixture(include_str!(
            "../../../../engine/protocol/local-host-connections-lookup-v1.fixtures.json"
        ));
        assert!(Snapshot::read(&mut |_, _| Some(read["invalidResults"][0].clone())).is_none());
        let snapshot = Snapshot::read(&mut |op, params| {
            assert_eq!(read["accepted"][0]["request"]["op"], op);
            assert_eq!(read["accepted"][0]["request"]["params"], params);
            Some(read["accepted"][0]["reply"]["result"].clone())
        })
        .unwrap();
        let result = snapshot.submit(
            add(Password::Keep),
            REQUEST.into(),
            Some(ORIGIN),
            &mut |op, params| {
                let request = &edit["accepted"][0]["request"];
                assert_eq!(request["op"], op);
                assert_eq!(request["params"], params);
                None
            },
        );
        let EditResult::Lookup(pending) = result else {
            panic!("expected a lookup");
        };
        assert_eq!(
            pending.lookup(&mut |op, params| {
                let request = &lookup["accepted"][0]["request"];
                assert_eq!(request["op"], op);
                assert_eq!(request["params"], params);
                Some(lookup["accepted"][0]["reply"]["result"].clone())
            }),
            Outcome::Committed
        );
        assert_eq!(
            pending.lookup(&mut |_, _| Some(lookup["invalidResults"][0].clone())),
            Outcome::Unconfirmed
        );
    }

    #[test]
    fn add_keeps_the_tombstone_revision_and_recovery_has_no_credential() {
        let snapshot = ready(
            json!([{ "name": "studio", "revision": 9, "url": null, "passwordPresent": false }]),
        );
        assert!(snapshot.saved_host("studio").is_none());
        let secret = SecretInput::new("synthetic-fixture-password").take_secret();
        let result = snapshot.submit(
            add(Password::Replace(secret)),
            REQUEST.into(),
            Some(ORIGIN),
            &mut |op, params| {
                assert_eq!(op, EDIT);
                assert_eq!(params["expectedRevision"], 9);
                assert_eq!(params["action"]["credential"]["kind"], "change");
                assert!(params["action"]["credential"]["value"] == "synthetic-fixture-password");
                Some(json!({ "status": "ambiguous" }))
            },
        );
        let EditResult::Lookup(pending) = result else {
            panic!("expected a lookup");
        };
        for (status, expected) in [
            ("unknown", Outcome::Unconfirmed),
            ("wrong_owner", Outcome::OwnerUnavailable),
        ] {
            assert_eq!(
                pending.lookup(&mut |op, params| {
                    assert_eq!(
                        (op, params),
                        (LOOKUP, json!({ "ownerId": OWNER, "requestId": REQUEST }))
                    );
                    Some(json!({ "status": status }))
                }),
                expected
            );
        }
    }

    #[test]
    fn edit_and_remove_use_the_original_row_revision() {
        let snapshot = ready(
            json!([{ "name": "studio", "revision": 4, "url": ORIGIN, "passwordPresent": true }]),
        );
        let edit = Intent {
            change: Change::Edit(snapshot.saved_host("studio").unwrap()),
            name: "studio".into(),
            address: ORIGIN.into(),
            password: Password::Forget,
        };
        let result = snapshot.submit(edit, REQUEST.into(), Some(ORIGIN), &mut |op, params| {
            assert_eq!(op, EDIT);
            assert_eq!(params["expectedRevision"], 4);
            assert_eq!(
                params["action"],
                json!({ "kind": "edit", "url": ORIGIN, "credential": { "kind": "forget" } })
            );
            Some(json!({ "status": "known", "receipt": {
                "version": 1, "ownerId": OWNER, "requestId": REQUEST, "name": "studio",
                "revision": 5, "outcome": "conflict",
            }}))
        });
        assert!(matches!(result, EditResult::Resolved(Outcome::Conflict)));
        let remove = Intent {
            change: Change::Remove(snapshot.saved_host("studio").unwrap()),
            name: "studio".into(),
            address: ORIGIN.into(),
            password: Password::Keep,
        };
        let result = snapshot.submit(remove, REQUEST.into(), None, &mut |op, params| {
            assert_eq!(op, EDIT);
            assert_eq!(params["expectedRevision"], 4);
            assert_eq!(params["action"], json!({ "kind": "remove" }));
            Some(json!({ "status": "known", "receipt": {
                "version": 1, "ownerId": OWNER, "requestId": REQUEST, "name": "another-host",
                "revision": 5, "outcome": "committed",
            }}))
        });
        assert!(matches!(result, EditResult::Lookup(_)));
    }
}
