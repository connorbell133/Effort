//! Applies the engine client's updates to the window state. Selection stays a host-qualified
//! [`Target`](crate::model::Target): updates only change what it resolves to.

use std::collections::HashMap;
use std::path::PathBuf;

use rune::Waker;
use serde_json::json;

use crate::Shell;
use crate::engine::recovery::{Rejected, State};
use crate::engine::transport::Client;
use crate::engine::{HostStatus, Message, Read, Update};
use crate::model::{
    Author, HostState, Line, Navigator, Selection, Session, SessionKind, Target, Worker,
};

pub struct Live {
    pub client: Client,
    /// The last conversation read per worker, which may arrive before its board row.
    transcripts: HashMap<Target, Vec<Line>>,
    /// Why the write journal could not be opened: then nothing can be sent.
    journal: Result<(), String>,
}

/// Where the write journal and the Inbox marks are kept: the preview's bundle identifier when
/// installed, `Effort Rune` from a checkout. `EFFORT_RUNE_STATE` wins, so a check
/// can use a private folder; tests get a fresh one per window, as the journal admits one owner.
fn state_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("EFFORT_RUNE_STATE").filter(|d| !d.is_empty()) {
        return dir.into();
    }
    #[cfg(test)]
    {
        use std::sync::atomic::{AtomicU64, Ordering};
        static WINDOW: AtomicU64 = AtomicU64::new(0);
        let n = WINDOW.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!("rune-state-{}-{n}", std::process::id()))
    }
    #[cfg(not(test))]
    {
        // The installed preview keeps its state under its own bundle identifier.
        let folder = if crate::engine::transport::bundled() {
            "com.connorbell133.effort.rune-preview"
        } else {
            "Effort Rune"
        };
        let home = std::env::var_os("HOME").unwrap_or_default();
        PathBuf::from(home)
            .join("Library/Application Support")
            .join(folder)
    }
}

/// `SentMessageRow.logic`'s `PURPOSE`.
fn purpose(purpose: &str) -> &'static str {
    match purpose {
        "kickoff" => "Kickoff from Effort",
        "handoff" => "Handoff from Effort",
        "nudge" => "Nudge from Effort",
        "notice" => "Notice from Effort",
        "review" => "Review from Effort",
        _ => "Message from Effort",
    }
}

/// Who wrote a transcript message, from the sender the engine recorded (`sentLabel`). A sending
/// block is named as this effort's board names it now, else by its recorded name.
fn line(message: Message, session: Option<&Session>) -> Line {
    let sender = &message.sender;
    let author = match (message.role.as_str(), sender["kind"].as_str()) {
        ("user", None) => Author::You,
        ("user", Some("effort")) => {
            Author::Sent(purpose(sender["purpose"].as_str().unwrap_or("")).into())
        }
        ("user", Some(_)) => {
            let current = session
                .filter(|s| sender["effort"] == s.id.as_str())
                .and_then(|s| s.workers.iter().find(|w| sender["block"] == w.id.as_str()))
                .map(|w| w.name.as_str());
            let name = current
                .or(sender["name"].as_str())
                .filter(|n| !n.is_empty())
                .unwrap_or("another agent");
            Author::Sent(format!("Message from {name}"))
        }
        _ => Author::Worker,
    };
    Line {
        text: message.text,
        author,
    }
}

impl Shell {
    /// Replaces the fixture with what each `(host, relay argv)` reports, and opens the write
    /// journal and Inbox marks. Without the journal every write is refused.
    pub fn connect(&mut self, hosts: Vec<(String, Vec<String>)>, wake: Waker) {
        let inventory = hosts
            .iter()
            .map(|(host, _)| (host.clone(), HostState::Unavailable))
            .collect();
        self.nav = Navigator::new(inventory, vec![]);
        self.presentation.clear();
        let dir = state_dir();
        let mut client = Client::connect(hosts, move || wake());
        let journal = client.use_journal(dir.join("requests.json"));
        if let Err(e) = &journal {
            eprintln!("sending is off: {e}");
        }
        self.operator.use_marks(dir.join("inbox.json"));
        self.live = Some(Live {
            client,
            transcripts: HashMap::new(),
            journal,
        });
    }

    /// Why the draft for `target` cannot be sent now, or `None` when it can.
    pub fn send_blocked(&self, target: &Target) -> Option<String> {
        let live = self.live.as_ref()?;
        if self.nav.worker(target).is_none() {
            return Some("This worker is not on the host's board.".into());
        }
        let why = match live.client.writable(&target.host, "block.send") {
            Ok(()) => return None,
            Err("no_journal") => match &live.journal {
                Err(e) => format!("Sending is off: {e}."),
                Ok(()) => "Sending is off.".into(),
            },
            Err("unavailable") => format!("Host {} is not connected to Rex.", target.host),
            Err("unsupported_operation") => format!(
                "The engine on host {} does not accept messages from this app.",
                target.host
            ),
            Err(code) => format!("Sending is unavailable ({code})."),
        };
        Some(why)
    }

    /// Sends the trimmed draft to exactly this worker on its own host, through the journal. The
    /// draft clears once the send is journaled and dispatched; a refusal before dispatch keeps it.
    pub fn send(&mut self, target: &Target) {
        if self.send_blocked(target).is_some() {
            return;
        }
        let (Some(live), Some(worker)) = (&mut self.live, &target.worker) else {
            return;
        };
        let Some(draft) = self.drafts.get_mut(target) else {
            return;
        };
        let text = draft.text.trim().to_owned();
        if text.is_empty() {
            return;
        }
        let params = json!({"effort": target.session, "block": worker, "text": text});
        match live.client.submit(&target.host, "block.send", params) {
            Ok(id) => {
                // A new model would lose the field's focus identity; this keeps the caret there.
                draft.clear();
                self.operator
                    .sent_at
                    .insert(target.clone(), std::time::SystemTime::now());
                self.operator.refused.remove(target);
                self.operator.sent.insert(id, (target.clone(), text));
            }
            Err(Rejected::Unconfirmed(_)) => {
                self.operator.refused.insert(
                    target.clone(),
                    "This message was already sent and its delivery is not confirmed. Check the conversation, then dismiss that notice before sending it again.".into(),
                );
            }
            Err(Rejected::NotSent(code)) => {
                self.operator
                    .refused
                    .insert(target.clone(), format!("Not sent ({code})."));
            }
        }
    }

    /// Marks a notification read or archived on this device. Resolves nothing.
    pub fn mark_inbox(
        &mut self,
        host: &str,
        effort: &str,
        id: &str,
        read: Option<bool>,
        archived: Option<bool>,
    ) {
        let Some(session) = self.nav.session(host, effort) else {
            return;
        };
        let Some(item) = session.inbox.iter().find(|i| i.id == id) else {
            return;
        };
        if let Some(on) = read {
            self.operator.set_read(session, item, on);
        }
        if let Some(on) = archived {
            self.operator.set_archived(session, item, on);
        }
    }

    /// The operator checked the worker after an unconfirmed send: forget it. Sends nothing.
    pub fn dismiss_delivery(&mut self, id: &str) {
        if let Some(live) = &mut self.live
            && live.client.dismiss(id).is_ok()
        {
            self.operator.sent.remove(id);
        }
    }

    /// Tells the engine what is now selected, so it reads that and retires earlier reads.
    pub fn read_selection(&mut self, target: Target) {
        if let Some(live) = &mut self.live {
            let updates = live.client.select(target);
            self.apply(updates);
        }
    }

    /// Applies whatever has arrived. True when something did.
    pub fn poll(&mut self) -> bool {
        let Some(live) = &mut self.live else {
            return false;
        };
        let updates = live.client.poll();
        let changed = !updates.is_empty();
        self.apply(updates);
        changed
    }

    fn apply(&mut self, updates: Vec<Update>) {
        let Some(live) = &mut self.live else { return };
        live.apply(&mut self.nav, updates);
        // A send settles off screen: a refusal gives the text back to an empty draft, and a
        // delivered one leaves once the conversation shows it.
        let mut done = vec![];
        for (id, (target, text)) in &self.operator.sent {
            let state = live
                .client
                .submissions()
                .iter()
                .find(|e| e.id == *id)
                .map(|e| &e.state);
            match state {
                None => done.push(id.clone()),
                Some(State::Refused(code)) => {
                    let draft = self.drafts.entry(target.clone()).or_default();
                    if draft.text.trim().is_empty() {
                        draft.text.clone_from(text);
                        draft.set_caret(text.len());
                    }
                    self.operator
                        .refused
                        .insert(target.clone(), format!("Not sent ({code})."));
                    self.operator.sent_at.remove(target);
                    done.push(id.clone());
                }
                Some(State::Settled(_)) => {
                    let shown = self.nav.worker(target).is_some_and(|w| {
                        w.output
                            .iter()
                            .any(|l| l.author == Author::You && l.text == *text)
                    });
                    if shown {
                        done.push(id.clone());
                    }
                }
                Some(State::Sending | State::Checking) => {}
                // `unmarkSent`: a send that failed does not show Working.
                Some(_) => {
                    self.operator.sent_at.remove(target);
                }
            }
        }
        for id in done {
            self.operator.sent.remove(&id);
        }
        // `ChatView`: looking at a worker reads its reports, also those that arrive while open.
        // shortcut: read even while the window is hidden; check its visibility if Rune exposes it.
        if let Some(open) = self.nav.open_target().cloned()
            && let (Some(session), Some(worker)) =
                (self.nav.session(&open.host, &open.session), &open.worker)
        {
            self.operator.visit(session, worker);
        }
    }
}

impl Live {
    fn apply(&mut self, nav: &mut Navigator, updates: Vec<Update>) {
        for update in updates {
            match update {
                Update::Host { host, status } => {
                    let state = match status {
                        HostStatus::Ready | HostStatus::RexDown => HostState::Available,
                        HostStatus::Disconnected | HostStatus::Unsupported => {
                            HostState::Unavailable
                        }
                    };
                    for (id, at) in &mut nav.hosts {
                        if *id == host {
                            *at = state;
                        }
                    }
                    // Without Rex the last board is history, so it must not read as current.
                    if status == HostStatus::RexDown {
                        for session in nav.sessions.iter_mut().filter(|s| s.host == host) {
                            for worker in &mut session.workers {
                                worker.state = "rex-down".into();
                            }
                        }
                    }
                }
                Update::Sessions { host, sessions } => {
                    let fresh: Vec<Session> = sessions
                        .into_iter()
                        .filter(|row| row.live)
                        .map(|row| Session {
                            workers: nav
                                .session(&host, &row.id)
                                .map(|s| s.workers.clone())
                                .unwrap_or_default(),
                            inbox: nav
                                .session(&host, &row.id)
                                .map(|s| s.inbox.clone())
                                .unwrap_or_default(),
                            host: host.clone(),
                            name: row.id.clone(),
                            id: row.id,
                            kind: if row.effort {
                                SessionKind::Effort
                            } else {
                                SessionKind::Plain
                            },
                        })
                        .collect();
                    nav.sessions.retain(|s| s.host != host);
                    nav.sessions.extend(fresh);
                }
                Update::Workers {
                    host,
                    session,
                    rows,
                } => {
                    let workers = rows
                        .workers
                        .into_iter()
                        .map(|row| {
                            let target = Target::worker(&host, &session, &row.id);
                            Worker {
                                output: self.transcripts.get(&target).cloned().unwrap_or_default(),
                                id: row.id,
                                name: row.name,
                                state: row.state,
                                accepted: row.accepted,
                                unfinished: row.unfinished,
                                since: row.since,
                            }
                        })
                        .collect();
                    if let Some(s) = nav
                        .sessions
                        .iter_mut()
                        .find(|s| s.host == host && s.id == session)
                    {
                        s.workers = workers;
                        s.inbox = rows.inbox;
                    }
                }
                Update::Transcript { target, messages } => {
                    let session = nav.session(&target.host, &target.session);
                    let lines = messages.into_iter().map(|m| line(m, session)).collect();
                    self.show(nav, target, lines);
                }
                Update::Submissions => {}
                Update::Failed { host, read, code } => {
                    eprintln!("{host}: {read:?} failed: {code}");
                    // A conversation that could not be read must not look empty.
                    if let Read::Transcript { session, block } = read {
                        let target = Target::worker(&host, &session, &block);
                        if !self.transcripts.contains_key(&target) {
                            let line = format!("This conversation could not be read ({code}).");
                            self.show(nav, target, vec![line.as_str().into()]);
                        }
                    }
                }
            }
        }
        // The same identity may now resolve differently: a host left or came back.
        if let Selection::Open(target) | Selection::Unresolved(target, _) = &nav.selection {
            nav.open(target.clone());
        }
    }

    fn show(&mut self, nav: &mut Navigator, target: Target, lines: Vec<Line>) {
        let worker = nav
            .sessions
            .iter_mut()
            .filter(|s| s.host == target.host && s.id == target.session)
            .flat_map(|s| &mut s.workers)
            .find(|w| Some(&w.id) == target.worker.as_ref());
        if let Some(worker) = worker {
            worker.output.clone_from(&lines);
        }
        self.transcripts.insert(target, lines);
    }
}
