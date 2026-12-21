//! Local action client, independent of the GitHub read helper.

use rune::SecretString;
use serde_json::{Value, json};

use super::setup_action_receipt::{Expect, Failure, Outcome, ReceiptReader, Source};
use super::setup_actions::{
    KeyEditor, OpenTerminal, SavedKey, TerminalAction, WriteKey, WriteTicket,
};

pub(super) trait Runner {
    fn submit(&mut self, request: Request) -> bool;
    fn cancel(&mut self, id: u64);
}

/// A candidate is owned separately from the inspectable request envelope.
pub(super) struct Request {
    header: Value,
    candidate: Option<SecretString>,
}

impl Request {
    pub(super) fn into_parts(self) -> (Value, Option<SecretString>) {
        (self.header, self.candidate)
    }
}

enum Operation {
    Hello,
    Status,
    Save(WriteTicket),
    Remove(WriteTicket),
    Refresh,
    Preview(TerminalAction),
    Open(u64),
}

impl Operation {
    fn header(&self, id: u64) -> (Value, Expect) {
        let (op, expects) = match self {
            Self::Hello => ("hello", Expect::Hello),
            Self::Status => ("linear.status", Expect::Status),
            Self::Save(_) => ("linear.save", Expect::Save),
            Self::Remove(_) => ("linear.remove", Expect::Remove),
            Self::Refresh => ("linear.refresh", Expect::Refresh),
            Self::Preview(_) => ("terminal.preview", Expect::Preview),
            Self::Open(_) => ("terminal.open", Expect::Open),
        };
        let mut value = json!({"id": id, "op": op, "protocol": 1});
        match self {
            Self::Preview(action) => value["action"] = json!(action.id()),
            Self::Open(preview) => value["preview"] = json!(preview),
            _ => {}
        }
        (value, expects)
    }

    fn mutates(&self) -> bool {
        matches!(self, Self::Save(_) | Self::Remove(_) | Self::Open(_))
    }
}

pub(super) struct ActionClient {
    keys: KeyEditor,
    reader: ReceiptReader,
    current: Option<(u64, Operation)>,
    preview: Option<(u64, TerminalAction)>,
    next_id: u64,
    visible: bool,
    ready: bool,
    refresh_pending: bool,
}

impl ActionClient {
    pub(super) fn new(keys: KeyEditor) -> Self {
        Self {
            keys,
            reader: ReceiptReader::default(),
            current: None,
            preview: None,
            next_id: 1,
            visible: false,
            ready: false,
            refresh_pending: false,
        }
    }

    pub(super) fn enter(&mut self) {
        self.visible = true;
    }

    pub(super) fn close(&mut self, runner: &mut impl Runner, shared_check: bool) {
        self.visible = false;
        let _ = self.keys.cancel();
        if let Some((id, _)) = self.preview.take() {
            runner.cancel(id);
        }
        if let Some((id, op)) = &self.current {
            // The sidebar owns this read too, including its denial receipt.
            if matches!(op, Operation::Status) || (shared_check && matches!(op, Operation::Hello)) {
                return;
            }
            runner.cancel(*id);
            if !op.mutates() {
                self.reader.abandon(*id);
                self.current = None;
            }
        }
    }

    pub(super) fn editor(&self) -> &KeyEditor {
        &self.keys
    }

    pub(super) fn pending_id(&self) -> Option<u64> {
        self.current.as_ref().map(|(id, _)| *id)
    }

    pub(super) fn ready(&self) -> bool {
        self.ready
    }

    pub(super) fn preview_ready(&self, action: TerminalAction) -> bool {
        self.preview.is_some_and(|(_, preview)| preview == action)
    }

    pub(super) fn disconnected(&mut self) {
        if let Some(id) = self.pending_id() {
            self.runner_stopped(id);
        }
        self.ready = false;
        self.preview = None;
    }

    pub(super) fn cancel_preview(&mut self, runner: &mut impl Runner) {
        if let Some((id, _)) = self.preview.take() {
            runner.cancel(id);
        }
        if let Some((id, Operation::Preview(_))) = self.current.as_ref() {
            runner.cancel(*id);
            self.reader.abandon(*id);
            self.current = None;
        }
    }

    pub(super) fn keys(&mut self) -> &mut KeyEditor {
        &mut self.keys
    }

    pub(super) fn refresh_pending(&self) -> bool {
        self.refresh_pending
    }

    pub(super) fn hello(&mut self, runner: &mut impl Runner) -> bool {
        self.current.is_none() && self.send(Operation::Hello, None, runner)
    }

    pub(super) fn status(&mut self, runner: &mut impl Runner) -> bool {
        self.ready && self.current.is_none() && self.send(Operation::Status, None, runner)
    }

    pub(super) fn save(&mut self, runner: &mut impl Runner) -> bool {
        if !self.can_start() {
            return false;
        }
        let Ok(write) = self.keys.submit_save() else {
            return false;
        };
        self.send_key(write, Operation::Save, runner)
    }

    pub(super) fn remove(&mut self, runner: &mut impl Runner) -> bool {
        if !self.can_start() {
            return false;
        }
        let Ok(write) = self.keys.confirm_remove() else {
            return false;
        };
        self.send_key(write, Operation::Remove, runner)
    }

    pub(super) fn retry_refresh(&mut self, runner: &mut impl Runner) -> bool {
        self.can_start() && self.refresh_pending && self.send(Operation::Refresh, None, runner)
    }

    pub(super) fn preview(&mut self, action: TerminalAction, runner: &mut impl Runner) -> bool {
        if !self.can_start() {
            return false;
        }
        if let Some((id, _)) = self.preview.take() {
            runner.cancel(id);
        }
        self.send(Operation::Preview(action), None, runner)
    }

    pub(super) fn open_terminal(&mut self, intent: OpenTerminal, runner: &mut impl Runner) -> bool {
        if !self.can_start() {
            return false;
        }
        let Some((id, preview)) = self.preview else {
            return false;
        };
        if intent.action() != preview {
            return false;
        }
        self.preview = None;
        self.send(Operation::Open(id), None, runner)
    }

    pub(super) fn receive(
        &mut self,
        line: &str,
        runner: &mut impl Runner,
    ) -> Option<Result<Outcome, Failure>> {
        let outcome = self.reader.receive(line)?;
        let (id, op) = self.current.take()?;
        if outcome == Err(Failure::MalformedReply) && op.mutates() {
            // A malformed acknowledgement may follow a write. Do not release
            // the action slot until the runner is confirmed stopped.
            runner.cancel(id);
            self.current = Some((id, op));
            return Some(outcome);
        }
        match op {
            Operation::Hello => self.ready = outcome == Ok(Outcome::Ready),
            Operation::Status => {
                if let Ok(Outcome::LinearStatus { source, .. }) = &outcome {
                    self.keys.set_saved(match source {
                        Source::Saved => SavedKey::Saved,
                        Source::Unavailable => SavedKey::Unavailable,
                        _ => SavedKey::None,
                    });
                }
            }
            Operation::Save(ticket) | Operation::Remove(ticket) => {
                let verified = outcome.is_ok();
                let _ = self.keys.write_reply(ticket.reply(verified));
                if let Ok(
                    Outcome::Saved { refresh_pending } | Outcome::Removed { refresh_pending },
                ) = &outcome
                {
                    self.refresh_pending = *refresh_pending;
                }
            }
            Operation::Refresh if outcome.is_ok() => {
                self.refresh_pending = outcome == Ok(Outcome::RefreshPending);
            }
            Operation::Preview(action) if outcome == Ok(Outcome::PreviewReady) => {
                self.preview = Some((id, action));
            }
            _ => {}
        }
        Some(outcome)
    }

    pub(super) fn runner_stopped(&mut self, id: u64) -> bool {
        if !self
            .current
            .as_ref()
            .is_some_and(|(pending, _)| *pending == id)
        {
            return false;
        }
        self.reader.abandon(id);
        let (_, op) = self.current.take().unwrap();
        self.ready = false;
        self.preview = None;
        self.fail_key(op);
        true
    }

    pub(super) fn can_start(&self) -> bool {
        self.visible && self.ready && self.current.is_none()
    }

    fn fail_key(&mut self, op: Operation) {
        if let Operation::Save(ticket) | Operation::Remove(ticket) = op {
            let _ = self.keys.write_reply(ticket.reply(false));
        }
    }

    fn send_key(
        &mut self,
        write: WriteKey,
        operation: impl FnOnce(WriteTicket) -> Operation,
        runner: &mut impl Runner,
    ) -> bool {
        let (ticket, candidate) = write.handoff();
        self.send(operation(ticket), candidate, runner)
    }

    fn send(
        &mut self,
        op: Operation,
        candidate: Option<SecretString>,
        runner: &mut impl Runner,
    ) -> bool {
        let id = self.next_id;
        let (header, expects) = op.header(id);
        if !self.reader.expect(id, expects) {
            self.fail_key(op);
            return false;
        }
        self.next_id += 1;
        self.current = Some((id, op));
        if !runner.submit(Request { header, candidate }) {
            self.runner_stopped(id);
            return false;
        }
        true
    }
}
