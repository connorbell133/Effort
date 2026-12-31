//! A Rex worker's live terminal: one helper process per open, bound to one exact host, effort and
//! block, and the Ghostty cell grid it paints. The window's Worker view and the `rex-terminal`
//! example (`#[path]`) share this file, so the standalone evidence runs the code the app ships.
//!
//! Every open starts `scripts/terminal/bridge.mjs` with a fresh token. The owner verifies the
//! target before the helper opens Rex's stream, and Rune takes nothing until `ready` names the same
//! host, effort and block. Commands, frames and clipboard events carry the token, so a retired
//! helper's late events are dropped. Closing, switching workers or a failure kills the helper and
//! its queued input; nothing is opened again or replayed by itself.

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{Receiver, SyncSender, TryRecvError, sync_channel};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

use rune::{Color, Drag, El, Key, KeyEvent, Phase, Tx, Waker, col, row, text};
use serde_json::{Value, json};

const ADVANCE: f32 = 7.827; // 13pt Menlo advance.
const LINE: f32 = 16.25; // 13pt × Gespenst's default 1.25 line height.

/// The Electron baseline's cell: Gespenst rounds the advance and line height to whole device pixels.
/// Paint and resize both use it, so Rune asks Rex for the grid Electron asks for at the same viewport.
pub fn fitted_cell(scale: f32) -> [f32; 2] {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    [ADVANCE, LINE].map(|v| (v * scale).round().max(1.0) / scale)
}

pub fn fit_cells(size: f32, advance: f32) -> u16 {
    (size / advance).floor().clamp(1.0, 300.0) as u16
}

/// The exact worker an attachment is for. `session` is the Rex session when the caller knows it;
/// empty lets the owner resolve the effort's own and the helper pins it for that attachment.
/// `keys` is the accessibility key suffix the embedder derives from its own stable IDs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Binding {
    pub host: String,
    pub effort: String,
    pub session: String,
    pub block: String,
    pub name: String,
    pub keys: String,
}

impl Binding {
    pub fn key(&self, purpose: &str) -> String {
        format!("{purpose}{}", self.keys)
    }

    fn matches(&self, ready: &Value) -> bool {
        let session = ready["session"].as_str().unwrap_or_default();
        ready["host"] == self.host.as_str()
            && ready["effort"] == self.effort.as_str()
            && ready["block"] == self.block.as_str()
            && session.starts_with("session:")
            && (self.session.is_empty() || session == self.session)
    }
}

/// How to start the helper: its runtime and script, and the owner it must reach. `owner` is the
/// argv the window's own engine relay uses; without one the helper reads the stage's environment.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Helper {
    pub argv: Vec<String>,
    pub owner: Option<Vec<String>>,
}

pub struct Link {
    process: Option<Child>,
    token: String,
    binding: Binding,
    verified: bool,
    input: SyncSender<Value>,
    output: Receiver<Value>,
}

impl Link {
    fn start(
        helper: &Helper,
        binding: &Binding,
        token: String,
        wake: Waker,
    ) -> std::io::Result<Self> {
        let (program, args) = helper
            .argv
            .split_first()
            .ok_or_else(|| std::io::Error::other("No terminal helper."))?;
        let mut command = Command::new(program);
        command
            .args(args)
            .args([
                &binding.host,
                &binding.effort,
                &binding.session,
                &binding.block,
                &token,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        if let Some(owner) = &helper.owner {
            command.env("RUNE_TERMINAL_OWNER", serde_json::to_string(owner)?);
        }
        let mut process = command.spawn()?;
        let mut stdin = process.stdin.take().expect("piped stdin");
        let stdout = process.stdout.take().expect("piped stdout");
        let (input, commands) = sync_channel::<Value>(32);
        let (events, output) = sync_channel(4);
        thread::spawn(move || {
            for command in commands {
                if writeln!(stdin, "{command}").is_err() {
                    break;
                }
            }
        });
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else {
                    break;
                };
                let Ok(event) = serde_json::from_str(&line) else {
                    break;
                };
                if events.send(event).is_err() {
                    return;
                }
                wake();
            }
            drop(events);
            wake();
        });
        Ok(Self {
            process: Some(process),
            token,
            binding: binding.clone(),
            verified: false,
            input,
            output,
        })
    }
}

impl Drop for Link {
    fn drop(&mut self) {
        if let Some(mut process) = self.process.take() {
            let _ = process.kill();
            thread::spawn(move || {
                let _ = process.wait();
            });
        }
    }
}

/// What owns a [`Terminal`]: the grid's handlers reach it through this.
pub trait Embed: 'static {
    fn terminal(&mut self) -> &mut Terminal;
}

pub struct Terminal {
    /// The worker the next open attaches to.
    pub binding: Option<Binding>,
    /// The key purpose of the control that opens the terminal: Shift+Tab returns there.
    toggle: &'static str,
    pub helper: Option<Helper>,
    pub wake: Option<Waker>,
    link: Option<Link>,
    next_open: u64,
    token_prefix: String,
    pub frame: Option<Value>,
    /// Why there is no frame: connecting, or the failure that ended the attachment.
    pub status: String,
    /// The last failure, which a Reconnect answers. Cleared by the next open.
    pub failed: bool,
    pub shown: bool,
    focus_on_open: bool,
    focused: bool,
    pub window_focused: bool,
    pub bounds: [f32; 2],
    sent_grid: Option<[u16; 2]>,
    scroll_pixels: f32,
    pub cell: [f32; 2],
}

impl Terminal {
    pub fn new(toggle: &'static str) -> Self {
        Self {
            binding: None,
            toggle,
            helper: None,
            wake: None,
            link: None,
            next_open: 0,
            token_prefix: format!(
                "{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            ),
            frame: None,
            status: String::new(),
            failed: false,
            shown: false,
            focus_on_open: false,
            focused: false,
            window_focused: true,
            bounds: [0.0; 2],
            sent_grid: None,
            scroll_pixels: 0.0,
            cell: fitted_cell(1.0),
        }
    }

    pub fn key(&self, purpose: &str) -> String {
        self.binding
            .as_ref()
            .map_or_else(|| purpose.into(), |b| b.key(purpose))
    }

    /// Starts a fresh attachment to [`Terminal::binding`], retiring any other. `explicit` moves
    /// keyboard focus into the grid once it shows; a restored view leaves focus where it is.
    pub fn open(&mut self, explicit: bool) {
        self.close();
        self.shown = true;
        self.focus_on_open = explicit;
        let Some(binding) = &self.binding else {
            self.status = "Choose a disposable Rex worker in the launch environment.".into();
            return;
        };
        if binding.host != "local" {
            self.status = "Use capture and navigation in Effort for a remote worker.".into();
            return;
        }
        let (Some(helper), Some(wake)) = (&self.helper, self.wake.clone()) else {
            self.status = "This app cannot attach to Rex terminals.".into();
            self.failed = true;
            return;
        };
        self.next_open += 1;
        let token = format!("{}-{}", self.token_prefix, self.next_open);
        match Link::start(helper, binding, token, wake) {
            Ok(link) => {
                self.link = Some(link);
                self.status = "Connecting to Rex…".into();
            }
            Err(error) => {
                self.status = error.to_string();
                self.failed = true;
            }
        }
    }

    /// Retires the attachment and its queued input. Nothing is reopened by itself.
    pub fn close(&mut self) {
        self.link = None;
        self.frame = None;
        self.shown = false;
        self.failed = false;
        self.focused = false;
        self.sent_grid = None;
        self.scroll_pixels = 0.0;
    }

    pub fn token(&self) -> Option<&str> {
        self.link.as_ref().map(|link| link.token.as_str())
    }

    /// Whether the verified attachment shows its grid.
    pub fn attached(&self) -> bool {
        self.link.as_ref().is_some_and(|l| l.verified) && self.frame.is_some()
    }

    /// Moves keyboard focus into the grid once the attachment that is connecting shows it.
    pub fn focus_when_ready(&mut self) {
        self.focus_on_open = true;
    }

    pub fn send(&mut self, mut command: Value) {
        if let Some(link) = &self.link
            && link.verified
            && self.frame.is_some()
        {
            command["token"] = json!(link.token);
            if link.input.try_send(command).is_err() {
                self.fail("Terminal command buffer is full or disconnected. Open Terminal again to resync.");
            }
        }
    }

    pub fn fail(&mut self, status: &str) {
        self.close();
        self.shown = true;
        self.failed = true;
        self.status = status.into();
    }

    pub fn receive(&mut self, event: Value, tx: &mut Tx) -> bool {
        let Some(link) = self.link.as_mut() else {
            return false;
        };
        if event["token"] != link.token {
            return false;
        }
        match event["kind"].as_str() {
            Some("ready") => {
                if link.binding.matches(&event) {
                    link.verified = true;
                } else {
                    self.fail("The Rex attachment did not match this worker. Open Terminal again.");
                }
            }
            Some("frame") if link.verified => {
                self.frame = Some(event);
                if std::mem::take(&mut self.focus_on_open)
                    && self.window_focused
                    // A fast helper can deliver its first verified frame in the same
                    // turn as Reconnect, before the handler's focus request to the
                    // Terminal toggle commits. The old Reconnect control is still
                    // focused then. Other controls still cancel the focus handoff.
                    && tx.focused().is_none_or(|key| {
                        key == self.key(self.toggle) || key == self.key("terminal-reconnect")
                    })
                {
                    tx.focus_when_shown(self.key("terminal-input"), true);
                }
            }
            Some("error") => self.fail(event["message"].as_str().unwrap_or("Terminal error.")),
            Some("copy") if link.verified && self.focused => {
                if let Some(selected) = event["text"].as_str().filter(|s| !s.is_empty()) {
                    tx.copy(selected.to_owned());
                }
            }
            _ => return false,
        }
        true
    }

    pub fn poll(&mut self, tx: &mut Tx) -> bool {
        let mut changed = false;
        while let Some(link) = &self.link {
            match link.output.try_recv() {
                Ok(event) => changed |= self.receive(event, tx),
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    changed = true;
                    self.fail("Disconnected from Rex. Open Terminal again to resync.");
                    break;
                }
            }
        }
        self.sync_focus(tx) | changed
    }

    fn sync_focus(&mut self, tx: &Tx) -> bool {
        let focused = self.frame.is_some()
            && self.window_focused
            && tx.focused() == Some(&self.key("terminal-input"));
        if self.focused == focused {
            return false;
        }
        self.focused = focused;
        self.send(json!({ "type": "focus", "focused": focused }));
        self.sent_grid = None;
        self.fit();
        true
    }

    fn fit(&mut self) {
        if !self.focused || self.bounds.iter().any(|&n| n <= 0.0) {
            return;
        }
        let grid = [
            fit_cells(self.bounds[0], self.cell[0]),
            fit_cells(self.bounds[1], self.cell[1]),
        ];
        if self.sent_grid != Some(grid) {
            self.sent_grid = Some(grid);
            self.send(json!({"type": "resize", "cols": grid[0], "rows": grid[1]}));
        }
    }

    fn on_key<S: Embed>(&mut self, event: &KeyEvent, tx: &mut Tx) -> bool {
        if self.frame.is_none()
            || !self.window_focused
            || tx.focused() != Some(&self.key("terminal-input"))
        {
            return false;
        }
        if event.key == Key::Tab && event.mods.shift {
            tx.focus(self.key(self.toggle), true);
            return true;
        }
        self.sync_focus(tx);
        if event.is_command('c') {
            self.send(json!({ "type": "copy" }));
            return true;
        }
        if event.is_command('v') {
            // Clipboard completion is asynchronous: the paste goes only to the attachment, and
            // the focused grid, that asked for it.
            let token = self.token().map(str::to_owned);
            tx.read_clipboard(move |s: &mut S, clipboard, tx| {
                let t = s.terminal();
                if token.is_some()
                    && t.token() == token.as_deref()
                    && t.frame.is_some()
                    && t.window_focused
                    && tx.focused() == Some(&t.key("terminal-input"))
                    && !clipboard.text().is_empty()
                    && clipboard.text().len() <= 1 << 20
                {
                    t.send(json!({ "type": "paste", "data": clipboard.text() }));
                }
            });
            return true;
        }
        let mods = event.mods;
        let modifiers =
            u8::from(mods.shift) | (u8::from(mods.ctrl) << 1) | (u8::from(mods.alt) << 2);
        let code = match &event.key {
            Key::Text(value)
                if mods.ctrl
                    && !mods.cmd
                    && value.len() == 1
                    && value.as_bytes()[0].is_ascii_alphabetic() =>
            {
                format!("Key{}", value.to_ascii_uppercase())
            }
            Key::Text(value) if !mods.ctrl && !mods.cmd && value.len() <= 1 << 20 => {
                self.send(json!({ "type": "text", "data": value }));
                return true;
            }
            Key::Enter => "Enter".into(),
            Key::Escape => "Escape".into(),
            Key::Backspace => "Backspace".into(),
            Key::Tab => "Tab".into(),
            Key::Up => "ArrowUp".into(),
            Key::Down => "ArrowDown".into(),
            Key::Left => "ArrowLeft".into(),
            Key::Right => "ArrowRight".into(),
            Key::Home => "Home".into(),
            Key::End => "End".into(),
            Key::PageUp => "PageUp".into(),
            Key::PageDown => "PageDown".into(),
            Key::Insert => "Insert".into(),
            Key::Delete => "Delete".into(),
            _ => return false,
        };
        self.send(json!({ "type": "key", "data": { "code": code, "modifiers": modifiers } }));
        true
    }

    /// Mounts an attachment with no helper behind it, for tests that drive its events.
    #[cfg(test)]
    #[allow(dead_code)] // the `rex-terminal` example's tests
    pub fn mount(&mut self, token: &str) -> Receiver<Value> {
        let (input, commands) = sync_channel(8);
        let (_, output) = sync_channel(4);
        self.link = Some(Link {
            process: None,
            token: token.into(),
            binding: self.binding.clone().expect("a binding to mount"),
            verified: false,
            input,
            output,
        });
        commands
    }
}

fn rgb(value: u64) -> Color {
    Color::srgb(value as u32)
}

fn integer(object: &Value, key: &str) -> u64 {
    object[key].as_u64().unwrap_or_default()
}

/// The area the grid fits into: its layout sets the cell for the window's scale and asks Rex
/// for the grid that fits, once the grid is focused.
pub fn viewport<S: Embed>(t: &Terminal) -> El {
    let token = t.token().map(str::to_owned);
    col()
        .grow(1.0)
        .min_h(0.0)
        .on_layout_tx(move |s: &mut S, bounds, tx| {
            let t = s.terminal();
            if t.token() != token.as_deref() {
                return;
            }
            t.cell = fitted_cell(tx.scale());
            t.bounds = [bounds[2], bounds[3]];
            t.fit();
        })
        .children(t.frame.as_ref().map(|frame| grid::<S>(t, frame)))
}

pub fn grid<S: Embed>(s: &Terminal, frame: &Value) -> El {
    let columns = integer(frame, "cols") as f32;
    let rows = integer(frame, "rows") as f32;
    let [w, h] = s.bounds;
    let scale = (w / (columns * s.cell[0]))
        .min(h / (rows * s.cell[1]))
        .clamp(0.1, 1.0);
    let [cw, ch] = s.cell.map(|v| v * scale);
    // Tracking places each glyph of an ASCII run on the fitted cell, as Gespenst fits each glyph to its cell.
    let tracking = (s.cell[0] - ADVANCE) * scale;
    let key_token = s.token().map(str::to_owned);
    let drag_token = key_token.clone();
    let wheel_token = key_token.clone();
    let name = s.binding.as_ref().map_or("the worker", |b| b.name.as_str());
    let mut tile = col().key(s.key("terminal-input")).role("terminal").label("Terminal input")
        .description(format!("Type to {name}'s verified Rex terminal on this host. Drag to select terminal text. Shift+Tab returns to controls."))
        .size(columns * cw, rows * ch).fill(rgb(integer(frame, "background")))
        .focusable(true).focus_ring(2.0, 0.0, rgb(0x7fafff))
        .on_key_preview(move |s: &mut S, event, tx| {
            let t = s.terminal();
            t.token() == key_token.as_deref() && t.on_key::<S>(event, tx)
        })
        .on_drag(move |s: &mut S, drag: &mut Drag, tx: &mut Tx| {
            let t = s.terminal();
            if t.token() != drag_token.as_deref() { return; }
            if drag.phase == Phase::Down { tx.focus(t.key("terminal-input"), false); }
            let action = match drag.phase { Phase::Down => "press", Phase::Move => "motion", Phase::Up => "release" };
            t.send(json!({ "type": "pointer", "data": { "action": action,
                "x": (drag.x / cw).clamp(0.0, columns - 0.001), "y": (drag.y / ch).clamp(0.0, rows - 0.001),
                "anyButtonPressed": drag.phase != Phase::Up } }));
        })
        .on_wheel(move |s: &mut S, ev, _| {
            let t = s.terminal();
            if t.token() != wheel_token.as_deref() { return false; }
            t.scroll_pixels += ev.dy;
            let lines = (t.scroll_pixels / t.cell[1]).trunc() as i32;
            if lines != 0 {
                t.scroll_pixels -= lines as f32 * t.cell[1];
                t.send(json!({ "type": "scroll", "lines": lines }));
            }
            true
        });
    let font = |bold| {
        rune::tok::TextStyle::new(13.0 * scale, if bold { 700.0 } else { 400.0 })
            .lh(ch)
            .tracking(tracking)
            .family(rune::tok::Family::Named("Menlo"))
    };
    if let Some(lines) = frame["lines"].as_array() {
        for line in lines {
            let y = integer(line, "y");
            let mut strip = row()
                .w(columns * cw)
                .h(ch)
                .pin(Some(0.0), Some(y as f32 * ch), None, None)
                .key(s.key(&format!("terminal-row-{y}")))
                .role("text")
                .label(line["text"].as_str().unwrap_or(""));
            if let Some(runs) = line["runs"].as_array() {
                for run in runs {
                    let x = integer(run, "x") as f32 * cw;
                    let width = integer(run, "width") as f32 * cw;
                    strip = strip.child(
                        row()
                            .size(width, ch)
                            .pin(Some(x), Some(0.0), None, None)
                            .fill(rgb(integer(run, "bg")))
                            .a11y_hidden()
                            .child(
                                text(run["text"].as_str().unwrap_or("").to_owned())
                                    .font(font(run["bold"].as_bool().unwrap_or_default()))
                                    .color(rgb(integer(run, "fg"))),
                            ),
                    );
                }
            }
            tile = tile.child(strip);
        }
    }
    if s.focused
        && let Some(cursor) = frame["cursor"].as_array()
    {
        let x = cursor[0].as_u64().unwrap_or_default() as f32 * cw;
        let y = cursor[1].as_u64().unwrap_or_default() as f32 * ch;
        tile = tile.child(
            row()
                .size(1.0, ch)
                .pin(Some(x), Some(y), None, None)
                .fill(rgb(cursor[2].as_u64().unwrap_or_default()))
                .a11y_hidden(),
        );
    }
    tile
}
