//! Settings → Notifications (`NotificationsSettingsPanel`): this device's switches for which
//! Inbox items become macOS notifications (`useSettings`' `notifications`, `notifyAsk`,
//! `notifyDone`, `notifyMerge`) and its test. The renderer keeps them in `localStorage` with the
//! rest of its client settings; a connected Rune window keeps them in the same
//! `client-settings.json` as Appearance, under the same keys. The rules they feed are
//! [`crate::integrations::notes`].

pub mod view;

use serde_json::{Value, json};

use super::appearance::{CLIENT_KEY, object};
use crate::Shell;
use crate::model::InboxKind;

/// The four switches, all on by default (`DEFAULT_CLIENT_SETTINGS`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Prefs {
    /// `notifications`: the System notifications switch.
    pub on: bool,
    pub ask: bool,
    pub done: bool,
    pub merge: bool,
}

impl Default for Prefs {
    fn default() -> Self {
        Self {
            on: true,
            ask: true,
            done: true,
            merge: true,
        }
    }
}

/// One kind's switch: its client-settings key and its row.
pub struct Kind {
    pub kind: InboxKind,
    pub key: &'static str,
    pub title: &'static str,
    pub description: &'static str,
}

/// The kinds in the renderer's order, with its words.
pub const KINDS: [Kind; 3] = [
    Kind {
        kind: InboxKind::Ask,
        key: "notifyAsk",
        title: "Questions",
        description: "A block asks you something (NEEDS YOU): its name and the question.",
    },
    Kind {
        kind: InboxKind::Done,
        key: "notifyDone",
        title: "Done",
        description: "A block says it is DONE: its name and the done line.",
    },
    Kind {
        kind: InboxKind::Merge,
        key: "notifyMerge",
        title: "Ready to merge",
        description: "One of an effort's PRs is ready to merge: its number and title.",
    },
];

impl Prefs {
    /// Reads the saved values as the renderer does (`{...DEFAULT_CLIENT_SETTINGS, ...stored}`);
    /// a value that is not a boolean is the default, as Appearance reads its own.
    pub fn read(saved: &Value) -> Self {
        let c = &saved[CLIENT_KEY];
        let flag = |k: &str| c[k].as_bool().unwrap_or(true);
        Self {
            on: flag("notifications"),
            ask: flag("notifyAsk"),
            done: flag("notifyDone"),
            merge: flag("notifyMerge"),
        }
    }

    /// Writes the four into `saved`'s client settings, keeping the rest.
    fn write(self, saved: &mut Value) {
        let c = object(&mut object(saved)[CLIENT_KEY]);
        c["notifications"] = json!(self.on);
        for k in &KINDS {
            c[k.key] = json!(self.kind(k.kind));
        }
    }

    /// The kind's own switch, whatever the System notifications one says.
    pub fn kind(self, kind: InboxKind) -> bool {
        match kind {
            InboxKind::Ask => self.ask,
            InboxKind::Done => self.done,
            InboxKind::Merge => self.merge,
        }
    }

    fn set_kind(&mut self, kind: InboxKind, on: bool) {
        match kind {
            InboxKind::Ask => self.ask = on,
            InboxKind::Done => self.done = on,
            InboxKind::Merge => self.merge = on,
        }
    }

    /// Whether an item of `kind` notifies: `s.notifications && s.notifyAsk` and so on.
    pub fn allows(self, kind: InboxKind) -> bool {
        self.on && self.kind(kind)
    }
}

impl Shell {
    /// The System notifications switch. As the renderer's, turning it on in the desktop app asks
    /// nothing first: macOS asks once, when a notification is first waiting.
    pub fn set_notifications(&mut self, on: bool) {
        self.change_notify(|p| p.on = on);
    }

    /// A kind's switch.
    pub fn set_notify_kind(&mut self, kind: InboxKind, on: bool) {
        self.change_notify(|p| p.set_kind(kind, on));
    }

    /// `updateSettings`: applied at once (a note still waiting obeys it) and saved, or used
    /// unsaved as the renderer uses a value `localStorage` refused. Any switch clears the page's
    /// message, as the renderer's `setMessage(null)`.
    fn change_notify(&mut self, change: impl FnOnce(&mut Prefs)) {
        self.notes.test_failed = None;
        let mut prefs = self.notes.prefs();
        change(&mut prefs);
        if prefs == self.notes.prefs() {
            return;
        }
        self.notes.set_prefs(prefs);
        if let Err(e) = self.appearance.store(|saved| prefs.write(saved)) {
            eprintln!("could not save client settings: {e}");
        }
    }

    /// `Send a test`: a sample notification, whatever the switches say.
    pub fn send_test_notification(&mut self) {
        self.notes.test();
    }
}

#[cfg(test)]
mod tests;
