//! Dictation the way the desktop does it, with its speech to text reused rather than rebuilt: the
//! mic records here, cuts 16 kHz segments at pauses (the shared `Segmenter`), and each segment is
//! transcribed by the installed Effort app's own transcriber, run as a private helper
//! (`apps/desktop/src/main/dictateHelper.ts`, the same model, checks, glossary, queue and Ollama
//! choice as the desktop's). Nothing here is on the engine's wire.
//!
//! An answer lands only in the draft of the worker it was recorded for, and only while that
//! recording's generation is current: a cancel (Esc, another worker opened) drops what is late.
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::thread;

use crate::model::Target;

// engine/node/src/shared/dictation.ts, the renderer's constants.
pub const SAMPLE_RATE: usize = 16_000;
pub const MIN_SEGMENT_SECONDS: f64 = 0.3;
pub const SPEECH_RMS: f32 = 0.012;
pub const PAUSE_SECONDS: f64 = 0.6;
pub const MIN_SPEECH_SECONDS: f64 = 2.0;
pub const FORCE_SECONDS: f64 = 28.0;
pub const AUTO_STOP_QUIET_SECONDS: f64 = 10.0;
pub const AUTO_STOP_SECONDS: f64 = 300.0;

/// The helper protocol this build speaks (`HELPER_PROTOCOL` in dictateHelper.ts).
pub const PROTOCOL: u64 = 1;
/// The helper's answer marker: any other stdout line is a native library's, and ignored.
pub const ANSWER: &str = "@effort-dictate ";
/// Where the helper sits in Effort.app's `Contents`.
pub const HELPER: &str = "Resources/app/out/main/dictate-helper.js";

const fn samples(seconds: f64) -> usize {
    (seconds * SAMPLE_RATE as f64) as usize
}

pub fn rms(pcm: &[f32]) -> f32 {
    if pcm.is_empty() {
        return 0.0;
    }
    (pcm.iter().map(|v| v * v).sum::<f32>() / pcm.len() as f32).sqrt()
}

/// Cuts a recording into segments at pauses, as the renderer's `Segmenter` does.
#[derive(Default)]
pub struct Segmenter {
    chunks: Vec<f32>,
    quiet_run: usize,
    speech: bool,
    /// Samples of quiet since the last speech (or the start), for the auto-stop.
    pub quiet_since: usize,
    /// Samples fed in all.
    pub total: usize,
}

impl Segmenter {
    /// Feeds one chunk; the segment it closed, if any.
    pub fn feed(&mut self, chunk: &[f32]) -> Option<Vec<f32>> {
        let loud = rms(chunk) >= SPEECH_RMS;
        self.chunks.extend_from_slice(chunk);
        self.total += chunk.len();
        if loud {
            self.speech = true;
            self.quiet_run = 0;
            self.quiet_since = 0;
        } else {
            self.quiet_run += chunk.len();
            self.quiet_since += chunk.len();
        }
        let len = self.chunks.len();
        let paused = self.speech
            && len >= samples(MIN_SPEECH_SECONDS)
            && self.quiet_run >= samples(PAUSE_SECONDS);
        if !paused && len < samples(FORCE_SECONDS) {
            return None;
        }
        self.flush()
    }

    /// The open segment, if it holds speech and is long enough to send; it starts empty again.
    pub fn flush(&mut self) -> Option<Vec<f32>> {
        let out = std::mem::take(&mut self.chunks);
        let speech = std::mem::take(&mut self.speech);
        self.quiet_run = 0;
        (speech && out.len() >= samples(MIN_SEGMENT_SECONDS)).then_some(out)
    }

    pub fn should_stop(&self) -> bool {
        self.quiet_since >= samples(AUTO_STOP_QUIET_SECONDS)
            || self.total >= samples(AUTO_STOP_SECONDS)
    }
}

/// Linear resampling to 16 kHz across chunk edges, as the renderer's `Resampler`.
pub struct Resampler {
    from: f64,
    pos: f64,
    last: f32,
}

impl Resampler {
    pub fn new(from: u32) -> Self {
        Self {
            from: from as f64,
            pos: 0.0,
            last: 0.0,
        }
    }

    pub fn push(&mut self, chunk: &[f32]) -> Vec<f32> {
        if self.from == SAMPLE_RATE as f64 {
            return chunk.to_vec();
        }
        let step = self.from / SAMPLE_RATE as f64;
        let mut out = Vec::with_capacity((chunk.len() as f64 / step) as usize + 1);
        while self.pos < chunk.len() as f64 {
            let i = self.pos.floor() as isize;
            let a = if i < 0 { self.last } else { chunk[i as usize] };
            let b = if i + 1 < chunk.len() as isize {
                chunk[(i + 1) as usize]
            } else {
                a
            };
            out.push(a + (b - a) * (self.pos - i as f64) as f32);
            self.pos += step;
        }
        self.pos -= chunk.len() as f64;
        self.last = chunk.last().copied().unwrap_or(self.last);
        out
    }
}

/// 16-bit little-endian PCM, clipped, as base64: what the helper's `transcribe` takes.
pub fn pcm_base64(pcm: &[f32]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bytes: Vec<u8> = pcm
        .iter()
        .flat_map(|v| ((v.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes())
        .collect();
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for group in bytes.chunks(3) {
        let n = u32::from(group[0]) << 16
            | u32::from(*group.get(1).unwrap_or(&0)) << 8
            | u32::from(*group.get(2).unwrap_or(&0));
        for (i, shift) in [18, 12, 6, 0].into_iter().enumerate() {
            out.push(if i <= group.len() {
                ALPHABET[(n >> shift & 63) as usize] as char
            } else {
                '='
            });
        }
    }
    out
}

/// `text` put between byte offsets `start` and `end` of `value`, spaced from its neighbours as
/// typed words are; the caret after it. As the renderer's `insertDictated`.
pub fn insert_dictated(value: &str, start: usize, end: usize, text: &str) -> (String, usize) {
    let t = text.trim();
    if t.is_empty() {
        return (value.to_owned(), end);
    }
    let (before, after) = (&value[..start], &value[end..]);
    let lead = if !before.is_empty() && !before.ends_with(char::is_whitespace) {
        " "
    } else {
        ""
    };
    let trail = if !after.is_empty() && !after.starts_with(char::is_whitespace) {
        " "
    } else {
        ""
    };
    (
        format!("{before}{lead}{t}{trail}{after}"),
        start + lead.len() + t.len(),
    )
}

/// Whether this Mac can dictate, and with what.
#[derive(Debug, PartialEq)]
pub enum Found {
    /// The command that runs the installed app's helper.
    Helper(Vec<String>),
    /// No mic, as the desktop shows none without dictation; why, for the log and the README.
    Unavailable(&'static str),
}

pub const NO_APP: &str = "No Effort app is installed, so there is nothing to transcribe with.";
pub const TOO_OLD: &str =
    "The installed Effort app has no dictation helper: update Effort to dictate here.";

/// The first Effort app (of the desktop's identity) in `apps` decides: its helper, or none.
pub fn find(apps: &[PathBuf], is_effort: impl Fn(&Path) -> bool) -> Found {
    let Some(contents) = apps
        .iter()
        .map(|folder| folder.join("Effort.app/Contents"))
        .find(|c| c.join("MacOS/Effort").is_file() && is_effort(c))
    else {
        return Found::Unavailable(NO_APP);
    };
    let helper = contents.join(HELPER);
    if !helper.is_file() {
        return Found::Unavailable(TOO_OLD);
    }
    Found::Helper(vec![
        "/usr/bin/env".into(),
        "ELECTRON_RUN_AS_NODE=1".into(),
        contents.join("MacOS/Effort").to_string_lossy().into_owned(),
        helper.to_string_lossy().into_owned(),
    ])
}

/// What one request asks.
#[derive(Debug, Clone, PartialEq)]
pub enum Ask {
    Hello,
    State {
        start: bool,
    },
    Transcribe {
        pcm: String,
        terms: Vec<Vec<String>>,
    },
}

/// The recordings and the segments waiting for text, fenced by worker and generation. One
/// segment is out at a time, so answers land in the order spoken.
#[derive(Default)]
pub struct Dictation {
    generation: u64,
    /// The worker being recorded for, and the generation it was started in.
    pub recording: Option<(Target, u64)>,
    queue: VecDeque<(Target, u64, String)>,
    out: Option<(u64, Target, u64)>,
    next_id: u64,
}

impl Dictation {
    pub fn start(&mut self, target: &Target) {
        if self.recording.is_none() {
            self.recording = Some((target.clone(), self.generation));
        }
    }

    /// Stops recording; what is already recorded is still transcribed into its own draft.
    pub fn stop(&mut self) -> Option<Target> {
        self.recording.take().map(|(target, _)| target)
    }

    /// Esc, or another worker opened: stop, and drop every answer still to come.
    pub fn cancel(&mut self) {
        self.generation += 1;
        self.recording = None;
        self.queue.clear();
    }

    /// A closed segment, for the worker it was recorded for.
    pub fn segment(&mut self, pcm: &[f32]) {
        if let Some((target, generation)) = &self.recording {
            self.queue
                .push_back((target.clone(), *generation, pcm_base64(pcm)));
        }
    }

    /// The last segment, after a stop: recorded for `target` in the current generation.
    pub fn last_segment(&mut self, target: &Target, pcm: &[f32]) {
        self.queue
            .push_back((target.clone(), self.generation, pcm_base64(pcm)));
    }

    /// The next request to send, when none is out: its id and what it asks.
    pub fn next(&mut self, terms: impl Fn(&Target) -> Vec<Vec<String>>) -> Option<(u64, Ask)> {
        if self.out.is_some() {
            return None;
        }
        while let Some((target, generation, pcm)) = self.queue.pop_front() {
            if generation != self.generation {
                continue;
            }
            self.next_id += 1;
            let ask = Ask::Transcribe {
                pcm,
                terms: terms(&target),
            };
            self.out = Some((self.next_id, target, generation));
            return Some((self.next_id, ask));
        }
        None
    }

    /// An answer: the draft it belongs in and its text, or None when it is late, cancelled or
    /// not the one out. An error frees the queue too.
    pub fn answer(
        &mut self,
        id: u64,
        text: Result<String, String>,
    ) -> Option<(Target, Result<String, String>)> {
        match self.out.take() {
            Some((out, target, generation)) if out == id => {
                (generation == self.generation).then_some((target, text))
            }
            other => {
                self.out = other;
                None
            }
        }
    }

    pub fn pending(&self) -> usize {
        self.queue.len() + usize::from(self.out.is_some())
    }
}

/// The helper process: one request per line in, marked answers out.
pub struct Helper {
    child: Child,
    stdin: ChildStdin,
    pub answers: Receiver<(Option<u64>, Result<serde_json::Value, String>)>,
}

impl Helper {
    /// Starts the helper. `wake` runs when an answer arrives or it exits.
    pub fn spawn(argv: &[String], wake: impl Fn() + Send + 'static) -> Result<Self, String> {
        let (program, args) = argv.split_first().ok_or("no helper command")?;
        let mut child = Command::new(program)
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null()) // the helper logs nothing of the audio; native noise is dropped
            .spawn()
            .map_err(|e| format!("The dictation helper did not start ({}).", e.kind()))?;
        let stdin = child.stdin.take().ok_or("no helper stdin")?;
        let stdout = child.stdout.take().ok_or("no helper stdout")?;
        let (send, answers) = channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                let Some(answer) = line.strip_prefix(ANSWER) else {
                    continue;
                };
                let Ok(answer) = serde_json::from_str::<serde_json::Value>(answer) else {
                    continue;
                };
                let id = answer["id"].as_u64();
                let result = match answer.get("ok") {
                    Some(ok) => Ok(ok.clone()),
                    None => Err(answer["error"]
                        .as_str()
                        .unwrap_or("The dictation helper failed.")
                        .to_owned()),
                };
                if send.send((id, result)).is_err() {
                    return;
                }
                wake();
            }
            let _ = send.send((None, Err("The dictation helper stopped.".into())));
            wake();
        });
        Ok(Self {
            child,
            stdin,
            answers,
        })
    }

    pub fn send(&mut self, id: u64, ask: &Ask) -> Result<(), String> {
        let request = match ask {
            Ask::Hello => serde_json::json!({"id": id, "op": "hello"}),
            Ask::State { start } => serde_json::json!({"id": id, "op": "state", "start": start}),
            Ask::Transcribe { pcm, terms } => {
                serde_json::json!({"id": id, "op": "transcribe", "pcm": pcm, "terms": terms})
            }
        };
        writeln!(self.stdin, "{request}").map_err(|_| "The dictation helper stopped.".to_owned())
    }

    /// Whether a `hello` answer is a helper this build can use.
    pub fn compatible(hello: &serde_json::Value) -> bool {
        hello["protocol"].as_u64() == Some(PROTOCOL)
    }
}

impl Drop for Helper {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
