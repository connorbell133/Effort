//! Applies the engine client's updates to the window state. Selection stays a host-qualified
//! [`Target`](crate::model::Target): updates only change what it resolves to.

use std::collections::HashMap;

use rune::Waker;

use crate::Shell;
use crate::engine::transport::Client;
use crate::engine::{HostStatus, Read, Update};
use crate::model::{HostState, Navigator, Selection, Session, SessionKind, Target, Worker};

pub struct Live {
    client: Client,
    /// The last conversation read per worker, which may arrive before its board row.
    transcripts: HashMap<Target, Vec<String>>,
}

impl Shell {
    /// Replaces the fixture with what each `(host, relay argv)` reports.
    pub fn connect(&mut self, hosts: Vec<(String, Vec<String>)>, wake: Waker) {
        let inventory = hosts
            .iter()
            .map(|(host, _)| (host.clone(), HostState::Unavailable))
            .collect();
        self.nav = Navigator::new(inventory, vec![]);
        self.presentation.clear();
        self.live = Some(Live {
            client: Client::connect(hosts, move || wake()),
            transcripts: HashMap::new(),
        });
    }

    /// Tells the engine what is now selected, so it reads that and retires earlier reads.
    pub fn read_selection(&mut self, target: Target) {
        if let Some(live) = &mut self.live {
            let updates = live.client.select(target);
            live.apply(&mut self.nav, updates);
        }
    }

    /// Applies whatever has arrived. True when something did.
    pub fn poll(&mut self) -> bool {
        let Some(live) = &mut self.live else {
            return false;
        };
        let updates = live.client.poll();
        let changed = !updates.is_empty();
        live.apply(&mut self.nav, updates);
        changed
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
                    workers,
                } => {
                    let workers = workers
                        .into_iter()
                        .map(|row| {
                            let target = Target::worker(&host, &session, &row.id);
                            Worker {
                                output: self.transcripts.get(&target).cloned().unwrap_or_default(),
                                id: row.id,
                                name: row.name,
                                state: row.state,
                            }
                        })
                        .collect();
                    if let Some(s) = nav
                        .sessions
                        .iter_mut()
                        .find(|s| s.host == host && s.id == session)
                    {
                        s.workers = workers;
                    }
                }
                Update::Transcript { target, messages } => {
                    let lines = messages.into_iter().map(|m| m.text).collect();
                    self.show(nav, target, lines);
                }
                Update::Failed { host, read, code } => {
                    eprintln!("{host}: {read:?} failed: {code}");
                    // A conversation that could not be read must not look empty.
                    if let Read::Transcript { session, block } = read {
                        let target = Target::worker(&host, &session, &block);
                        if !self.transcripts.contains_key(&target) {
                            let line = format!("This conversation could not be read ({code}).");
                            self.show(nav, target, vec![line]);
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

    fn show(&mut self, nav: &mut Navigator, target: Target, lines: Vec<String>) {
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
