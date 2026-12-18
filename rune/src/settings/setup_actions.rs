//! Local Setup prerequisites. Only the headless fixture links this module until the
//! desktop adapter and Settings integration are ready.

use rune::{El, SecretInput, SecretString, TextStyle, secret_input};

#[derive(Clone, Copy)]
pub struct Control {
    pub id: &'static str,
    pub label: &'static str,
    pub help: &'static str,
}

pub const KEY: Control = Control {
    id: "setup-linear-key",
    label: "Linear API key",
    help: "Enter a Linear personal API key. The key stays hidden and is checked only when you save.",
};
pub const SAVE: Control = Control {
    id: "setup-linear-save-key",
    label: "Save key",
    help: "Verify the key's Linear identity before replacing the saved key.",
};
pub const REMOVE: Control = Control {
    id: "setup-linear-remove-key",
    label: "Remove saved key",
    help: "Review removal of the local saved key. An inherited key can still be used.",
};
pub const CONFIRM_REMOVE: Control = Control {
    id: "setup-linear-confirm-remove",
    label: "Confirm removal",
    help: "Remove the saved key from this Mac. This does not revoke the key in Linear.",
};
pub const CANCEL_REMOVE: Control = Control {
    id: "setup-linear-cancel-remove",
    label: "Cancel removal",
    help: "Keep the saved key and clear any draft.",
};
pub const TERMINAL_PREVIEW_HELP: &str =
    "Review the fixed setup command before opening it in Terminal.";
pub const CONFIRM_TERMINAL: Control = Control {
    id: "setup-terminal-confirm",
    label: "Open in Terminal",
    help: "Open the fixed setup command preview. Press Enter there to run it.",
};
pub const CANCEL_TERMINAL: Control = Control {
    id: "setup-terminal-cancel",
    label: "Cancel",
    help: "Close the preview without opening Terminal.",
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SavedKey {
    None,
    Saved,
    Unavailable,
}

#[derive(Debug, Eq, PartialEq)]
pub enum KeyError {
    Unavailable,
    InvalidInput,
    IdentityRejected,
    ChangeUnverified,
}

#[derive(Debug, Eq, PartialEq)]
pub struct RefreshSetup(());

/// The future local adapter owns identity and storage. A successful store response
/// must mean that readback verified the requested change. Only fixtures implement it here.
pub trait KeyHelper {
    fn verify_identity(&mut self, key: &SecretString) -> bool;
    fn write_verified(&mut self, key: &SecretString) -> bool;
    fn remove_verified(&mut self) -> bool;
}

pub struct KeyEditor {
    draft: SecretInput,
    available: bool,
    saved: SavedKey,
    removing: bool,
}

impl KeyEditor {
    pub fn new(available: bool, saved: SavedKey) -> Self {
        Self {
            draft: SecretInput::empty(),
            available,
            saved,
            removing: false,
        }
    }

    pub fn field(&self, style: TextStyle) -> El {
        secret_input(&self.draft, style)
            .key(KEY.id)
            .label(KEY.label)
            .description(KEY.help)
            .max_len(4096)
            .disabled(!self.available || self.removing)
    }

    pub fn draft(&mut self) -> &mut SecretInput {
        &mut self.draft
    }

    pub fn saved(&self) -> SavedKey {
        self.saved
    }

    pub fn can_save(&self) -> bool {
        self.available && !self.removing && !self.draft.is_empty()
    }

    pub fn can_remove(&self) -> bool {
        self.available && !self.removing && self.saved != SavedKey::None
    }

    pub fn is_removing(&self) -> bool {
        self.removing
    }

    pub fn cancel(&mut self) {
        self.draft.clear();
        self.removing = false;
    }

    pub fn save(&mut self, helper: &mut impl KeyHelper) -> Result<RefreshSetup, KeyError> {
        if !self.can_save() {
            return Err(KeyError::Unavailable);
        }
        let candidate = self.draft.take_secret();
        // Electron's validateLinearKey accepts 8 to 4096 printable ASCII characters
        // without whitespace. Check the unchanged candidate before asking the helper.
        let valid = (8..=4096).contains(&candidate.len())
            && candidate.expose_secret(|key| key.bytes().all(|b| b.is_ascii_graphic()));
        if !valid {
            return Err(KeyError::InvalidInput);
        }
        if !helper.verify_identity(&candidate) {
            return Err(KeyError::IdentityRejected);
        }
        if !helper.write_verified(&candidate) {
            return Err(KeyError::ChangeUnverified);
        }
        self.saved = SavedKey::Saved;
        Ok(RefreshSetup(()))
    }

    pub fn request_remove(&mut self) -> bool {
        if self.can_remove() {
            self.draft.clear();
            self.removing = true;
        }
        self.removing
    }

    pub fn confirm_remove(
        &mut self,
        helper: &mut impl KeyHelper,
    ) -> Result<RefreshSetup, KeyError> {
        if !std::mem::take(&mut self.removing) {
            return Err(KeyError::Unavailable);
        }
        if !helper.remove_verified() {
            return Err(KeyError::ChangeUnverified);
        }
        self.saved = SavedKey::None;
        Ok(RefreshSetup(()))
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Harness {
    Codex,
    Claude,
    Other,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TerminalAction {
    id: &'static str,
    harness: Harness,
}

impl TerminalAction {
    pub fn for_row(id: &str, harness: Harness) -> Option<Self> {
        // The fixed IDs of Electron's setupAction. That resolver still owns command
        // text, quotation, and the confirmation in Terminal.
        let id = match id {
            "rex" => "rex",
            "rex-link" => "rex-link",
            "github" => "github",
            "github-auth" => "github-auth",
            "harness" => "harness",
            "codex-install" => "codex-install",
            "claude-install" => "claude-install",
            "codex-login" => "codex-login",
            "claude-login" => "claude-login",
            "codex-daemon" => "codex-daemon",
            "linear" => "linear",
            "harness-auth" if harness != Harness::Other => "harness-auth",
            "skills" if harness != Harness::Other => "skills",
            _ => return None,
        };
        Some(Self { id, harness })
    }

    pub fn id(self) -> &'static str {
        self.id
    }

    pub fn harness(self) -> Harness {
        self.harness
    }

    pub fn trigger_id(self) -> String {
        format!("setup-terminal-preview-{}", self.id)
    }
}

#[derive(Debug, Eq, PartialEq)]
pub struct OpenTerminal(TerminalAction);

impl OpenTerminal {
    pub fn action(self) -> TerminalAction {
        self.0
    }
}

#[derive(Default)]
pub struct TerminalPreview(Option<TerminalAction>);

impl TerminalPreview {
    pub fn request(
        &mut self,
        id: &str,
        harness: Harness,
        available: bool,
    ) -> Option<TerminalAction> {
        self.0 = available
            .then(|| TerminalAction::for_row(id, harness))
            .flatten();
        self.0
    }

    pub fn pending(&self) -> Option<TerminalAction> {
        self.0
    }

    pub fn cancel(&mut self) {
        self.0 = None;
    }

    /// Consumes one local UI preview. An opener can use only the fixed ID and
    /// harness it previewed. Confirmation here does not run or refresh anything.
    pub fn confirm(&mut self) -> Option<OpenTerminal> {
        self.0.take().map(OpenTerminal)
    }
}
