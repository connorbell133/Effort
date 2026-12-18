//! Connections page state, confirmation, and private receipt recovery.

use std::time::{Duration, Instant};

use rune::{El, Tx, col, row, text};

use super::editor::{self, Change, Editor};
use crate::Shell;
use crate::engine::connections::{
    Inventory, Snapshot,
    editing::{Outcome, Scope},
};
use crate::engine::recovery::connection_request_id;
use crate::engine::transport::Client;
use crate::settings::view::button;
use crate::theme::{Palette, XS};

const WAIT: Duration = Duration::from_secs(12);
const ADD: &str = "connections-local-add";

#[derive(Default)]
pub(crate) struct EditorState {
    snapshot: Option<Snapshot>,
    draft: Option<Editor>,
    /// The inventory the form opened on. Refresh can never rewrite the expected revision.
    source: Option<Snapshot>,
    state: Status,
    refreshing: bool,
}

#[derive(Default)]
enum Status {
    #[default]
    Idle,
    Waiting {
        id: u64,
        scope: Scope,
        lookup: bool,
        deadline: Instant,
    },
    Recovery {
        scope: Scope,
        reason: Outcome,
        inspected: bool,
    },
    Notice {
        host: String,
        expected: u64,
        outcome: Outcome,
    },
}

impl EditorState {
    pub(crate) fn inventory(&mut self, inventory: Inventory) {
        self.snapshot = match inventory {
            Inventory::Ready(snapshot) => Some(snapshot),
            Inventory::Disabled | Inventory::Unavailable => None,
        };
        if self.refreshing
            && let Status::Recovery { inspected, .. } = &mut self.state
        {
            *inspected = self.snapshot.is_some();
        }
        self.refreshing = false;
    }

    pub(crate) fn discard_hidden(&mut self) {
        self.draft = None;
        self.source = None;
    }

    pub(crate) fn disconnected(&mut self) {
        self.snapshot = None;
        self.refreshing = false;
    }

    pub(crate) fn reply(&mut self, client: &mut Client, id: u64, outcome: Outcome) {
        if !matches!(&self.state, Status::Waiting { id: waiting, .. } if *waiting == id) {
            return;
        }
        let Status::Waiting { scope, lookup, .. } = std::mem::take(&mut self.state) else {
            unreachable!("matched the active request");
        };
        match outcome {
            Outcome::Unconfirmed | Outcome::Unknown if !lookup => self.lookup(client, scope),
            Outcome::Unconfirmed | Outcome::Unknown => {
                self.state = Status::Recovery {
                    scope,
                    reason: outcome,
                    inspected: false,
                };
            }
            Outcome::OwnerUnavailable => {
                self.snapshot = None;
                self.state = Status::Recovery {
                    scope,
                    reason: outcome,
                    inspected: false,
                };
                self.refresh(client);
            }
            outcome => {
                self.refreshing = true; // The client has requested the latest inventory.
                self.state = Status::Notice {
                    host: scope.name,
                    expected: scope.expected_revision,
                    outcome,
                };
            }
        }
    }

    pub(crate) fn poll(&mut self, client: &mut Client, tx: &mut Tx) -> bool {
        let Status::Waiting { id, deadline, .. } = &self.state else {
            return false;
        };
        let remaining = deadline.saturating_duration_since(Instant::now());
        if !remaining.is_zero() {
            tx.wake_after(remaining);
            return false;
        }
        let id = *id;
        client.end_connection_wait(id);
        self.reply(client, id, Outcome::Unconfirmed);
        if matches!(self.state, Status::Waiting { .. }) {
            tx.wake_after(WAIT);
        }
        true
    }

    fn available(&self, client: &Client) -> bool {
        self.snapshot.is_some()
            && !self.refreshing
            && client.connection_editing_available()
            && matches!(self.state, Status::Idle | Status::Notice { .. })
    }

    fn open(&mut self, change: Change, client: &Client, tx: &mut Tx) {
        if !self.available(client) || self.draft.is_some() {
            return;
        }
        self.source = self.snapshot.clone();
        let draft = Editor::new(change);
        tx.focus(format!("{}-dialog", draft.scope()), false);
        self.draft = Some(draft);
        self.state = Status::Idle;
    }

    fn cancel(&mut self, tx: &mut Tx) {
        if let Some(draft) = self.draft.take() {
            tx.focus(draft.scope(), true);
        }
        self.source = None;
    }

    fn submit(&mut self, client: &mut Client, tx: &mut Tx) {
        let Some(intent) = editor::take_confirmed(&mut self.draft) else {
            return;
        };
        let source = self.source.take();
        let host = intent.name.clone();
        let expected = source
            .as_ref()
            .and_then(|s| s.rows.get(&host))
            .map_or(0, |row| row.revision);
        let outcome = if let (Some(source), Ok(request_id)) = (source, connection_request_id()) {
            // The original owner was captured before review. A replacement owner never receives this edit.
            if let Some(current) = self
                .snapshot
                .as_ref()
                .filter(|snap| snap.owner_id == source.owner_id)
            {
                let revision = current.rows.get(&host).map_or(0, |row| row.revision);
                if revision != expected {
                    return self.finish_local(
                        host,
                        expected,
                        Outcome::Conflict(revision),
                        client,
                        tx,
                    );
                }
                match source.prepare(intent, request_id) {
                    Ok((scope, action)) => {
                        if let Some(id) = client.connection_edit(scope.clone(), action) {
                            self.wait(id, scope, false);
                            tx.focus(super::CHECK, false);
                            tx.wake_after(WAIT);
                            return;
                        }
                        Outcome::OwnerUnavailable
                    }
                    Err(outcome) => outcome,
                }
            } else {
                Outcome::OwnerUnavailable
            }
        } else {
            Outcome::OwnerUnavailable
        };
        self.finish_local(host, expected, outcome, client, tx);
    }

    fn finish_local(
        &mut self,
        host: String,
        expected: u64,
        outcome: Outcome,
        client: &mut Client,
        tx: &mut Tx,
    ) {
        self.state = Status::Notice {
            host,
            expected,
            outcome,
        };
        self.refresh(client);
        tx.focus(super::CHECK, false);
    }

    fn refresh(&mut self, client: &mut Client) {
        self.refreshing = true;
        client.refresh_connections();
    }

    fn wait(&mut self, id: u64, scope: Scope, lookup: bool) {
        self.state = Status::Waiting {
            id,
            scope,
            lookup,
            deadline: Instant::now() + WAIT,
        };
    }

    fn lookup(&mut self, client: &mut Client, scope: Scope) {
        let reason = match &self.snapshot {
            Some(snapshot) if snapshot.owner_id != scope.owner_id => Outcome::OwnerUnavailable,
            Some(_) => {
                if let Some(id) = client.connection_lookup(scope.clone()) {
                    self.wait(id, scope, true);
                    return;
                }
                Outcome::Unconfirmed
            }
            None => Outcome::Unconfirmed,
        };
        self.state = Status::Recovery {
            scope,
            reason,
            inspected: false,
        };
    }
}

pub(super) fn add(s: &Shell, p: &Palette) -> Option<El> {
    let live = s.live.as_ref()?;
    let state = live.connection_editor.as_ref()?;
    if state.snapshot.is_none() || !live.client.connection_editing_available() {
        return None;
    }
    Some(button(ADD.into(), "Add connection", "Save a new connection on this Mac after reviewing its name, address and bridge password.".into(), p)
        .disabled(!state.available(&live.client))
        .on_press(|s: &mut Shell, tx: &mut Tx| {
            if let Some(live) = &mut s.live && let Some(state) = &mut live.connection_editor {
                state.open(Change::Add, &live.client, tx);
            }
        }))
}

pub(super) fn row_actions(s: &Shell, name: &str, p: &Palette) -> Option<El> {
    let live = s.live.as_ref()?;
    let state = live.connection_editor.as_ref()?;
    if !live.client.connection_editing_available() {
        return None;
    }
    let host = state.snapshot.as_ref()?.saved_host(name)?;
    let key = format!("connections-local-host-{name}");
    let revision = host.revision;
    let action = |remove: bool| {
        let action_name = if remove { "remove" } else { "edit" };
        let label = if remove { "Remove" } else { "Edit" };
        let host = name.to_owned();
        let help = if remove {
            format!(
                "Review removal of {host} from this Mac and deletion of its saved bridge password."
            )
        } else {
            format!(
                "Review changes to {host}’s address and saved bridge password, based on revision {revision}."
            )
        };
        button(format!("{key}-{action_name}"), label, help, p)
            .label(format!("{label} {host}"))
            .disabled(!state.available(&live.client))
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                if let Some(live) = &mut s.live
                    && let Some(state) = &mut live.connection_editor
                    && let Some(host) = state
                        .snapshot
                        .as_ref()
                        .and_then(|snap| snap.saved_host(&host))
                {
                    state.open(
                        if remove {
                            Change::Remove(host)
                        } else {
                            Change::Edit(host)
                        },
                        &live.client,
                        tx,
                    );
                }
            })
    };
    let saved = if host.password_saved {
        "Bridge password saved"
    } else {
        "No bridge password saved"
    };
    Some(
        col()
            .gap(4.0)
            .child(row().gap(6.0).child(action(false)).child(action(true)))
            .child(
                text(format!("Revision {revision} · {saved}"))
                    .key(format!("{key}-revision"))
                    .description(format!("Saved state for {name} on this Mac."))
                    .font(XS)
                    .color(p.muted),
            ),
    )
}

pub(super) fn notice(s: &Shell, p: &Palette) -> Option<El> {
    let live = s.live.as_ref()?;
    let state = live.connection_editor.as_ref()?;
    let (name, stage, message) = match &state.state {
        Status::Idle => return None,
        Status::Waiting { scope, lookup, .. } => (
            &scope.name,
            "pending",
            if *lookup {
                format!("Checking the original receipt for {}.", scope.name)
            } else {
                format!(
                    "Waiting for the local owner to confirm the change to {}.",
                    scope.name
                )
            },
        ),
        Status::Recovery { scope, reason, .. } => (
            &scope.name,
            "recovery",
            match reason {
                Outcome::Unknown => format!(
                    "No receipt for {} is available yet. Read the saved list before starting a new change.",
                    scope.name
                ),
                Outcome::OwnerUnavailable => format!(
                    "The original owner of {} is unavailable. Reconnect to it to check the receipt.",
                    scope.name
                ),
                _ => format!(
                    "The change to {} is unconfirmed. Check the original receipt.",
                    scope.name
                ),
            },
        ),
        Status::Notice {
            host,
            expected,
            outcome,
        } => (
            host,
            if matches!(outcome, Outcome::Conflict(_)) {
                "conflict"
            } else {
                "result"
            },
            match outcome {
                Outcome::Committed(revision) => format!("Saved {host} at revision {revision}."),
                Outcome::Conflict(revision) => format!(
                    "{host} changed after revision {expected}. The owner reports revision {revision}. Reopen the saved connection to review it."
                ),
                Outcome::PasswordRejected => format!(
                    "The host refused the bridge password for {host}. Check the password, then review the saved connection again."
                ),
                Outcome::LimitReached => format!(
                    "The local owner could not save {host} because its connection or receipt limit was reached."
                ),
                _ => format!(
                    "Could not send the change to {host}. Refresh the saved list and review the connection again."
                ),
            },
        ),
    };
    let key = format!("connections-local-host-{name}-{stage}");
    let mut content = col()
        .key(key.clone())
        .role("group")
        .label(format!("Connection change for {name}"))
        .gap(8.0)
        .px(12.0)
        .py(10.0)
        .radius(8.0)
        .fill(p.muted_surface)
        .child(
            text(message)
                .key(format!("{key}-status"))
                .role("status")
                .wrap()
                .font(XS)
                .color(p.fg),
        );
    if let Status::Recovery {
        scope, inspected, ..
    } = &state.state
    {
        let check = button(
            format!("{key}-lookup"),
            "Check receipt",
            format!("Look up the original confirmation for {name} on this Mac."),
            p,
        )
        .disabled(
            !live.client.connection_editing_available()
                || state
                    .snapshot
                    .as_ref()
                    .is_none_or(|snap| snap.owner_id != scope.owner_id),
        )
        .on_press(|s: &mut Shell, tx: &mut Tx| {
            if let Some(live) = &mut s.live
                && let Some(state) = &mut live.connection_editor
                && let Status::Recovery { scope, .. } = &state.state
            {
                state.lookup(&mut live.client, scope.clone());
                tx.wake_after(WAIT);
            }
        });
        content = content.child(check);
        if *inspected {
            content = content.child(button(format!("{key}-dismiss"), "Continue with saved list",
                format!("Close the unconfirmed result for {name}. Any new edit starts from the refreshed list."), p)
                .on_press(|s: &mut Shell, tx: &mut Tx| {
                    if let Some(state) = s.live.as_mut().and_then(|live| live.connection_editor.as_mut())
                        && matches!(state.state, Status::Recovery { inspected: true, .. })
                    {
                        state.state = Status::Idle;
                        tx.focus(super::CHECK, false);
                    }
                }));
        }
    }
    if matches!(state.state, Status::Recovery { .. } | Status::Notice { .. }) {
        content = content.child(button(format!("{key}-refresh"), "Refresh saved list",
            format!("Read current saved connections and revisions on this Mac after the change to {name}."), p)
            .on_press(|s: &mut Shell| {
                if let Some(live) = &mut s.live && let Some(state) = &mut live.connection_editor {
                    state.refresh(&mut live.client);
                }
            }));
    }
    Some(content)
}

pub(crate) fn overlay(s: &Shell, width: f32, p: &Palette) -> Option<El> {
    if s.settings
        .as_ref()
        .is_none_or(|state| state.section() != super::super::Section::Connections)
    {
        return None;
    }
    let state = s.live.as_ref()?.connection_editor.as_ref()?;
    let draft = state.draft.as_ref()?;
    let expected = state
        .source
        .as_ref()
        .and_then(|snap| snap.rows.get(&draft.confirmed_name()))
        .map_or(0, |row| row.revision);
    Some(
        col()
            .key("connections-local-editor-overlay")
            .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
            .center()
            .fill(p.bg.alpha(0.6))
            .child(editor::dialog::<Shell>(
                draft,
                |s| s.live.as_mut()?.connection_editor.as_mut()?.draft.as_mut(),
                |s, tx| {
                    if let Some(state) = s
                        .live
                        .as_mut()
                        .and_then(|live| live.connection_editor.as_mut())
                    {
                        state.cancel(tx);
                    }
                },
                |s, tx| {
                    if let Some(live) = &mut s.live
                        && let Some(state) = &mut live.connection_editor
                    {
                        state.submit(&mut live.client, tx);
                    }
                },
                (width - 32.0).max(0.0),
                expected,
                p,
            )),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::DirBuilderExt;
    use std::path::PathBuf;

    use rune::a11y::{Action, ActionData};
    use rune::{Ime, Runtime};

    use crate::tests::{act, has_state, labelled, node, pump, tree, window_sized};

    const STUDIO: &str = "connections-local-host-studio";
    const SPARE: &str = "connections-local-host-spare";

    struct Stage(PathBuf);

    impl Stage {
        fn new() -> Self {
            let name = connection_request_id().unwrap().replace('-', "");
            let dir = std::env::temp_dir().join(format!("rune-atomic-connections-{name}"));
            std::fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
            Self(dir)
        }

        fn window(&self, flags: &[&str]) -> Runtime<Shell> {
            let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("relay/fixtures/native-connection-editor.mjs");
            let argv: Vec<_> = [
                "node".to_owned(),
                path.to_string_lossy().into_owned(),
                self.0.to_string_lossy().into_owned(),
            ]
            .into_iter()
            .chain(flags.iter().map(|flag| (*flag).to_owned()))
            .collect();
            let mut rt = window_sized((1100.0, 790.0));
            rt.update(|s, _| {
                s.connect_editor_fixture(argv, self.0.join("native"));
            });
            click(&mut rt, "settings");
            click(&mut rt, "settings-section-connections");
            pump(
                &mut rt,
                "a negotiated fixture and its connected studio",
                |nodes| {
                    labelled(nodes, &format!("{STUDIO}-status"), "Connected")
                        && node(nodes, ADD).is_some_and(|n| !has_state(&n, "disabled"))
                },
            );
            rt
        }
    }

    impl Drop for Stage {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn click(rt: &mut Runtime<Shell>, key: &str) {
        act(rt, key, Action::Click);
    }

    fn type_value(rt: &mut Runtime<Shell>, key: &str, value: &str) {
        assert!(
            rt.accessibility_action(key, Action::SetValue, Some(ActionData::Value(value.into()))),
            "{key}"
        );
        rt.frame(0.0);
    }

    fn pid(rt: &mut Runtime<Shell>, host: &str) -> u32 {
        let mut pid = None;
        rt.update(|s, _| pid = s.live.as_ref().unwrap().client.fixture_peer_pid(host));
        pid.expect("the selected synthetic peer has a relay")
    }

    fn revision(rt: &mut Runtime<Shell>, key: &str, value: u64, password: bool) {
        let expected = format!(
            "Revision {value} · {}",
            if password {
                "Bridge password saved"
            } else {
                "No bridge password saved"
            }
        );
        pump(rt, &expected, |nodes| {
            labelled(nodes, &format!("{key}-revision"), &expected)
        });
    }

    #[test]
    #[ignore = "requires Node 24 or later for the isolated owner fixture"]
    fn editable_row_actions_are_a_scoped_keyboard_overflow() {
        use crate::tests::{press, rect};
        use rune::Key;

        let stage = Stage::new();
        let mut rt = stage.window(&[]);
        let trigger = format!("{STUDIO}-more");
        let popup = format!("{STUDIO}-menu");
        let edit = format!("{STUDIO}-edit");
        let remove = format!("{STUDIO}-remove");

        let nodes = tree(&rt);
        let more = node(&nodes, &trigger).expect("the row has one More actions button");
        assert_eq!(more["name"], "More actions for studio");
        assert!(more["description"].as_str().unwrap().contains("Revision 1"));
        assert!(more["description"].as_str().unwrap().contains("Bridge password saved"));
        assert!(has_state(&more, "collapsed"));
        assert_eq!(rect(&rt, &trigger)[2..], [24.0, 24.0]);
        assert!(node(&nodes, &edit).is_none() && node(&nodes, &remove).is_none());

        act(&mut rt, &trigger, Action::Focus);
        press(&mut rt, Key::Enter);
        rt.settle_all();
        rt.frame(0.0);
        let nodes = tree(&rt);
        assert_eq!(node(&nodes, &popup).unwrap()["role"], "menu");
        let edit_node = node(&nodes, &edit).unwrap();
        let remove_node = node(&nodes, &remove).unwrap();
        assert_eq!(edit_node["role"], "menu-item");
        assert_eq!(remove_node["role"], "menu-item");
        assert_eq!(edit_node["name"], "Edit studio");
        assert_eq!(remove_node["name"], "Remove studio");
        assert!(edit_node["description"].as_str().unwrap().contains("revision 1"));
        assert!(remove_node["description"].as_str().unwrap().contains("studio"));
        assert!(has_state(&edit_node, "focused"));
        assert_eq!(rect(&rt, &edit)[3], 28.0);
        assert_eq!(rect(&rt, &remove)[3], 28.0);
        let anchor = rect(&rt, &trigger);
        let menu = rect(&rt, &popup);
        assert!(menu[2] >= 160.0);
        assert!((menu[0] + menu[2] - anchor[0] - anchor[2]).abs() <= 1.0);

        press(&mut rt, Key::Down);
        assert!(has_state(&node(&tree(&rt), &remove).unwrap(), "focused"));
        press(&mut rt, Key::Escape);
        rt.settle_all();
        rt.frame(0.0);
        let nodes = tree(&rt);
        assert!(node(&nodes, &popup).is_none());
        assert!(node(&nodes, &edit).is_none() && node(&nodes, &remove).is_none());
        assert!(has_state(&node(&nodes, &trigger).unwrap(), "focused"));

        press(&mut rt, Key::Enter);
        press(&mut rt, Key::Enter);
        let nodes = tree(&rt);
        assert!(node(&nodes, &format!("{edit}-dialog")).is_some());
        assert!(node(&nodes, &popup).is_none());
        assert!(node(&nodes, &format!("{edit}-confirm")).is_none());
        click(&mut rt, &format!("{edit}-cancel"));
        assert!(has_state(&node(&tree(&rt), &trigger).unwrap(), "focused"));
    }

    #[test]
    #[ignore = "requires Node 24 or later for the isolated owner fixture"]
    fn confirmed_credential_edit_looks_up_its_receipt_before_replacing_studio() {
        let stage = Stage::new();
        let mut rt = stage.window(&["--ambiguous", "--unknown-lookup"]);
        let old_pid = pid(&mut rt, "studio");
        click(&mut rt, &format!("{STUDIO}-edit"));
        let address = format!("{STUDIO}-edit-address");
        type_value(&mut rt, &address, "http://outside.example");
        assert!(node(&tree(&rt), &format!("{STUDIO}-edit-address-error")).is_some());
        type_value(&mut rt, &address, "HTTP://127.0.0.1:4101/");
        let secret = format!("fixture-{}", connection_request_id().unwrap());
        act(&mut rt, &format!("{STUDIO}-edit-password"), Action::Focus);
        rt.ime(Ime::Commit(secret.clone()));
        rt.frame(0.0);
        assert!(!rt.accessibility_json().to_string().contains(&secret));
        assert!(!format!("{:?}", rt.elements()).contains(&secret));
        click(&mut rt, &format!("{STUDIO}-edit-review"));
        assert_eq!(pid(&mut rt, "studio"), old_pid);
        click(&mut rt, &format!("{STUDIO}-edit-confirm"));

        let lookup = format!("{STUDIO}-recovery-lookup");
        pump(
            &mut rt,
            "a lookup after the original owner has no immediate receipt",
            |nodes| node(nodes, &lookup).is_some(),
        );
        assert_eq!(pid(&mut rt, "studio"), old_pid);
        click(&mut rt, &lookup);
        revision(&mut rt, STUDIO, 2, true);
        pump(&mut rt, "studio’s replacement relay", |nodes| {
            labelled(nodes, &format!("{STUDIO}-status"), "Connected")
        });
        assert_ne!(pid(&mut rt, "studio"), old_pid);
        assert!(!rt.accessibility_json().to_string().contains(&secret));
    }

    #[test]
    #[ignore = "requires Node 24 or later for the isolated owner fixture"]
    fn add_conflict_keep_forget_and_remove_follow_their_own_revision() {
        let stage = Stage::new();
        let mut rt = stage.window(&["--conflict"]);
        click(&mut rt, ADD);
        type_value(&mut rt, "connections-local-add-name", "Spare");
        type_value(
            &mut rt,
            "connections-local-add-address",
            "http://127.0.0.1:4102",
        );
        click(&mut rt, "connections-local-add-cancel");
        assert!(node(&tree(&rt), SPARE).is_none());
        click(&mut rt, ADD);
        type_value(&mut rt, "connections-local-add-name", "Spare");
        type_value(
            &mut rt,
            "connections-local-add-address",
            "http://127.0.0.1:4102",
        );
        click(&mut rt, "connections-local-add-review");
        click(&mut rt, "connections-local-add-confirm");
        revision(&mut rt, SPARE, 1, false);
        pump(&mut rt, "spare’s relay", |nodes| {
            labelled(nodes, &format!("{SPARE}-status"), "Connected")
        });
        let spare_pid = pid(&mut rt, "spare");

        let edit = format!("{STUDIO}-edit");
        click(&mut rt, &edit);
        click(&mut rt, &format!("{edit}-forget"));
        click(&mut rt, &format!("{edit}-review"));
        click(&mut rt, &format!("{edit}-confirm"));
        revision(&mut rt, STUDIO, 2, true);
        assert!(node(&tree(&rt), &format!("{STUDIO}-conflict-status")).is_some());
        assert_eq!(pid(&mut rt, "spare"), spare_pid);

        click(&mut rt, &edit);
        click(&mut rt, &format!("{edit}-forget"));
        click(&mut rt, &format!("{edit}-keep"));
        click(&mut rt, &format!("{edit}-review"));
        click(&mut rt, &format!("{edit}-confirm"));
        revision(&mut rt, STUDIO, 3, true);
        click(&mut rt, &edit);
        click(&mut rt, &format!("{edit}-forget"));
        click(&mut rt, &format!("{edit}-review"));
        click(&mut rt, &format!("{edit}-confirm"));
        revision(&mut rt, STUDIO, 4, false);

        click(&mut rt, &format!("{STUDIO}-remove"));
        click(&mut rt, &format!("{STUDIO}-remove-cancel"));
        assert!(node(&tree(&rt), STUDIO).is_some());
        click(&mut rt, &format!("{STUDIO}-remove"));
        click(&mut rt, &format!("{STUDIO}-remove-confirm"));
        pump(&mut rt, "only studio was removed", |nodes| {
            node(nodes, STUDIO).is_none()
        });
        assert_eq!(pid(&mut rt, "spare"), spare_pid);
    }
}
