//! Back and Forward, and the window's own keys (history and zoom).
//!
//! The renderer's sidebar shows Go back and Go forward in Electron (`HistoryNavigationButton`),
//! and the browser's history returns a page with its scroll (`useRestoredScroll`) and focus
//! (`routeFocus.ts`). Here each entry is what the window had open, the control that had focus
//! when it was left (the row a keyboard opened something from) and where the sidebar was
//! scrolled. A transcript's own offset is already kept per host-qualified worker (`Shell::scroll`).

use rune::{Key, KeyEvent, Mods, Tx};

use crate::Shell;
use crate::model::Selection;

struct Entry {
    id: u64,
    selection: Selection,
    focus: Option<String>,
    sidebar: Option<f32>,
}

#[derive(Default)]
pub struct History {
    back: Vec<Entry>,
    forward: Vec<Entry>,
    next: u64,
    /// Session folders opened or closed here, by session key (`Sidebar.tsx`'s `expanded`).
    pub(crate) folders: std::collections::HashMap<String, bool>,
}

impl History {
    /// `isOpen`: a live window's folders start closed, so other sessions never push the open row
    /// away; the fixture's scenes were captured with every folder open.
    pub fn folder_open(&self, key: &str, live: bool) -> bool {
        self.folders.get(key).copied().unwrap_or(!live)
    }

    pub fn set_folder(&mut self, key: String, open: bool) {
        self.folders.insert(key, open);
    }

    /// A route reveals its own folder and leaves every other one as it was.
    pub fn reveal(&mut self, target: &crate::model::Target) {
        self.folders.insert(
            crate::model::Target::session(&target.host, &target.session).key("session"),
            true,
        );
    }

    pub fn can_go_back(&self) -> bool {
        !self.back.is_empty()
    }

    pub fn can_go_forward(&self) -> bool {
        !self.forward.is_empty()
    }

    /// The sidebar offset read after the entry was made, once the frame it was read from is laid.
    fn scrolled(&mut self, id: u64, y: Option<f32>) {
        if let Some(entry) = self
            .back
            .iter_mut()
            .chain(&mut self.forward)
            .find(|e| e.id == id)
        {
            entry.sidebar = y;
        }
    }
}

/// Electron's View menu: Zoom In and Out step `zoomLevel` by 0.5, a factor of 1.2 per level.
/// Chromium's zoom range, 25 % to 500 %, bounds the level.
const ZOOM_LEVELS: std::ops::RangeInclusive<f32> = -7.5..=8.5;

pub fn zoom_factor(level: f32) -> f32 {
    1.2f32.powf(level)
}

impl Shell {
    /// What is open now, to come back to.
    fn entry(&mut self, tx: &mut Tx) -> Entry {
        self.history.next += 1;
        let id = self.history.next;
        tx.read_scroll_offset("sidebar-list", move |s: &mut Shell, at, _| {
            s.history.scrolled(id, at.map(|at| at.offset[1]));
        });
        Entry {
            id,
            selection: self.nav.selection.clone(),
            focus: tx.focused().map(str::to_owned),
            sidebar: None,
        }
    }

    /// Called by every navigation before it changes the selection: a new page drops Forward.
    pub fn remember(&mut self, tx: &mut Tx) {
        let entry = self.entry(tx);
        self.history.back.push(entry);
        self.history.forward.clear();
    }

    /// Returns to the previous entry. False when there is none.
    pub fn back(&mut self, tx: &mut Tx) -> bool {
        if self.back_from_archive(tx) {
            return true;
        }
        // Settings is no entry of its own: Back closes it first, as the renderer's Back leaves its
        // Settings route, and asks first while the project name holds an edit.
        if self.settings.is_some() {
            self.close_settings(tx);
            return true;
        }
        let Some(entry) = self.history.back.pop() else {
            return false;
        };
        let here = self.entry(tx);
        self.history.forward.push(here);
        self.restore(entry, tx);
        true
    }

    pub fn forward(&mut self, tx: &mut Tx) -> bool {
        if self.history.forward.is_empty() {
            return false;
        }
        // Forward leaves Settings too, asking first while the project name holds an edit.
        if self.ask_leave(crate::settings::Leave::Close, tx) {
            return true;
        }
        self.global_setup.close_page();
        self.settings = None;
        let Some(entry) = self.history.forward.pop() else {
            return false;
        };
        let here = self.entry(tx);
        self.history.back.push(here);
        self.restore(entry, tx);
        true
    }

    /// Opens the entry again by identity, so the board decides afresh whether it still exists,
    /// then puts the sidebar and focus back where they were.
    fn restore(&mut self, entry: Entry, tx: &mut Tx) {
        self.go(entry.selection, tx);
        if let Some(y) = entry.sidebar {
            tx.scroll_to_instant("sidebar-list", 0.0, y);
        }
        if let Some(key) = entry.focus {
            tx.focus_when_shown(self.reachable_row(key), true);
        }
    }

    /// A worker's row that the sidebar no longer lists, by its key, gives way to what holds it:
    /// the fold it moved into (Completed), else its session's row.
    fn reachable_row(&self, key: String) -> String {
        let row = |s: &crate::model::Session, id: &str| {
            crate::model::Target::worker(&s.host, &s.id, id).key("worker")
        };
        let shown = self.sidebar_sessions();
        let Some(session) = shown.iter().find(|s| key.starts_with(&row(s, ""))) else {
            return key;
        };
        let listed = self.sidebar_result_targets();
        if listed.iter().any(|target| target.key("worker") == key) {
            return key;
        }
        let own = crate::model::Target::session(&session.host, &session.id);
        let (_, rest) = self.sidebar_worker_rows(session);
        let folded = rest.iter().any(|worker| row(session, &worker.id) == key);
        if folded
            && listed.contains(&own)
            && self.sidebar.bursts_open(session)
            && self
                .history
                .folder_open(&own.key("session"), self.live.is_some())
        {
            own.key("bursts-rest")
        } else {
            own.key("session")
        }
    }

    /// `SidebarProvider`'s toggle (its button and ⌘B), read against the window as laid out: in
    /// one narrow enough for the drawer it opens or closes the drawer, else it collapses or
    /// restores the sidebar. Collapsing moves focus that was in the sidebar to the toggle
    /// (`moveFocusOutOfCollapsingSidebar`).
    pub fn toggle_sidebar(&mut self, tx: &mut Tx) -> bool {
        tx.read_elements(|s: &mut Shell, elements, tx| {
            let find = |key: &str| {
                elements
                    .iter()
                    .find(|e| !e.exiting && e.key.as_deref() == Some(key))
            };
            let Some(window) = find("effort-shell").map(|e| e.rect[2]) else {
                return;
            };
            s.menu = None;
            s.sidebar.scope_menu = false;
            s.sidebar.bursts_menu = None;
            if s.global_setup.guide_open {
                s.global_setup.close_page();
            }
            if crate::theme::sidebar_is_drawer(window) {
                if s.sidebar.drawer_open {
                    s.close_drawer(tx);
                } else {
                    // The same toggle moves inside the modal; retire its old layer at once.
                    tx.instant();
                    s.sidebar.drawer_open = true;
                }
                return;
            }
            // A fading sidebar would keep its place in the row until it had gone.
            tx.instant();
            s.sidebar.closed = !s.sidebar.closed;
            s.sidebar.save();
            let focus = elements.iter().find(|e| e.focused && !e.exiting);
            if let (true, Some(focus), Some(sidebar)) = (s.sidebar.closed, focus, find("sidebar")) {
                let [x, _, w, _] = sidebar.rect;
                if focus.rect[0] >= x && focus.rect[0] < x + w {
                    tx.focus("sidebar-toggle", focus.focus_visible);
                }
            }
        });
        true
    }

    /// Closes the open drawer, and gives focus back to the toggle outside it, as Base UI's
    /// dialog returns it to its trigger.
    pub fn close_drawer(&mut self, tx: &mut Tx) {
        if std::mem::take(&mut self.sidebar.drawer_open) {
            // The modal toggle and the returned window toggle must never coexist.
            tx.instant();
            self.menu = None;
            self.sidebar.scope_menu = false;
            self.sidebar.bursts_menu = None;
            if self.global_setup.guide_open {
                self.global_setup.close_page();
            }
            tx.focus("sidebar-toggle", false);
        }
    }

    fn zoom_to(&mut self, level: f32) -> bool {
        self.zoom_level = level.clamp(*ZOOM_LEVELS.start(), *ZOOM_LEVELS.end());
        true
    }
}

/// Keys no focused control took: Back and Forward (⌘[ and ⌘], or a Back key), the sidebar (⌘B),
/// and Electron's Zoom In, Zoom Out and Actual Size (⌘=, ⌘−, ⌘0).
pub fn on_key(s: &mut Shell, event: &KeyEvent, tx: &mut Tx) -> bool {
    match event.key {
        // `DictateButton`: Esc while recording discards it, before anything else sees it.
        Key::Escape if s.back_from_archive(tx) => true,
        Key::Escape if s.escape_mic() => true,
        Key::BrowserBack => s.back(tx),
        Key::BrowserForward => s.forward(tx),
        _ if event.is_command('[') => s.back(tx),
        _ if event.is_command(']') => s.forward(tx),
        // `isSidebarToggleShortcut`: ⌘B with neither Shift nor Option. A native ⌘ also sets `logo`.
        _ if event.is_command('b') && !event.mods.shift && !event.mods.alt => s.toggle_sidebar(tx),
        _ if event.is_command('=') || event.is_command('+') => s.zoom_to(s.zoom_level + 0.5),
        _ if event.is_command('-') => s.zoom_to(s.zoom_level - 0.5),
        _ if event.is_command('0') => s.zoom_to(0.0),
        // `patchNavigation`: Page Up and Page Down move between hunks.
        Key::PageUp | Key::PageDown if event.mods == Mods::default() => {
            crate::changes::page_hunk(s, event.key == Key::PageDown, tx)
        }
        // The sidebar's arrow keys move between rows, so its chevrons are not in their order:
        // Left and Right on a session's row close and open its folder.
        Key::Left | Key::Right if event.mods == Mods::default() => {
            match tx
                .focused()
                .filter(|k| k.starts_with("session:"))
                .map(str::to_owned)
            {
                Some(key) => {
                    s.history.set_folder(key, event.key == Key::Right);
                    true
                }
                None => false,
            }
        }
        _ => false,
    }
}
