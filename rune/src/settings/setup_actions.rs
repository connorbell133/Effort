//! Secure key editor and fixed local Terminal confirmation intents.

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
    // The standalone two-phase fixture models a rejected identity separately.
    #[cfg(test)]
    #[allow(dead_code)]
    IdentityRejected,
    ChangeUnverified,
}

#[derive(Debug, Eq, PartialEq)]
pub struct RefreshSetup(());

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RequestId(u64);

pub struct VerifyKey {
    id: RequestId,
    key: SecretString,
}

// Test-only split validation model. The registered helper validates and writes
// under one credential lock; its client retains only the write ticket.
#[cfg(test)]
#[allow(dead_code)]
impl VerifyKey {
    pub fn id(&self) -> RequestId {
        self.id
    }

    pub fn key(&self) -> &SecretString {
        &self.key
    }

    pub fn reply(self, verified: bool) -> IdentityReply {
        IdentityReply(self, verified)
    }
}

#[cfg(test)]
#[allow(dead_code)]
pub struct IdentityReply(VerifyKey, bool);

pub struct WriteKey {
    id: RequestId,
    key: Option<SecretString>,
}

impl WriteKey {
    /// A missing candidate requests removal of the saved item.
    #[cfg(test)]
    #[allow(dead_code)]
    pub fn key(&self) -> Option<&SecretString> {
        self.key.as_ref()
    }

    /// Only acknowledge success once the local store verifies the change by readback.
    #[cfg(test)]
    #[allow(dead_code)]
    pub fn reply(self, verified: bool) -> WriteReply {
        WriteReply(self.id, verified)
    }

    pub(super) fn handoff(self) -> (WriteTicket, Option<SecretString>) {
        (WriteTicket(self.id), self.key)
    }
}

pub struct WriteReply(RequestId, bool);

pub(super) struct WriteTicket(RequestId);

impl WriteTicket {
    pub(super) fn reply(self, verified: bool) -> WriteReply {
        WriteReply(self.0, verified)
    }
}

#[derive(Clone, Copy)]
enum Phase {
    Idle,
    ConfirmRemoval,
    Checking(RequestId),
    Writing(RequestId, SavedKey),
}

pub struct KeyEditor {
    draft: SecretInput,
    available: bool,
    saved: SavedKey,
    phase: Phase,
    sequence: u64,
}

impl KeyEditor {
    pub fn new(available: bool, saved: SavedKey) -> Self {
        Self {
            draft: SecretInput::empty(),
            available,
            saved,
            phase: Phase::Idle,
            sequence: 0,
        }
    }

    pub fn field(&self, style: TextStyle) -> El {
        secret_input(&self.draft, style)
            .key(KEY.id)
            .label(KEY.label)
            .description(KEY.help)
            .max_len(4096)
            .disabled(!self.available || !matches!(self.phase, Phase::Idle))
    }

    pub fn set_available(&mut self, available: bool) {
        self.available = available;
    }

    pub fn draft(&mut self) -> &mut SecretInput {
        &mut self.draft
    }

    pub fn set_saved(&mut self, saved: SavedKey) {
        if !matches!(self.phase, Phase::Checking(_) | Phase::Writing(..)) {
            self.saved = saved;
            if saved == SavedKey::None && self.is_removing() {
                self.phase = Phase::Idle;
            }
        }
    }

    pub fn saved(&self) -> SavedKey {
        self.saved
    }

    pub fn can_save(&self) -> bool {
        self.available && matches!(self.phase, Phase::Idle) && !self.draft.is_empty()
    }

    pub fn can_remove(&self) -> bool {
        self.available && matches!(self.phase, Phase::Idle) && self.saved != SavedKey::None
    }

    pub fn is_removing(&self) -> bool {
        matches!(self.phase, Phase::ConfirmRemoval)
    }

    /// Keep this editor across page visits so replies can be matched or discarded.
    /// A write handed to the adapter must settle before another edit can start.
    pub fn cancel(&mut self) -> Option<RequestId> {
        self.draft.clear();
        match self.phase {
            Phase::Checking(id) => {
                self.phase = Phase::Idle;
                Some(id)
            }
            Phase::ConfirmRemoval => {
                self.phase = Phase::Idle;
                None
            }
            Phase::Idle | Phase::Writing(..) => None,
        }
    }

    fn next_request(&mut self) -> RequestId {
        self.sequence = self
            .sequence
            .checked_add(1)
            .expect("Setup request IDs exhausted");
        RequestId(self.sequence)
    }

    pub fn begin_save(&mut self) -> Result<VerifyKey, KeyError> {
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
        let id = self.next_request();
        self.phase = Phase::Checking(id);
        Ok(VerifyKey { id, key: candidate })
    }

    /// The action helper owns both identity validation and the verified store
    /// write under one lock. The UI retains only the ticket while it runs.
    pub(super) fn submit_save(&mut self) -> Result<WriteKey, KeyError> {
        let VerifyKey { id, key } = self.begin_save()?;
        self.phase = Phase::Writing(id, SavedKey::Saved);
        Ok(WriteKey { id, key: Some(key) })
    }

    pub fn request_remove(&mut self) -> bool {
        if self.can_remove() {
            self.draft.clear();
            self.phase = Phase::ConfirmRemoval;
        }
        self.is_removing()
    }

    pub fn confirm_remove(&mut self) -> Result<WriteKey, KeyError> {
        if !self.is_removing() {
            return Err(KeyError::Unavailable);
        }
        let id = self.next_request();
        self.phase = Phase::Writing(id, SavedKey::None);
        Ok(WriteKey { id, key: None })
    }

    /// A reply for a cancelled or older validation is discarded with its secret.
    #[cfg(test)]
    #[allow(dead_code)]
    pub fn identity_reply(&mut self, reply: IdentityReply) -> Option<Result<WriteKey, KeyError>> {
        let IdentityReply(VerifyKey { id, key }, verified) = reply;
        if !matches!(self.phase, Phase::Checking(pending) if pending == id) {
            return None;
        }
        if !verified {
            self.phase = Phase::Idle;
            return Some(Err(KeyError::IdentityRejected));
        }
        self.phase = Phase::Writing(id, SavedKey::Saved);
        Some(Ok(WriteKey { id, key: Some(key) }))
    }

    pub fn write_reply(
        &mut self,
        WriteReply(id, verified): WriteReply,
    ) -> Option<Result<RefreshSetup, KeyError>> {
        let Phase::Writing(pending, saved) = self.phase else {
            return None;
        };
        if pending != id {
            return None;
        }
        self.phase = Phase::Idle;
        if !verified {
            // A failed readback leaves the actual store uncertain. Keep the last
            // verified status so this response cannot claim the change succeeded.
            return Some(Err(KeyError::ChangeUnverified));
        }
        self.saved = saved;
        Some(Ok(RefreshSetup(())))
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Harness {
    // The installed helper resolves the effective harness and pins its command;
    // the UI also admits dynamic actions only for the verified current kind.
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

    pub fn requires_verified_harness(self) -> bool {
        matches!(self.id, "harness-auth" | "skills")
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
