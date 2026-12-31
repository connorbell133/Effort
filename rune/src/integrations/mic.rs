//! The composer's mic in a live window, as `DictateButton` runs it: the installed Effort app's
//! helper ([`super::dictation`]) and the selected model decide whether it shows and what it
//! offers; a press asks for the microphone, records at 16 kHz, and each segment's text lands at
//! the caret of the draft it was recorded for. Opening another worker, or Esc, cancels.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use rune::{AudioInputConfig, AudioInputError, AudioInputState, AudioInputStream, MicPermission};
use rune::{Recorder, Tx, Waker};
use serde_json::Value;

use super::dictation::{
    Ask, Dictation, Found, Helper, Model, SAMPLE_RATE, Segmenter, WHISPER, board_terms,
    insert_dictated,
};
use crate::Shell;
use crate::engine::Update;
use crate::engine::config::{Call, Reply, SettingRow};
use crate::model::Target;
use crate::wake::Wake;

/// How long a segment waits for its effort's settings before it goes with the defaults, as the
/// desktop's glossary leaves out a part that takes over 3 s.
const SETTINGS_WAIT: f64 = 3.0;
pub const DENIED: &str = "Microphone permission denied: allow Effort Rune Preview in System Settings > Privacy & Security > Microphone";
pub const STOPPED: &str = "The dictation helper stopped.";
/// The mic's name while macOS decides whether this app may use the microphone.
pub const ASKING: &str = "Waiting for microphone access";
/// A press held longer is the desktop's push to talk (`DictateButton`'s `HOLD_MS`).
const HOLD: Duration = Duration::from_millis(300);

/// What an effort's settings say for dictation: its `dictation_vocabulary`.
#[derive(Clone, Debug, PartialEq)]
enum Settings {
    /// Read at this time; no answer yet.
    Asked(f64),
    Read(Vec<String>),
}

/// The global setting that names the dictation model, as the desktop's `dictationSelection`.
pub const MODEL_KEY: &str = "burst.dictation_model";

/// Whether [`Mic::selection`] is up to date.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
enum Fresh {
    /// Never read, or saved since: read it again.
    #[default]
    Stale,
    /// Read at this time; no answer yet.
    Asked(f64),
    Current,
}

/// An error notice over the composer, as `DictateButton`'s toasts: its title and text.
#[derive(Clone, Debug, PartialEq)]
pub struct Notice {
    pub target: Target,
    pub title: &'static str,
    pub why: String,
}

#[derive(Default)]
pub struct Mic {
    /// The installed app's helper, or why there is none. `None` in the fixture: no mic.
    pub found: Option<Found>,
    helper: Option<Helper>,
    hello: Option<u64>,
    /// The helper speaks this build's protocol.
    compatible: bool,
    next_id: u64,
    /// The `state` request out: its id and the model it asks about.
    state_out: Option<(u64, String)>,
    /// The last state of a model, and when it was asked (a download is asked again each second).
    pub model: Option<(String, Model, f64)>,
    pub fence: Dictation,
    stream: Option<AudioInputStream>,
    seg: Segmenter,
    /// When the recording started, on the poll's clock.
    pub since: Option<f64>,
    /// The input level, smoothed as the renderer's ring.
    pub level: f32,
    /// The microphone was asked for this worker; the answer comes from another thread.
    asking: Option<Target>,
    /// Permission callbacks belong to the specific ask, even if another modal opens before it returns.
    permission_generation: u64,
    answer: Arc<Mutex<Option<(u64, MicPermission)>>>,
    /// The session-scoped Burst Task destination and its exact modal generation.
    burst_scope: Option<(Target, u64)>,
    /// The mouse press on the mic, for the desktop's hold to talk: when, and whether it started
    /// the recording.
    hold: Option<(Instant, bool)>,
    /// Why the last start could not record; shown on the mic until one does.
    pub denied: Option<String>,
    pub notice: Option<Notice>,
    pub wake: Option<Waker>,
    settings: HashMap<(String, String), Settings>,
    /// The model every effort dictates with: this Mac's global `burst.dictation_model`, as the
    /// desktop reads it, since the helper that transcribes runs here. `None` until first read.
    pub selection: Option<String>,
    fresh: Fresh,
    /// Each effort's Board, for the glossary.
    boards: HashMap<(String, String), Value>,
    /// The poll's clock: when a recording starts, and its timer.
    now: f64,
}

fn key(target: &Target) -> (String, String) {
    (target.host.clone(), target.session.clone())
}

impl Mic {
    pub fn now(&self) -> f64 {
        self.now
    }

    /// The selected model's state, once the selection is read and the helper answered.
    pub fn shown(&self) -> Option<&Model> {
        let model = self.selection.as_ref()?;
        match &self.model {
            Some((m, state, _)) if self.compatible && m == model => Some(state),
            _ => None,
        }
    }

    /// Recording for `target`: the microphone is open (not only asked for).
    pub fn recording(&self, target: &Target) -> bool {
        let recording = self
            .fence
            .recording
            .as_ref()
            .is_some_and(|(t, _)| t == target);
        self.recording_any() && recording
    }

    /// Waiting for macOS's answer to record for `target`: its prompt may be up.
    pub fn asking(&self, target: &Target) -> bool {
        self.asking.as_ref() == Some(target)
    }

    fn recording_any(&self) -> bool {
        self.stream.is_some()
    }

    /// Segments of the current recording still waiting for text.
    pub fn transcribing(&self) -> bool {
        self.fence.pending() > 0
    }

    pub(crate) fn burst_busy(&self, target: &Target) -> bool {
        self.burst_scope
            .as_ref()
            .is_some_and(|(scope, _)| scope == target)
            && (self.recording(target) || self.asking(target) || self.transcribing())
    }

    pub(crate) fn burst_scope_current(&self, scope: &(Target, u64)) -> bool {
        self.burst_scope.as_ref() == Some(scope)
    }

    /// Whether the installed app's helper speaks this build's protocol, so it can be asked.
    pub fn ready(&self) -> bool {
        self.helper.is_some() && self.compatible
    }

    pub(crate) fn id(&mut self) -> u64 {
        self.next_id += 1;
        self.next_id
    }

    pub(crate) fn send(&mut self, id: u64, ask: &Ask) -> bool {
        let sent = self
            .helper
            .as_mut()
            .is_some_and(|h| h.send(id, ask).is_ok());
        if !sent {
            self.helper_stopped();
        }
        sent
    }

    /// The helper is gone: what was out is never answered. The next look starts it again.
    fn helper_stopped(&mut self) {
        let target = self.fence.recording.as_ref().map(|(t, _)| t.clone());
        self.helper = None;
        self.hello = None;
        self.compatible = false;
        self.state_out = None;
        self.model = None;
        self.stop_stream();
        if let Some(target) = target.or(self.asking.take()) {
            self.notice = Some(Notice {
                target,
                title: "Dictation failed",
                why: STOPPED.into(),
            });
        }
        self.fence.cancel();
        self.fence.unsent();
        self.permission_generation = self.permission_generation.wrapping_add(1);
    }

    fn stop_stream(&mut self) -> Option<Vec<f32>> {
        let stream = self.stream.take()?;
        stream.stop();
        self.since = None;
        self.level = 0.0;
        self.seg.flush()
    }

    /// Takes `samples` of the open recording: closed segments go to the fence, and a long quiet
    /// or the 5-minute cap stops it, as the renderer's tap does.
    pub fn feed(&mut self, samples: &[f32]) {
        // The renderer's worklet posts 128-sample chunks; a poll may bring many at once, and a
        // pause is only heard chunk by chunk.
        for chunk in samples.chunks(128) {
            self.level = self.level * 0.8 + super::dictation::rms(chunk) * 0.2;
            if let Some(segment) = self.seg.feed(chunk) {
                self.fence.segment(&segment);
            }
            if self.seg.should_stop() {
                return self.stop();
            }
        }
    }

    /// Stops recording; the last segment is still transcribed into its own draft. While asking,
    /// it cancels: the answer then starts nothing.
    pub fn stop(&mut self) {
        if self.asking.take().is_some() {
            self.permission_generation = self.permission_generation.wrapping_add(1);
            return;
        }
        let last = self.stop_stream();
        if let (Some(target), Some(last)) = (self.fence.stop(), last) {
            self.fence.last_segment(&target, &last);
        }
    }

    /// Esc, another worker opened, or the window's effort changed: the microphone is let go and
    /// every answer still to come is dropped.
    pub fn cancel(&mut self) {
        self.asking = None;
        self.permission_generation = self.permission_generation.wrapping_add(1);
        if self.burst_scope.take().is_some_and(|(target, _)| {
            self.notice
                .as_ref()
                .is_some_and(|notice| notice.target == target)
        }) {
            self.notice = None;
        }
        self.hold = None;
        self.stop_stream();
        self.seg = Segmenter::default();
        self.fence.cancel();
    }

    fn take_permission_answer(&self) -> Option<MicPermission> {
        let (generation, answer) = self
            .answer
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()?;
        (generation == self.permission_generation).then_some(answer)
    }

    /// The microphone's answer: record for the worker it was asked for, or say why not.
    pub fn permitted(&mut self, permission: MicPermission) {
        let Some(target) = self.asking.take() else {
            return;
        };
        // Not decided yet (macOS answers only granted or denied): still asking.
        if permission == MicPermission::Undetermined {
            self.asking = Some(target);
            return;
        }
        if permission != MicPermission::Granted {
            return self.cannot_record(target, DENIED.into());
        }
        let config =
            AudioInputConfig::new(SAMPLE_RATE as u32, 1).buffer_duration(Duration::from_secs(5));
        let config = match &self.wake {
            Some(wake) => config.waker(wake.clone()),
            None => config,
        };
        match AudioInputStream::open(config) {
            Ok(stream) => self.recorded(target, stream),
            Err(AudioInputError::PermissionDenied(_)) => self.cannot_record(target, DENIED.into()),
            Err(AudioInputError::DeviceNotFound(_)) => {
                self.cannot_record(target, "No microphone found".into())
            }
            Err(e) => self.cannot_record(target, e.to_string()),
        }
    }

    /// Records into `target`'s draft from `stream` (the device's, or a test's).
    pub fn recorded(&mut self, target: Target, stream: AudioInputStream) {
        self.denied = None;
        self.seg = Segmenter::default();
        self.stream = Some(stream);
        self.since = Some(self.now);
        self.fence.start(&target);
    }

    fn cannot_record(&mut self, target: Target, why: String) {
        self.denied = Some(why.clone());
        self.notice = Some(Notice {
            target,
            title: "Cannot record",
            why,
        });
    }

    /// The glossary groups for a segment of `target`, as the desktop's: the Board's names, the
    /// effort's `dictation_vocabulary`, then the block's own and the files it changed.
    fn terms(
        &self,
        target: &Target,
        files: &[String],
        vocabulary: Vec<String>,
    ) -> Vec<Vec<String>> {
        let [general, others, own] = self
            .boards
            .get(&key(target))
            .map(|b| board_terms(b, target.worker.as_deref()))
            .unwrap_or_else(|| [vec![target.session.clone()], vec![], vec![]]);
        vec![
            general,
            others,
            vocabulary,
            own,
            files.iter().take(40).cloned().collect(),
        ]
    }
}

/// Only `whisper` or an `ollama/` model, as the desktop's selection; anything else is whisper.
fn model_of(rows: &[SettingRow]) -> String {
    rows.iter()
        .find(|r| r.key == MODEL_KEY)
        .and_then(|r| r.value.as_str())
        .filter(|m| m.starts_with("ollama/"))
        .unwrap_or(WHISPER)
        .to_owned()
}

fn vocabulary_of(rows: &[SettingRow]) -> Settings {
    let row = |k: &str| rows.iter().find(|r| r.key == k).map(|r| &r.value);
    let vocabulary = row("dictation_vocabulary")
        .and_then(Value::as_array)
        .map(|v| {
            v.iter()
                .filter_map(|t| t.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    Settings::Read(vocabulary)
}

impl Shell {
    /// The installed app's helper, looked for once per window.
    pub(crate) fn listen_for_dictation(&mut self, wake: Waker) {
        use crate::engine::transport::{desktop_folders, is_desktop};
        self.mic.found = Some(super::dictation::find(&desktop_folders(), is_desktop));
        self.mic.wake = Some(wake);
    }

    /// Bind a session task without opening a device. Both real presses and synthetic tests use
    /// this scope check; an old Burst's permission or transcribed segment cannot revive its draft.
    pub(crate) fn bind_burst_mic(&mut self, target: &Target) -> bool {
        if self.nav.open_target() != Some(target) {
            return false;
        }
        if target.worker.is_some() {
            if self.mic.burst_scope.is_some() {
                self.mic.cancel();
            }
            return true;
        }
        let Some(scope) = self.burst_task_scope().filter(|(open, _)| open == target) else {
            return false;
        };
        if self
            .mic
            .burst_scope
            .as_ref()
            .is_some_and(|previous| previous != &scope)
        {
            self.mic.cancel();
        }
        // Let earlier stopped worker segments finish before sharing the transcriber with a task.
        if self.mic.burst_scope.is_none() && self.mic.transcribing() {
            return false;
        }
        self.mic.burst_scope = Some(scope);
        true
    }

    pub(crate) fn stop_burst_mic(&mut self, target: &Target) {
        if self.burst_task_scope() == self.mic.burst_scope
            && self
                .mic
                .burst_scope
                .as_ref()
                .is_some_and(|(open, _)| open == target)
            && self.mic.recording(target)
        {
            self.mic.stop();
        }
    }

    /// A press on the mic: the model's action when it is not ready (download, or check again),
    /// else start or stop recording into `target`'s draft.
    pub fn press_mic(&mut self, target: &Target) {
        if !self.bind_burst_mic(target) {
            return;
        }
        let mic = &mut self.mic;
        if mic.recording(target) || mic.asking(target) {
            return mic.stop();
        }
        match mic.shown().cloned() {
            Some(Model::Ready) => {}
            Some(Model::Downloading { .. }) | None => return,
            // Missing downloads it; an error tries again; unavailable checks again.
            Some(model) => {
                let start = !matches!(model, Model::Unavailable(_));
                let selected = mic.selection.clone().unwrap_or(WHISPER.into());
                let id = mic.id();
                if mic.send(
                    id,
                    &Ask::State {
                        start,
                        model: selected.clone(),
                    },
                ) {
                    mic.state_out = Some((id, selected));
                }
                return;
            }
        }
        if mic.recording_any() || mic.asking.is_some() {
            return;
        }
        mic.notice = None;
        mic.permission_generation = mic.permission_generation.wrapping_add(1);
        let generation = mic.permission_generation;
        mic.asking = Some(target.clone());
        match Recorder::permission() {
            MicPermission::Undetermined => {
                let (answer, wake) = (mic.answer.clone(), mic.wake.clone());
                Recorder::request_permission(move |p| {
                    let mut slot = answer.lock().unwrap_or_else(PoisonError::into_inner);
                    if slot
                        .as_ref()
                        .is_none_or(|(previous, _)| *previous <= generation)
                    {
                        *slot = Some((generation, p));
                    }
                    drop(slot);
                    if let Some(wake) = wake {
                        wake();
                    }
                });
            }
            known => mic.permitted(known),
        }
    }

    /// The renderer's pointer down on the mic: it starts, and its release decides
    /// ([`Self::click_mic`]).
    pub fn mouse_down_mic(&mut self, target: &Target) {
        let started = !(self.mic.recording(target) || self.mic.asking(target));
        self.mic.hold = Some((Instant::now(), started));
        if started {
            self.press_mic(target);
        }
    }

    /// A click on the mic. The mouse's ends a press: it stops a hold over [`HOLD`], or the tap
    /// that did not start the recording. The keyboard's and accessibility's toggle, as the
    /// renderer's click with detail 0.
    pub fn click_mic(&mut self, target: &Target, mouse: bool) {
        if !mouse {
            return self.press_mic(target);
        }
        let mic = &mut self.mic;
        let Some((at, started)) = mic.hold.take() else {
            return;
        };
        if (!started || at.elapsed() > HOLD) && (mic.recording(target) || mic.asking(target)) {
            mic.stop();
        }
    }

    /// Esc while recording discards it.
    pub fn escape_mic(&mut self) -> bool {
        let recording = self.mic.recording_any() || self.mic.asking.is_some();
        if recording {
            self.mic.cancel();
        }
        recording
    }

    /// What the helper, the microphone and the engine's settings brought. True when the mic's
    /// look changed. `open` is the worker whose composer shows.
    pub(crate) fn poll_mic(&mut self, now: f64, tx: &mut Tx) -> bool {
        let burst_scope = self.burst_task_scope();
        let open = self
            .nav
            .open_target()
            .filter(|t| t.worker.is_some())
            .cloned()
            .or_else(|| burst_scope.as_ref().map(|(target, _)| target.clone()));
        let mic = &mut self.mic;
        mic.now = now;
        let Some(Found::Helper(argv)) = mic.found.clone() else {
            return false;
        };
        let mut changed = false;
        // A stopped Burst may still have queued text. Cancel on modal identity changes before
        // reading any helper or permission replies, including reopening the same effort.
        if mic.burst_scope.is_some() && mic.burst_scope != burst_scope {
            mic.cancel();
            changed = true;
        }
        // Another worker opened: as the renderer's mic unmounts, the recording is let go.
        let held = mic
            .fence
            .recording
            .as_ref()
            .map(|(t, _)| t.clone())
            .or(mic.asking.clone());
        if held.is_some() && held != open {
            mic.cancel();
            changed = true;
        }
        // Voice in Settings asks the helper for the models too.
        let voice = self.voice_shown();
        let mic = &mut self.mic;
        if mic.helper.is_none() && (open.is_some() || voice) {
            let wake = mic.wake.clone();
            match Helper::spawn(&argv, move || {
                if let Some(wake) = &wake {
                    wake();
                }
            }) {
                Ok(helper) => {
                    mic.helper = Some(helper);
                    let id = mic.id();
                    if mic.send(id, &Ask::Hello) {
                        mic.hello = Some(id);
                    }
                }
                Err(why) => {
                    eprintln!("dictation: {why}");
                    mic.found = Some(Found::Unavailable("The dictation helper did not start."));
                    return true;
                }
            }
        }
        changed |= self.mic_answers();
        let mic = &mut self.mic;
        if let Some(answer) = mic.take_permission_answer() {
            mic.permitted(answer);
            changed = true;
        }
        // The recording's samples, in the order captured.
        if let Some(stream) = &mic.stream {
            let mut buf = vec![0.0; stream.available_samples()];
            let n = stream.try_read_samples(&mut buf);
            let lost = matches!(stream.state(), AudioInputState::DeviceLost(_));
            if n > 0 {
                mic.feed(&buf[..n]);
            }
            if lost {
                let target = mic.fence.recording.as_ref().map(|(t, _)| t.clone());
                mic.stop();
                if let Some(target) = target {
                    mic.notice = Some(Notice {
                        target,
                        title: "Cannot record",
                        why: "The microphone went away.".into(),
                    });
                }
            }
            // The timer and the level ring, as the renderer's 100 ms tick.
            tx.wake_after_key(Wake::MicMeter.into(), Duration::from_millis(100));
            changed = true;
        }
        if let Some(open) = &open {
            changed |= self.ask_settings(open, now);
        }
        if open.is_some() || voice {
            changed |= self.ask_selection(now);
        }
        changed |= self.poll_voice();
        changed |= self.send_segment(now, tx);
        // The model's state for the open effort: asked once per model, and each second while
        // it downloads.
        let mic = &mut self.mic;
        if let (Some(_), true, None) = (&open, mic.compatible, &mic.state_out)
            && let Some(selected) = mic.selection.clone()
        {
            let stale = match &mic.model {
                Some((m, Model::Downloading { .. }, at)) => *m != selected || now - at >= 1.0,
                Some((m, _, _)) => *m != selected,
                None => true,
            };
            if stale {
                let id = mic.id();
                let ask = Ask::State {
                    start: false,
                    model: selected.clone(),
                };
                if mic.send(id, &ask) {
                    mic.state_out = Some((id, selected));
                }
            }
            if matches!(mic.model, Some((_, Model::Downloading { .. }, _))) {
                tx.wake_after_key(Wake::MicModel.into(), Duration::from_secs(1));
            }
        }
        changed
    }

    /// Reads `target`'s effort settings when they are not known yet.
    fn ask_settings(&mut self, target: &Target, now: f64) -> bool {
        let key = key(target);
        if self.mic.settings.contains_key(&key) {
            return false;
        }
        let Some(live) = &mut self.live else {
            return false;
        };
        self.mic.settings.insert(key, Settings::Asked(now));
        let refused = live
            .client
            .config(|r| r.config_read(&target.host, &target.session, Call::Settings));
        if let Some(update) = refused {
            self.mic_update(&update);
        }
        true
    }

    /// Reads the selected model from this Mac's global settings when it is not current.
    fn ask_selection(&mut self, now: f64) -> bool {
        let (Some(live), Fresh::Stale) = (&mut self.live, self.mic.fresh) else {
            return false;
        };
        self.mic.fresh = Fresh::Asked(now);
        if let Some(update) = live.client.config(|r| r.config_global("local")) {
            self.mic_update(&update);
        }
        true
    }

    /// Sends the next segment when none is out and the model and its effort's settings are read
    /// (or waited for long enough).
    fn send_segment(&mut self, now: f64, tx: &mut Tx) -> bool {
        let mic = &mut self.mic;
        let Some(target) = mic.fence.next_for().filter(|_| mic.compatible).cloned() else {
            return false;
        };
        // `None` while a read is out and still worth waiting for.
        let asked = |at: f64| now - at < SETTINGS_WAIT;
        let vocabulary = match mic.settings.get(&key(&target)) {
            Some(Settings::Asked(at)) if asked(*at) => None,
            Some(Settings::Read(vocabulary)) => Some(vocabulary.clone()),
            _ => Some(vec![]),
        };
        let model = match (&mic.selection, mic.fresh) {
            (Some(model), _) => Some(model.clone()),
            (None, Fresh::Asked(at)) if asked(at) => None,
            (None, _) => Some(WHISPER.into()),
        };
        let (Some(model), Some(vocabulary)) = (model, vocabulary) else {
            tx.wake_after_key(Wake::MicSettings.into(), Duration::from_millis(250));
            return false;
        };
        let files: Vec<String> = match self.changes.of(&target) {
            (Some(diff), _) => diff.files.iter().map(|f| f.path.clone()).collect(),
            _ => vec![],
        };
        let mic = &mut self.mic;
        let terms = mic.terms(&target, &files, vocabulary);
        let id = mic.id();
        let Some((_, pcm)) = mic.fence.next(id) else {
            return false;
        };
        mic.send(id, &Ask::Transcribe { pcm, terms, model })
    }

    /// The helper's answers: hello, the model's state, and text for a draft.
    fn mic_answers(&mut self) -> bool {
        let active_burst = self.burst_task_scope();
        let mut changed = false;
        loop {
            let Some(helper) = &self.mic.helper else {
                return changed;
            };
            let Ok((id, result)) = helper.answers.try_recv() else {
                return changed;
            };
            changed = true;
            let mic = &mut self.mic;
            let Some(id) = id else {
                // Only a helper that exited answers without an id.
                mic.helper_stopped();
                continue;
            };
            if mic.hello == Some(id) {
                mic.hello = None;
                mic.compatible = result.as_ref().is_ok_and(Helper::compatible);
                if !mic.compatible {
                    mic.helper = None;
                    mic.found = Some(Found::Unavailable(super::dictation::TOO_OLD));
                }
                continue;
            }
            if let Some((out, model)) = mic.state_out.clone()
                && out == id
            {
                mic.state_out = None;
                let state = match result {
                    Ok(state) => Model::parse(&state),
                    Err(why) => Some(Model::Error(why)),
                };
                // A download that fails says so, as the renderer's toast does.
                let failed = matches!(mic.model, Some((_, Model::Downloading { .. }, _)));
                mic.model = state.map(|s| (model, s, mic.now));
                if let (true, Some((_, Model::Error(why), _)), Some(target)) = (
                    failed,
                    &mic.model,
                    self.nav.open_target().filter(|target| {
                        target.worker.is_some()
                            || active_burst
                                .as_ref()
                                .is_some_and(|(scope, _)| scope == *target)
                    }),
                ) {
                    mic.notice = Some(Notice {
                        target: target.clone(),
                        title: "Speech model",
                        why: why.clone(),
                    });
                }
                continue;
            }
            if self.voice_answer(id, &result) {
                continue;
            }
            let mic = &mut self.mic;
            let text = result.map(|ok| ok["text"].as_str().unwrap_or_default().to_owned());
            match mic.fence.answer(id, text) {
                Some((target, Ok(text))) => {
                    let draft = if target.worker.is_none() {
                        if mic.burst_scope.as_ref() != active_burst.as_ref()
                            || mic
                                .burst_scope
                                .as_ref()
                                .is_none_or(|(scope, _)| scope != &target)
                        {
                            continue;
                        }
                        let Some(draft) = self.dashboard.burst_drafts.get_mut(&target) else {
                            continue;
                        };
                        draft
                    } else {
                        self.drafts.entry(target).or_default()
                    };
                    let (a, b) = draft.range();
                    let (value, caret) = insert_dictated(&draft.text, a, b, &text);
                    if value != draft.text {
                        let tail = draft.text.len() - b;
                        draft.insert(&value[a..value.len() - tail]);
                        draft.set_selection(caret, caret);
                    }
                }
                Some((target, Err(why))) => {
                    if target.worker.is_none()
                        && (mic.burst_scope.as_ref() != active_burst.as_ref()
                            || mic
                                .burst_scope
                                .as_ref()
                                .is_none_or(|(scope, _)| scope != &target))
                    {
                        continue;
                    }
                    mic.notice = Some(Notice {
                        target,
                        title: "Dictation failed",
                        why,
                    });
                    // The model may have gone (deleted, or Ollama stopped): ask again.
                    mic.model = None;
                }
                None => {}
            }
        }
    }

    /// Settings replies and Boards for the glossary, the selected model, and a saved setting
    /// read again.
    pub(crate) fn mic_update(&mut self, update: &Update) {
        self.voice_update(update);
        let mic = &mut self.mic;
        match update {
            // This Mac's global settings: the selected model. A host that cannot say leaves
            // Whisper, as the desktop's `dictationSelection`; a write that may not have landed
            // is read again.
            Update::Config {
                host,
                session,
                reply,
                ..
            } if host == "local" && session.is_empty() => match reply {
                Reply::Global(rows) => {
                    mic.selection = Some(model_of(rows));
                    mic.fresh = Fresh::Current;
                }
                Reply::Written(rows) if rows.iter().any(|r| r.key == MODEL_KEY) => {
                    mic.selection = Some(model_of(rows));
                }
                Reply::Refused {
                    call: Call::Global, ..
                } => {
                    mic.selection = Some(WHISPER.into());
                    mic.fresh = Fresh::Current;
                }
                Reply::Lost {
                    call: Call::HarnessSettings { .. } | Call::SetupSkills { .. },
                } => {}
                Reply::Lost { .. } => mic.fresh = Fresh::Stale,
                _ => {}
            },
            Update::Workers {
                host,
                session,
                rows,
            } => {
                mic.boards
                    .insert((host.clone(), session.clone()), rows.board.clone());
            }
            Update::Config {
                host,
                session,
                reply,
                ..
            } => {
                let key = (host.clone(), session.clone());
                let read = match reply {
                    Reply::Settings(rows) => vocabulary_of(rows),
                    // A host that cannot say: the defaults, as the desktop's glossary leaves
                    // out a part that fails.
                    Reply::Refused {
                        call: Call::Settings,
                        ..
                    }
                    | Reply::Lost {
                        call: Call::Settings,
                    } => vocabulary_of(&[]),
                    _ => return,
                };
                if mic.settings.contains_key(&key) {
                    mic.settings.insert(key, read);
                }
            }
            Update::ConfigChanged { host } => {
                mic.settings.retain(|(h, _), _| h != host);
                // Kept while it is read again, so the mic and Voice do not flicker.
                if host == "local" {
                    mic.fresh = Fresh::Stale;
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_answer_belongs_to_the_current_ask() {
        let mut mic = Mic {
            permission_generation: 7,
            ..Mic::default()
        };
        *mic.answer.lock().unwrap() = Some((6, MicPermission::Denied));
        assert_eq!(mic.take_permission_answer(), None);
        *mic.answer.lock().unwrap() = Some((7, MicPermission::Denied));
        assert_eq!(mic.take_permission_answer(), Some(MicPermission::Denied));
        mic.cancel();
        *mic.answer.lock().unwrap() = Some((7, MicPermission::Granted));
        assert_eq!(mic.take_permission_answer(), None);
    }
}
