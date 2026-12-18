//! One installed relay process per host, all feeding one queue that [`Client`] drains, so view
//! updates are applied one at a time on the owner's thread.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::Child;
use std::process::{ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::Duration;

use serde_json::Value;

use super::recovery::{self, Rejected, Store, Submission};
use super::{Reads, Update};
use crate::model::Target;

const RECONNECT: Duration = Duration::from_millis(500);

enum Incoming {
    /// The queue of lines for this relay's writer thread.
    Opened(Sender<String>),
    Line(String),
    Closed,
    /// The journal writer made this generation durable, or failed to.
    Saved(u64, bool),
}

// The protocol tests build this module without the app.
#[allow(unused_imports)]
pub use super::installed::{
    RELAY_FLAG, bundled, desktop_folders, host_relays, installed_relay, is_desktop, run_relay,
    staged_hosts, terminal_helper, worker_actions_helper,
};

pub struct Client {
    reads: Reads,
    writers: HashMap<String, Sender<String>>,
    incoming: Receiver<(String, Incoming)>,
    connections: Vec<Arc<Connection>>,
    /// For the journal writer's reports: the same queue and wake the relays use.
    report: Sender<(String, Incoming)>,
    wake: Arc<dyn Fn() + Send + Sync>,
}

/// The relay process one host currently runs. Shutting it down is final.
#[derive(Default)]
struct Connection(Mutex<Process>);

#[derive(Default)]
struct Process {
    child: Option<Child>,
    shut_down: bool,
}

impl Connection {
    fn lock(&self) -> MutexGuard<'_, Process> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Kills and reaps the relay. A stalled one would never notice its stdin closing.
    fn stop(process: &mut Process) {
        if let Some(mut child) = process.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        for connection in &self.connections {
            let mut process = connection.lock();
            process.shut_down = true;
            Connection::stop(&mut process);
        }
    }
}

impl Client {
    /// `hosts` are `(host, relay argv)`. `wake` runs on a reader thread when something arrived.
    pub fn connect(
        hosts: Vec<(String, Vec<String>)>,
        wake: impl Fn() + Send + Sync + 'static,
    ) -> Self {
        let (send, incoming) = channel();
        let wake: Arc<dyn Fn() + Send + Sync> = Arc::new(wake);
        let reads = Reads::new(hosts.iter().map(|(host, _)| host.clone()));
        let connections = hosts
            .into_iter()
            .map(|(host, argv)| {
                let connection = Arc::new(Connection::default());
                let (owned, send, wake) = (connection.clone(), send.clone(), wake.clone());
                thread::spawn(move || relay(host, argv, &owned, send, &*wake));
                connection
            })
            .collect();
        Self {
            reads,
            writers: HashMap::new(),
            incoming,
            connections,
            report: send,
            wake,
        }
    }

    pub fn select(&mut self, target: Target) -> Vec<Update> {
        let updates = self.reads.select(target);
        self.flush();
        updates
    }

    pub fn inspect_session(&mut self, target: Option<&Target>, refresh: bool) -> Vec<Update> {
        let updates = self.reads.inspect_session(target, refresh);
        self.flush();
        updates
    }

    pub fn refresh_board(&mut self, target: &Target) -> Vec<Update> {
        let updates = self.reads.refresh_board(target);
        self.flush();
        updates
    }

    /// See [`Reads::read_screen`].
    pub fn read_screen(&mut self) -> Vec<Update> {
        let updates = self.reads.read_screen();
        self.flush();
        updates
    }

    /// See [`Reads::read_diff`].
    pub fn read_diff(&mut self, recorded: bool) -> (bool, Vec<Update>) {
        let read = self.reads.read_diff(recorded);
        self.flush();
        read
    }

    pub fn read_composer(
        &mut self,
        scope: &super::composer::Scope,
        commands: bool,
        models: bool,
    ) -> Vec<Update> {
        let updates = self.reads.read_composer(scope, commands, models);
        self.flush();
        updates
    }

    /// See [`Reads::read_preview`].
    pub fn read_preview(&mut self, target: &Target, action: &'static str) -> Vec<Update> {
        let updates = self.reads.read_preview(target, action);
        self.flush();
        updates
    }

    pub fn burst_profiles(&mut self, host: &str, session: &str) -> Vec<Update> {
        let updates = self.reads.burst_profiles(host, session);
        self.flush();
        updates
    }

    pub fn burst_check(
        &mut self,
        host: &str,
        session: &str,
        spec: super::BurstSpec,
    ) -> Vec<Update> {
        let updates = self.reads.burst_check(host, session, spec);
        self.flush();
        updates
    }

    pub fn live_file_owner(&self, target: &Target) -> (super::HostStatus, Option<u64>) {
        self.reads.live_file_owner(target)
    }

    pub fn live_file(&mut self, read: super::Read, epoch: u64) -> Vec<Update> {
        let updates = self.reads.live_file(read, epoch);
        self.flush();
        updates
    }

    pub fn archive_transcript_support(&self, host: &str) -> Option<(super::HostStatus, bool)> {
        self.reads.archive_transcript_support(host)
    }

    pub fn read_archive_transcript(&mut self, target: &Target, generation: u64) -> Vec<Update> {
        let updates = self.reads.read_archive_transcript(target, generation);
        self.flush();
        updates
    }

    pub fn cancel_archive_transcript(&mut self) {
        self.reads.cancel_archive_transcript();
    }

    pub fn archive_report_support(&self, host: &str) -> Option<(super::HostStatus, Option<u64>)> {
        self.reads.archive_report_support(host)
    }

    pub fn read_archive_report(
        &mut self,
        target: &Target,
        path: &str,
        generation: u64,
    ) -> Vec<Update> {
        let updates = self.reads.read_archive_report(target, path, generation);
        self.flush();
        updates
    }

    pub fn cancel_archive_report(&mut self) {
        self.reads.cancel_archive_report();
    }

    /// See [`Reads::read_archived`].
    pub fn read_archived(&mut self, host: &str, session: &str) -> Vec<Update> {
        let updates = self.reads.read_archived(host, session);
        self.flush();
        updates
    }

    /// See [`Reads::use_journal`] and its neighbours. The journal is written on its own thread,
    /// so no UI callback waits on the disk; a write is dispatched once its record is durable.
    pub fn use_journal(&mut self, path: PathBuf) -> Result<(), String> {
        self.use_journal_writer(path, Box::new(recovery::write_atomic))
    }

    /// As [`Client::use_journal`], with `write` doing the disk work (a check can hold it).
    pub fn use_journal_writer(
        &mut self,
        path: PathBuf,
        write: recovery::Write,
    ) -> Result<(), String> {
        let (report, wake) = (self.report.clone(), self.wake.clone());
        let store = Store::background(path.clone(), write, move |generation, written| {
            if report
                .send((String::new(), Incoming::Saved(generation, written)))
                .is_ok()
            {
                wake();
            }
        });
        self.reads.use_store(path, store)
    }

    pub fn writable(&self, host: &str, op: &str) -> Result<(), &'static str> {
        self.reads.writable(host, op)
    }

    pub fn submit(&mut self, host: &str, op: &str, params: Value) -> Result<String, Rejected> {
        let submitted = self.reads.submit(host, op, params);
        self.flush();
        submitted
    }

    pub fn run_writable(&self, target: &Target) -> Result<(), &'static str> {
        self.reads.run_writable(target)
    }

    pub fn submit_run(
        &mut self,
        target: &Target,
        fence: &str,
        command: &str,
        require_cwd: bool,
    ) -> Result<String, Rejected> {
        let submitted = self.reads.submit_run(target, fence, command, require_cwd);
        self.flush();
        submitted
    }

    #[allow(dead_code)]
    pub fn can_check_receipt(&self, id: &str) -> bool {
        self.reads.can_check_receipt(id)
    }

    pub fn check_receipt(&mut self, id: &str) -> Result<(), &'static str> {
        let checked = self.reads.check_receipt(id);
        self.flush();
        checked
    }

    #[allow(dead_code)]
    pub fn confirm_repeat(&mut self, id: &str, params: Value) -> Result<(), &'static str> {
        let repeated = self.reads.confirm_repeat(id, params);
        self.flush();
        repeated
    }

    pub fn dismiss(&mut self, id: &str) -> Result<(), &'static str> {
        self.reads.dismiss(id)
    }

    pub fn submissions(&self) -> &[Submission] {
        self.reads.submissions()
    }

    pub fn refresh_portfolio(&mut self, host: &str) {
        self.reads.refresh_portfolio(host);
        self.flush();
    }

    pub fn usable(&self, host: &str, op: &str, needs_rex: bool) -> Result<(), &'static str> {
        self.reads.usable(host, op, needs_rex)
    }

    pub fn offers(&self, host: &str, op: &str) -> bool {
        self.reads.offers(host, op)
    }

    pub fn config_epoch(&self, host: &str, op: &str) -> Option<u64> {
        self.reads.config_epoch(host, op)
    }

    /// Makes one settings or project setup call ([`super::config`]) and sends it at once.
    pub fn config(&mut self, call: impl FnOnce(&mut Reads) -> Option<Update>) -> Option<Update> {
        let refused = call(&mut self.reads);
        self.flush();
        refused
    }

    /// Applies everything that has arrived, without blocking.
    pub fn poll(&mut self) -> Vec<Update> {
        let mut updates = vec![];
        while let Ok((host, incoming)) = self.incoming.try_recv() {
            updates.extend(self.apply(host, incoming));
        }
        updates
    }

    /// Read the current observation from the exact peer relay for this device's saved route.
    pub fn check_connection(&self, host: &str) {
        if let Some(writer) = self.writers.get(host) {
            let _ = writer.send(r#"{"connectionCheck":true}"#.into());
        }
    }

    /// Blocks for the next arrival, for headless checks. `None` when nothing came in time.
    #[allow(dead_code)]
    pub fn wait(&mut self, timeout: Duration) -> Option<Vec<Update>> {
        let (host, incoming) = self.incoming.recv_timeout(timeout).ok()?;
        Some(self.apply(host, incoming))
    }

    fn apply(&mut self, host: String, incoming: Incoming) -> Vec<Update> {
        let updates = match incoming {
            Incoming::Opened(writer) => {
                self.writers.insert(host, writer);
                vec![]
            }
            Incoming::Line(line) => self.reads.line(&host, &line),
            Incoming::Closed => {
                self.writers.remove(&host);
                let mut updates = self.reads.closed(&host);
                if host != "local" {
                    updates.push(Update::Connection { host, status: None });
                }
                updates
            }
            Incoming::Saved(generation, written) => self.reads.saved(generation, written),
        };
        self.flush();
        updates
    }

    /// Never blocks: a full pipe stalls only that host's writer thread.
    fn flush(&mut self) {
        for (host, line) in self.reads.take_outgoing() {
            // A missing writer means the relay is gone; its `Closed` is already on the way.
            // shortcut: no request timeout, so a silent owner leaves a view loading until reselected.
            if let Some(writer) = self.writers.get(&host) {
                let _ = writer.send(line);
            }
        }
    }
}

fn write_lines(mut stdin: ChildStdin) -> Sender<String> {
    let (send, lines) = channel::<String>();
    thread::spawn(move || {
        for line in lines {
            if writeln!(stdin, "{line}").is_err() {
                break;
            }
        }
    });
    send
}

/// Runs the relay, and runs it again after it ends, until its connection is shut down.
fn relay(
    host: String,
    argv: Vec<String>,
    connection: &Connection,
    send: Sender<(String, Incoming)>,
    wake: &dyn Fn(),
) {
    let deliver = |incoming| {
        let delivered = send.send((host.clone(), incoming)).is_ok();
        wake();
        delivered
    };
    loop {
        // Spawned under the lock, so a shutdown can never miss a new child.
        let pipes = {
            let mut process = connection.lock();
            if process.shut_down {
                return;
            }
            Command::new(&argv[0])
                .args(&argv[1..])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .map(|mut child| {
                    let stdin = child.stdin.take().expect("stdin is piped");
                    let stdout = child.stdout.take().expect("stdout is piped");
                    process.child = Some(child);
                    (stdin, stdout)
                })
        };
        match pipes {
            Ok((stdin, stdout)) => {
                if deliver(Incoming::Opened(write_lines(stdin))) {
                    for line in BufReader::new(stdout).lines() {
                        let Ok(line) = line else { break };
                        if !deliver(Incoming::Line(line)) {
                            break;
                        }
                    }
                }
                Connection::stop(&mut connection.lock());
            }
            Err(error) => eprintln!("{host}: could not start {}: {error}", argv[0]),
        }
        if !deliver(Incoming::Closed) {
            return;
        }
        thread::sleep(RECONNECT);
    }
}
