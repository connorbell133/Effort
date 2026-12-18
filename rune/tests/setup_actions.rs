#[path = "setup_actions/client.rs"]
mod client;
#[path = "../src/settings/setup_action_client.rs"]
mod setup_action_client;
#[path = "../src/settings/setup_action_receipt.rs"]
mod setup_action_receipt;
#[path = "../src/settings/setup_actions.rs"]
mod setup_actions;

use rune::a11y::Action;
use rune::rewind::Rewind;
use rune::{Cx, El, Env, Key, KeyEvent, Runtime, SecretString, TextStyle, col, text};
use serde_json::Value;
use setup_actions::*;

const KEY_FIXTURE: &str = "fixture-credential-never-record";
const PRIOR_FIXTURE: &str = "fixture-prior-key";

struct FakeKeyHelper {
    identity: bool,
    verify_write: bool,
    stored: Option<SecretString>,
    calls: Vec<&'static str>,
}

impl Default for FakeKeyHelper {
    fn default() -> Self {
        Self {
            identity: true,
            verify_write: true,
            stored: Some(PRIOR_FIXTURE.into()),
            calls: Vec::new(),
        }
    }
}

impl FakeKeyHelper {
    fn verify(&mut self, request: VerifyKey) -> IdentityReply {
        self.calls.push("identity");
        let valid = self.identity && request.key().ct_eq_str(KEY_FIXTURE);
        request.reply(valid)
    }

    fn write(&mut self, request: WriteKey) -> WriteReply {
        self.calls.push(if request.key().is_some() {
            "write"
        } else {
            "remove"
        });
        if self.verify_write {
            self.stored = request
                .key()
                .map(|key| key.expose_secret(|value| SecretString::new(value)));
        }
        request.reply(self.verify_write)
    }
}

fn save(editor: &mut KeyEditor, helper: &mut FakeKeyHelper) -> Result<RefreshSetup, KeyError> {
    let verify = editor.begin_save()?;
    let write = editor.identity_reply(helper.verify(verify)).unwrap()?;
    editor.write_reply(helper.write(write)).unwrap()
}

fn remove(editor: &mut KeyEditor, helper: &mut FakeKeyHelper) -> Result<RefreshSetup, KeyError> {
    let write = editor.confirm_remove()?;
    editor.write_reply(helper.write(write)).unwrap()
}

#[test]
fn unsupported_or_cancelled_edits_issue_no_helper_actions() {
    let mut helper = FakeKeyHelper::default();
    let mut editor = KeyEditor::new(false, SavedKey::Saved);
    assert!(!editor.request_remove());
    assert_eq!(save(&mut editor, &mut helper), Err(KeyError::Unavailable));
    assert_eq!(remove(&mut editor, &mut helper), Err(KeyError::Unavailable));

    let mut editor = KeyEditor::new(true, SavedKey::Saved);
    editor.draft().replace_str(KEY_FIXTURE);
    assert!(editor.cancel().is_none());
    assert!(editor.draft().is_empty());
    assert_eq!(save(&mut editor, &mut helper), Err(KeyError::Unavailable));
    assert!(editor.request_remove());
    assert!(editor.is_removing());
    assert!(editor.cancel().is_none());
    assert!(!editor.is_removing());
    assert_eq!(remove(&mut editor, &mut helper), Err(KeyError::Unavailable));
    assert!(helper.calls.is_empty());
    assert!(helper.stored.unwrap().ct_eq_str(PRIOR_FIXTURE));
}

#[test]
fn validation_and_identity_failures_clear_draft_and_leave_prior_key() {
    let mut editor = KeyEditor::new(true, SavedKey::Saved);
    let mut helper = FakeKeyHelper {
        identity: false,
        ..FakeKeyHelper::default()
    };
    for invalid in [
        "1234567",
        "fixture key",
        "fixture\tkey",
        "fixtureékey",
        &"x".repeat(4097),
    ] {
        editor.draft().replace_str(invalid);
        assert_eq!(save(&mut editor, &mut helper), Err(KeyError::InvalidInput));
        assert!(editor.draft().is_empty());
    }
    assert!(helper.calls.is_empty());
    editor.draft().replace_str(KEY_FIXTURE);
    assert_eq!(
        save(&mut editor, &mut helper),
        Err(KeyError::IdentityRejected)
    );
    assert_eq!(helper.calls, ["identity"]);
    assert!(editor.draft().is_empty());
    assert_eq!(editor.saved(), SavedKey::Saved);
    assert!(helper.stored.unwrap().ct_eq_str(PRIOR_FIXTURE));
}

#[test]
fn only_verified_changes_return_refresh() {
    let mut editor = KeyEditor::new(true, SavedKey::Unavailable);
    let mut helper = FakeKeyHelper {
        verify_write: false,
        ..FakeKeyHelper::default()
    };
    editor.draft().replace_str(KEY_FIXTURE);
    assert_eq!(
        save(&mut editor, &mut helper),
        Err(KeyError::ChangeUnverified)
    );
    assert!(editor.draft().is_empty());
    assert_eq!(editor.saved(), SavedKey::Unavailable);
    assert!(helper.stored.as_ref().unwrap().ct_eq_str(PRIOR_FIXTURE));

    assert!(editor.request_remove());
    assert_eq!(
        remove(&mut editor, &mut helper),
        Err(KeyError::ChangeUnverified)
    );
    assert_eq!(editor.saved(), SavedKey::Unavailable);
    helper.verify_write = true;
    editor.draft().replace_str(KEY_FIXTURE);
    assert!(save(&mut editor, &mut helper).is_ok());
    assert_eq!(editor.saved(), SavedKey::Saved);
    assert!(helper.stored.as_ref().unwrap().ct_eq_str(KEY_FIXTURE));
    assert!(editor.request_remove());
    assert!(remove(&mut editor, &mut helper).is_ok());
    assert_eq!(editor.saved(), SavedKey::None);
    assert!(helper.stored.is_none());
    assert!(!editor.request_remove());
    assert_eq!(
        helper.calls,
        ["identity", "write", "remove", "identity", "write", "remove"]
    );
}

#[test]
fn cancelled_check_cannot_write_or_displace_the_next_check() {
    let mut editor = KeyEditor::new(true, SavedKey::Saved);
    let mut helper = FakeKeyHelper::default();
    editor.draft().replace_str(KEY_FIXTURE);
    let first = editor.begin_save().unwrap();
    assert!(editor.draft().is_empty());
    assert!(!editor.can_save() && !editor.can_remove());
    let cancelled = editor.cancel().unwrap();
    assert_eq!(cancelled, first.id());

    editor.draft().replace_str(KEY_FIXTURE);
    let second = editor.begin_save().unwrap();
    assert_ne!(cancelled, second.id());
    assert!(editor.identity_reply(helper.verify(first)).is_none());
    assert_eq!(helper.calls, ["identity"]);
    assert!(helper.stored.as_ref().unwrap().ct_eq_str(PRIOR_FIXTURE));
    let write = editor
        .identity_reply(helper.verify(second))
        .unwrap()
        .unwrap();
    assert!(editor.write_reply(helper.write(write)).unwrap().is_ok());
    assert_eq!(helper.calls, ["identity", "identity", "write"]);
}

#[test]
fn in_flight_write_must_settle_after_editor_closes() {
    let mut editor = KeyEditor::new(true, SavedKey::Saved);
    let mut helper = FakeKeyHelper::default();
    assert!(editor.request_remove());
    let write = editor.confirm_remove().unwrap();
    assert!(editor.cancel().is_none());
    assert!(!editor.can_save() && !editor.can_remove());
    assert_eq!(editor.confirm_remove().err(), Some(KeyError::Unavailable));
    assert!(helper.calls.is_empty());
    assert_eq!(editor.saved(), SavedKey::Saved);
    assert!(editor.write_reply(helper.write(write)).unwrap().is_ok());
    assert_eq!(editor.saved(), SavedKey::None);
    assert!(helper.stored.is_none());
    editor.draft().replace_str(KEY_FIXTURE);
    assert!(editor.can_save());
}

#[test]
fn terminal_preview_carries_only_fixed_ids_and_consumes_explicit_confirmation() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../tests/fixtures/rune/settings/setup-actions.json"
    ))
    .unwrap();
    let mut preview = TerminalPreview::default();
    for harness in [Harness::Codex, Harness::Claude, Harness::Other] {
        for id in fixture["fixed"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
        {
            assert!(preview.request(id, harness, false).is_none());
            assert!(preview.confirm().is_none());
            let action = preview.request(id, harness, true).unwrap();
            assert_eq!((action.id(), action.harness()), (id, harness));
            assert!(!action.requires_verified_harness());
            assert_eq!(preview.pending(), Some(action));
            assert_eq!(preview.confirm().map(OpenTerminal::action), Some(action));
            assert!(preview.confirm().is_none());
        }
        for id in fixture["knownHarnessOnly"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
        {
            let action = preview.request(id, harness, true);
            assert_eq!(action.is_some(), harness != Harness::Other);
            if let Some(action) = action {
                assert!(action.requires_verified_harness());
            }
            preview.cancel();
            assert!(preview.confirm().is_none());
        }
        for id in fixture["invalid"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
        {
            assert!(preview.request("rex", harness, true).is_some());
            assert!(preview.request(id, harness, true).is_none());
            assert!(preview.confirm().is_none());
        }
    }
}

struct Fixture {
    editor: KeyEditor,
    helper: FakeKeyHelper,
    checking: Option<VerifyKey>,
    preview: TerminalPreview,
    open: Option<OpenTerminal>,
    refreshes: u32,
}

fn button(control: Control, enabled: bool, press: impl Fn(&mut Fixture) + 'static) -> El {
    col()
        .key(control.id)
        .role("button")
        .label(control.label)
        .description(control.help)
        .disabled(!enabled)
        .focusable(true)
        .on_press(press)
        .child(text(control.label).a11y_hidden())
}

fn view(fixture: &Fixture, _: &mut Cx<Fixture>) -> El {
    let setup = TerminalAction::for_row("github-auth", Harness::Codex).unwrap();
    let mut panel = col()
        .gap(8.0)
        .child(
            fixture
                .editor
                .field(TextStyle::new(14.0, 400.0))
                .h(32.0)
                .w(240.0)
                .on_secret_edit(|s: &mut Fixture| s.editor.draft()),
        )
        .child(button(
            SAVE,
            fixture.editor.can_save(),
            |s: &mut Fixture| {
                s.checking = s.editor.begin_save().ok();
            },
        ))
        .child(button(
            REMOVE,
            fixture.editor.can_remove(),
            |s: &mut Fixture| {
                s.editor.request_remove();
            },
        ))
        .child(
            col()
                .key(setup.trigger_id())
                .role("button")
                .label("Preview GitHub sign-in")
                .description(TERMINAL_PREVIEW_HELP)
                .focusable(true)
                .on_press(move |s: &mut Fixture| {
                    s.preview.request(setup.id(), setup.harness(), true);
                })
                .child(text("Preview GitHub sign-in").a11y_hidden()),
        );
    if fixture.editor.is_removing() {
        panel = panel
            .child(button(CONFIRM_REMOVE, true, |s: &mut Fixture| {
                if remove(&mut s.editor, &mut s.helper).is_ok() {
                    s.refreshes += 1;
                }
            }))
            .child(button(CANCEL_REMOVE, true, |s: &mut Fixture| {
                let _ = s.editor.cancel();
            }));
    }
    if fixture.preview.pending().is_some() {
        panel = panel
            .child(button(CONFIRM_TERMINAL, true, |s: &mut Fixture| {
                s.open = s.preview.confirm();
            }))
            .child(button(CANCEL_TERMINAL, true, |s: &mut Fixture| {
                s.preview.cancel()
            }));
    }
    panel
}

fn find<'a>(tree: &'a Value, id: &str) -> Option<&'a Value> {
    if tree["key"] == id {
        return Some(tree);
    }
    tree["children"]
        .as_array()?
        .iter()
        .find_map(|node| find(node, id))
}

fn click(rt: &mut Runtime<Fixture>, control: Control) {
    assert!(rt.accessibility_action(control.id, Action::Click, None));
    rt.frame(0.0);
}

#[test]
fn native_secure_input_hides_fixture_from_descriptors_and_does_not_copy_or_undo() {
    let mut rt = Runtime::new(
        Fixture {
            editor: KeyEditor::new(true, SavedKey::Saved),
            helper: FakeKeyHelper::default(),
            checking: None,
            preview: TerminalPreview::default(),
            open: None,
            refreshes: 0,
        },
        view,
        (600.0, 400.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);
    assert!(rt.accessibility_action(KEY.id, Action::Focus, None));
    rt.frame(0.0);
    assert!(rt.has_secure_focus());
    let rewind = Rewind::new();
    rt.update(|_, tx| tx.record_rewind(Some(&rewind)));
    rt.paste(KEY_FIXTURE);
    rt.frame(1.0 / 60.0);
    let tree = rt.accessibility_json();
    let field = find(&tree, KEY.id).unwrap();
    assert_eq!(field["role"], "password-input");
    for control in [KEY, SAVE, REMOVE] {
        let node = find(&tree, control.id).unwrap();
        assert_eq!(node["name"], control.label);
        assert_eq!(node["description"], control.help);
    }
    assert!(!tree.to_string().contains(KEY_FIXTURE));
    assert!(!format!("{:?}", rt.elements()).contains(KEY_FIXTURE));
    let clip = rewind.freeze();
    assert!(!clip.is_empty());
    let final_frame = clip.frame(clip.len() - 1);
    assert!(final_frame.iter().any(|(id, _)| clip.name(*id) == SAVE.id));
    assert!(final_frame.iter().all(|(id, _)| {
        let name = clip.name(*id);
        !name.contains(KEY_FIXTURE) && !name.contains(KEY.id)
    }));
    for key in ['a', 'c'] {
        rt.key(KeyEvent {
            key: Key::Command(key),
            mods: Default::default(),
        });
        rt.frame(0.0);
    }
    assert!(rt.take_copy_request().is_none());
    rt.update(|s, _| {
        assert!(s.helper.calls.is_empty());
        assert!(!s.editor.draft().as_secure_edit().has_history());
    });
    click(&mut rt, SAVE);
    let tree = rt.accessibility_json();
    for control in [KEY, SAVE, REMOVE] {
        let states = find(&tree, control.id).unwrap()["states"]
            .as_array()
            .unwrap();
        assert!(
            states.iter().any(|state| state == "disabled"),
            "{}",
            control.id
        );
    }
    rt.update(|s, _| {
        assert!(s.editor.draft().is_empty());
        assert_eq!(s.refreshes, 0);
        assert!(s.helper.calls.is_empty());
        let verify = s.checking.take().unwrap();
        let write = s
            .editor
            .identity_reply(s.helper.verify(verify))
            .unwrap()
            .unwrap();
        if s.editor.write_reply(s.helper.write(write)).unwrap().is_ok() {
            s.refreshes += 1;
        }
        assert_eq!(s.refreshes, 1);
        assert_eq!(s.helper.calls, ["identity", "write"]);
    });
    rt.frame(0.0);
    click(&mut rt, REMOVE);
    let tree = rt.accessibility_json();
    for control in [CONFIRM_REMOVE, CANCEL_REMOVE] {
        assert_eq!(
            find(&tree, control.id).unwrap()["description"],
            control.help
        );
    }
    click(&mut rt, CANCEL_REMOVE);
    rt.update(|s, _| {
        assert_eq!(s.helper.calls, ["identity", "write"]);
        assert!(s.open.is_none());
    });
    rt.frame(0.0);
    let trigger = "setup-terminal-preview-github-auth";
    assert_eq!(
        find(&rt.accessibility_json(), trigger).unwrap()["description"],
        TERMINAL_PREVIEW_HELP
    );
    assert!(rt.accessibility_action(trigger, Action::Click, None));
    rt.frame(0.0);
    let tree = rt.accessibility_json();
    for control in [CONFIRM_TERMINAL, CANCEL_TERMINAL] {
        assert_eq!(
            find(&tree, control.id).unwrap()["description"],
            control.help
        );
    }
    click(&mut rt, CONFIRM_TERMINAL);
    rt.update(|s, _| {
        assert_eq!(s.open.take().unwrap().action().id(), "github-auth");
        assert_eq!(s.refreshes, 1);
    });
}
