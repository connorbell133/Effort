//! Native connection dialogs. Confirmation produces a single intent for the captured revision.

use rune::{
    El, ScrollSpec, SecretInput, SecretString, Shadow, Span, TextEdit, Tx, col, icon, row,
    secret_input, text, text_input,
};

use crate::engine::connections::{normalize_origin, valid_name};
use crate::settings::view::{button, input};
use crate::theme::{self, Palette, SM, XS, XS_MEDIUM};

pub(super) struct SavedHost {
    pub name: String,
    pub address: String,
    pub password_saved: bool,
    pub revision: u64,
}

pub(super) enum Change {
    Add,
    Edit(SavedHost),
    Remove(SavedHost),
}

pub(super) enum Password {
    Keep,
    Replace(SecretString),
    Forget,
}

pub(super) struct Intent {
    pub change: Change,
    pub name: String,
    pub address: String,
    pub password: Password,
}

pub(super) struct Editor {
    change: Change,
    name: TextEdit,
    address: TextEdit,
    password: SecretInput,
    forget: bool,
    review: bool,
}

impl Editor {
    pub fn new(change: Change) -> Self {
        let (name, address) = match &change {
            Change::Add => ("", ""),
            Change::Edit(host) | Change::Remove(host) => {
                (host.name.as_str(), host.address.as_str())
            }
        };
        Self {
            name: TextEdit::new(name),
            address: TextEdit::new(address),
            review: matches!(change, Change::Remove(_)),
            change,
            password: SecretInput::empty(),
            forget: false,
        }
    }

    pub(super) fn scope(&self) -> String {
        match &self.change {
            Change::Add => "connections-local-add".into(),
            Change::Edit(host) => format!("connections-local-host-{}-edit", host.name),
            Change::Remove(host) => format!("connections-local-host-{}-remove", host.name),
        }
    }

    fn name(&self) -> &str {
        match &self.change {
            Change::Add => self.name.text.trim(),
            Change::Edit(host) | Change::Remove(host) => &host.name,
        }
    }

    pub(super) fn confirmed_name(&self) -> String {
        match &self.change {
            Change::Add => self.name().to_ascii_lowercase(),
            Change::Edit(_) | Change::Remove(_) => self.name().to_owned(),
        }
    }

    fn has_new_password(&self) -> bool {
        self.password
            .expose_secret(|password| !password.trim().is_empty())
    }

    fn invalid_password(&self) -> bool {
        !self.forget
            && self.password.expose_secret(|password| {
                let value = password.trim();
                value.len() > 1024 || !value.bytes().all(|byte| (b' '..=b'~').contains(&byte))
            })
    }

    fn ready_to_review(&self) -> bool {
        matches!(self.change, Change::Remove(_))
            || (valid_name(&self.confirmed_name())
                && normalize_origin(&self.address.text).is_some()
                && !self.invalid_password())
    }

    fn confirm(self) -> Option<Intent> {
        if !self.review {
            return None;
        }
        let name = self.confirmed_name();
        let address = if matches!(self.change, Change::Remove(_)) {
            self.address.text.clone()
        } else {
            if !valid_name(&name) {
                return None;
            }
            normalize_origin(&self.address.text)?
        };
        let mut password = self.password;
        let password = if self.forget {
            Password::Forget
        } else if password.expose_secret(|value| !value.trim().is_empty()) {
            Password::Replace(password.take_secret())
        } else {
            Password::Keep
        };
        Some(Intent {
            change: self.change,
            name,
            address,
            password,
        })
    }
}

/// The draft resolver lets the caller own modal focus and the lifetime of the original row.
pub(super) fn dialog<S: 'static>(
    editor: &Editor,
    draft: fn(&mut S) -> Option<&mut Editor>,
    cancel: fn(&mut S, &mut Tx),
    confirm: fn(&mut S, &mut Tx),
    width: f32,
    revision: u64,
    p: &Palette,
) -> El {
    let key = editor.scope();
    let remove = matches!(editor.change, Change::Remove(_));
    let title = match (&editor.change, editor.review) {
        (Change::Add, false) => "Add a connection".into(),
        (Change::Add, true) => "Add this connection?".into(),
        (Change::Edit(host), false) => format!("Edit {}", host.name),
        (Change::Edit(host), true) => format!("Save changes to {}?", host.name),
        (Change::Remove(host), _) => format!("Remove {}?", host.name),
    };
    let heading = text(title.clone())
        .role("heading")
        .font(rune::tok::TextStyle::new(20.0, 600.0).lh(27.5))
        .color(p.fg);
    let popup = col()
        .key(format!("{key}-dialog"))
        .role(if editor.review {
            "alertdialog"
        } else {
            "dialog"
        })
        .label(title)
        .description("Connection settings on this Mac. Escape cancels the unsaved change.")
        .focusable(true)
        .no_focus_ring()
        .w(width.min(576.0))
        .min_w(0.0)
        .min_h(0.0)
        .max_h_frac(0.8)
        .scroll(ScrollSpec::default())
        .radius(16.0)
        .fill(p.bg)
        .border(1.0, p.popover_border)
        .border_layout()
        .box_shadow(Shadow {
            x: 0.0,
            y: 24.0,
            blur: if p.dark { 72.0 } else { 64.0 },
            spread: if p.dark { -20.0 } else { -24.0 },
            color: rune::Color::BLACK.alpha(if p.dark { 0.9 } else { 0.65 }),
            inset: false,
        })
        .padding(24.0)
        .gap(16.0)
        .modal_tx(false, move |s: &mut S, tx: &mut Tx| cancel(s, tx))
        .on_escape(move |s: &mut S, tx: &mut Tx| cancel(s, tx));
    let cancel_button = button(
        format!("{key}-cancel"),
        "Cancel",
        "Discard the unsaved connection change.".into(),
        p,
    )
    .on_press(move |s: &mut S, tx: &mut Tx| cancel(s, tx));
    let revision_help = if revision == 0 {
        "No saved revision for this name. A concurrent add will cause a conflict.".into()
    } else {
        format!(
            "Based on saved revision {revision}. If this connection changes before confirmation, the change will be refused."
        )
    };
    let revision_note = |compact| {
        let message = if compact {
            format!("Revision {revision}: changes before confirmation are refused.")
        } else {
            revision_help.clone()
        };
        text(message)
            .key(format!("{key}-revision"))
            .role("status")
            .description(revision_help.clone())
            .max_w_full()
            .wrap()
            .font(XS)
            .color(p.muted)
    };
    if editor.review {
        let effect = if remove {
            format!(
                "Removing {} disconnects its projects from this Mac and clears its saved bridge password.",
                editor.name()
            )
        } else {
            let password = if editor.forget {
                "The saved bridge password will be removed."
            } else if editor.has_new_password() {
                "The bridge password you entered will be saved."
            } else {
                "Any saved bridge password will be kept."
            };
            let origin = normalize_origin(&editor.address.text).unwrap_or_default();
            format!(
                "Save the connection for {} at {origin} on this Mac. {password}",
                editor.confirmed_name()
            )
        };
        let label = match editor.change {
            Change::Add => "Add connection",
            Change::Edit(_) => "Save connection",
            Change::Remove(_) => "Remove connection",
        };
        let scope = key.clone();
        let mut accept = button(format!("{key}-confirm"), label, effect.clone(), p).on_press(
            move |s: &mut S, tx: &mut Tx| {
                if draft(s).is_some_and(|draft| draft.scope() == scope && draft.review) {
                    confirm(s, tx);
                }
            },
        );
        if remove {
            accept = accept.fill(p.destructive);
        }
        let back = (!remove).then(|| {
            button(
                format!("{key}-back"),
                "Back",
                "Return to the unsaved connection form.".into(),
                p,
            )
            .on_press(move |s: &mut S| {
                if let Some(editor) = draft(s) {
                    editor.review = false;
                }
            })
        });
        return popup
            .child(heading)
            .child(text(effect).wrap().font(SM).color(p.muted))
            .child(revision_note(false))
            .child(
                row()
                    .gap(8.0)
                    .child(cancel_button)
                    .children(back)
                    .child(accept),
            );
    }

    // Keep the review/confirmation separate, as the editor binds an immutable revision.
    // The unsaved form uses the reference dialog's header, fields and full-width action.
    let close = row()
        .key(format!("{key}-cancel"))
        .role("button")
        .label("Cancel")
        .description("Discard the unsaved connection change.")
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .hover_fill(p.accent)
        .size(28.0, 28.0)
        .center()
        .radius(8.0)
        .pin(None, Some(12.0), Some(12.0), None)
        .child(icon(&theme::X, 16.0).color(p.muted).a11y_hidden())
        .on_press(move |s: &mut S, tx: &mut Tx| cancel(s, tx));
    let header = col()
        .gap(8.0)
        .child(heading)
        .child(text("On the host, run rex-effort serve --http and expose it to your tailnet with tailscale serve. Without a password on the host, anyone who can reach the address can act on it.")
            .wrap().font(SM).color(p.muted));
    let name_field = text_input(&editor.name, SM)
        .key(format!("{key}-name"))
        .label("Name")
        .description(
            "This Mac’s connection name. It follows the host’s efforts and blocks after @.",
        )
        .placeholder("studio", p.muted);
    let name_field = if matches!(editor.change, Change::Add) {
        name_field.on_edit_opt(move |s: &mut S| draft(s).map(|e| &mut e.name))
    } else {
        name_field.disabled(true)
    };
    let address_field = text_input(&editor.address, SM)
        .key(format!("{key}-address"))
        .label("Address")
        .description(
            "The address of the host’s Effort bridge, as tailscale serve status reports it.",
        )
        .placeholder("https://studio.your-tailnet.ts.net:8445", p.muted)
        .on_edit_opt(move |s: &mut S| draft(s).map(|e| &mut e.address));
    let field = |label, control, width| {
        col()
            .gap(6.0)
            .child(text(label).font(XS_MEDIUM).color(p.fg).a11y_hidden())
            .child(input(control, width, 32.0, false, p))
    };
    let wide = (width.min(576.0) - 50.0).max(0.0);
    let layout = if width >= 500.0 {
        row()
            .gap(12.0)
            .child(field("Name", name_field, 144.0))
            .child(field("Address", address_field, wide - 156.0))
    } else {
        col()
            .gap(12.0)
            .child(field("Name", name_field, wide))
            .child(field("Address", address_field, wide))
    };

    let saved = matches!(&editor.change, Change::Edit(host) if host.password_saved);
    let password = secret_input(&editor.password, SM)
        .key(format!("{key}-password"))
        .label("Password")
        .description(format!("Bridge password for {}. Enter a replacement, leave blank to keep the saved password, or choose Forget.", if editor.name().is_empty() { "the new connection" } else { editor.name() }))
        .placeholder(
            if saved && !editor.forget {
                "Saved. Type a new one to change it."
            } else {
                "The host’s bridge password"
            },
            p.muted,
        )
        .disabled(editor.forget)
        .on_secret_edit_opt(move |s: &mut S| draft(s).map(|e| &mut e.password));
    let credentials = saved.then(|| {
        let credential_action = |suffix: &str, label: &str, help: String, selected: bool| {
            row()
                .key(format!("{key}-{suffix}"))
                .role("button")
                .label(label.to_owned())
                .description(help)
                .checked(selected)
                .focusable(true)
                .press_on_return()
                .focus_ring(2.0, -2.0, p.ring)
                .hover_fill(p.accent)
                .h(18.0)
                .center_y()
                .child(
                    text(label.to_owned())
                        .font(XS)
                        .color(if selected { p.fg } else { p.muted })
                        .spans(vec![Span::new(0, label.len()).underline(p.muted)])
                        .a11y_hidden(),
                )
        };
        let keeping = !editor.forget && !editor.has_new_password();
        let keep = credential_action(
            "keep",
            "Keep saved password",
            format!(
                "Continue using the bridge password saved for {}.",
                editor.name()
            ),
            keeping,
        )
        .on_press(move |s: &mut S| {
            if let Some(editor) = draft(s) {
                editor.forget = false;
                editor.password = SecretInput::empty();
            }
        });
        let forget = credential_action(
            "forget",
            "Forget saved password",
            format!(
                "Clear the bridge password saved for {} when you confirm the edit.",
                editor.name()
            ),
            editor.forget,
        )
        .on_press(move |s: &mut S| {
            if let Some(editor) = draft(s) {
                editor.forget = true;
                editor.password = SecretInput::empty();
            }
        });
        (keep, forget)
    });
    let address_error = (!editor.address.text.trim().is_empty()
        && normalize_origin(&editor.address.text).is_none())
        .then(|| {
            text("Enter an HTTP or HTTPS address with no path, query, or credentials. Use HTTPS outside this Mac or your tailnet.")
                .key(format!("{key}-address-error"))
                .role("status")
                .wrap()
                .font(XS)
                .color(p.destructive)
        });
    let name_error = (!editor.name().is_empty() && !valid_name(&editor.confirmed_name())).then(|| {
        text("Use 1–32 letters, digits, or hyphens. Start with a letter or digit and choose a name other than local.")
            .key(format!("{key}-name-error"))
            .role("status")
            .wrap()
            .font(XS)
            .color(p.destructive)
    });
    let review = button(
        format!("{key}-review"),
        "Review change",
        "Review this connection change before sending it to this Mac.".into(),
        p,
    )
    .w(wide)
    .h(32.0)
    .center()
    .press_on_return()
    .disabled(!editor.ready_to_review())
    .on_press(move |s: &mut S| {
        if let Some(editor) = draft(s).filter(|e| e.ready_to_review()) {
            editor.review = true;
        }
    });
    let hint = |message: &'static str| text(message).max_w_full().wrap().font(XS).color(p.muted);
    let password_help = if let Some((keep, forget)) = credentials {
        // The saved-password choices belong to the guidance they qualify. At
        // the reference width they fit alongside its second line; on narrow
        // dialogs the flex row wraps without hiding either credential control.
        col()
            .child(hint("On the host, rex-effort serve --password show prints it, setting one if there is none."))
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .flex_wrap()
                    .gaps(2.0, 8.0)
                    .center_y()
                    .child(hint("An address outside your tailnet needs one."))
                    .child(keep)
                    .child(forget),
            )
    } else {
        hint(
            "On the host, rex-effort serve --password show prints it, setting one if there is none. An address outside your tailnet needs one.",
        )
    };
    let password_group = col()
        .gap(6.0)
        .child(field("Password (if the host has one)", password, wide))
        .child(password_help);
    let connection_help = if matches!(editor.change, Change::Add) {
        hint(
            "The name follows the host's efforts and blocks after @, as in main@studio. The address is what tailscale serve status prints on that host.",
        )
    } else {
        // The immutable revision is visible beside the address guidance, and
        // the existing confirmation screen repeats the full conflict warning.
        col()
            .child(hint(
                "The name follows the host's efforts and blocks after @, as in main@studio.",
            ))
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .flex_wrap()
                    .gaps(2.0, 8.0)
                    .center_y()
                    .child(hint("Address: tailscale serve status."))
                    .child(revision_note(true)),
            )
    };
    popup
        .child(header)
        .child(close)
        .child(layout)
        .children(name_error)
        .children(address_error)
        .child(password_group)
        .children(editor.invalid_password().then(|| {
            text("Use up to 1,024 printable ASCII characters for the bridge password.")
                .key(format!("{key}-password-error"))
                .role("status")
                .wrap()
                .font(XS)
                .color(p.destructive)
        }))
        .child(connection_help)
        .child(review)
}

pub(super) fn take_confirmed(draft: &mut Option<Editor>) -> Option<Intent> {
    if !draft
        .as_ref()
        .is_some_and(|editor| editor.review && editor.ready_to_review())
    {
        return None;
    }
    draft.take().and_then(Editor::confirm)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rune::{Cx, Env, Runtime, a11y::Action};

    struct Harness {
        draft: Option<Editor>,
        confirmed: Vec<Intent>,
        width: f32,
        revision: u64,
    }

    fn window(editor: Editor) -> Runtime<Harness> {
        window_at(editor, (800.0, 600.0))
    }

    fn window_at(editor: Editor, size: (f32, f32)) -> Runtime<Harness> {
        let revision = match &editor.change {
            Change::Add => 0,
            Change::Edit(host) | Change::Remove(host) => host.revision,
        };
        Runtime::new(
            Harness {
                draft: Some(editor),
                confirmed: Vec::new(),
                width: (size.0 - 32.0).max(0.0),
                revision,
            },
            |state: &Harness, _: &mut Cx<Harness>| {
                col()
                    .w_full()
                    .h_full()
                    .center()
                    .children(state.draft.as_ref().map(|editor| {
                        dialog::<Harness>(
                            editor,
                            |s| s.draft.as_mut(),
                            |s, _| s.draft = None,
                            |s, _| s.confirmed.extend(take_confirmed(&mut s.draft)),
                            state.width,
                            state.revision,
                            &Palette::new(false),
                        )
                    }))
            },
            size,
            Env::new(false, 1.0),
        )
    }

    fn press(window: &mut Runtime<Harness>, key: &str) {
        assert!(
            window.accessibility_action(key, Action::Click, None),
            "{key}"
        );
        window.frame(0.0);
    }

    fn fixture_host() -> SavedHost {
        SavedHost {
            name: "studio".into(),
            address: "http://127.0.0.1:4100".into(),
            password_saved: true,
            revision: 1,
        }
    }

    #[test]
    fn edit_form_matches_the_reference_field_and_action_layout() {
        let mut add = window(Editor::new(Change::Add));
        add.frame(0.0);
        let add_dialog = add
            .elements()
            .into_iter()
            .find(|element| element.key.as_deref() == Some("connections-local-add-dialog"))
            .unwrap()
            .rect;
        let mut window = window(Editor::new(Change::Edit(fixture_host())));
        window.frame(0.0);
        let elements = window.elements();
        let element = |suffix: &str| {
            let key = format!("connections-local-host-studio-edit-{suffix}");
            elements
                .iter()
                .find(|element| element.key.as_deref() == Some(key.as_str()))
                .unwrap_or_else(|| panic!("missing {key}"))
        };
        let dialog = element("dialog").rect;
        let close = element("cancel").rect;
        let name = element("name");
        let address = element("address");
        let password = element("password");
        let review = element("review");
        assert_eq!(dialog[2], 576.0);
        // The reference presents both Add and Edit at 422pt. The native Add
        // already measures about 420pt; a saved credential must not add a
        // second full footer to the Edit form.
        assert!(
            (dialog[3] - add_dialog[3]).abs() <= 8.0,
            "{dialog:?} vs {add_dialog:?}"
        );
        assert!((dialog[3] - 422.0).abs() <= 8.0, "{dialog:?}");
        assert_eq!(name.rect[2..], [144.0, 32.0]);
        assert_eq!(name.rect[0] + name.rect[2] + 12.0, address.rect[0]);
        assert!(name.disabled && !address.disabled);
        assert_eq!(password.rect[2], review.rect[2]);
        assert_eq!(review.rect[3], 32.0);
        assert_eq!(password.rect[0], review.rect[0]);
        assert_eq!(close[2..], [28.0, 28.0]);
        assert!(close[0] > dialog[0] + dialog[2] - 48.0);
        assert!(close[1] < name.rect[1]);
        assert!(elements.iter().any(|element| element.text.as_deref().is_some_and(|text| {
            text.contains("Without a password on the host, anyone who can reach the address can act on it.")
        })));
        assert!(
            elements
                .iter()
                .any(|element| element.text.as_deref().is_some_and(|text| {
                    text.contains("The name follows the host's efforts and blocks after @")
                }))
        );
        assert!(elements.iter().any(|element| {
            element
                .text
                .as_deref()
                .is_some_and(|text| text.contains("An address outside your tailnet needs one."))
        }));
        let revision = element("revision");
        assert!(revision.rect[1] < review.rect[1]);
        assert!(
            revision
                .text
                .as_ref()
                .unwrap()
                .to_ascii_lowercase()
                .contains("revision 1")
        );
        let keep = element("keep");
        let forget = element("forget");
        assert!(keep.rect[3] <= 18.0 && forget.rect[3] <= 18.0);
        let tailnet = elements
            .iter()
            .find(|element| {
                element.text.as_deref() == Some("An address outside your tailnet needs one.")
            })
            .expect("the credential warning remains visible");
        assert!((tailnet.rect[1] - keep.rect[1]).abs() <= 2.0);
        assert!((keep.rect[1] - forget.rect[1]).abs() <= 2.0);
        assert!(forget.rect[0] + forget.rect[2] <= dialog[0] + dialog[2] - 24.0);
        let tree = window.accessibility_json().to_string();
        assert!(tree.contains("Based on saved revision 1. If this connection changes before confirmation, the change will be refused."));
        window.update(|state, _| assert!(state.confirmed.is_empty()));
        press(&mut window, "connections-local-host-studio-edit-review");
        assert!(window.accessibility_json().to_string().contains("Based on saved revision 1. If this connection changes before confirmation, the change will be refused."));
        window.update(|state, _| assert!(state.confirmed.is_empty()));
    }

    #[test]
    fn narrow_edit_form_retains_scrollable_controls_and_the_full_revision() {
        let mut host = fixture_host();
        host.revision = u64::MAX;
        let mut window = window_at(Editor::new(Change::Edit(host)), (400.0, 360.0));
        window.frame(0.0);
        let key = "connections-local-host-studio-edit-dialog";
        let elements = window.elements();
        let dialog = elements
            .iter()
            .find(|el| el.key.as_deref() == Some(key))
            .unwrap();
        assert!(
            dialog.rect[3] <= 360.0 * 0.8 + 1.0,
            "dialog {:?}",
            dialog.rect
        );
        for suffix in ["keep", "forget", "password", "revision", "review"] {
            let control = format!("connections-local-host-studio-edit-{suffix}");
            let element = elements
                .iter()
                .find(|el| el.key.as_deref() == Some(control.as_str()))
                .unwrap();
            assert!(
                element.rect[0] >= dialog.rect[0]
                    && element.rect[0] + element.rect[2] <= dialog.rect[0] + dialog.rect[2] + 1.0,
                "{control} {:?}",
                element.rect
            );
        }
        assert!(
            window
                .accessibility_json()
                .to_string()
                .contains(&u64::MAX.to_string())
        );
        let (horizontal, vertical) = window
            .scroll_max_f64(key)
            .expect("the narrow dialog can scroll");
        assert!(
            horizontal < 1.0 && vertical > 1.0,
            "{horizontal}, {vertical}"
        );
        window.update(|_, tx| tx.scroll_to_instant(key, 0.0, vertical as f32));
        window.settle_all();
        window.frame(0.0);
        let review = window
            .elements()
            .into_iter()
            .find(|el| el.key.as_deref() == Some("connections-local-host-studio-edit-review"))
            .unwrap();
        assert!(
            review.visible[3] >= 31.0,
            "review remains reachable: {:?}",
            review.visible
        );
        window.update(|state, _| assert!(state.confirmed.is_empty()));
    }

    #[test]
    fn add_requires_review_and_the_secure_input_hides_its_value() {
        let marker = "synthetic-password-for-headless-test";
        let mut editor = Editor::new(Change::Add);
        editor.name = TextEdit::new("Studio");
        editor.address = TextEdit::new("HTTP://127.0.0.1:4100/");
        editor.password = SecretInput::new(marker);
        let mut window = window(editor);
        window.frame(0.0);
        let tree = window.accessibility_json().to_string();
        assert!(tree.contains("connections-local-add-password"));
        assert!(tree.contains("password-input"));
        assert!(!tree.contains(marker));
        assert!(!format!("{:?}", window.elements()).contains(marker));
        window.update(|s, _| {
            assert!(take_confirmed(&mut s.draft).is_none());
            assert!(s.draft.is_some() && s.confirmed.is_empty());
        });
        let bounds = |key| {
            window
                .elements()
                .into_iter()
                .find(|element| element.key.as_deref() == Some(key))
                .unwrap()
                .rect
        };
        let name = bounds("connections-local-add-name");
        let address = bounds("connections-local-add-address");
        assert_eq!(name[1], address[1]);
        assert_eq!(name[3], 32.0);
        assert!(address[0] > name[0] + name[2]);

        press(&mut window, "connections-local-add-review");
        assert!(!window.accessibility_json().to_string().contains(marker));
        window.update(|s, _| assert!(s.confirmed.is_empty()));
        press(&mut window, "connections-local-add-back");
        press(&mut window, "connections-local-add-review");
        press(&mut window, "connections-local-add-confirm");
        window.update(|s, _| {
            assert_eq!(s.confirmed.len(), 1);
            let request = &s.confirmed[0];
            assert!(matches!(request.change, Change::Add));
            assert_eq!(request.name, "studio");
            assert_eq!(request.address, "http://127.0.0.1:4100");
            let Password::Replace(secret) = &request.password else {
                panic!("expected an explicit password replacement");
            };
            assert!(secret.expose_secret(|word| word == marker));
        });
    }

    #[test]
    fn forget_replaces_a_pending_password_edit_only_after_confirmation() {
        let mut editor = Editor::new(Change::Edit(fixture_host()));
        editor.password = SecretInput::new("synthetic-throwaway-value");
        let mut window = window(editor);
        window.frame(0.0);
        press(&mut window, "connections-local-host-studio-edit-forget");
        window.update(|s, _| assert!(s.draft.as_ref().unwrap().password.is_empty()));
        press(&mut window, "connections-local-host-studio-edit-review");
        window.update(|s, _| assert!(s.confirmed.is_empty()));
        press(&mut window, "connections-local-host-studio-edit-confirm");
        window.update(|s, _| {
            assert!(matches!(&s.confirmed[0].change, Change::Edit(host) if host.name == "studio"));
            assert!(matches!(s.confirmed[0].password, Password::Forget));
        });
    }

    #[test]
    fn remove_cancels_or_confirms_the_intent_for_the_exact_host() {
        let mut canceled = window(Editor::new(Change::Remove(fixture_host())));
        canceled.frame(0.0);
        press(&mut canceled, "connections-local-host-studio-remove-cancel");
        canceled.update(|s, _| assert!(s.draft.is_none() && s.confirmed.is_empty()));

        let mut confirmed = window(Editor::new(Change::Remove(fixture_host())));
        confirmed.frame(0.0);
        confirmed.update(|s, _| assert!(s.confirmed.is_empty()));
        press(
            &mut confirmed,
            "connections-local-host-studio-remove-confirm",
        );
        confirmed.update(|s, _| {
            assert!(
                matches!(&s.confirmed[0].change, Change::Remove(host) if host.name == "studio")
            );
            assert_eq!(s.confirmed[0].name, "studio");
        });
    }
}
