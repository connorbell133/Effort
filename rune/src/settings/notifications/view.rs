//! `NotificationsSettingsPanel`: one `SettingsSection` whose group holds System notifications,
//! a switch per kind (dimmed and unavailable while System notifications is off) and the test.
//!
//! Every control is keyed by purpose (`notifications-…`, the renderer's row IDs): the page has
//! one of each.

use rune::{El, Tx, row, text};

use super::{KINDS, Kind};
use crate::Shell;
use crate::settings::view::{group, setting_row, switch};
use crate::theme::{Palette, SM_MEDIUM};

/// The page in `SettingsPageContainer`'s column.
pub fn page(s: &Shell, p: &Palette) -> El {
    let prefs = s.notes.prefs();
    let mut rows = vec![enabled(s, p)];
    rows.extend(
        KINDS
            .iter()
            .map(|k| kind(k, prefs.kind(k.kind), prefs.on, p)),
    );
    rows.push(test(p));
    group(
        "notifications",
        "Notifications",
        "On this device, while the app is open. Nothing for items that were there when it started, nor for the chat you are looking at.",
        rows,
        p,
    )
}

/// System notifications. Its description gives way to what went wrong with the last test.
fn enabled(s: &Shell, p: &Palette) -> El {
    let on = s.notes.prefs().on;
    let control = switch(
        "notifications-enabled",
        "System notifications",
        "On: new questions, completions and PRs ready to merge, from every effort on every host, show as macOS notifications while the app is open, as the switches below choose. Off: none show. Saved on this device.",
        on,
        p,
    )
    .on_press(move |s: &mut Shell, _: &mut Tx| s.set_notifications(!on));
    let description = s.notes.test_failed.as_deref().unwrap_or(
        "The dock badge counts what needs you across efforts. If none show up, allow them for the app in System Settings > Notifications.",
    );
    setting_row(
        "notifications-enabled-row".into(),
        "System notifications",
        description,
        None,
        control,
        None,
        p,
    )
}

/// A kind's switch, unavailable while System notifications is off: the row is
/// `aria-disabled` (`opacity-64`, its text muted) and the switch `disabled`.
fn kind(k: &Kind, checked: bool, available: bool, p: &Palette) -> El {
    let key = format!("notifications-{}", k.key);
    let effect = if available {
        "Off: seen without notifying, so turning it on again shows nothing that came meanwhile. Saved on this device."
    } else {
        "Unavailable while System notifications is off."
    };
    let control = switch(
        &key,
        k.title,
        &format!("{} {effect}", k.description),
        checked,
        p,
    );
    if available {
        let kind = k.kind;
        let control =
            control.on_press(move |s: &mut Shell, _: &mut Tx| s.set_notify_kind(kind, !checked));
        return setting_row(
            format!("{key}-row"),
            k.title,
            k.description,
            None,
            control,
            None,
            p,
        );
    }
    // `aria-disabled:[&_*]:text-muted-foreground`: every text in the row muted.
    let muted = Palette {
        fg: p.muted,
        ..p.clone()
    };
    let control = control.disabled(true).opacity(0.64);
    setting_row(
        format!("{key}-row"),
        k.title,
        k.description,
        None,
        control,
        None,
        &muted,
    )
    .aria_disabled(true)
    .opacity(0.64)
}

/// Test: `Button size="sm" variant="outline"` (`h-7 px-2.25 rounded-lg border-input`).
fn test(p: &Palette) -> El {
    let button = row()
        .key("notifications-test")
        .role("button")
        .label("Send a test")
        .description(
            "Shows a sample question as a macOS notification now, even with System notifications off and whatever the window shows. macOS asks for permission first if it has not been asked. A click on it brings the app forward and opens nothing.",
        )
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .h(28.0)
        .px(9.0)
        .center_y()
        .radius(8.0)
        .border(1.0, p.input)
        .border_layout()
        .fill(if p.dark {
            p.input.alpha(p.input.a * 0.32)
        } else {
            p.bg
        })
        .hover_fill(if p.dark {
            p.input.alpha(p.input.a * 0.64)
        } else {
            p.accent.alpha(p.accent.a * 0.5)
        })
        .child(text("Send a test").font(SM_MEDIUM).color(p.fg).a11y_hidden())
        .on_press(|s: &mut Shell, _: &mut Tx| s.send_test_notification());
    setting_row(
        "notifications-test-row".into(),
        "Test",
        "Shows a sample notification now, focused or not.",
        None,
        button,
        None,
        p,
    )
}
