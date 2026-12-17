//! The wide window's sidebar width and open state: `SidebarRail`'s drag, double-click reset and
//! keyboard steps, and the `localStorage` keys Electron restores them from on the next launch
//! (`chat_thread_sidebar_open`, `chat_thread_sidebar_width`). The narrow window's drawer is
//! never saved, as `SidebarProvider` keeps `openMobile` apart from `open`.

use std::fs;
use std::path::PathBuf;

use rune::{Drag, Phase, Tx};
use serde_json::{Value, json};

use crate::Shell;
use crate::engine::recovery::write_atomic;
use crate::theme;

const OPEN: &str = "chat_thread_sidebar_open";
const WIDTH: &str = "chat_thread_sidebar_width";
/// `SIDEBAR_COLLAPSE_DRAG_RATIO`: a drag that leaves under a quarter of the minimum collapses it.
const COLLAPSE_BELOW: f32 = 0.25;
/// One arrow key's step: `1rem`.
pub const STEP: f32 = 16.0;

/// The sidebar state saved between launches, and the drag in progress.
#[derive(Default)]
pub struct Sidebar {
    /// Collapsed out of a wide window's row (`SidebarProvider`'s `open`, inverted).
    pub closed: bool,
    /// The narrow window's drawer is open (`openMobile`): closed by navigation, never saved.
    pub drawer_open: bool,
    /// The width the operator chose; `None` is the default, as a missing key is.
    pub width: Option<f32>,
    /// A drag past the collapse point: drawn out of the row, collapsed on release.
    pub collapsing: bool,
    /// Where the state is saved, once the window has a state folder.
    saved: Option<PathBuf>,
}

impl Sidebar {
    /// Restores what `path` holds and saves there from now on. A missing or unreadable file
    /// keeps the defaults, as `readStoredSidebarOpen` and `readInitialThreadSidebarWidth` do.
    pub fn use_saved(&mut self, path: PathBuf) {
        let saved = fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .unwrap_or_default();
        if let Some(open) = saved[OPEN].as_bool() {
            self.closed = !open;
        }
        self.width = saved[WIDTH]
            .as_f64()
            .map(|w| w as f32)
            .filter(|w| w.is_finite() && *w > 0.0);
        self.saved = Some(path);
    }

    pub fn save(&self) {
        let Some(path) = &self.saved else {
            return;
        };
        let data = json!({ OPEN: !self.closed, WIDTH: self.width });
        // The journal's write: a uniquely named temporary file, synced, then renamed over the
        // old one, so two windows saving at once never share a half-written file.
        let written = path
            .parent()
            .map_or(Ok(()), fs::create_dir_all)
            .and_then(|_| write_atomic(path, data.to_string().as_bytes()));
        if let Err(e) = written {
            // The width and open state still hold for this window.
            eprintln!("could not save the sidebar: {e}");
        }
    }

    /// Sets the width within what a `window` points wide allows, at once, and saves it.
    pub fn resize(&mut self, window: f32, width: f32, tx: &mut Tx) {
        tx.instant();
        self.width =
            Some(width.clamp(theme::sidebar_min_width(), theme::sidebar_max_width(window)));
        self.save();
    }

    /// The rail's double-click: forget the chosen width (`resetSidebarWidth`).
    pub fn reset(&mut self, tx: &mut Tx) {
        tx.instant();
        self.width = None;
        self.save();
    }
}

impl Shell {
    /// `SidebarRail`'s pointer drag: the width follows the pointer within the window's bounds,
    /// and a release commits it. Released past the collapse point, it collapses the sidebar; a
    /// cancelled drag puts the width back.
    pub fn drag_sidebar(&mut self, d: &mut Drag, window: f32, tx: &mut Tx) {
        tx.instant();
        // The width chosen when the drag began, `NAN` for the default, kept for a cancel.
        let start = Some(d.data).filter(|w| !w.is_nan());
        let sidebar = &mut self.sidebar;
        match d.phase {
            Phase::Down => d.data = sidebar.width.unwrap_or(f32::NAN),
            Phase::Move => {
                let raw = theme::sidebar_width(window, start) + d.dx;
                sidebar.collapsing = raw < theme::sidebar_min_width() * COLLAPSE_BELOW;
                sidebar.width =
                    Some(raw.clamp(theme::sidebar_min_width(), theme::sidebar_max_width(window)));
            }
            Phase::Up => {
                let collapse = std::mem::take(&mut sidebar.collapsing);
                if d.cancelled() {
                    sidebar.width = start;
                    return;
                }
                // `commitSidebarWidth` stores what is drawn, a press that did not move too.
                sidebar.width = Some(theme::sidebar_width(window, sidebar.width));
                sidebar.closed |= collapse;
                sidebar.save();
                // `moveFocusOutOfCollapsingSidebar`.
                if collapse && tx.focused() == Some("sidebar-rail") {
                    tx.focus("sidebar-toggle", false);
                }
            }
        }
    }
}
