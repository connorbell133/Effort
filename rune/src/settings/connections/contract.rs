//! Exercise the private owner contract without connecting to an owner or registering actions.

use serde_json::{Value, json};

use super::editor::{Change, Intent, Password, SavedHost};

use crate::engine::connections::Snapshot;

use crate::engine::connections::editing::{Outcome, Scope};

impl Snapshot {
    pub(super) fn saved_host(&self, name: &str) -> Option<SavedHost> {
        let row = self.rows.get(name)?;
        Some(SavedHost {
            name: name.to_owned(),
            address: row.url.clone()?,
            password_saved: row.password_present,
            revision: row.revision,
        })
    }

    /// Use the snapshot from when the editor opened and a freshly minted request ID when the
    /// user confirms. The editor supplies a canonical origin.
    pub(super) fn prepare(
        &self,
        intent: Intent,
        request_id: String,
    ) -> Result<(Scope, Value), Outcome> {
        let revision = self.rows.get(&intent.name).map_or(0, |row| row.revision);
        let existing = self.saved_host(&intent.name);
        let matches_saved_host = |host: &SavedHost| {
            existing.as_ref().is_some_and(|row| {
                row.name == host.name
                    && row.address == host.address
                    && row.password_saved == host.password_saved
                    && row.revision == host.revision
            })
        };
        let kind = match &intent.change {
            Change::Add if existing.is_none() => "add",
            Change::Edit(host) if matches_saved_host(host) => "edit",
            Change::Remove(host) if matches_saved_host(host) => "remove",
            _ => return Err(Outcome::Conflict(revision)),
        };
        let scope = Scope {
            owner_id: self.owner_id.clone(),
            request_id,
            expected_revision: revision,
            name: intent.name,
        };
        let action = if kind == "remove" {
            json!({ "kind": kind })
        } else {
            let credential = match intent.password {
                Password::Keep => json!({ "kind": "keep" }),
                Password::Forget => json!({ "kind": "forget" }),
                Password::Replace(secret) => {
                    secret.expose_secret(|value| json!({ "kind": "change", "value": value.trim() }))
                }
            };
            json!({ "kind": kind, "url": intent.address, "credential": credential })
        };
        Ok((scope, action))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::connections::{
        Inventory, READ,
        editing::{EDIT, LOOKUP},
    };
    use rune::SecretInput;

    type Call<'a> = dyn FnMut(&str, Value) -> Option<Value> + 'a;

    enum EditResult {
        Resolved(Outcome),
        Lookup(Scope),
    }

    impl Snapshot {
        fn read(call: &mut Call<'_>) -> Option<Self> {
            match Inventory::parse(&call(READ, json!({}))?)? {
                Inventory::Ready(snapshot) => Some(snapshot),
                Inventory::Disabled | Inventory::Unavailable => None,
            }
        }

        fn submit(&self, intent: Intent, request_id: String, call: &mut Call<'_>) -> EditResult {
            let (scope, action) = match self.prepare(intent, request_id) {
                Ok(flight) => flight,
                Err(outcome) => return EditResult::Resolved(outcome),
            };
            match resolve(&scope, call(EDIT, scope.edit(action)), call) {
                Outcome::Unconfirmed | Outcome::Unknown => EditResult::Lookup(scope),
                outcome => EditResult::Resolved(outcome),
            }
        }
    }

    fn resolve(scope: &Scope, reply: Option<Value>, call: &mut Call<'_>) -> Outcome {
        let outcome = reply
            .as_ref()
            .map_or(Outcome::Unconfirmed, |reply| scope.outcome(reply));
        if outcome.known() {
            call(READ, json!({}));
        }
        outcome
    }

    fn lookup(scope: &Scope, call: &mut Call<'_>) -> Outcome {
        resolve(scope, call(LOOKUP, scope.lookup()), call)
    }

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
        let lookup_fixture = fixture(include_str!(
            "../../../../engine/protocol/local-host-connections-lookup-v1.fixtures.json"
        ));
        assert!(Snapshot::read(&mut |_, _| Some(read["invalidResults"][0].clone())).is_none());
        let snapshot = Snapshot::read(&mut |op, params| {
            assert_eq!(read["accepted"][0]["request"]["op"], op);
            assert_eq!(read["accepted"][0]["request"]["params"], params);
            Some(read["accepted"][0]["reply"]["result"].clone())
        })
        .unwrap();
        let result = snapshot.submit(add(Password::Keep), REQUEST.into(), &mut |op, params| {
            let request = &edit["accepted"][0]["request"];
            assert_eq!(request["op"], op);
            assert_eq!(request["params"], params);
            None
        });
        let EditResult::Lookup(pending) = result else {
            panic!("expected a lookup");
        };
        let mut reads = 0;
        assert_eq!(
            lookup(&pending, &mut |op, params| {
                if op == READ {
                    reads += 1;
                    assert_eq!(params, json!({}));
                    return Some(read["accepted"][0]["reply"]["result"].clone());
                }
                let request = &lookup_fixture["accepted"][0]["request"];
                assert_eq!(request["op"], op);
                assert_eq!(request["params"], params);
                Some(lookup_fixture["accepted"][0]["reply"]["result"].clone())
            }),
            Outcome::Committed(1)
        );
        assert_eq!(reads, 1);
        assert_eq!(
            lookup(&pending, &mut |_, _| Some(
                lookup_fixture["invalidResults"][0].clone()
            )),
            Outcome::Unconfirmed
        );
    }

    #[test]
    fn add_keeps_the_tombstone_revision_and_recovery_has_no_credential() {
        let snapshot = ready(
            json!([{ "name": "studio", "revision": 9, "url": null, "passwordPresent": false }]),
        );
        assert!(snapshot.saved_host("studio").is_none());
        for edit_status in ["ambiguous", "request_id_reused"] {
            let secret = SecretInput::new("synthetic-fixture-password").take_secret();
            let result = snapshot.submit(
                add(Password::Replace(secret)),
                REQUEST.into(),
                &mut |op, params| {
                    assert_eq!(op, EDIT);
                    assert_eq!(params["expectedRevision"], 9);
                    assert_eq!(params["action"]["credential"]["kind"], "change");
                    assert!(
                        params["action"]["credential"]["value"] == "synthetic-fixture-password"
                    );
                    Some(json!({ "status": edit_status }))
                },
            );
            let EditResult::Lookup(pending) = result else {
                panic!("expected a lookup");
            };
            for (status, expected) in [
                ("unknown", Outcome::Unknown),
                ("wrong_owner", Outcome::OwnerUnavailable),
            ] {
                assert_eq!(
                    lookup(&pending, &mut |op, params| {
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
        let mut reads = 0;
        let result = snapshot.submit(edit, REQUEST.into(), &mut |op, params| {
            if op == READ {
                reads += 1;
                assert_eq!(params, json!({}));
                return None;
            }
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
        assert!(matches!(result, EditResult::Resolved(Outcome::Conflict(5))));
        assert_eq!(reads, 1);
        let remove = Intent {
            change: Change::Remove(snapshot.saved_host("studio").unwrap()),
            name: "studio".into(),
            address: ORIGIN.into(),
            password: Password::Keep,
        };
        let result = snapshot.submit(remove, REQUEST.into(), &mut |op, params| {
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
