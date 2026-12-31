//! A worker's live terminal in the Worker view: ChatView's **Conversation view** toggle and the
//! `LiveTerminal` it shows in place of the chat. [`core`] holds the attachment and the grid, which
//! the `rex-terminal` example shares.
//!
//! As in the renderer (`nativeTerminal`), the toggle is offered for a worker on this Mac's host
//! that has not exited, and the choice is kept per worker for the window's life
//! (`useConversationView`). Returning to a worker whose terminal was chosen attaches afresh
//! without taking focus. The attachment belongs to the open worker only: opening another one,
//! Chat, or the host losing Rex retires it, and nothing is attached again until the worker is
//! opened again or Terminal or Reconnect is pressed.

pub mod core;
#[cfg(test)]
mod tests;
pub mod view;

use std::collections::{HashMap, HashSet};

use rune::Tx;

use crate::Shell;
use crate::model::Target;

/// What the Terminal toggle offers for a worker.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Offer {
    /// Not a local, running worker in a live window: no toggle, as in the renderer.
    Hidden,
    /// Shown but not usable now, and why.
    Unavailable(String),
    Ready,
}

pub struct Terminals {
    pub core: core::Terminal,
    /// Workers whose conversation shows its terminal, for this window's life.
    chosen: HashSet<Target>,
    /// The worker [`core`]'s binding and attachment are for.
    target: Option<Target>,
    /// Workers whose attachment ended because their host went away, with why. They show that
    /// and Reconnect until it or Terminal is pressed, rather than attaching again by themselves.
    ended: HashMap<Target, String>,
}

impl Default for Terminals {
    fn default() -> Self {
        Self {
            // Shift+Tab from the grid returns to the toggle's Terminal button (`terminal:…`).
            core: core::Terminal::new("terminal"),
            chosen: HashSet::new(),
            target: None,
            ended: HashMap::new(),
        }
    }
}

impl core::Embed for Shell {
    fn terminal(&mut self) -> &mut core::Terminal {
        &mut self.terminal.core
    }
}

impl Shell {
    pub fn terminal_offer(&self, target: &Target) -> Offer {
        let (Some(live), Some(worker)) = (&self.live, self.nav.worker(target)) else {
            return Offer::Hidden;
        };
        if target.host != "local" || worker.state == "exited" {
            return Offer::Hidden;
        }
        match live.client.usable(&target.host, "terminal.attach", true) {
            Err("unavailable" | "unknown_host") => Offer::Unavailable(format!(
                "Host {} is not connected to Rex.",
                target.host
            )),
            Err(_) => Offer::Unavailable(format!(
                "The engine on host {} does not offer live terminals.",
                target.host
            )),
            Ok(()) if self.terminal.core.helper.is_none() => Offer::Unavailable(
                "This app cannot run its terminal helper: the helper or the Effort app's runtime is missing."
                    .into(),
            ),
            Ok(()) => Offer::Ready,
        }
    }

    /// Whether `target`'s conversation shows its terminal now.
    pub fn terminal_shown(&self, target: &Target) -> bool {
        self.terminal.chosen.contains(target)
            && self.terminal_offer(target) != Offer::Hidden
            // `ChatView` returns to the conversation, as history, when the host goes away.
            && !self.nav.away(&target.host)
    }

    /// Chat or Terminal for `target`, as the toggle's buttons choose. Chat retires the attachment
    /// and puts the caret back in that worker's own draft. Terminal attaches if nothing is
    /// attached and focuses the grid once it shows, or focuses the grid it already shows.
    pub fn choose_terminal(&mut self, target: &Target, terminal: bool, tx: &mut Tx) {
        self.terminal.ended.remove(target);
        if !terminal {
            self.terminal.chosen.remove(target);
            self.sync_terminal();
            tx.focus(target.key("composer"), true);
            return;
        }
        if self.terminal_offer(target) != Offer::Ready {
            return;
        }
        self.terminal.chosen.insert(target.clone());
        self.sync_terminal();
        tx.focus(target.key("terminal"), true);
        let core = &mut self.terminal.core;
        if core.attached() {
            tx.focus(core.key("terminal-input"), true);
        } else if core.token().is_some() {
            core.focus_when_ready();
        } else {
            core.open(true);
        }
    }

    /// Reconnect: a fresh attachment to the same worker after a failure.
    pub fn reconnect_terminal(&mut self, target: &Target, tx: &mut Tx) {
        if self.terminal.target.as_ref() == Some(target)
            && self.terminal_offer(target) == Offer::Ready
        {
            self.terminal.ended.remove(target);
            tx.focus(target.key("terminal"), true);
            self.terminal.core.open(true);
        }
    }

    /// Keeps the attachment on the open worker. A different worker retires it and, if its
    /// terminal was chosen, attaches to it without taking focus. A host that can no longer
    /// attach, or that goes away, ends it with the reason; only Reconnect attaches again.
    /// Returns whether anything shown changed.
    pub fn sync_terminal(&mut self) -> bool {
        let want = self
            .nav
            .open_target()
            .filter(|t| t.worker.is_some() && self.terminal_shown(t))
            .cloned();
        // The attached worker's own offer changed (its host went away), not the navigation. Its
        // helper may have failed first, on the same loss, so an attachment need not be left.
        if let Some(t) = self.terminal.target.clone()
            && self.terminal.chosen.contains(&t)
            && self.terminal_offer(&t) != Offer::Ready
        {
            let why = format!("The connection to host {} ended.", t.host);
            self.terminal.ended.insert(t, why);
        }
        let offer = want.as_ref().map(|t| self.terminal_offer(t));
        if want != self.terminal.target {
            let binding = want.as_ref().and_then(|t| self.binding(t));
            let core = &mut self.terminal.core;
            core.close();
            core.binding = binding;
            self.terminal.target = want;
            let ended = (self.terminal.target.as_ref())
                .and_then(|t| self.terminal.ended.get(t))
                .cloned();
            match (offer, ended) {
                (Some(Offer::Ready), Some(why)) => self.terminal.core.fail(&why),
                (Some(Offer::Ready), None) => self.terminal.core.open(false),
                (Some(Offer::Unavailable(why)), _) => self.terminal.core.fail(&why),
                _ => {}
            }
            return true;
        }
        match offer {
            Some(Offer::Unavailable(why)) if self.terminal.core.token().is_some() => {
                self.terminal.core.fail(&why);
                true
            }
            _ => false,
        }
    }

    fn binding(&self, target: &Target) -> Option<core::Binding> {
        let worker = self.nav.worker(target)?;
        Some(core::Binding {
            host: target.host.clone(),
            effort: target.session.clone(),
            // The owner resolves the effort's own Rex session and the helper pins it.
            session: String::new(),
            block: worker.id.clone(),
            name: worker.name.clone(),
            keys: target.key(""),
        })
    }

    pub fn poll_terminal(&mut self, tx: &mut Tx) -> bool {
        self.sync_terminal() | self.terminal.core.poll(tx)
    }
}
