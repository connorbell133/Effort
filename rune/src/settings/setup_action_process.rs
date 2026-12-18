//! An owned installed-helper process with a private, separate credential handoff.
//! Reuse the existing Setup helper's bounded stdout queue and process-group cleanup.

use std::path::{Path, PathBuf};
use std::sync::mpsc::TryRecvError;
use std::time::{Duration, Instant};

use rune::Waker;
use serde_json::json;

use super::setup_action_client::{Request, Runner};
use crate::integrations::setup_read_process::{Found, Process, find_entry};

const ENTRY: &str = "Resources/app/out/main/setup-action-helper.js";
const MARKER: &str = "@effort-setup-action ";
const MAX_FRAME: usize = MARKER.len() + 1024;
const HELLO_TIMEOUT: Duration = Duration::from_secs(5);
const ACTION_TIMEOUT: Duration = Duration::from_secs(30);

pub(super) fn find(apps: &[PathBuf], is_desktop: impl Fn(&Path) -> bool) -> Found {
    find_entry(apps, is_desktop, ENTRY)
}

#[derive(Default)]
pub(super) struct ActionRunner {
    process: Option<Process>,
    deadline: Option<Instant>,
}

impl ActionRunner {
    pub(super) fn start(&mut self, found: Found, wake: Waker) -> bool {
        self.stop();
        self.process = Process::spawn_marked(found, move || wake(), MARKER, MAX_FRAME).ok();
        self.process.is_some()
    }

    pub(super) fn running(&self) -> bool {
        self.process.is_some()
    }

    pub(super) fn deadline(&self) -> Option<Instant> {
        self.deadline
    }

    pub(super) fn stop(&mut self) {
        self.process.take();
        self.deadline = None;
    }

    pub(super) fn receive(&mut self) -> Result<String, TryRecvError> {
        self.process
            .as_ref()
            .ok_or(TryRecvError::Disconnected)?
            .receive()
    }

    pub(super) fn settled(&mut self) {
        self.deadline = None;
    }
}

impl Runner for ActionRunner {
    fn submit(&mut self, request: Request) -> bool {
        let (header, secret) = request.into_parts();
        let mut line = header.to_string();
        line.push('\n');
        let timeout = if header["op"] == "hello" {
            HELLO_TIMEOUT
        } else {
            ACTION_TIMEOUT
        };
        let Some(process) = &mut self.process else {
            return false;
        };
        let sent = process.send(&line).is_ok()
            && secret.is_none_or(|candidate| {
                // Expose only for the direct pipe write. No copy, JSON, event, log,
                // argv, environment variable or recording contains the candidate.
                candidate.expose_secret(|value| {
                    process.send(value).is_ok() && process.send("\n").is_ok()
                })
            });
        if sent {
            self.deadline = Some(Instant::now() + timeout);
        } else {
            self.stop();
        }
        sent
    }

    fn cancel(&mut self, id: u64) {
        if let Some(process) = &mut self.process
            && process
                .send(&format!("{}\n", json!({"cancel": id})))
                .is_err()
        {
            self.stop();
        }
    }
}
