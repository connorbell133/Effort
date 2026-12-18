//! Owns one private Setup helper process per read. Account checks are explicit;
//! the optional reminder's fixed metadata can be read on startup. No renderer/engine registration
//! is needed to discover and exercise it.

use super::setup_read::{ANSWER, MAX_LINE, ReadState};
use crate::model::SetupHarnessKind;
use std::io::{self, Read, Write};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, SyncSender, TryRecvError, channel, sync_channel};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const HELPER: &str = "Resources/app/out/main/setup-read-helper.js";
const MAX_FRAME: usize = ANSWER.len() + MAX_LINE;

#[derive(Debug, PartialEq, Eq)]
pub enum Found {
    Helper { runtime: PathBuf, script: PathBuf },
    NoApp,
    NoHelper,
}

/// Follow the installed dictation helper's precedence: the first desktop app of the
/// correct identity with a runtime decides. An older copy without this helper must
/// not silently select a different installation. Protocol compatibility is negotiated
/// with the executable helper, independently of its app's display version.
pub fn find(apps: &[PathBuf], is_desktop: impl Fn(&Path) -> bool) -> Found {
    find_entry(apps, is_desktop, HELPER)
}

pub(crate) fn find_entry(
    apps: &[PathBuf],
    is_desktop: impl Fn(&Path) -> bool,
    entry: &str,
) -> Found {
    let Some(contents) = apps
        .iter()
        .map(|folder| folder.join("Effort.app/Contents"))
        .find(|contents| contents.join("MacOS/Effort").is_file() && is_desktop(contents))
    else {
        return Found::NoApp;
    };
    let script = contents.join(entry);
    if !script.is_file() {
        return Found::NoHelper;
    }
    Found::Helper {
        runtime: contents.join("MacOS/Effort"),
        script,
    }
}

/// Read only bounded, marked frames. Ignore unmarked diagnostics and discard an
/// oversized line through its newline without retaining or logging it.
fn read_frames(
    mut stdout: impl Read,
    send: SyncSender<String>,
    wake: impl Fn(),
    marker: &str,
    max_frame: usize,
) {
    let mut bytes = [0; 4096];
    let mut frame = Vec::with_capacity(max_frame);
    let mut skipping = false;
    while let Ok(count) = stdout.read(&mut bytes) {
        if count == 0 {
            break;
        }
        for &byte in &bytes[..count] {
            if byte == b'\n' {
                if !skipping
                    && frame.starts_with(marker.as_bytes())
                    && let Ok(line) = String::from_utf8(std::mem::take(&mut frame))
                {
                    if send.send(line).is_err() {
                        return;
                    }
                    wake();
                }
                frame.clear();
                skipping = false;
            } else if !skipping {
                if frame.len() == max_frame {
                    frame.clear();
                    skipping = true;
                } else {
                    frame.push(byte);
                }
            }
        }
    }
    drop(send);
    wake();
}

pub(crate) struct Process {
    child: Child,
    stdin: Option<ChildStdin>,
    answers: Option<Receiver<String>>,
    reader: Option<(JoinHandle<()>, Receiver<()>)>,
}

impl Process {
    fn spawn(found: Found, wake: impl Fn() + Send + 'static) -> io::Result<Self> {
        Self::spawn_marked(found, wake, ANSWER, MAX_FRAME)
    }

    pub(crate) fn spawn_marked(
        found: Found,
        wake: impl Fn() + Send + 'static,
        marker: &'static str,
        max_frame: usize,
    ) -> io::Result<Self> {
        let Found::Helper { runtime, script } = found else {
            return Err(io::Error::from(io::ErrorKind::NotFound));
        };
        let child = Command::new(runtime)
            .arg(script)
            .env("ELECTRON_RUN_AS_NODE", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            // The login shell and gh subprocesses belong to this read, too.
            .process_group(0)
            .spawn()?;
        // Own the child before taking the pipes or starting a reader. Every early
        // return now runs the same cleanup as completion, close and timeout.
        let mut process = Self {
            child,
            stdin: None,
            answers: None,
            reader: None,
        };
        process.stdin = Some(
            process
                .child
                .stdin
                .take()
                .ok_or(io::ErrorKind::BrokenPipe)?,
        );
        let stdout = process
            .child
            .stdout
            .take()
            .ok_or(io::ErrorKind::BrokenPipe)?;
        // Backpressure bounds even a helper sending an unlimited stream of marked
        // responses. Dropping the receiver also unblocks the reader during cleanup.
        let (send, answers) = sync_channel(8);
        process.answers = Some(answers);
        let (finished, done) = channel();
        process.reader = Some((
            thread::Builder::new()
                .name("setup-read-helper".into())
                .spawn(move || {
                    read_frames(stdout, send, wake, marker, max_frame);
                    let _ = finished.send(());
                })?,
            done,
        ));
        Ok(process)
    }

    pub(crate) fn send(&mut self, frame: &str) -> io::Result<()> {
        self.stdin
            .as_mut()
            .ok_or(io::ErrorKind::BrokenPipe)?
            .write_all(frame.as_bytes())
    }

    pub(crate) fn receive(&self) -> Result<String, TryRecvError> {
        self.answers
            .as_ref()
            .ok_or(TryRecvError::Disconnected)?
            .try_recv()
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        self.answers.take();
        self.stdin.take();
        // The exact fresh process group is still reserved by the unwaited child.
        // Kill before waiting, including descendants holding the stdout pipe.
        let _ = Command::new("/bin/kill")
            .args(["-KILL", "--", &format!("-{}", self.child.id())])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Some((reader, done)) = self.reader.take() {
            // Dropping the receiver and killing the owned group has released the
            // reader. Do not block the UI on an out-of-group process holding a pipe.
            if done.recv_timeout(Duration::from_millis(100)).is_ok() {
                let _ = reader.join();
            }
        }
    }
}

#[derive(Default)]
pub struct Adapter {
    state: ReadState,
    process: Option<Process>,
}

impl Adapter {
    pub fn state(&self) -> &ReadState {
        &self.state
    }

    pub fn open(&mut self) {
        self.state.open();
    }

    pub fn close(&mut self) {
        self.process.take();
        self.state.close();
    }

    /// A caller invokes this only on explicit Check again. No subprocess starts on
    /// open or on a second click while the first read is pending.
    pub fn refresh(
        &mut self,
        found: Found,
        now: Instant,
        wake: impl Fn() + Send + 'static,
    ) -> bool {
        let Some(frame) = self.state.refresh(now) else {
            return false;
        };
        self.start(found, wake, &frame);
        true
    }

    pub fn refresh_harness(
        &mut self,
        kind: SetupHarnessKind,
        found: Found,
        now: Instant,
        wake: impl Fn() + Send + 'static,
    ) -> bool {
        let Some(frame) = self.state.refresh_harness(kind, now) else {
            return false;
        };
        self.start(found, wake, &frame);
        true
    }

    pub fn refresh_harness_identity(
        &mut self,
        kind: Option<SetupHarnessKind>,
        found: Found,
        now: Instant,
        wake: impl Fn() + Send + 'static,
    ) -> bool {
        let Some(frame) = self.state.refresh_harness_identity(kind, now) else {
            return false;
        };
        self.start(found, wake, &frame);
        true
    }

    fn start(&mut self, found: Found, wake: impl Fn() + Send + 'static, frame: &str) {
        match Process::spawn(found, wake) {
            Ok(process) => {
                self.process = Some(process);
                self.send(frame);
            }
            Err(_) => self.disconnected(),
        }
    }

    fn disconnected(&mut self) {
        if let Some(id) = self.state.pending_id() {
            self.state.disconnected(id);
        }
        self.process.take();
    }

    fn send(&mut self, frame: &str) {
        if !self
            .process
            .as_mut()
            .is_some_and(|process| process.send(frame).is_ok())
        {
            self.disconnected();
        }
    }

    /// Poll at the current deadline or a reader wake. Requests settle at their
    /// deadline before processing queued replies. Work per poll is bounded;
    /// the reader wakes again as it enqueues frames.
    pub fn poll(&mut self, now: Instant) -> bool {
        if self.state.expire(now) {
            self.process.take();
            return true;
        }
        let mut changed = false;
        for _ in 0..8 {
            let Some(process) = &self.process else {
                break;
            };
            match process.receive() {
                Ok(line) => {
                    changed = true;
                    if let Some(frame) = self.state.receive(now, &line) {
                        self.send(&frame);
                    }
                    if self.state.deadline().is_none() {
                        self.process.take();
                        break;
                    }
                }
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    self.disconnected();
                    return true;
                }
            }
        }
        changed
    }
}
