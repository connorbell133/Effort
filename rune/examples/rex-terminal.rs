#![forbid(unsafe_code)]

//! Terminal decision harness. Uses the same window and semantic tree in headless and native runs.
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{Receiver, SyncSender, TryRecvError, sync_channel};
use std::thread;

use rune::{AppSpec, Color, Cx, Drag, El, Key, KeyEvent, Phase, Tx, Waker, col, row, text};
use serde_json::{Value, json};

const CELL: [f32; 2] = [7.827, 16.0]; // 13pt Menlo advance, 16pt line height.
const XS: rune::tok::TextStyle = rune::tok::TextStyle::new(12.0, 400.0).lh(16.0);
const BRIDGE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/scripts/terminal/bridge.mjs");

struct Target {
    host: String,
    effort: String,
    session: String,
    block: String,
    name: String,
}

impl Target {
    fn from_env() -> Option<Self> {
        let get = |field| std::env::var(field).ok().filter(|s| !s.is_empty());
        Some(Self {
            host: get("RUNE_TERMINAL_HOST").unwrap_or_else(|| "local".into()),
            effort: get("RUNE_TERMINAL_EFFORT")?,
            session: get("RUNE_TERMINAL_SESSION")?,
            block: get("RUNE_TERMINAL_BLOCK")?,
            name: get("RUNE_TERMINAL_NAME").unwrap_or_else(|| "Rex worker".into()),
        })
    }

    fn key(&self, purpose: &str) -> String {
        format!("{purpose}:{}:{}:{}", self.host, self.session, self.block)
    }
}

struct Link {
    process: Child,
    input: SyncSender<Value>,
    output: Receiver<Value>,
}

impl Link {
    fn start(target: &Target, wake: Waker) -> std::io::Result<Self> {
        let mut process = Command::new("node")
            .args([
                BRIDGE,
                &target.host,
                &target.effort,
                &target.session,
                &target.block,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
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
            process,
            input,
            output,
        })
    }
}

impl Drop for Link {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

struct Terminal {
    target: Option<Target>,
    wake: Option<Waker>,
    link: Option<Link>,
    frame: Option<Value>,
    status: String,
    shown: bool,
    focus_on_open: bool,
    focused: bool,
    window_focused: bool,
    bounds: [f32; 2],
    sent_grid: Option<[u16; 2]>,
    scroll_pixels: f32,
}

impl Terminal {
    fn new() -> Self {
        Self {
            target: Target::from_env(),
            wake: None,
            link: None,
            frame: None,
            status: String::new(),
            shown: false,
            focus_on_open: false,
            focused: false,
            window_focused: true,
            bounds: [0.0; 2],
            sent_grid: None,
            scroll_pixels: 0.0,
        }
    }

    fn key(&self, purpose: &str) -> String {
        self.target
            .as_ref()
            .map_or_else(|| purpose.into(), |t| t.key(purpose))
    }

    fn open(&mut self, explicit: bool) {
        self.close();
        self.shown = true;
        self.focus_on_open = explicit;
        let Some(target) = &self.target else {
            self.status = "Choose a disposable Rex worker in the launch environment.".into();
            return;
        };
        if target.host != "local" {
            self.status = "Use capture and navigation in Effort for a remote worker.".into();
            return;
        }
        if let Some(wake) = self.wake.clone() {
            match Link::start(target, wake) {
                Ok(link) => {
                    self.link = Some(link);
                    self.status = "Connecting to Rex…".into();
                }
                Err(error) => self.status = error.to_string(),
            }
        }
    }

    fn close(&mut self) {
        self.link = None;
        self.frame = None;
        self.shown = false;
        self.focused = false;
        self.sent_grid = None;
        self.scroll_pixels = 0.0;
    }

    fn send(&mut self, command: Value) {
        if let Some(link) = &self.link
            && link.input.try_send(command).is_err()
        {
            self.fail("The prototype could not deliver terminal input. Open Terminal again.");
        }
    }

    fn fail(&mut self, status: &str) {
        self.close();
        self.shown = true;
        self.status = status.into();
    }

    fn poll(&mut self, _: f64, tx: &mut Tx) -> bool {
        let mut changed = false;
        while let Some(link) = &self.link {
            let event = match link.output.try_recv() {
                Ok(value) => value,
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    changed = true;
                    self.fail("Disconnected from Rex. Open Terminal again.");
                    break;
                }
            };
            changed = true;
            match event["kind"].as_str() {
                Some("frame") => {
                    self.frame = Some(event);
                    if std::mem::take(&mut self.focus_on_open)
                        && self.window_focused
                        && tx
                            .focused()
                            .is_none_or(|key| key == self.key("terminal-toggle"))
                    {
                        tx.focus_when_shown(self.key("terminal-input"), true);
                    }
                }
                Some("error") => self.fail(event["message"].as_str().unwrap_or("Terminal error.")),
                Some("copy") if self.focused => {
                    if let Some(selected) = event["text"].as_str().filter(|s| !s.is_empty()) {
                        tx.copy(selected.to_owned());
                    }
                }
                _ => {}
            }
        }
        let focused = self.frame.is_some()
            && self.window_focused
            && tx.focused() == Some(&self.key("terminal-input"));
        if self.focused != focused {
            self.focused = focused;
            self.send(json!({ "type": "focus", "focused": focused }));
            self.sent_grid = None;
            self.fit();
            changed = true;
        }
        changed
    }

    fn fit(&mut self) {
        if !self.focused || self.bounds.iter().any(|&n| n <= 0.0) {
            return;
        }
        let grid = [
            fit_cells(self.bounds[0], CELL[0]),
            fit_cells(self.bounds[1], CELL[1]),
        ];
        if self.sent_grid != Some(grid) {
            self.sent_grid = Some(grid);
            self.send(json!({"type": "resize", "cols": grid[0], "rows": grid[1]}));
        }
    }

    fn on_key(&mut self, event: &KeyEvent, tx: &mut Tx) -> bool {
        if self.frame.is_none()
            || !self.window_focused
            || tx.focused() != Some(&self.key("terminal-input"))
        {
            return false;
        }
        if event.key == Key::Tab && event.mods.shift {
            tx.focus(self.key("terminal-toggle"), true);
            return true;
        }
        if event.is_command('c') {
            self.send(json!({ "type": "copy" }));
            return true;
        }
        if event.is_command('v') {
            // Clipboard completion is asynchronous, including under Rune's native automation.
            let pid = self.link.as_ref().map(|link| link.process.id());
            tx.read_clipboard(move |s: &mut Self, clipboard, tx| {
                if s.link.as_ref().map(|link| link.process.id()) == pid
                    && s.window_focused
                    && tx.focused() == Some(&s.key("terminal-input"))
                    && !clipboard.text().is_empty()
                    && clipboard.text().len() <= 1 << 20
                {
                    s.send(json!({ "type": "paste", "data": clipboard.text() }));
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
            Key::Text(value) if !mods.ctrl && !mods.cmd => {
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
            _ => return false,
        };
        self.send(json!({ "type": "key", "data": { "code": code, "modifiers": modifiers } }));
        true
    }
}

fn fit_cells(size: f32, advance: f32) -> u16 {
    (size / advance).floor().clamp(1.0, 300.0) as u16
}

fn rgb(value: u64) -> Color {
    Color::srgb(value as u32)
}

fn integer(object: &Value, key: &str) -> u64 {
    object[key].as_u64().unwrap_or_default()
}

fn control(label: &str, id: String, description: &str, pressed: bool) -> El {
    row()
        .key(id)
        .role("tab")
        .label(label)
        .description(description)
        .checked(pressed)
        .focusable(true)
        .h(28.0)
        .px(10.0)
        .center()
        .radius(6.0)
        .fill(rgb(if pressed { 0x394352 } else { 0x282b30 }))
        .focus_ring(2.0, 1.0, rgb(0x7fafff))
        .child(
            text(label.to_owned())
                .font(XS)
                .color(rgb(0xe4e4e7))
                .a11y_hidden(),
        )
}

fn grid(s: &Terminal, frame: &Value) -> El {
    let columns = integer(frame, "cols") as f32;
    let rows = integer(frame, "rows") as f32;
    let [w, h] = s.bounds;
    let scale = (w / (columns * CELL[0]))
        .min(h / (rows * CELL[1]))
        .clamp(0.1, 1.0);
    let [cw, ch] = CELL.map(|v| v * scale);
    let mut tile = col().key(s.key("terminal-input")).role("terminal").label("Terminal input")
        .description("Type to the verified Rex worker. Drag to select terminal text. Shift+Tab returns to controls.")
        .size(columns * cw, rows * ch).fill(rgb(integer(frame, "background")))
        .focusable(true).focus_ring(2.0, 0.0, rgb(0x7fafff))
        .on_key_preview(Terminal::on_key)
        .on_drag(move |s: &mut Terminal, drag: &mut Drag, tx: &mut Tx| {
            if drag.phase == Phase::Down { tx.focus(s.key("terminal-input"), false); }
            let action = match drag.phase { Phase::Down => "press", Phase::Move => "motion", Phase::Up => "release" };
            s.send(json!({ "type": "pointer", "data": { "action": action,
                "x": (drag.x / cw).clamp(0.0, columns - 0.001), "y": (drag.y / ch).clamp(0.0, rows - 0.001),
                "anyButtonPressed": drag.phase != Phase::Up } }));
        })
        .on_wheel(|s: &mut Terminal, ev, _| {
            s.scroll_pixels += ev.dy;
            let lines = (s.scroll_pixels / CELL[1]).trunc() as i32;
            if lines != 0 {
                s.scroll_pixels -= lines as f32 * CELL[1];
                s.send(json!({ "type": "scroll", "lines": lines }));
            }
            true
        });
    let font = |bold| {
        rune::tok::TextStyle::new(13.0 * scale, if bold { 700.0 } else { 400.0 })
            .lh(ch)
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

fn view(s: &Terminal, _: &mut Cx<Terminal>) -> El {
    let bar = row()
        .key(s.key("conversation-view"))
        .role("tablist")
        .label("Conversation view")
        .focus_group()
        .no_focus_follows()
        .h(44.0)
        .px(8.0)
        .gap(4.0)
        .items_center()
        .child(
            control(
                "Chat",
                s.key("terminal-chat"),
                "Show the chat surface and close the terminal stream.",
                !s.shown,
            )
            .on_press(|s: &mut Terminal, tx: &mut Tx| {
                s.close();
                tx.focus(s.key("terminal-chat"), true);
            }),
        )
        .child(
            control(
                "Terminal",
                s.key("terminal-toggle"),
                "Open and focus the verified local worker terminal.",
                s.shown,
            )
            .on_press(|s: &mut Terminal, tx: &mut Tx| {
                if s.frame.is_some() {
                    tx.focus(s.key("terminal-input"), true);
                } else {
                    tx.focus(s.key("terminal-toggle"), true);
                    s.open(true);
                }
            }),
        );
    let mut surface = col()
        .key(s.key("terminal-surface"))
        .role("region")
        .label("Rex terminal")
        .mx(8.0)
        .my(8.0)
        .grow(1.0)
        .radius(8.0)
        .fill(rgb(0x1d1f21));
    if s.shown {
        let status = s
            .frame
            .as_ref()
            .and(s.target.as_ref())
            .map_or(s.status.as_str(), |t| t.name.as_str());
        let header = row()
            .h(32.0)
            .px(12.0)
            .items_center()
            .child(
                text(status.to_owned())
                    .key(s.key("terminal-status"))
                    .role("status")
                    .font(XS)
                    .color(rgb(0xd4d4d8)),
            )
            .child(row().grow(1.0));
        surface = surface.child(if s.frame.is_some() {
            header.child(
                text("Shift + Tab to controls")
                    .font(XS)
                    .color(rgb(0xd4d4d8)),
            )
        } else {
            header
        });
        surface = surface.child(
            col()
                .grow(1.0)
                .on_layout_tx(|s: &mut Terminal, bounds, _| {
                    s.bounds = [bounds[2], bounds[3]];
                    s.fit();
                })
                .children(s.frame.as_ref().map(|frame| grid(s, frame))),
        );
    } else {
        surface = surface.label("Chat").child(
            text("Terminal prototype")
                .font(XS)
                .color(rgb(0xd4d4d8))
                .mx(12.0)
                .my(12.0),
        );
    }
    col()
        .w_full()
        .h_full()
        .fill(rgb(0x151719))
        .child(bar)
        .child(surface)
        .on_window_focus(|s: &mut Terminal, focused, tx| {
            s.window_focused = focused;
            tx.request_poll();
        })
}

fn main() {
    let spec = AppSpec {
        setup: Some(|state: &mut Terminal, wake| {
            state.wake = Some(wake);
            if std::env::var("RUNE_TERMINAL_RESTORE").as_deref() == Ok("1") {
                state.open(false);
            }
        }),
        poll: Some(Terminal::poll),
        ..AppSpec::new(
            "Rex terminal prototype",
            (960.0, 600.0),
            Terminal::new,
            view,
        )
    };
    rune::App::new(spec)
        .font_smoothing(rune::FontSmoothing::Off)
        .run();
}

#[cfg(test)]
mod tests {
    use super::*;
    use rune::{Env, Runtime};

    #[test]
    fn fitted_grid_does_not_round_into_a_partial_cell() {
        assert_eq!(fit_cells(CELL[0] * 79.99, CELL[0]), 79);
        assert_eq!(fit_cells(CELL[1] * 24.0, CELL[1]), 24);
        assert_eq!(fit_cells(0.0, CELL[0]), 1);
    }

    #[test]
    fn restored_cells_start_at_the_top_left_and_advance_down_the_grid() {
        let mut state = Terminal::new();
        state.bounds = [546.0, 498.0];
        state.frame = Some(json!({
            "cols": 68, "rows": 30, "background": 0x1d1f21,
            "lines": [
                {"y": 0, "text": "Rex full-screen fixture", "runs": []},
                {"y": 1, "text": "Copy target: Rune 雪", "runs": [
                    {"x": 18, "width": 2, "text": "雪", "fg": 0xffffff, "bg": 0x1d1f21}
                ]},
                {"y": 29, "text": "BOTTOM", "runs": []}
            ]
        }));
        let mut runtime = Runtime::new(
            state,
            |s, _| grid(s, s.frame.as_ref().unwrap()),
            (546.0, 498.0),
            Env::new(true, 2.0),
        );
        runtime.frame(0.0);
        let elements = runtime.elements();
        for index in [0, 1, 29] {
            let key = format!("terminal-row-{index}");
            let row = elements
                .iter()
                .find(|e| e.key.as_deref() == Some(&key))
                .unwrap();
            assert_eq!(
                [row.rect[0], row.rect[1], row.rect[3]],
                [0.0, index as f32 * CELL[1], CELL[1]],
                "{key}"
            );
        }
        let wide = elements
            .iter()
            .find(|e| e.text.as_deref() == Some("雪"))
            .unwrap();
        assert!((wide.rect[0] - 18.0 * CELL[0]).abs() < 0.1, "{wide:?}");
        assert_eq!(wide.rect[1], CELL[1]);
    }

    #[test]
    fn restoration_keeps_focus_and_explicit_entry_focuses_the_grid() {
        let target = Target {
            host: "local".into(),
            effort: "Proof".into(),
            session: "session:fixture".into(),
            block: "block:fixture".into(),
            name: "Fixture".into(),
        };
        let toggle = target.key("terminal-toggle");
        let chat = target.key("terminal-chat");
        let input = target.key("terminal-input");
        let mut state = Terminal::new();
        state.target = Some(target);
        state.open(false);
        let restored_frame = json!({
            "cols": 80, "rows": 24, "background": 0x1d1f21,
            "lines": [{"y": 0, "text": "雪 READY", "runs": []}]
        });
        state.frame = Some(restored_frame.clone());
        let size = (960.0, 600.0);
        let mut runtime = Runtime::new(state, view, size, Env::new(true, 1.0));
        runtime.frame(0.0);
        fn find<'a>(node: &'a Value, key: &str) -> Option<&'a Value> {
            if node["key"] == key {
                return Some(node);
            }
            node["children"]
                .as_array()?
                .iter()
                .find_map(|node| find(node, key))
        }
        fn has(node: &Value, field: &str, value: &str) -> bool {
            node[field]
                .as_array()
                .is_some_and(|items| items.contains(&json!(value)))
        }
        fn key(runtime: &mut Runtime<Terminal>, key: Key, mods: rune::Mods) {
            runtime.key(KeyEvent { key, mods });
            runtime.frame(0.0);
        }
        fn assert_focused(runtime: &Runtime<Terminal>, key: &str) {
            assert!(
                has(
                    find(&runtime.accessibility_json(), key).unwrap(),
                    "states",
                    "focused"
                ),
                "{key} should have keyboard focus"
            );
        }
        let tree = runtime.accessibility_json();
        let chat_tab = find(&tree, &chat).unwrap();
        let terminal_tab = find(&tree, &toggle).unwrap();
        for tab in [chat_tab, terminal_tab] {
            assert_eq!(tab["role"], "tab");
            assert!(tab["description"].as_str().is_some_and(|s| !s.is_empty()));
            assert!(
                has(tab, "actions", "click") && has(tab, "actions", "focus"),
                "{tab}"
            );
            assert!(!has(tab, "states", "focused"));
        }
        assert!(!has(chat_tab, "states", "selected"));
        assert!(has(terminal_tab, "states", "selected"));
        let grid = find(&tree, &input).expect("semantic terminal input");
        assert_eq!(grid["role"], "terminal");
        assert_eq!(grid["name"], "Terminal input");
        assert!(grid["description"].as_str().unwrap().contains("Shift+Tab"));
        assert_eq!(grid["actions"], json!(["focus"]));
        assert!(!has(grid, "states", "focused"));

        key(&mut runtime, Key::Tab, rune::Mods::NONE);
        assert_focused(&runtime, &chat);
        assert!(has(
            find(&runtime.accessibility_json(), &toggle).unwrap(),
            "states",
            "selected"
        ));
        key(&mut runtime, Key::Right, rune::Mods::NONE);
        assert_focused(&runtime, &toggle);
        key(&mut runtime, Key::Enter, rune::Mods::NONE);
        assert_focused(&runtime, &input);
        key(&mut runtime, Key::Tab, rune::Mods::SHIFT);
        assert_focused(&runtime, &toggle);

        key(&mut runtime, Key::Left, rune::Mods::NONE);
        key(&mut runtime, Key::Enter, rune::Mods::NONE);
        let tree = runtime.accessibility_json();
        let chat_tab = find(&tree, &chat).unwrap();
        assert!(has(chat_tab, "states", "selected") && has(chat_tab, "states", "focused"));
        assert!(!has(find(&tree, &toggle).unwrap(), "states", "selected"));
        assert!(find(&tree, &input).is_none());

        runtime.update(|state, _| {
            state.open(false);
            state.frame = Some(restored_frame);
        });
        runtime.frame(0.0);
        assert_focused(&runtime, &chat);
        assert!(has(
            find(&runtime.accessibility_json(), &toggle).unwrap(),
            "states",
            "selected"
        ));
    }
}
