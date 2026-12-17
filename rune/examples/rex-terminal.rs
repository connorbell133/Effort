#![forbid(unsafe_code)]

//! Terminal decision harness. Uses the same window and semantic tree in headless and native runs.
use std::ops::{Deref, DerefMut};

use rune::{AppSpec, Color, Cx, El, Tx, col, row, text};

// The window's own terminal core, so this evidence runs the code the app ships.
#[allow(dead_code)]
#[path = "../src/terminal/core.rs"]
mod terminal;

use terminal::{Binding, Embed, Helper, Terminal as Core};

const XS: rune::tok::TextStyle = rune::tok::TextStyle::new(12.0, 400.0).lh(16.0);
const BRIDGE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/scripts/terminal/bridge.mjs");

#[derive(Clone)]
struct Target {
    host: String,
    effort: String,
    session: String,
    block: String,
    name: String,
}

impl Target {
    fn from_env(prefix: &str) -> Option<Self> {
        let get = |field| {
            std::env::var(format!("{prefix}{field}"))
                .ok()
                .filter(|s| !s.is_empty())
        };
        Some(Self {
            host: get("HOST").unwrap_or_else(|| "local".into()),
            effort: get("EFFORT")?,
            session: get("SESSION")?,
            block: get("BLOCK")?,
            name: get("NAME").unwrap_or_else(|| "Rex worker".into()),
        })
    }

    fn same_worker(&self, other: &Self) -> bool {
        self.host == other.host && self.session == other.session && self.block == other.block
    }

    fn key(&self, purpose: &str) -> String {
        format!("{purpose}:{}:{}:{}", self.host, self.session, self.block)
    }

    fn binding(&self) -> Binding {
        Binding {
            host: self.host.clone(),
            effort: self.effort.clone(),
            session: self.session.clone(),
            block: self.block.clone(),
            name: self.name.clone(),
            keys: self.key(""),
        }
    }
}

/// The proof window: the shared core plus the launch environment's targets.
struct Terminal {
    core: Core,
    target: Option<Target>,
    proof_workers: Option<[Target; 2]>,
}

impl Deref for Terminal {
    type Target = Core;
    fn deref(&self) -> &Core {
        &self.core
    }
}

impl DerefMut for Terminal {
    fn deref_mut(&mut self) -> &mut Core {
        &mut self.core
    }
}

impl Embed for Terminal {
    fn terminal(&mut self) -> &mut Core {
        &mut self.core
    }
}

impl Terminal {
    fn new() -> Self {
        let target = Target::from_env("RUNE_TERMINAL_");
        let proof_workers = target.as_ref().and_then(|primary| {
            let alternate = Target::from_env("RUNE_TERMINAL_ALT_")?;
            (primary.host == "local"
                && alternate.host == "local"
                && !primary.same_worker(&alternate))
            .then(|| [primary.clone(), alternate])
        });
        let mut core = Core::new("terminal-toggle");
        core.binding = target.as_ref().map(Target::binding);
        core.helper = Some(Helper {
            argv: vec!["node".into(), BRIDGE.into()],
            owner: None,
        });
        Self {
            core,
            target,
            proof_workers,
        }
    }

    fn open(&mut self, explicit: bool) {
        self.core.binding = self.target.as_ref().map(Target::binding);
        self.core.open(explicit);
    }

    fn select_proof_worker(&mut self, index: usize, tx: &mut Tx) {
        let Some(target) = self
            .proof_workers
            .as_ref()
            .map(|targets| targets[index].clone())
        else {
            return;
        };
        if self
            .target
            .as_ref()
            .is_none_or(|current| !current.same_worker(&target))
        {
            let reopen = self.shown;
            self.close();
            self.target = Some(target);
            self.core.binding = self.target.as_ref().map(Target::binding);
            if reopen {
                self.open(false);
            }
        }
        tx.focus(self.key("terminal-worker"), true);
    }
}

fn rgb(value: u64) -> Color {
    Color::srgb(value as u32)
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

fn view(s: &Terminal, _: &mut Cx<Terminal>) -> El {
    let chat_token = s.token().map(str::to_owned);
    let toggle_token = chat_token.clone();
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
            .on_press(move |s: &mut Terminal, tx: &mut Tx| {
                if s.token() != chat_token.as_deref() {
                    return;
                }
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
            .on_press(move |s: &mut Terminal, tx: &mut Tx| {
                if s.token() != toggle_token.as_deref() {
                    return;
                }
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
        surface = surface.child(terminal::viewport::<Terminal>(s));
    } else {
        surface = surface.label("Chat").child(
            text("Terminal prototype")
                .font(XS)
                .color(rgb(0xd4d4d8))
                .mx(12.0)
                .my(12.0),
        );
    }
    let workers = s.proof_workers.as_ref().map(|workers| {
        row()
            .key("terminal-proof-workers")
            .role("tablist")
            .label("Proof workers")
            .focus_group()
            .no_focus_follows()
            .h(44.0)
            .px(8.0)
            .gap(4.0)
            .items_center()
            .children(workers.iter().enumerate().map(|(index, worker)| {
                let description = format!(
                    "Switch to Rex worker {} in {} on {}. Releases any open attachment and opens a fresh snapshot if Terminal is selected.",
                    worker.block, worker.session, worker.host
                );
                control(
                    ["Worker A", "Worker B"][index],
                    worker.key("terminal-worker"),
                    &description,
                    s.target.as_ref().is_some_and(|selected| selected.same_worker(worker)),
                )
                .on_press(move |s: &mut Terminal, tx: &mut Tx| s.select_proof_worker(index, tx))
            }))
    });
    col()
        .w_full()
        .h_full()
        .fill(rgb(0x151719))
        .children(workers)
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
        poll: Some(|s: &mut Terminal, _, tx| s.core.poll(tx)),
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
    use super::terminal::{fit_cells, fitted_cell, grid};
    use super::*;
    use rune::{Env, Key, KeyEvent, Runtime};
    use serde_json::{Value, json};
    use std::sync::mpsc::TryRecvError;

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
    #[test]
    fn fitted_grid_does_not_round_into_a_partial_cell() {
        let cell = fitted_cell(2.0);
        assert_eq!(fit_cells(cell[0] * 79.99, cell[0]), 79);
        assert_eq!(fit_cells(cell[1] * 24.0, cell[1]), 24);
        assert_eq!(fit_cells(0.0, cell[0]), 1);
    }

    #[test]
    fn retina_546_by_498_fits_the_electron_baseline_grid() {
        // Gespenst at 13px and 2x: round(7.827 × 2) = 16 and round(16.25 × 2) = 33 device pixels.
        assert_eq!(fitted_cell(2.0), [8.0, 16.5]);
        assert_eq!(fitted_cell(1.0), [8.0, 16.0]);
        assert_eq!(fitted_cell(0.0), fitted_cell(1.0));
        let cell = fitted_cell(2.0);
        assert_eq!(
            [fit_cells(546.0, cell[0]), fit_cells(498.0, cell[1])],
            [68, 30]
        );
    }

    #[test]
    fn retina_layout_paints_rows_on_the_fitted_cell() {
        let mut state = Terminal::new();
        state.target = Some(Target {
            host: "local".into(),
            effort: "Proof".into(),
            session: "session:fixture".into(),
            block: "block:fixture".into(),
            name: "Fixture".into(),
        });
        state.open(false);
        state.frame = Some(json!({
            "cols": 68, "rows": 30, "background": 0x1d1f21,
            "lines": [
                {"y": 0, "text": "Rex full-screen fixture", "runs": [
                    {"x": 0, "width": 23, "text": "Rex full-screen fixture", "fg": 0xffffff, "bg": 0x1d1f21, "ascii": true}
                ]},
                {"y": 1, "text": "Copy", "runs": []}
            ]
        }));
        // The established 546 × 498 pt terminal viewport in a 2x window.
        let mut runtime = Runtime::new(state, view, (562.0, 590.0), Env::new(true, 2.0));
        // The fitted grid feeds back into layout; let it settle.
        for t in 0..30 {
            runtime.frame(t as f64 * 0.016);
        }
        let elements = runtime.elements();
        let rect = |key: &str| {
            elements
                .iter()
                .find(|e| e.key.as_deref() == Some(key))
                .unwrap()
                .rect
        };
        let suffix = ":local:session:fixture:block:fixture";
        let [row0, row1] =
            ["terminal-row-0", "terminal-row-1"].map(|key| rect(&format!("{key}{suffix}")));
        assert_eq!(row1[1] - row0[1], 16.5);
        assert_eq!(rect(&format!("terminal-input{suffix}"))[2], 68.0 * 8.0);
        let widths: Vec<f32> = elements
            .iter()
            .filter(|e| e.text.as_deref() == Some("Rex full-screen fixture"))
            .map(|e| e.rect[2])
            .collect();
        // The row is the full grid; the run's text spans exactly 23 fitted cells.
        assert!(
            (widths.last().unwrap() - 23.0 * 8.0).abs() < 0.5,
            "{widths:?}"
        );
    }

    #[test]
    fn proof_selector_retires_a_then_b_and_rejects_late_a_events() {
        let worker = |block: &str| Target {
            host: "local".into(),
            effort: "Proof".into(),
            session: "session:fixture".into(),
            block: format!("block:{block}"),
            name: "Same display name".into(),
        };
        let [a, b] = [worker("a"), worker("b")];
        let keys = [a.key("terminal-worker"), b.key("terminal-worker")];
        let grids = [a.key("terminal-input"), b.key("terminal-input")];
        let mount = |s: &mut Terminal, token: &str| s.mount(token);
        let ready = |token: &str, block: &str| {
            json!({"kind": "ready", "token": token, "host": "local", "effort": "Proof",
                   "session": "session:fixture", "block": block})
        };
        let frame = |token: &str, cols: u16| json!({"kind": "frame", "token": token, "cols": cols, "rows": 30});
        let mut state = Terminal::new();
        state.target = Some(a.clone());
        state.proof_workers = Some([a, b]);
        state.open(false);
        let a_first = mount(&mut state, "a-1");
        let mut runtime = Runtime::new(state, view, (960.0, 600.0), Env::new(true, 1.0));
        runtime.update(|s, tx| {
            assert!(s.receive(ready("a-1", "block:a"), tx));
            assert!(s.receive(frame("a-1", 68), tx));
        });
        runtime.frame(0.0);

        let tree = runtime.accessibility_json();
        for (i, key) in keys.iter().enumerate() {
            let tab = find(&tree, key).unwrap();
            assert_eq!(tab["role"], "tab");
            assert_eq!(tab["name"], ["Worker A", "Worker B"][i]);
            assert_eq!(
                tab["description"],
                format!(
                    "Switch to Rex worker {} in session:fixture on local. Releases any open attachment and opens a fresh snapshot if Terminal is selected.",
                    ["block:a", "block:b"][i]
                )
            );
            assert!(has(tab, "actions", "click") && has(tab, "actions", "focus"));
            assert_eq!(has(tab, "states", "selected"), i == 0);
        }
        assert!(find(&tree, &grids[0]).is_some());
        assert!(runtime.accessibility_action(&keys[1], rune::a11y::Action::Click, None));
        runtime.frame(0.0);
        assert_eq!(a_first.try_recv(), Err(TryRecvError::Disconnected));
        let tree = runtime.accessibility_json();
        assert!(has(find(&tree, &keys[1]).unwrap(), "states", "selected"));
        assert!(has(find(&tree, &keys[1]).unwrap(), "states", "focused"));
        assert!(!has(find(&tree, &keys[0]).unwrap(), "states", "selected"));
        assert!(find(&tree, &grids[0]).is_none());
        assert!(find(&tree, &grids[1]).is_none());
        let mut b_commands = None;
        runtime.update(|s, tx| {
            assert!(s.shown);
            let b = mount(s, "b-1");
            assert!(!s.receive(ready("a-1", "block:a"), tx));
            assert!(!s.receive(frame("b-1", 99), tx));
            s.send(json!({"type": "text"}));
            assert_eq!(b.try_recv(), Err(TryRecvError::Empty));
            assert!(s.receive(ready("b-1", "block:b"), tx));
            assert!(s.receive(frame("b-1", 68), tx));
            assert!(!s.receive(frame("a-1", 99), tx));
            assert!(!s.receive(json!({"kind": "error", "token": "a-1"}), tx));
            assert_eq!(s.frame.as_ref().unwrap()["cols"], 68);
            s.send(json!({"type": "text"}));
            assert_eq!(
                b.try_recv().unwrap(),
                json!({"type": "text", "token": "b-1"})
            );
            b_commands = Some(b);
        });
        runtime.frame(0.0);
        let tree = runtime.accessibility_json();
        assert!(!has(find(&tree, &grids[1]).unwrap(), "states", "focused"));
        assert!(runtime.accessibility_action(&keys[0], rune::a11y::Action::Click, None));
        runtime.frame(0.0);
        assert_eq!(
            b_commands.unwrap().try_recv(),
            Err(TryRecvError::Disconnected)
        );
        assert!(has(
            find(&runtime.accessibility_json(), &keys[0]).unwrap(),
            "states",
            "selected"
        ));
        runtime.update(|s, tx| {
            assert!(s.shown);
            let a_again = mount(s, "a-2");
            assert!(!s.receive(ready("a-1", "block:a"), tx));
            assert!(!s.receive(frame("a-1", 99), tx));
            assert!(s.frame.is_none());
            assert!(s.receive(ready("a-2", "block:a"), tx));
            assert!(s.receive(frame("a-2", 68), tx));
            s.send(json!({"type": "text"}));
            assert_eq!(
                a_again.try_recv().unwrap(),
                json!({"type": "text", "token": "a-2"})
            );
            let mut mismatch = ready("a-2", "block:a");
            mismatch["effort"] = json!("Other");
            assert!(s.receive(mismatch, tx));
            assert!(s.token().is_none());
            assert_eq!(a_again.try_recv(), Err(TryRecvError::Disconnected));
        });
    }

    #[test]
    fn restored_cells_start_at_the_top_left_and_advance_down_the_grid() {
        let mut state = Terminal::new();
        state.bounds = [546.0, 498.0];
        state.cell = fitted_cell(2.0);
        let cell = state.cell;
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
            |s, _| grid::<Terminal>(s, s.frame.as_ref().unwrap()),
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
                [0.0, index as f32 * cell[1], cell[1]],
                "{key}"
            );
        }
        let wide = elements
            .iter()
            .find(|e| e.text.as_deref() == Some("雪"))
            .unwrap();
        assert!((wide.rect[0] - 18.0 * cell[0]).abs() < 0.1, "{wide:?}");
        assert_eq!(wide.rect[1], cell[1]);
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
        assert_eq!(chat_tab["name"], "Chat");
        assert_eq!(terminal_tab["name"], "Terminal");
        assert_eq!(
            chat_tab["description"],
            "Show the chat surface and close the terminal stream."
        );
        assert_eq!(
            terminal_tab["description"],
            "Open and focus the verified local worker terminal."
        );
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
