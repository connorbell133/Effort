//! The sidebar and conversation: a pure function of [`Shell`], drawn to the React renderer's
//! geometry (`packages/ui/src/components/Sidebar.tsx`, `sidebar/*`, `ChatView.tsx`, `chat/*`).
//! Sizes in comments name the Tailwind class they come from.
//!
//! Every control and region is keyed by [`Target::key`], so agents and assistive technology
//! find the same element on the same host after reordering, and namesakes never share a key.
//! The fixture mode draws the reference state without an engine. Installed mode uses live
//! owners, with control availability determined by the selected owner and supported capabilities.

use rune::{
    BackdropBlur, Current, Cursor, Cx, Drag, El, FocusGroupAxis, Icon, Key, KeyEvent, LiveRegion,
    LoopSpec, Mods, Orientation, Pixels, ScrollSpec, Shadow, TextEdit, Tx, col, el, icon, row,
    text, text_input,
};

pub(crate) use crate::components::{harness_mark, harness_name, small_button};
use crate::components::{icon_button, load_error};
use crate::engine::recovery::State;
use crate::fixture::Presentation;
use crate::integrations::attachments::{Attachment, format_size};
use crate::integrations::dictation::Model;
use crate::model::{
    Author, HostState, InboxItem, InboxKind, Selection, Session, SessionKind, Status, Target,
    Worker, host_key, item_key,
};
use crate::operator::{FILTERS, Operator};
use crate::sidebar::{Scope, Show, Sort};
use crate::theme::{self, Palette, SM, SM_MEDIUM, XS, XS_MEDIUM};
use crate::work_review::Place;
use crate::{Panel, Shell};

pub(crate) const UNAVAILABLE: &str = "Unavailable in this build, so nothing is sent.";
const NOT_CONNECTED: &str = "Shown as Effort shows it, but not connected in this build.";

pub fn view(s: &Shell, cx: &mut Cx<Shell>) -> El {
    if let Some(gallery) = &s.gallery {
        return crate::glass_gallery::view(gallery, cx);
    }
    if let Some(preview) = &s.glass {
        return crate::glass_preview::view(preview, cx);
    }
    let prefs = &s.appearance.prefs;
    let p = Palette::new(prefs.mode.dark(cx.system_dark()));
    // Electron's page zoom times the system's text size and the interface font size, as
    // rem-sized layout scales with all three: the window lays out in fewer points, so the panel
    // turns into a sheet as a narrow one does.
    let zoom =
        crate::navigation::zoom_factor(s.zoom_level) * cx.system_text_scale() * prefs.text_scale();
    cx.zoom(zoom);
    let (window, height) = cx.window_size();
    // The workspace panel belongs to an open worker: docked beside it where the window is wide
    // enough (open until toggled closed), else a sheet over the window (closed until opened).
    let worker = s.nav.open_target().filter(|t| t.worker.is_some()).cloned();
    // The sidebar's place in the row: none while it is a drawer or collapsed (`offcanvas`), or
    // while a drag past the collapse point draws it out of the row, as Electron slides it off.
    let shown = sidebar_docked(s, window).then(|| theme::sidebar_width(window, s.sidebar.width));
    let side = shown.filter(|_| !s.sidebar.collapsing);
    let dock = inspector_width(window, side.unwrap_or(0.0));
    let docked = dock.filter(|_| worker.is_some() && !s.dock_closed);
    let sheet = worker.as_ref().filter(|_| dock.is_none() && s.sheet_open);
    // Chromium rasterises the grain at the device scale: the 2x capture, not the 1x upsampled.
    let grain = if cx.env().scale >= 1.5 {
        &s.grain_2x
    } else {
        &s.grain
    };
    s.changes.shown.set(false); // Until `inspector_panel` is drawn.
    let mut shell = row()
        .key("effort-shell")
        .w_full()
        .h_full()
        .fill(p.bg)
        .children(shown.map(|width| sidebar(s, grain, width, false, window, &p)))
        .on_window_focus(|s: &mut Shell, focused, tx| {
            s.terminal.core.window_focused = focused;
            s.refresh_setup_on_focus(focused);
            if focused {
                s.refresh_burst_profiles();
                s.changes.refresh();
            }
            tx.request_poll();
        });
    let inset = titlebar_inset(side.is_some(), window);
    let guide = || {
        (s.global_setup.guide_open && (side.is_some() || s.sidebar.drawer_open)).then(|| {
            let width = side.unwrap_or_else(|| theme::sidebar_drawer_width(window));
            crate::settings::setup::guide_popup(&s.global_setup, width, &p)
        })
    };
    let sidebar_menu = || {
        ((shown.is_some() || s.sidebar.drawer_open)
            && (s.sidebar.scope_menu || s.sidebar.bursts_menu.is_some()))
        .then(|| {
            sidebar_popup(
                s,
                shown.unwrap_or_else(|| theme::sidebar_drawer_width(window)),
                &p,
            )
        })
    };
    if let Some(archive) = s.archived_chat.current() {
        shell = shell.child(crate::archived_chat::page(s, archive, inset, &p).paint_order(-1));
        if let Some(report) = crate::archived_chat::report::panel(
            s,
            archive,
            dock.unwrap_or_else(|| sheet_width(window)),
            dock.is_none(),
            &p,
        ) {
            if dock.is_none() {
                shell = shell.child(sheet_backdrop(&p));
            }
            shell = shell.child(report);
        }
        return shell
            .children(sidebar_overlay(s, grain, side.is_some(), window, &p))
            .children(sidebar_menu())
            .children(guide());
    }
    // Settings opens over an empty inset, in the conversation's and workspace panel's place; a
    // drawer the sidebar opened stays under the modal.
    if let Some(state) = &s.settings {
        let modal = shell
            .child(crate::settings::view::inset(&p))
            .children(sidebar_overlay(s, grain, side.is_some(), window, &p))
            .child(crate::settings::view::modal(s, state, window, &p))
            .children(crate::settings::view::discard_dialog(state, &p));
        return modal.children(crate::settings::connection_editor::overlay(s, window, &p));
    }
    // Under the sidebar, so the rail's half over the conversation takes the pointer (`z-20`).
    shell = shell.child(conversation(s, docked.is_some(), inset, window, zoom, &p).paint_order(-1));
    if let (Some(width), Some(target)) = (docked, &worker) {
        shell = shell.child(inspector_panel(s, target, width, false, &p));
    }
    let open = docked.is_some() || sheet.is_some();
    let toggle = panel_toggle(worker.is_some().then_some(dock.is_some()), open, &p);
    // The open sheet's toggle sits in its own tab bar, inside the modal, at the same place.
    let toggle = match sheet {
        Some(target) => {
            shell = shell
                .child(sheet_backdrop(&p))
                .child(inspector_panel(s, target, sheet_width(window), true, &p).child(toggle));
            None
        }
        None => Some(toggle),
    };
    if let Some(menu) = s.menu.as_ref().and_then(|t| {
        s.nav
            .session(&t.host, &t.session)
            .map(|session| (t, session))
    }) {
        if let Some(worker) = s.nav.worker(menu.0) {
            shell = shell.child(worker_menu(s, menu.0, menu.1, worker, &p));
        } else if menu.0.worker.is_none() {
            shell = shell.child(row_menu(s, menu.0, menu.1, &p));
        }
    }
    if let Some(menu) = s.dashboard.menu.as_ref().and_then(|t| {
        s.nav
            .session(&t.host, &t.session)
            .map(|session| (t, session))
    }) {
        shell = shell.child(crate::dashboard::more_menu(s, menu.0, menu.1, &p));
    }
    if let Some(toasts) = crate::dashboard::success_toasts(s, &p) {
        shell = shell.child(toasts);
    }
    if let Some(menu) = crate::dashboard::checkout_actions::menu(s, &p) {
        shell = shell.child(menu);
    }
    if let Some(dialog) = crate::dashboard::checkout_actions::dialog(s, &p) {
        shell = shell.child(dialog);
    }
    if let Some(dialog) = crate::dashboard::burst::view(s, &p, cx) {
        shell = shell.child(dialog);
    }
    if let Some(options) = crate::dashboard::burst::options(s, &p) {
        shell = shell.child(options);
    }
    if let Some(dialog) = crate::dashboard::archive_dialog(s, &p, height) {
        shell = shell.child(dialog);
    }
    if let Some(dialog) = crate::provision::assign_dialog(s, height, &p) {
        shell = shell.child(dialog);
    }
    if !matches!(
        s.nav.selection,
        Selection::Project(..) | Selection::NewEffort(_) | Selection::AddProject
    ) && let Some(status) = crate::provision::status(s, &p)
    {
        shell = shell.child(
            status
                .absolute((window - 408.0).max(8.0), 60.0)
                .max_w(400.0)
                .padding(12.0)
                .fill(p.bg)
                .radius(8.0)
                .border(1.0, p.border),
        );
    }
    if let (Some(n), true, Some(_)) = (s.operator.filter_menu, s.panel == Panel::Inbox, &worker) {
        shell = shell.child(filter_menu(s, n, &p));
    }
    if let Some((target, why)) = s
        .nav
        .open_target()
        .and_then(|t| s.operator.refused.get(t).map(|w| (t, w)))
    {
        let dismiss = target.clone();
        shell = shell.child(toast(
            target,
            "send-error",
            "Could not send",
            why,
            "Could not send. The draft and its files are kept.",
            "Closes this notice. Nothing is sent.",
            target.key("composer"),
            // Clears only the notice: the draft and its files stay, and nothing is sent.
            move |s: &mut Shell| {
                s.operator.refused.remove(&dismiss);
            },
            &p,
        ));
    } else if let Some(notice) = s
        .mic
        .notice
        .as_ref()
        .filter(|n| s.nav.open_target() == Some(&n.target) && n.target.worker.is_some())
    {
        shell = shell.child(toast(
            &notice.target,
            "dictate-error",
            notice.title,
            &notice.why,
            "Dictation stopped. The draft is kept as it was.",
            "Closes this notice. The draft is kept.",
            notice.target.key("composer"),
            |s: &mut Shell| s.mic.notice = None,
            &p,
        ));
    } else if let Some(notice) = &s.open_rex.notice {
        shell = shell.child(toast(
            &notice.target,
            "open-in-rex-error",
            "Could not open in Rex",
            &notice.why,
            "Open in Rex failed for the selected local block.",
            "Closes this notice and returns focus to the Open in Rex control or its row.",
            notice.focus.clone(),
            |s: &mut Shell| s.open_rex.notice = None,
            &p,
        ));
    }
    if let Some(target) = &worker
        && let Some(message) = s.composer.favorite_refusal(target)
    {
        let dismiss_target = target.clone();
        let picker = target.key("composer-model-picker");
        // A rect-anchored overlay joins the picker's modal scope while staying
        // outside its layout, so an error never shifts the model or speed rows.
        shell = shell.child(
            toast_card(
                target,
                "composer-favorite-status",
                "Could not change favourites",
                message,
                "Dismisses this notice. The favorites and the draft are kept.",
                move |s: &mut Shell, tx: &mut Tx| {
                    s.composer.dismiss_favorite_refusal(&dismiss_target);
                    tx.focus(dismiss_target.key("composer-model-search"), true);
                },
                &p,
            )
            .role("status")
            .live_region(rune::LiveRegion::Polite)
            .w(360.0_f32.min((window - 16.0).max(1.0)))
            .anchored_rect(
                [(window - 32.0).max(8.0), 85.0, 0.0, 0.0],
                rune::Side::Bottom,
                rune::Align::End,
                0.0,
            )
            .anchored_scope(picker),
        );
    }
    shell
        .children(toggle)
        .children(sidebar_overlay(s, grain, shown.is_some(), window, &p))
        .children(sidebar_menu())
        .children(guide())
        .children(
            matches!(s.nav.selection, Selection::AddProject)
                .then(|| s.add_project_dialog(height, &p)),
        )
}

/// Whether the sidebar takes its place in the row: open (`SidebarProvider`'s `open`) in a window
/// too wide for the drawer.
pub fn sidebar_docked(s: &Shell, window: f32) -> bool {
    !theme::sidebar_is_drawer(window) && !s.sidebar.closed
}

/// `COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS`: with no sidebar beside it, a top bar starts its
/// content at `--workspace-titlebar-content-left`, clear of the sidebar toggle; else `px-5`.
pub(crate) fn titlebar_inset(sidebar_docked: bool, window: f32) -> f32 {
    if sidebar_docked {
        20.0
    } else {
        theme::titlebar_content_left(window)
    }
}

/// What the window draws over everything for the sidebar: the open drawer over a backdrop (its
/// toggle in its header), else `SidebarControl`, the toggle fixed at the top left over the
/// sidebar's header or the conversation, last in the Tab order as it is last in Electron's DOM.
fn sidebar_overlay(s: &Shell, grain: &Pixels, docked: bool, window: f32, p: &Palette) -> Vec<El> {
    if theme::sidebar_is_drawer(window) && s.sidebar.drawer_open {
        return vec![
            sheet_backdrop(p),
            sidebar(
                s,
                grain,
                theme::sidebar_drawer_width(window),
                true,
                window,
                p,
            ),
        ];
    }
    let size = theme::titlebar_control(window);
    vec![sidebar_toggle(docked, size, p).pin(
        Some(theme::controls_left(window)),
        Some((theme::TOPBAR_H - size) / 2.0),
        None,
        None,
    )]
}

/// `RightPanelSheet`'s width: `min(42vw, 28rem)` at least `min-w-80`, and `min(88vw, 24rem)` in a
/// window at most 760 wide.
pub fn sheet_width(window: f32) -> f32 {
    let width = if window <= 760.0 {
        (window * 0.88).min(384.0)
    } else {
        (window * 0.42).clamp(320.0, 448.0)
    };
    width.min(window)
}

/// `SheetBackdrop`: `bg-background/60 backdrop-blur-xs` over the whole window.
fn sheet_backdrop(p: &Palette) -> El {
    row()
        .key("sheet-backdrop")
        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .fill(p.bg.alpha(0.6))
        .backdrop_blur(BackdropBlur::new(4.0))
        .a11y_hidden()
}

/// The docked inspector's width in a `window` points wide beside a `sidebar` that wide (0 while
/// it is a drawer or collapsed), or `None` where React makes it a sheet (closed until opened)
/// instead (`rightPanelLayout.ts`: the row is the viewport less the sidebar, whatever its width).
pub fn inspector_width(window: f32, sidebar: f32) -> Option<f32> {
    let row = window - sidebar;
    if row < theme::INSPECTOR_DOCK_ROW {
        return None;
    }
    let max = theme::INSPECTOR_MIN_W.max(
        (window * 0.7)
            .floor()
            .min((row - theme::CHAT_MIN_W).floor()),
    );
    Some(theme::INSPECTOR_W.clamp(theme::INSPECTOR_MIN_W, max))
}

/// Renderer chrome this build draws but cannot act on: a disabled button, out of the Tab order.
fn chrome(key: impl Into<String>, label: &'static str, what: &str) -> El {
    chrome_on(row(), key, label, what)
}

fn chrome_on(el: El, key: impl Into<String>, label: &'static str, what: &str) -> El {
    el.key(key.into())
        .role("button")
        .label(label)
        .description(format!("{what} {NOT_CONNECTED}"))
        .aria_disabled(true)
}

// ---- Sidebar -------------------------------------------------------------------------------

/// The sidebar: in the row, or (`drawer`) `Sidebar`'s mobile sheet, the same contents pinned to
/// the window's left edge over the backdrop (`border-e shadow-lg/5`). Escape or a press outside
/// closes the drawer and returns focus to the toggle, as Base UI's dialog does.
fn sidebar(s: &Shell, grain: &Pixels, width: f32, drawer: bool, window: f32, p: &Palette) -> El {
    let el = col()
        .key("sidebar")
        .role("navigation")
        .label("Sidebar")
        .w(width)
        .h_full()
        .min_h(0.0)
        .fill(p.sidebar)
        .pixels_tile(grain, [theme::GRAIN_TILE as f32; 2])
        .border_sides([0.0, 1.0, 0.0, 0.0], p.border)
        .border_layout()
        .child(sidebar_header(s, drawer, window, p))
        .child(scope_and_search(s, p))
        .child(sidebar_list(s, p))
        .child(sidebar_footer(s, p));
    if !drawer {
        let el = el.child(sidebar_rail(width, window, p));
        return if s.sidebar.collapsing {
            el.pin(Some(-width), Some(0.0), None, Some(0.0))
        } else {
            el
        };
    }
    el.role("dialog")
        .pin(Some(0.0), Some(0.0), None, Some(0.0))
        .box_shadow(Shadow {
            x: 0.0,
            y: 10.0,
            blur: 15.0,
            spread: -3.0,
            color: rune::Color::BLACK.alpha(0.05),
            inset: false,
        })
        .modal_tx(true, |s: &mut Shell, tx: &mut Tx| s.close_drawer(tx))
}

/// `SidebarRail` beside a sidebar `width` wide: a 16-point strip over its right edge
/// (`-right-2 w-4`), a 2-point line at the edge while the pointer is on it. Dragging it sets the
/// width within the window's bounds, a double-click resets it. Out of the Tab order as Electron's
/// `tabIndex={-1}` rail is, but a window splitter once focused (a press or assistive technology),
/// so arrow keys, Home, End and Return do the same, and its actions name each operation.
fn sidebar_rail(width: f32, window: f32, p: &Palette) -> El {
    let (min, max) = (theme::sidebar_min_width(), theme::sidebar_max_width(window));
    row()
        .key("sidebar-rail")
        .role("separator")
        .orientation(Orientation::Vertical)
        .label("Resize main sidebar")
        .description(format!(
            "Drag to change the sidebar's width, from {min:.0} to {max:.0} points in this window; the conversation takes the rest and never gets narrower than 640. Left and Right change it by 16 points, Home and End go to the narrowest and widest. Double-click or press Return to reset it. Dragging almost to the window's edge collapses the sidebar (⌘B shows it again). The width and whether the sidebar shows are kept for the next launch."
        ))
        .range_value(width.into(), min.into(), max.into())
        .range_step(crate::sidebar::STEP.into())
        .pin(None, Some(0.0), Some(-8.0), Some(0.0))
        .w(16.0)
        .cursor(Cursor::ResizeColumn)
        .focusable(true)
        .tab_index(-1)
        .focus_ring(2.0, -2.0, p.ring)
        .hover_group_pointer()
        .on_drag(move |s: &mut Shell, d: &mut Drag, tx: &mut Tx| s.drag_sidebar(d, window, tx))
        .on_double_press(|s: &mut Shell, tx: &mut Tx| s.sidebar.reset(tx))
        .on_step(move |s: &mut Shell, steps, tx: &mut Tx| {
            let to = width + steps as f32 * crate::sidebar::STEP;
            s.sidebar.resize(window, to, tx)
        })
        .on_step_limit(move |s: &mut Shell, end, tx: &mut Tx| {
            s.sidebar.resize(window, if end { max } else { min }, tx)
        })
        .on_set_value(move |s: &mut Shell, to, tx: &mut Tx| {
            s.sidebar.resize(window, to as f32, tx)
        })
        .on_key(|s: &mut Shell, event: &KeyEvent, tx: &mut Tx| {
            let reset = event.key == Key::Enter && event.mods == Mods::default();
            if reset {
                s.sidebar.reset(tx);
            }
            reset
        })
        .a11y_action("reset-width", "Reset sidebar width", |s: &mut Shell, tx: &mut Tx| {
            s.sidebar.reset(tx)
        })
        .child(
            row()
                .pin(Some(8.0), Some(0.0), None, Some(0.0))
                .w(2.0)
                .fill(rune::Color::TRANSPARENT)
                .group_fill(p.border)
                .a11y_hidden(),
        )
}

/// `SidebarTrigger`: a ghost icon button, pressed while the sidebar shows, that toggles it as
/// ⌘B does. Electron draws it at `--workspace-controls-left` over the sidebar's header, and over
/// the window while the sidebar is collapsed or a closed drawer.
fn sidebar_toggle(shown: bool, size: f32, p: &Palette) -> El {
    let el = row()
        .key("sidebar-toggle")
        .role("button")
        .label("Toggle main sidebar")
        .description(
            "Hides or shows the sidebar of sessions and workers (⌘B). In a narrow window it opens over the conversation; Escape closes it.",
        )
        .checked(shown)
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .hover_fill(p.accent)
        .on_press(|s: &mut Shell, tx: &mut Tx| {
            s.toggle_sidebar(tx);
        });
    icon_button(
        el,
        if shown {
            &theme::PANEL_LEFT_CLOSE
        } else {
            &theme::PANEL_LEFT
        },
        size,
        16.0,
        p.muted,
    )
}

/// `SidebarChromeHeader`: the toggle at the content inset and the wordmark at
/// `--workspace-titlebar-content-left` (50), in a `--workspace-topbar-height` bar. The drawer's
/// header shows only the toggle: the brand and history buttons are `md:flex`.
fn sidebar_header(s: &Shell, drawer: bool, window: f32, p: &Palette) -> El {
    let (w, h) = theme::WORDMARK_SIZE;
    let header = row().key("sidebar-header").h(theme::TOPBAR_H).center_y();
    if drawer {
        // The header's own trigger (`md:hidden`); Base UI focuses it as the dialog opens.
        return header.child(
            sidebar_toggle(true, theme::titlebar_control(window), p)
                .ml(theme::controls_left(window))
                .autofocus(),
        );
    }
    header
        .child(
            // An icon fits its viewBox in a `w`-point square, centred, so the 20-point-high
            // wordmark sits (w - h) / 2 down inside it.
            row()
                .key("wordmark")
                .role("img")
                .label("Effort")
                .size(w, h)
                // `--workspace-titlebar-content-left` at `sm`: 10 + 28 + 12 = x50.
                .ml(theme::titlebar_content_left(window))
                .child(
                    icon(&theme::WORDMARK, w)
                        .color(p.fg)
                        .absolute(0.0, -(w - h) / 2.0)
                        .a11y_hidden(),
                ),
        )
        // Electron's `HistoryNavigationButton`s beside the brand (`gap-1`, ghost `icon-sm`).
        .child(
            row()
                .ml(4.0)
                .child(history_button(true, s.history.can_go_back(), p))
                .child(history_button(false, s.history.can_go_forward(), p)),
        )
}

/// Go back or Go forward. The renderer's router knows only whether a page is behind, so it
/// never disables Go forward; this window knows both, and says so.
fn history_button(back: bool, can: bool, p: &Palette) -> El {
    let (key, label, glyph, what) = if back {
        (
            "history-back",
            "Go back",
            &theme::ARROW_LEFT,
            "Returns to what this window showed before, with the sidebar's scroll and the control that had focus (⌘[).",
        )
    } else {
        (
            "history-forward",
            "Go forward",
            &theme::ARROW_RIGHT,
            "Opens again what Go back left (⌘]).",
        )
    };
    let help = if can {
        what.to_owned()
    } else if back {
        format!("{what} No previous view is available.")
    } else {
        format!("{what} No next view is available.")
    };
    let el = row()
        .key(key)
        .role("button")
        .label(label)
        .description(help)
        .aria_disabled(!can)
        .focusable(can)
        .press_on_return()
        .hover_fill(if can {
            p.accent
        } else {
            rune::Color::TRANSPARENT
        })
        .focus_ring(2.0, -2.0, p.ring)
        .opacity(if can { 1.0 } else { 0.64 })
        .on_press(move |s: &mut Shell, tx: &mut Tx| {
            if back {
                s.back(tx);
            } else {
                s.forward(tx);
            }
        });
    icon_button(el, glyph, 28.0, 14.0, p.sidebar_icon)
}

/// The fixed group above the list (`SidebarGroup gap-1`): the project select and search.
fn scope_and_search(s: &Shell, p: &Palette) -> El {
    let chosen = s.sidebar_chosen_scope();
    let chosen = chosen.as_ref();
    let label = s.sidebar_scope_label();
    let scope_help = match chosen {
        Some(Scope::Project { host, key }) => format!("{label} (project {key}) on host {host}"),
        _ => label.clone(),
    };
    let remote = match chosen {
        Some(Scope::Project { host, .. }) if host != "local" => Some(host.as_str()),
        _ => None,
    };
    let select = row()
        .key("project-scope")
        .role("button")
        .label("Project")
        .description(format!(
            "Choose which project the sidebar lists. Current: {scope_help}."
        ))
        .expanded(s.sidebar.scope_menu)
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .on_press(|s: &mut Shell, _: &mut Tx| {
            if s.global_setup.guide_open {
                s.global_setup.close_page();
            }
            s.sidebar.scope_menu = !s.sidebar.scope_menu;
            s.sidebar.bursts_menu = None;
        })
        .h(32.0)
        .pl(9.0)
        .pr(5.0) // px-2 inside a 1 px border, and the icon's -me-1
        .gap(8.0)
        .center_y()
        .radius(8.0)
        .child(
            row()
                .gap(6.0)
                .center_y()
                .grow(1.0)
                .min_w(0.0)
                .children(remote.map(|host| sidebar_host_dot(s, host, p)))
                .child(text(label).font(SM).color(p.fg).grow(1.0).truncate()),
        )
        .child(icon(&theme::CHEVRON_DOWN, 14.0).color(p.muted).opacity(0.7));
    let search_field = text_input(&s.sidebar.search, SM_MEDIUM)
        .key("sidebar-search").role("searchbox").label("Search efforts and blocks")
        .description("Filters this scope's efforts and blocks by name. Return opens the first result; Down focuses it; Escape clears the search.")
        .single_line().placeholder("Search", p.muted).on_edit(|s: &mut Shell| &mut s.sidebar.search)
        .on_submit(|s: &mut Shell, tx: &mut Tx| {
            if !s.sidebar.query().is_empty() {
                if let Some((project, _, lead)) = s.missing_lead_shortcuts().into_iter().next() {
                    s.open_provision_page(Selection::Project(project, lead), tx);
                } else if let Some(target) = s.sidebar_first_result() {
                    s.open_sidebar_result(target, tx);
                }
            }
        }).chain_on_key_preview(|s: &mut Shell, event: &KeyEvent, tx: &mut Tx| {
            match event.key {
                Key::Escape if !s.sidebar.search.text.is_empty() => { s.sidebar.search = TextEdit::default(); true }
                Key::Down => {
                    if let Some((project, _, lead)) = s.missing_lead_shortcuts().into_iter().next() {
                        tx.focus(project_shortcut_key(&project, lead), false);
                    } else if let Some(target) = s.sidebar_first_result() {
                        tx.focus(target.key(if target.worker.is_some() { "worker" } else { "session" }), false);
                    }
                    true
                }
                _ => false,
            }
        }).grow(1.0).min_w(0.0).h(21.0).color(p.fg).no_focus_ring();
    let mut search = row()
        .h(32.0)
        .px(8.0)
        .gap(8.0)
        .center_y()
        .radius(6.0)
        .hover_fill(p.row_hover)
        .grow(1.0)
        .min_w(0.0)
        .child(
            icon(&theme::SEARCH, 16.0)
                .color(p.sidebar_icon)
                .a11y_hidden(),
        )
        .child(search_field);
    if !s.sidebar.search.text.is_empty() {
        search = search.child(icon_button(
            row()
                .key("sidebar-clear-search")
                .role("button")
                .label("Clear search")
                .description_static("Clears the sidebar search and returns focus to its field.")
                .focusable(true)
                .press_on_return()
                .focus_ring(2.0, -2.0, p.ring)
                .hover_fill(p.accent)
                .on_press(|s: &mut Shell, tx: &mut Tx| {
                    s.sidebar.search = TextEdit::default();
                    tx.focus("sidebar-search", false);
                }),
            &theme::X,
            24.0,
            12.0,
            p.muted,
        ));
    }
    col()
        .key("sidebar-scope")
        .padding(8.0)
        .gap(4.0)
        .child(col().key("project-scope-stack").child(select))
        .child(
            row()
                .key("sidebar-search-actions")
                .gap(4.0)
                .center_y()
                .child(search)
                .child(icon_button(
                    row()
                        .key("new-effort")
                        .role("button")
                        .label("New effort")
                        .description(
                            "Open the new effort form. Starting the effort is a separate action.",
                        )
                        .focusable(true)
                        .press_on_return()
                        .hover_fill(p.accent)
                        .focus_ring(2.0, -2.0, p.ring)
                        .on_press(|s: &mut Shell, tx: &mut Tx| {
                            let project = s.sidebar_project();
                            s.open_provision_page(Selection::NewEffort(project), tx);
                        }),
                    &theme::PLUS,
                    28.0,
                    16.0,
                    p.sidebar_icon,
                )),
        )
}

fn sidebar_host_connected(s: &Shell, host: &str) -> bool {
    s.live
        .as_ref()
        .and_then(|live| live.connections.as_ref())
        .and_then(|hosts| hosts.get(host))
        .map_or_else(
            || {
                s.nav
                    .hosts
                    .iter()
                    .any(|(id, state)| id == host && *state == HostState::Available)
            },
            |status| {
                matches!(
                    status.state,
                    crate::engine::ConnectionState::Up | crate::engine::ConnectionState::Outdated
                )
            },
        )
}

fn sidebar_host_dot(s: &Shell, host: &str, p: &Palette) -> El {
    let locked = s
        .live
        .as_ref()
        .and_then(|live| live.connections.as_ref())
        .and_then(|hosts| hosts.get(host))
        .is_some_and(|status| status.state == crate::engine::ConnectionState::Locked);
    el().size(6.0, 6.0)
        .radius(3.0)
        .fill(if sidebar_host_connected(s, host) {
            p.success
        } else if locked {
            p.warning
        } else {
            p.muted.alpha(0.5)
        })
        .a11y_hidden()
}

fn sidebar_popup(s: &Shell, width: f32, p: &Palette) -> El {
    let anchor = s
        .sidebar
        .bursts_menu
        .as_ref()
        .map(|t| t.key("bursts-menu"))
        .unwrap_or_else(|| "project-scope".into());
    let close = anchor.clone();
    let mut popup = col()
        .key(format!("{anchor}-popup"))
        .role("menu")
        .label(if s.sidebar.scope_menu {
            "Project options"
        } else {
            "Bursts show, sort and actions"
        })
        .focus_group()
        .anchored(
            anchor,
            rune::Side::Bottom,
            if s.sidebar.scope_menu {
                rune::Align::Start
            } else {
                rune::Align::End
            },
            4.0,
        )
        .anchored_round()
        .min_w(160.0)
        .padding(4.0)
        .radius(8.0)
        .backdrop_blur(BackdropBlur::new(12.0).saturate(1.14))
        .fill(p.popover)
        .border(1.0, p.popover_border)
        .border_layout()
        .box_shadow(Shadow {
            x: 0.0,
            y: 18.0,
            blur: 44.0,
            spread: -18.0,
            color: rune::Color::BLACK.alpha(if p.dark { 0.8 } else { 0.55 }),
            inset: false,
        })
        .modal_tx(true, move |s: &mut Shell, tx: &mut Tx| {
            s.sidebar.scope_menu = false;
            s.sidebar.bursts_menu = None;
            tx.focus(close.clone(), false);
        });
    let item = |key: String, label: String, description: String, selected: bool| {
        row()
            .key(key)
            .role("menuitem")
            .label(label)
            .description(description)
            .checked(selected)
            .focusable(true)
            .press_on_return()
            .no_focus_ring()
            .focus_fill(p.accent)
            .hover_fill(p.accent)
            .fill(if selected {
                p.fg.alpha(0.08)
            } else {
                rune::Color::TRANSPARENT
            })
            .min_h(28.0)
            .px(8.0)
            .radius(4.0)
            .gap(6.0)
            .center_y()
    };
    if s.sidebar.scope_menu {
        // SelectPopup matches the trigger with a one-point border outside its list. The
        // actual 255pt trigger has 247pt item surfaces and 44pt namesake project options.
        popup = popup.w((width - 15.0).max(160.0));
        let projects = s.sidebar_projects();
        let provisional = s.provisional_projects();
        let selected_scope = s.sidebar_effective_scope();
        let activate = |row: El, scope: Scope, lead: bool| {
            row.on_press(move |s: &mut Shell, tx: &mut Tx| {
                s.sidebar.choose_scope(scope.clone());
                s.sidebar.search = TextEdit::default();
                s.clear_worker_selection();
                s.sidebar.scope_menu = false;
                if let Some(project) = scope.project() {
                    let drawer_open = s.sidebar.drawer_open;
                    s.open_provision_page(Selection::Project(project, lead), tx);
                    if !drawer_open {
                        tx.focus("project-scope", false);
                    }
                } else {
                    tx.focus("project-scope", false);
                }
            })
        };
        for (scope, label) in &projects {
            let Scope::Project { host, key } = scope else {
                continue;
            };
            let location = crate::sidebar::project_location(key);
            let disambiguate =
                host != "local" || projects.iter().filter(|(_, other)| other == label).count() > 1;
            let connected = sidebar_host_connected(s, host);
            let attention = Attention::in_scope(s, scope);
            // No portfolio row: the renderer's `recovery.resume` returns to its Team Lead page.
            let pending = provisional
                .iter()
                .any(|(project, _)| project.host == *host && project.key == *key);
            let name = if disambiguate {
                format!("{label} · {}", host_label(host))
            } else {
                label.clone()
            };
            let option = item(
                scope.project().map_or_else(
                    || Target::session(host, key).key("sidebar-scope-project"),
                    |project| format!("project-open:{}", project.key()),
                ),
                name,
                if pending {
                    format!("Open the unfinished Team Lead for {label} at {location} on host {host}. Opening it sends nothing.")
                } else if scope.project().is_some() {
                    format!("Open the dashboard for {label} at {location} on host {host}.")
                } else {
                    format!("Shows project {label} on host {host}. Project location: {location}.")
                } + &attention.after(),
                selected_scope
                    .as_ref()
                    .is_some_and(|selected| selected.matches(scope)),
            )
            .h(if disambiguate { 44.0 } else { 28.0 })
            .child(
                col()
                    .grow(1.0)
                    .min_w(0.0)
                    .child(text(label.as_str()).font(SM).color(p.fg).truncate())
                    .children(disambiguate.then(|| {
                        row()
                            .gap(4.0)
                            .center_y()
                            .min_w(0.0)
                            .children((host != "local").then(|| sidebar_host_dot(s, host, p)))
                            .child(text(host_label(host)).font(XS).color(if connected {
                                p.success_fg
                            } else {
                                p.muted
                            }))
                            .child(text("·").font(XS).color(p.muted))
                            .child(text(location).font(XS).color(p.muted).grow(1.0).truncate())
                    })),
            );
            let option = attention.show(option, &Target::session(host, key), true, p);
            popup = popup.child(activate(option, scope.clone(), pending));
        }
        let has_other = s.sidebar_has_other();
        if has_other {
            let attention = Attention::in_scope(s, &Scope::Other);
            let other = item(
                "sidebar-scope-other".into(),
                "Other sessions".into(),
                "Shows sessions not assigned to a project on any connected host.".to_owned()
                    + &attention.after(),
                selected_scope == Some(Scope::Other),
            )
            .h(28.0)
            .child(text("Other sessions").font(SM).color(p.fg).grow(1.0));
            popup = popup.child(activate(
                attention.show(other, &Target::session("scope", "other"), true, p),
                Scope::Other,
                false,
            ));
        }
        if !projects.is_empty() || has_other {
            popup = popup.child(
                row()
                    .key("sidebar-scope-add-separator")
                    .h(1.0)
                    .mx(8.0)
                    .my(4.0)
                    .fill(p.border)
                    .a11y_hidden(),
            );
        }
        let picker_available = s.live.is_some();
        let mut add = menu_item(
            "sidebar-scope-add-project".into(),
            "Add project…",
            if picker_available {
                "Open the project folder picker for This Mac or a connected desktop host.".into()
            } else {
                format!("Opens the project folder picker for this sidebar. {UNAVAILABLE}")
            },
            &theme::PLUS,
            p.fg,
            p.muted,
            p,
        );
        if picker_available {
            add = add
                .aria_disabled(false)
                .opacity(1.0)
                .press_on_return()
                .on_press(|s: &mut Shell, tx: &mut Tx| s.open_add_project_from_sidebar(tx));
        }
        popup = popup.child(add);
    } else if let Some(target) = &s.sidebar.bursts_menu {
        let current_show = s.sidebar_show();
        let current_sort = s.sidebar.sort.unwrap_or(Sort::Status);
        let heading = |which: &str| {
            row()
                .key(target.key(&format!("bursts-{which}-heading")))
                .role("heading")
                .label(which.to_owned())
                .h(28.0)
                .px(8.0)
                .center_y()
                .child(text(which.to_owned()).font(XS_MEDIUM).color(p.muted))
        };
        let separator = |which: &str| {
            row()
                .key(target.key(which))
                .h(1.0)
                .mx(8.0)
                .my(4.0)
                .fill(p.border)
                .a11y_hidden()
        };
        popup = popup.child(heading("Show"));
        for (name, show, detail) in [
            (
                "Open",
                Show::Active,
                "Show open bursts, including idle workers, and keep unread reports visible. Completed work remains in the fold.",
            ),
            (
                "Working",
                Show::Working,
                "Show workers whose live status is Working. Needs you, unread reports and the current conversation stay visible; other workers remain in the fold.",
            ),
            (
                "Needs you",
                Show::NeedsYou,
                "Show bursts with an open question or merge decision and keep the current conversation visible.",
            ),
            (
                "All",
                Show::All,
                "Show all bursts, including idle and completed work.",
            ),
        ] {
            let close = target.key("bursts-menu");
            popup = popup.child(
                item(
                    target.key(&format!("bursts-show-{show:?}")),
                    name.into(),
                    format!("{detail} Applies across the sidebar."),
                    show == current_show,
                )
                .h(28.0)
                .child(text(name).font(SM).color(p.fg).grow(1.0))
                .on_press(move |s: &mut Shell, tx: &mut Tx| {
                    s.sidebar.show = Some(show);
                    s.sidebar.bursts_menu = None;
                    tx.focus(close.clone(), false);
                }),
            );
        }
        popup = popup
            .child(separator("bursts-sort-separator"))
            .child(heading("Sort"));
        for (name, sort) in [
            ("Status", Sort::Status),
            ("Recent", Sort::Recent),
            ("Name", Sort::Name),
        ] {
            let close = target.key("bursts-menu");
            popup = popup.child(
                item(
                    target.key(&format!("bursts-sort-{sort:?}")),
                    name.into(),
                    format!("Sort bursts by {name} across the sidebar."),
                    sort == current_sort,
                )
                .h(28.0)
                .child(text(name).font(SM).color(p.fg).grow(1.0))
                .on_press(move |s: &mut Shell, tx: &mut Tx| {
                    s.sidebar.sort = Some(sort);
                    s.sidebar.bursts_menu = None;
                    tx.focus(close.clone(), false);
                }),
            );
        }
        if let Some(session) = s.nav.session(&target.host, &target.session) {
            let scope = format!("{} on host {}", session.name, session.host);
            let finished = s.sidebar_finished_count(target);
            let retire_label = finished.map_or_else(
                || "Retire finished".to_owned(),
                |n| format!("Retire finished ({n})"),
            );
            let closes = crate::dashboard::retire_batch::recipients(
                s,
                target,
                crate::dashboard::retire_batch::Source::Finished,
            );
            let unavailable = closes.as_deref().and_then(|closes| {
                crate::dashboard::retire_batch::finished_unavailable(s, target, closes)
            });
            let retire_help = if finished == Some(0) {
                format!("No finished agents to retire in {scope}.")
            } else {
                format!(
                    "Retires finished agents in {scope}. {}",
                    unavailable.unwrap_or(if closes.is_some() {
                        "Opens an exact confirmation. The owner checks each worker is still finished before retiring it."
                    } else {
                        "The finished workers cannot be verified against their owning Board."
                    })
                )
            };
            let retire = menu_item(
                target.key("bursts-retire-finished"),
                &retire_label,
                retire_help,
                &theme::POWER,
                p.fg,
                p.muted,
                p,
            )
            .gap(6.0);
            let retire = if let Some(closes) =
                closes.filter(|closes| !closes.is_empty() && unavailable.is_none())
            {
                let own = target.clone();
                retire
                    .aria_disabled(false)
                    .opacity(1.0)
                    .press_on_return()
                    .on_press(move |s: &mut Shell, tx: &mut Tx| {
                        if s.sidebar.bursts_menu.as_ref() == Some(&own) {
                            crate::dashboard::retire_batch::open(
                                s,
                                tx,
                                &own,
                                crate::dashboard::retire_batch::Source::Finished,
                                &closes,
                                &own.key("bursts-menu"),
                            );
                        }
                    })
            } else {
                retire
            };
            let marks = target.clone();
            let mut mark_read = menu_item(
                target.key("bursts-menu-mark-read"),
                "Mark all read",
                format!("Marks every burst of {scope} read."),
                &theme::CHECK_CHECK,
                p.fg,
                p.muted,
                p,
            );
            if s.sidebar_has_unread_bursts(session) {
                mark_read = mark_read
                    .aria_disabled(false)
                    .opacity(1.0)
                    .press_on_return()
                    .on_press(move |s: &mut Shell, tx: &mut Tx| {
                        s.sidebar_mark_read(&marks);
                        s.sidebar.bursts_menu = None;
                        tx.focus(marks.key("bursts-menu"), false);
                    });
            }
            let selecting = s.worker_selection.selecting(target);
            let select = target.clone();
            let selection_action = menu_item(target.key("bursts-menu-select"), if selecting {"Done selecting"} else {"Select…"}, if selecting {format!("Finishes selecting workers and clears the selection in {scope}.")} else {format!("Enables tap or keyboard selection of multiple workers in {scope}. The current conversation stays open.")}, if selecting {&theme::X} else {&theme::LIST_CHECKS},p.fg,p.muted,p)
                .aria_disabled(false).opacity(1.0).press_on_return().on_press(move |s:&mut Shell,tx:&mut Tx| { s.toggle_worker_selection_mode(&select); s.sidebar.bursts_menu=None; tx.focus(select.key("bursts-menu"),false); });
            popup = popup
                .child(separator("bursts-action-separator"))
                .child(retire)
                .child(mark_read)
                .child(selection_action);
        }
    }
    popup
}

fn host_label(host: &str) -> &str {
    if host == "local" { "This Mac" } else { host }
}

/// Sessions grouped under their host as `Other sessions` lists them, each with its workers.
fn sidebar_list(s: &Shell, p: &Palette) -> El {
    let open = if s.archived_chat.current().is_some() {
        None
    } else {
        s.nav.open_target()
    };
    let mut list = col()
        .key("sidebar-list")
        .role("listbox")
        .multiselectable(true)
        .label("Sessions and workers")
        .description_static("Up and Down move between sessions and workers on every host; Return opens the focused one.")
        .chain_on_key_preview(|s: &mut Shell, event: &KeyEvent, tx: &mut Tx| {
            if event.mods != Default::default() || !matches!(event.key, Key::Up | Key::Down | Key::Home | Key::End) {
                return false;
            }
            let results = s.sidebar_result_targets();
            let key = |t: &Target| t.key(if t.worker.is_some() { "worker" } else { "session" });
            let Some(index) = results.iter().position(|t| tx.focused() == Some(key(t).as_str())) else {
                return false;
            };
            let next = match event.key {
                Key::Up if index == 0 => {
                    tx.focus("sidebar-search", true);
                    return true;
                }
                Key::Up => index - 1,
                Key::Down => (index + 1).min(results.len() - 1),
                Key::Home => 0,
                Key::End => results.len() - 1,
                _ => unreachable!(),
            };
            tx.focus(key(&results[next]), true);
            true
        })
        .gap(1.0) // gap-px
        .px(8.0)
        .pb(8.0)
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec::default())
        .scroll_edge_fade(12.0); // --fade-size
    let filtered = s.sidebar_sessions();
    let searching = !s.sidebar.query().is_empty();
    let shortcuts = s.missing_lead_shortcuts();
    let has_shortcuts = !shortcuts.is_empty();
    for (project, name, lead) in shortcuts {
        list = list.child(project_shortcut_row(s, project, &name, lead, p));
    }
    list = list.children(crate::provision::orphaned_assignments(s, &filtered, p));
    let hosts = s.sidebar_hosts(&filtered);
    for (host, _) in &s.nav.hosts {
        list = list.children(list_error(s, host, p));
    }
    list = list.children(crate::start::sidebar_note(s, p));
    for host in &hosts {
        let sessions: Vec<&Session> = filtered
            .iter()
            .copied()
            .filter(|x| x.host == *host)
            .collect();
        if hosts.len() > 1 || *host != "local" {
            let expanded = searching || !s.sidebar.folded_hosts.contains(*host);
            list = list.child(shelf(host, sessions.len(), expanded, p));
            if !expanded {
                continue;
            }
        }
        let mut kind = None;
        for session in sessions {
            if s.sidebar_effective_scope() == Some(Scope::Other) && kind != Some(session.kind) {
                kind = Some(session.kind);
                let (purpose, title) = match session.kind {
                    SessionKind::Effort => ("unassigned-efforts", "Unassigned efforts"),
                    SessionKind::Plain => ("plain-sessions", "Rex sessions"),
                };
                list = list.child(
                    text(title)
                        .key(host_key(purpose, host))
                        .role("heading")
                        .font(XS_MEDIUM)
                        .color(p.muted)
                        .pl(10.0)
                        .pt(8.0)
                        .pb(2.0),
                );
            }
            let target = Target::session(&session.host, &session.id);
            let folder = searching
                || s.history
                    .folder_open(&target.key("session"), s.live.is_some());
            if let Some(lead) = s.team_lead_worker(session) {
                list = list.child(team_lead_row(s, session, lead, open, p));
            } else if let Some(project) = s.project_lead_scope(session) {
                list = list.child(project_shortcut_row(
                    s,
                    project,
                    s.session_display_name(session),
                    true,
                    p,
                ));
            }
            list = list.child(session_row(
                s,
                session,
                open,
                s.menu.as_ref() == Some(&target),
                folder,
                p,
            ));
            if folder {
                list = session_children(s, list, session, open, &s.operator, p);
            }
        }
    }
    if searching && filtered.is_empty() && !has_shortcuts {
        list = list.child(
            text("No matches")
                .key("sidebar-no-matches")
                .font(XS)
                .color(p.muted)
                .padding(10.0),
        );
    }
    list
}

/// `LoadError title="Could not list efforts"`: why one host's list may be out of date, over the
/// rows it last sent. A host that is away has its shelf's dot and its own pages' notice instead,
/// except This Mac: nothing works without its engine, so what stopped it shows here.
fn list_error(s: &Shell, host: &str, p: &Palette) -> Option<El> {
    let live = s.live.as_ref()?;
    if s.nav.away(host) {
        return (host == "local")
            .then(|| crate::start::sidebar_engine_error(s, p))
            .flatten();
    }
    let at = host_label(host);
    let (why, retry) = match live.client.list_error(host) {
        Some("ambiguous_session") => (
            "Several sessions share a name there, so they are left out. Rename them, then retry."
                .to_owned(),
            true,
        ),
        Some(code) => (format!("The list could not be read ({code})."), true),
        // It is read again by itself as soon as Rex answers.
        None => (s.nav.stale_reason(host)?, false),
    };
    let retry = retry.then(|| {
        let host = host.to_owned();
        small_button(
            host_key("sessions-retry", &host),
            "Retry",
            format!("Reads the efforts and sessions on host {host} again."),
            None,
            p,
        )
        .press_on_return()
        .on_press(move |s: &mut Shell, _: &mut Tx| s.retry_list(&host))
    });
    let title = format!("Could not list efforts on {at}");
    Some(load_error(host_key("sessions-error", host), title, why, retry, p).mb(8.0))
}

/// A host shelf (`CollapsibleSectionHeader tone="muted"`, `mx-0.5 h-8`).
fn shelf(host: &str, count: usize, expanded: bool, p: &Palette) -> El {
    let name = host.to_owned();
    row()
        .key(host_key("shelf", host))
        .role("button")
        .label(host_label(host).to_owned())
        .description(format!("Shows or hides the sessions on host {host}."))
        .expanded(expanded)
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .on_press(move |s: &mut Shell, _: &mut Tx| {
            if !s.sidebar.folded_hosts.remove(&name) {
                s.sidebar.folded_hosts.insert(name.clone());
            }
        })
        .mx(2.0)
        .h(32.0)
        .px(8.0)
        .gap(8.0)
        .center_y()
        .radius(6.0)
        .child(
            text(host_label(host).to_owned())
                .font(XS_MEDIUM)
                .color(p.muted)
                .shrink()
                .truncate(),
        )
        .child(row().grow(1.0).min_w(8.0))
        .child(text(count.to_string()).font(XS).color(p.muted))
        .child(
            icon(
                if expanded {
                    &theme::CHEVRON_DOWN
                } else {
                    &theme::CHEVRON_RIGHT
                },
                12.0,
            )
            .color(p.muted)
            .a11y_hidden(),
        )
}

/// What an effort's row says is waiting: `effortAttentionSummary` and the effort's problems.
struct Attention<'a> {
    /// Questions and current merge decisions. Archiving one here does not answer it.
    actionable: usize,
    /// Completion reports not read on this Mac.
    unread: usize,
    problems: &'a [String],
}

impl<'a> Attention<'a> {
    fn of(s: &'a Shell, session: &'a Session) -> Self {
        let target = Target::session(&session.host, &session.id);
        let signals = s.dashboard.listing(&target).map(|row| &row.signals);
        // An effort whose Board is not read yet has only what the portfolio says of it.
        let listed = signals.filter(|_| s.dashboard.home(&target).is_none());
        let inbox = listed
            .and_then(|signals| signals.inbox.as_deref())
            .unwrap_or(&session.inbox);
        Self {
            actionable: match listed {
                Some(signals) => signals.actionable() as usize,
                None => inbox
                    .iter()
                    .filter(|i| i.kind != InboxKind::Done && i.actionable)
                    .count(),
            },
            unread: inbox
                .iter()
                .filter(|i| i.kind == InboxKind::Done && !s.operator.is_read(session, i))
                .count(),
            problems: signals.map_or(&[], |signals| &signals.problems),
        }
    }

    /// The questions, merges and unread reports of everything a project choice lists
    /// (`projectAttentionSummary`).
    fn in_scope(s: &'a Shell, scope: &Scope) -> Self {
        let mut all = Self {
            actionable: 0,
            unread: 0,
            problems: &[],
        };
        for session in &s.nav.sessions {
            let target = Target::session(&session.host, &session.id);
            if s.sidebar_scope_for(&target).matches(scope) {
                let one = Self::of(s, session);
                all.actionable += one.actionable;
                all.unread += one.unread;
            }
        }
        all
    }

    /// [`Attention::said`] as the end of a description.
    fn after(&self) -> String {
        match self.said() {
            said if said.is_empty() => said,
            said => format!(" {said}"),
        }
    }

    /// Whether no count shows.
    fn is_clear(&self) -> bool {
        self.actionable == 0 && self.unread == 0
    }

    /// The same in words, after the row's own description.
    fn said(&self) -> String {
        let mut said = vec![];
        if self.actionable > 0 {
            said.push(format!("{} needs you.", self.actionable));
        }
        if self.unread > 0 {
            said.push(format!("{} unread completions.", self.unread));
        }
        if !self.problems.is_empty() {
            said.push(format!("Has problems: {}", self.problems.join(" ")));
        }
        said.join(" ")
    }

    /// `attentionStatus`' dot and, on a closed folder or a row without one, the counts.
    fn show(&self, mut row_el: El, target: &Target, counts: bool, p: &Palette) -> El {
        let dot = if self.actionable > 0 {
            Some(p.warning)
        } else if !self.problems.is_empty() {
            Some(p.destructive)
        } else {
            (self.unread > 0).then_some(p.success)
        };
        let failed = self.actionable == 0 && !self.problems.is_empty();
        if let Some(color) = dot
            && (failed || !counts || self.is_clear())
        {
            let said = if self.actionable > 0 {
                "Needs you"
            } else if failed {
                "Has problems"
            } else {
                "Unread completions"
            };
            row_el = row_el.child(
                row() // size-1.5 rounded-full
                    .key(target.key("folder-status"))
                    .label(said)
                    .size(6.0, 6.0)
                    .radius(3.0)
                    .fill(color),
            );
        }
        let count = |purpose: &str, n: usize, said: &str, glyph, color| {
            (counts && n > 0).then(|| {
                row()
                    .key(target.key(purpose))
                    .label(format!("{n} {said}"))
                    .gap(4.0)
                    .center_y()
                    .child(icon(glyph, 12.0).color(color))
                    .child(text(n.to_string()).font(XS).color(color))
            })
        };
        row_el
            .children(count(
                "needs-you",
                self.actionable,
                "needs you",
                &theme::CIRCLE_HELP,
                p.warning_fg,
            ))
            .children(count(
                "unread-completions",
                self.unread,
                "unread completions",
                &theme::MAIL,
                p.success_fg,
            ))
    }
}

/// A session's folder row (`SidebarProjectFolderHeader`): the effort or terminal icon, its name,
/// and the collapse chevron with the hidden row menu's place beside it (`end-1.5`, two size-6).
fn session_row(
    s: &Shell,
    session: &Session,
    open: Option<&Target>,
    menu_open: bool,
    folder: bool,
    p: &Palette,
) -> El {
    let target = Target::session(&session.host, &session.id);
    let project = s.project_lead_scope(session);
    let name = if project.is_some() {
        "Dashboard"
    } else {
        &session.name
    };
    let effort_label = if project.is_some() {
        "Team Lead"
    } else {
        &session.name
    };
    let effort_scope = if project.is_some() {
        format!(
            "Team Lead for {} (session {})",
            s.session_display_name(session),
            session.id
        )
    } else {
        session.name.clone()
    };
    let (what, glyph) = match session.kind {
        SessionKind::Effort => ("effort", &theme::EFFORT),
        SessionKind::Plain => ("plain Rex session", &theme::TERMINAL_THIN),
    };
    let (description, glyph) = if project.is_some() {
        (
            format!(
                "Open the project dashboard for {} on host {}.",
                s.session_display_name(session),
                session.host
            ),
            &theme::LAYOUT_DASHBOARD,
        )
    } else {
        (
            format!(
                "Open the {} {what} (session {}) on host {}.{}",
                session.name,
                session.id,
                session.host,
                if s.sidebar_scope_for(&target) == Scope::Other {
                    match session.kind {
                        SessionKind::Effort => {
                            " This effort is already registered and has no known project."
                        }
                        SessionKind::Plain => " This is an unmanaged Rex session, not an effort.",
                    }
                } else {
                    ""
                }
            ),
            glyph,
        )
    };
    let selected = matches!((&s.nav.selection, &project), (Selection::Project(shown, false), Some(project)) if shown == project);
    let attention = s
        .team_lead_worker(session)
        .is_none()
        .then(|| Attention::of(s, session));
    let attention = attention.as_ref();
    let description = match attention.map(Attention::said) {
        Some(said) if !said.is_empty() => format!("{description} {said}"),
        _ => description,
    };
    let mut option = nav_row(
        target.clone(),
        name,
        description,
        if selected { Some(&target) } else { open },
        8.0,
        p,
    )
    .w_full()
    .h(32.0)
    .pl(10.0) // --sidebar-row-content-inset
    .pr(64.0) // pe-16: the trailing chevron and menu
    .gap(10.0)
    .center_y()
    .child(icon(glyph, 12.0).color(p.muted.alpha(0.6)))
    .child(
        text(name)
            .font(SM_MEDIUM)
            .color(p.fg.alpha(0.9))
            .grow(1.0)
            .min_w(0.0)
            .truncate(),
    );
    option = match attention {
        // The Team Lead row beside a project's dashboard says it for both.
        Some(attention) => attention.show(option, &target, !folder, p),
        None => option,
    };
    if !folder && attention.is_none_or(Attention::is_clear) && !session.workers.is_empty() {
        option = option.child(
            text(session.workers.len().to_string())
                .font(XS)
                .color(p.muted),
        );
    }
    let fold_key = target.key("session");
    let mut trailing = row()
        .key(target.key("session-row-actions"))
        .pin(None, Some(4.0), Some(6.0), None) // absolute inset-y-0 end-1.5, items-center
        .child(icon_button(
            row()
                .key(target.key("collapse"))
                .role("button")
                .label(format!(
                    "{} {}",
                    if folder { "Collapse" } else { "Expand" },
                    effort_label
                ))
                .description(format!(
                    "Shows or hides the blocks of {} on host {} in the sidebar. Left and Right on its row do the same.",
                    effort_scope, session.host
                ))
                .expanded(folder)
                .hover_fill(p.accent)
                .on_press(move |s: &mut Shell, tx: &mut Tx| {
                    tx.instant();
                    s.history.set_folder(fold_key.clone(), !folder);
                })
                .radius(6.0),
            if folder { &theme::CHEVRON_DOWN } else { &theme::CHEVRON_RIGHT },
            24.0,
            12.0,
            p.muted,
        ));
    if session.kind == SessionKind::Effort {
        // `RowMenuButton`: shown on hover and while its menu is open. Out of the arrow-key order
        // like React's; right-click, the Menu key or Shift+F10 on the row open it too.
        let menu_target = target.clone();
        option = option.on_secondary_press(move |s: &mut Shell, _, tx: &mut Tx| {
            s.toggle_menu(menu_target.clone(), tx)
        });
        let menu_target = target.clone();
        trailing = trailing.child(
            icon_button(
                row()
                    .key(target.key("row-menu"))
                    .role("button")
                    .label(format!("{effort_label}: actions"))
                    .description(format!(
                        "Opens the actions for the {} effort on host {}: Sweep finished work… and Archive effort….",
                        effort_scope, session.host
                    ))
                    .expanded(menu_open)
                    .radius(8.0)
                    // `ghost-muted`: `bg-accent` and the foreground while hovered or open.
                    .fill(if menu_open { p.accent } else { rune::Color::TRANSPARENT })
                    .hover_fill(p.accent)
                    .on_press(move |s: &mut Shell, tx: &mut Tx| s.toggle_menu(menu_target.clone(), tx)),
                &theme::ELLIPSIS,
                24.0,
                14.0,
                if menu_open { p.fg } else { p.muted },
            )
            .group_opacity(if menu_open { 1.0 } else { 0.0 }, 1.0),
        );
    }
    row()
        .key(target.key("session-row"))
        .mt(8.0) // mt-2
        .hover_group_pointer()
        .child(option)
        .child(trailing)
}

/// `SidebarRowMenu`'s popup for an effort row: Sweep, a separator, then the destructive Archive.
/// Escape or a press outside closes it and returns focus to the row.
///
/// The first item takes focus either way; its `bg-accent` highlight shows only when the keyboard
/// opened the menu (focus-visible), as Base UI highlights nothing on a pointer open.
fn row_menu(s: &Shell, target: &Target, session: &Session, p: &Palette) -> El {
    let (label, scope) = if s.project_lead_scope(session).is_some() {
        (
            "Team Lead",
            format!(
                "Team Lead for {} (session {})",
                s.session_display_name(session),
                session.id
            ),
        )
    } else {
        (session.name.as_str(), session.name.clone())
    };
    let on = format!("{scope} on host {}", session.host);
    let close_to = target.key("session");
    let description = format!("Opens the {on} effort's lead block in Rex.");
    let lead = s
        .dashboard
        .home(target)
        .and_then(|home| home.orchestrator.as_ref())
        .map(|id| Target::worker(&target.host, &target.session, id));
    let upkeep = |action: crate::dashboard::Upkeep,
                  purpose: &str,
                  label: &str,
                  description: String,
                  glyph: &'static Icon,
                  tone: rune::Color| {
        let unavailable = crate::dashboard::sidebar_effort_upkeep_unavailable(s, target, action);
        let description = match unavailable {
            Some(reason) => format!("{description} {reason}"),
            None => description,
        };
        let item = menu_item(
            target.key(purpose),
            label,
            description,
            glyph,
            tone,
            tone.alpha(0.8),
            p,
        );
        if unavailable.is_none() {
            let own = target.clone();
            item.aria_disabled(false)
                .opacity(1.0)
                .press_on_return()
                .on_press(move |s: &mut Shell, tx: &mut Tx| {
                    crate::dashboard::open_sidebar_effort_upkeep(s, tx, &own, action)
                })
        } else {
            item
        }
    };
    let sweep = upkeep(
        crate::dashboard::Upkeep::Sweep,
        "sweep",
        "Sweep finished work…",
        format!("Preview cleaning up merged work in the {on} effort before anything changes."),
        &theme::BRUSH_CLEANING,
        p.fg,
    );
    col()
        .key(target.key("row-menu-popup"))
        .role("menu")
        .label(format!("{label}: actions"))
        .anchored(
            target.key("row-menu"),
            rune::Side::Bottom,
            rune::Align::End,
            4.0,
        )
        .anchored_round()
        .modal_tx(true, move |s: &mut Shell, tx: &mut Tx| {
            s.menu = None;
            tx.focus(close_to.clone(), false);
        })
        .min_w(128.0)
        .padding(4.0) // p-1
        .radius(8.0) // rounded-lg
        // `dropdown-glass`: blur(--glass-blur) saturate(--glass-saturation) under the tint.
        .backdrop_blur(BackdropBlur::new(12.0).saturate(1.14))
        .fill(p.popover)
        .border(1.0, p.popover_border)
        .border_layout()
        .box_shadow(Shadow {
            x: 0.0,
            y: 18.0,
            blur: 44.0,
            spread: -18.0,
            color: rune::Color::BLACK.alpha(if p.dark { 0.8 } else { 0.55 }),
            inset: false,
        })
        // `Sidebar.tsx`'s effort actions: Open in Rex (the lead's block), Sweep, then Archive.
        .child(crate::worker_actions::open_rex::control(
            s,
            lead,
            menu_item(
                target.key("open-in-rex"),
                "Open in Rex",
                description.clone(),
                &theme::REX,
                p.fg,
                // `RexIcon` is an image, so the item's `[&>svg]:opacity-80` does not dim it.
                if p.dark {
                    rune::Color::WHITE
                } else {
                    rune::Color::BLACK
                },
                p,
            ),
            description,
            target.key("session"),
            true,
            p,
        ))
        .child(sweep.autofocus())
        // `MenuSeparator`: `mx-2 my-1 h-px bg-border`.
        .child(row().h(1.0).mx(8.0).my(4.0).fill(p.border).a11y_hidden())
        .child(upkeep(
            crate::dashboard::Upkeep::Archive,
            "archive-effort",
            "Archive effort…",
            format!("Preview archiving the {on} effort and what it leaves on disk."),
            &theme::ARCHIVE,
            p.destructive,
        ))
}

/// A `MenuItem` (`min-h-7 px-2 py-1 gap-2 text-sm`, icon `size-4`), disabled
/// (`opacity-64`). It stays focusable so its target can be read, but cannot be activated.
fn menu_item(
    key: String,
    label: &str,
    description: String,
    glyph: &'static Icon,
    color: rune::Color,
    icon_color: rune::Color,
    p: &Palette,
) -> El {
    row()
        .key(key)
        .role("menuitem")
        .label(label)
        .description(description)
        .focusable(true)
        .aria_disabled(true)
        // `data-highlighted:bg-accent`, by keyboard or hover; menu items draw no ring.
        .no_focus_ring()
        .focus_fill(p.accent)
        .hover_fill(p.accent)
        .min_h(28.0)
        .px(8.0)
        .py(4.0)
        .gap(8.0)
        .center_y()
        .radius(6.0)
        .opacity(0.64)
        .child(icon(glyph, 16.0).color(icon_color).mx(-2.0))
        .child(text(label.to_owned()).font(SM).color(color))
}

/// Worker actions share the effort popup styling but stay scoped to the worker or its selection.
fn worker_menu(s: &Shell, target: &Target, session: &Session, worker: &Worker, p: &Palette) -> El {
    let scope = format!(
        "{} ({}) in {} on host {}",
        worker.name, worker.id, session.name, session.host
    );
    let close_to = target.key("worker");
    let mut menu = col()
        .key(target.key("worker-menu-popup"))
        .role("menu")
        .label(format!("{}: actions", worker.name))
        .anchored(
            target.key("row-menu"),
            rune::Side::Bottom,
            rune::Align::End,
            4.0,
        )
        .anchored_round()
        .modal_tx(true, move |s: &mut Shell, tx: &mut Tx| {
            s.menu = None;
            tx.focus(close_to.clone(), false);
        })
        // MenuPopup defaults to min(10rem, viewport - 2rem), growing to fit longer labels.
        .min_w(160.0)
        .padding(4.0)
        .radius(8.0)
        .backdrop_blur(BackdropBlur::new(12.0).saturate(1.14))
        .fill(p.popover)
        .border(1.0, p.popover_border)
        .border_layout()
        .box_shadow(Shadow {
            x: 0.0,
            y: 18.0,
            blur: 44.0,
            spread: -18.0,
            color: rune::Color::BLACK.alpha(if p.dark { 0.8 } else { 0.55 }),
            inset: false,
        });
    let targets = s.worker_selection.targets(target, &session.workers);
    let multiple = targets.len() > 1;
    if !multiple {
        let description = format!(
            "Opens {} in {} on host {} in Rex.",
            worker.name, session.name, session.host
        );
        menu = menu.child(crate::worker_actions::open_rex::control(
            s,
            Some(target.clone()),
            menu_item(
                target.key("worker-open-in-rex"),
                "Open in Rex",
                description.clone(),
                &theme::REX,
                p.fg,
                p.fg,
                p,
            ),
            description,
            target.key("worker"),
            true,
            p,
        ));
    }
    let has_report = targets.iter().any(|t| {
        session.inbox.iter().any(|i| {
            i.kind == InboxKind::Done
                && i.block.as_ref() == t.worker.as_ref()
                && i.key(&session.host, &session.id).is_some()
        })
    });
    let read = multiple || s.operator.unread_report(session, &worker.id);
    let label = if multiple {
        format!("Mark {} read", targets.len())
    } else if read {
        "Mark read".into()
    } else {
        "Mark unread".into()
    };
    let description = if multiple {
        format!(
            "Marks completion reports for the selected {} workers in {} on host {} as read.",
            targets.len(),
            session.name,
            session.host
        )
    } else {
        format!(
            "Marks completion reports for {scope} as {}.",
            if read { "read" } else { "unread" }
        )
    };
    let mark_target = target.clone();
    let mark = menu_item(
        target.key("worker-mark-read"),
        &label,
        description,
        if read {
            &theme::CHECK_CHECK
        } else {
            &theme::MAIL
        },
        p.fg,
        p.muted,
        p,
    );
    menu = menu.child(if has_report {
        mark.aria_disabled(false)
            .opacity(1.0)
            .press_on_return()
            .autofocus()
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                s.worker_mark_read(&mark_target, read);
                s.toggle_menu(mark_target.clone(), tx);
            })
    } else {
        mark.description(format!(
            "No completion report is available to mark for {scope}."
        ))
        .focusable(false)
    });
    let action_target = target.clone();
    if multiple {
        menu = menu.child(
            menu_item(
                target.key("worker-clear-selection"),
                "Clear selection",
                format!(
                    "Clears the worker selection in {} on host {}.",
                    session.name, session.host
                ),
                &theme::X,
                p.fg,
                p.muted,
                p,
            )
            .aria_disabled(false)
            .opacity(1.0)
            .press_on_return()
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                s.clear_worker_selection();
                s.toggle_menu(action_target.clone(), tx);
            }),
        );
    } else {
        let copy = menu_item(
            target.key("worker-copy-id"),
            "Copy block id",
            format!("Copies the block ID for {scope} to the clipboard."),
            &theme::COPY,
            p.fg,
            p.muted,
            p,
        )
        .aria_disabled(false)
        .opacity(1.0)
        .press_on_return();
        menu = menu.child(if has_report { copy } else { copy.autofocus() }.on_press(
            move |s: &mut Shell, tx: &mut Tx| {
                s.copy_worker_id(&action_target, tx);
                s.toggle_menu(action_target.clone(), tx);
            },
        ));
    }
    let closable = crate::worker_actions::close_targets(&s.nav, target, &targets);
    let label = if multiple {
        let count = closable.len();
        Some(format!("Retire {count} selected"))
    } else {
        closable.first().map(|worker| format!("{}…", worker.verb))
    };
    if let Some(label) = label {
        let recipients = closable
            .iter()
            .map(|worker| {
                format!(
                    "{} ({}, {}, {})",
                    worker.name,
                    worker.target.worker.as_deref().unwrap_or_default(),
                    worker.role,
                    worker.verb
                )
            })
            .collect::<Vec<_>>()
            .join(", ");
        let single = if multiple { None } else { closable.first() };
        let session_target = Target::session(&target.host, &target.session);
        let unavailable = if multiple {
            crate::dashboard::retire_batch::unavailable(s, &session_target, &closable)
        } else {
            single.and_then(|close| crate::dashboard::worker_close_unavailable(s, close))
        };
        let description = if recipients.is_empty() {
            format!(
                "No selected worker can be closed in {} on host {}.",
                session.name, session.host
            )
        } else {
            let reason = unavailable
                .unwrap_or("Opens an exact owner preview and confirmation before closing.");
            format!(
                "Closes {recipients} in {} on host {}. Chats and screens stay readable under Archived. Worktrees and branches stay for sweep. {reason}",
                session.name, session.host
            )
        };
        let item = menu_item(
            target.key("worker-retire"),
            &label,
            description,
            &theme::POWER,
            p.destructive,
            p.destructive,
            p,
        );
        let item = if let Some(close) = single.filter(|_| unavailable.is_none()).cloned() {
            item.aria_disabled(false)
                .opacity(1.0)
                .press_on_return()
                .on_press(move |s: &mut Shell, tx: &mut Tx| {
                    crate::dashboard::open_worker_close(s, tx, &close);
                })
        } else if multiple && !closable.is_empty() && unavailable.is_none() {
            let own = target.clone();
            item.aria_disabled(false)
                .opacity(1.0)
                .press_on_return()
                .on_press(move |s: &mut Shell, tx: &mut Tx| {
                    if s.menu.as_ref() == Some(&own) {
                        crate::dashboard::retire_batch::open(
                            s,
                            tx,
                            &session_target,
                            crate::dashboard::retire_batch::Source::Selected,
                            &closable,
                            &own.key("worker"),
                        );
                    }
                })
        } else {
            item
        };
        menu = menu
            .child(row().h(1.0).mx(8.0).my(4.0).fill(p.border).a11y_hidden())
            .child(item);
    }
    menu
}

/// What `EffortFolderRows` lists under an open folder: a plain session's promotion or an
/// unassigned effort's project assignment (Rune only, EFT-400), its Bursts
/// header and workers, or a line saying it has none.
fn session_children(
    s: &Shell,
    mut list: El,
    session: &Session,
    open: Option<&Target>,
    op: &Operator,
    p: &Palette,
) -> El {
    let target = Target::session(&session.host, &session.id);
    let make_effort = match session.kind {
        SessionKind::Effort => crate::provision::assign_controls(s, &target, session, p),
        // An effort whose config went keeps its session, and an unconfirmed assignment with it.
        SessionKind::Plain => crate::provision::assign_controls(s, &target, session, p)
            .or_else(|| Some(crate::provision::adopt_controls(s, &target, session, p))),
    };
    if session.workers.is_empty() {
        list = list.child(
            row()
                .key(target.key("no-blocks"))
                .h(32.0)
                .pl(36.0) // ps-9
                .pr(10.0)
                .center_y()
                .child(text("No blocks").font(XS).color(p.muted)),
        );
        return match make_effort {
            Some(el) => list.child(el),
            None => list,
        };
    }
    if let Some(el) = make_effort {
        list = list.child(el);
    }
    let (rows, rest) = s.sidebar_worker_rows(session);
    let groups = s.sidebar_block_groups(session);
    let orchestrator = s.sidebar_orchestrator(session);
    let ordered: Vec<_> = s
        .sidebar_visible_workers(session)
        .into_iter()
        .map(|worker| worker.id.clone())
        .collect();
    if let Some(worker) = orchestrator {
        list = list.child(worker_row(s, session, worker, open, op, p, &ordered));
    }
    let show_bursts =
        !rows.is_empty() || !rest.is_empty() || s.project_lead_scope(session).is_some();
    if show_bursts {
        list = list.child(bursts_header(s, &target, session, rows.len(), p));
    }
    if show_bursts && s.sidebar.bursts_open(session) {
        let show = s.sidebar_show();
        let rest_open = s.sidebar.rest_open(session, show);
        for worker in rows {
            list = list.child(worker_row(s, session, worker, open, op, p, &ordered));
        }
        if !rest.is_empty() {
            let fold = (target.clone(), show);
            let label = if show == Show::Active {
                "Completed"
            } else {
                "Other"
            };
            list = list.child(
                row()
                    .key(target.key("bursts-rest"))
                    .role("button")
                    .label(format!("{label} ({})", rest.len()))
                    .description(format!(
                        "Shows or hides the filtered workers of {} on host {}.",
                        session.name, session.host
                    ))
                    .expanded(rest_open)
                    .focusable(true)
                    .press_on_return()
                    .focus_ring(2.0, -2.0, p.ring)
                    .on_press(move |s: &mut Shell, _: &mut Tx| {
                        if !s.sidebar.expanded_rest.remove(&fold) {
                            s.sidebar.expanded_rest.insert(fold.clone());
                        }
                    })
                    .h(28.0)
                    .pl(36.0)
                    .center_y()
                    .gap(6.0)
                    .child(
                        icon(
                            if rest_open {
                                &theme::CHEVRON_DOWN
                            } else {
                                &theme::CHEVRON_RIGHT
                            },
                            12.0,
                        )
                        .color(p.muted)
                        .a11y_hidden(),
                    )
                    .child(
                        text(format!("{label} ({})", rest.len()))
                            .font(XS)
                            .color(p.muted),
                    ),
            );
            if rest_open {
                for worker in rest {
                    list = list.child(worker_row(s, session, worker, open, op, p, &ordered));
                }
            }
        }
    }
    for (role, label, workers) in groups {
        let expanded = s.sidebar_group_open(&target, role, workers.len());
        let fold = (target.clone(), role);
        let count = workers.len();
        list = list.child(
            row()
                .key(target.key(&format!("sidebar-blocks-{role}")))
                .role("button")
                .label(format!("{label} {count}"))
                .description(format!(
                    "Shows or hides the {count} {label} of {} on host {}.",
                    session.name, session.host
                ))
                .expanded(expanded)
                .focusable(true)
                .press_on_return()
                .focus_ring(2.0, -2.0, p.ring)
                .on_press(move |s: &mut Shell, _: &mut Tx| {
                    s.sidebar.block_groups_open.insert(fold.clone(), !expanded);
                })
                .ml(28.0)
                .h(32.0)
                .pl(8.0)
                .pr(10.0)
                .gap(8.0)
                .center_y()
                .child(text(label).font(XS_MEDIUM).color(p.muted))
                .child(row().grow(1.0))
                .child(text(count.to_string()).font(XS).color(p.muted))
                .child(
                    icon(
                        if expanded {
                            &theme::CHEVRON_DOWN
                        } else {
                            &theme::CHEVRON_RIGHT
                        },
                        12.0,
                    )
                    .color(p.muted)
                    .a11y_hidden(),
                ),
        );
        if expanded {
            for worker in workers {
                list = list.child(worker_row(s, session, worker, open, op, p, &ordered));
            }
        }
    }
    let selected = s.worker_selection.selected_count(session);
    if selected != 0 || s.worker_selection.selecting(&target) {
        list = list.child(worker_selection_bar(s, &target, session, selected, p));
    }
    list
}

fn worker_selection_bar(
    s: &Shell,
    target: &Target,
    session: &Session,
    count: usize,
    p: &Palette,
) -> El {
    let scope = format!("{} on host {}", session.name, session.host);
    let title = if count == 0 {
        "Tap rows to select".to_owned()
    } else {
        format!("{count} selected")
    };
    let mark_target = target.clone();
    let mark = row()
        .key(target.key("worker-selection-mark-read"))
        .role("button")
        .label("Mark read")
        .description(format!(
            "Marks completion reports for the {count} selected workers in {scope} read."
        ))
        .aria_disabled(count == 0)
        .focusable(count != 0)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .on_press(move |s: &mut Shell, _: &mut Tx| s.mark_selected_workers_read(&mark_target));
    let clear_target = target.clone();
    let clear = row()
        .key(target.key("worker-selection-clear"))
        .role("button")
        .label("Clear selection")
        .description(format!(
            "Clears the selected workers and finishes Select mode in {scope}."
        ))
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .hover_fill(p.accent)
        .on_press(move |s: &mut Shell, tx: &mut Tx| {
            s.clear_worker_selection();
            tx.focus(clear_target.key("bursts-menu"), false);
        });
    let closes = crate::dashboard::retire_batch::recipients(
        s,
        target,
        crate::dashboard::retire_batch::Source::Selected,
    )
    .unwrap_or_default();
    let unavailable = crate::dashboard::retire_batch::unavailable(s, target, &closes);
    let help = format!(
        "Retires the selected workers in {scope}. {}",
        unavailable.unwrap_or("Opens an exact confirmation for the selected workers.")
    );
    let retire = row()
        .key(target.key("worker-selection-retire"))
        .role("button")
        .label("Retire")
        .description(help)
        .h(24.0)
        .px(8.0)
        .center_y()
        .radius(4.0)
        .border(
            1.0,
            p.destructive
                .alpha(if unavailable.is_some() { 0.64 } else { 1.0 }),
        )
        .child(text("Retire").font(XS_MEDIUM).color(p.destructive));
    let retire = if unavailable.is_none() {
        let own = target.clone();
        retire
            .focusable(true)
            .press_on_return()
            .focus_ring(2.0, -2.0, p.ring)
            .hover_fill(p.accent)
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                crate::dashboard::retire_batch::open(
                    s,
                    tx,
                    &own,
                    crate::dashboard::retire_batch::Source::Selected,
                    &closes,
                    &own.key("worker-selection-retire"),
                );
            })
    } else {
        retire.aria_disabled(true).opacity(0.64)
    };
    row()
        .key(target.key("worker-selection-bar"))
        .role("group")
        .label(title.clone())
        .description(format!("Worker selection for {scope}."))
        .mx(4.0)
        .my(4.0)
        .px(8.0)
        .py(4.0)
        .gap(4.0)
        .center_y()
        .radius(8.0)
        .border(1.0, p.border)
        .border_layout()
        .fill(p.sidebar)
        .sticky_bottom(0.0)
        .box_shadow(Shadow {
            x: 0.0,
            y: 1.0,
            blur: 2.0,
            spread: 0.0,
            color: rune::Color::BLACK.alpha(0.05),
            inset: false,
        })
        .child(
            text(title)
                .font(XS)
                .color(p.muted)
                .grow(1.0)
                .min_w(0.0)
                .truncate(),
        )
        .child(icon_button(
            mark,
            &theme::CHECK_CHECK,
            24.0,
            14.0,
            if count != 0 {
                p.fg
            } else {
                p.muted.alpha(0.64)
            },
        ))
        .child(retire)
        .child(icon_button(clear, &theme::X, 24.0, 14.0, p.muted))
}

/// `Make this an effort`: a text button under the plain session (`px-2.5 ps-9 py-1`, `min-h-6`).
/// The inline button sits on a 24 pt line box, which makes the item 34 pt tall in the renderer.
/// `SidebarSectionHeader` for Bursts (`ps-7 h-8`): label, count before the quick action and the
/// Show / Sort menu (`end-6`, two `icon-xs`), and the chevron.
fn bursts_header(s: &Shell, target: &Target, session: &Session, count: usize, p: &Palette) -> El {
    let on = format!("{} on host {}", session.name, session.host);
    let small = |key: String, label: &'static str, what: String, glyph: &'static Icon| {
        icon_button(
            row().key(key).role("button").label(label).description(what),
            glyph,
            24.0,
            14.0,
            p.muted,
        )
    };
    let expanded = s.sidebar.bursts_open(session);
    let unread = s.sidebar_has_unread_bursts(session);
    let fold = target.clone();
    let marks = target.clone();
    let menu = target.clone();
    row()
        .key(target.key("bursts-section"))
        .ml(28.0)
        .h(32.0)
        .pr(8.0)
        .center_y()
        .child(
            row()
                .key(target.key("bursts"))
                .role("button")
                .label(format!("Bursts {count}"))
                .description(format!(
                    "Shows or hides the {count} bursts matching this display preset in {on}."
                ))
                .expanded(expanded)
                .focusable(true)
                .press_on_return()
                .focus_ring(2.0, -2.0, p.ring)
                .on_press(move |s: &mut Shell, _: &mut Tx| {
                    if !s.sidebar.folded_bursts.remove(&fold) {
                        s.sidebar.folded_bursts.insert(fold.clone());
                    }
                })
                .grow(1.0)
                .min_w(0.0)
                .h(32.0)
                .pl(8.0)
                .center_y()
                .child(
                    text("Bursts")
                        .font(XS_MEDIUM)
                        .color(p.muted)
                        .shrink()
                        .truncate(),
                )
                .child(row().grow(1.0).min_w(8.0).ml(8.0))
                .child(text(count.to_string()).font(XS).color(p.muted).ml(8.0)),
        )
        .child(
            small(
                target.key("mark-read"),
                "Mark all read",
                format!("Marks every burst of {on} read."),
                &theme::CHECK_CHECK,
            )
            .on_press(move |s: &mut Shell, _: &mut Tx| s.sidebar_mark_read(&marks))
            .aria_disabled(!unread)
            .focusable(unread)
            .press_on_return()
            .focus_ring(2.0, -2.0, p.ring)
            .ml(8.0),
        )
        .child(
            small(
                target.key("bursts-menu"),
                "Bursts: show, sort and actions",
                format!("Chooses which bursts of {on} show and their order."),
                &theme::LIST_FILTER,
            )
            .expanded(s.sidebar.bursts_menu.as_ref() == Some(target))
            .focusable(true)
            .press_on_return()
            .focus_ring(2.0, -2.0, p.ring)
            .on_press(move |s: &mut Shell, _: &mut Tx| {
                if s.global_setup.guide_open {
                    s.global_setup.close_page();
                }
                if s.sidebar.bursts_menu.take().as_ref() != Some(&menu) {
                    s.sidebar.bursts_menu = Some(menu.clone());
                    s.sidebar.scope_menu = false;
                }
            })
            .ml(4.0),
        )
        .child(
            icon(
                if expanded {
                    &theme::CHEVRON_DOWN
                } else {
                    &theme::CHEVRON_RIGHT
                },
                12.0,
            )
            .color(p.muted)
            .ml(4.0)
            .a11y_hidden(),
        )
}

fn project_shortcut_key(project: &crate::model::ProjectRef, lead: bool) -> String {
    Target::session(&project.host, &project.key).key(if lead {
        "project-team-lead"
    } else {
        "project-dashboard"
    })
}

/// Project routes remain reachable without a live lead or a known worker.
fn project_shortcut_row(
    s: &Shell,
    project: crate::model::ProjectRef,
    name: &str,
    lead: bool,
    p: &Palette,
) -> El {
    let label = if lead { "Team Lead" } else { "Dashboard" };
    let selected = matches!(&s.nav.selection, Selection::Project(shown, showing_lead) if shown == &project && *showing_lead == lead);
    let el = row()
        .key(project_shortcut_key(&project, lead))
        .role("button")
        .label(label)
        .description(format!(
            "{} for {} (project {}) on host {}.",
            if lead {
                "Check, open or recover the Team Lead"
            } else {
                "Open the project dashboard"
            },
            name,
            project.key,
            project.host
        ))
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .h(32.0)
        .pl(10.0)
        .gap(10.0)
        .center_y()
        .radius(8.0)
        .fill(if selected {
            p.row_active
        } else {
            rune::Color::TRANSPARENT
        })
        .hover_fill(p.row_hover)
        .child(
            icon(
                if lead {
                    &theme::BOT
                } else {
                    &theme::LAYOUT_DASHBOARD
                },
                12.0,
            )
            .color(p.muted.alpha(0.6)),
        )
        .child(text(label).font(SM_MEDIUM).color(p.fg))
        .on_press(move |s: &mut Shell, tx: &mut Tx| {
            s.open_provision_page(Selection::Project(project.clone(), lead), tx)
        });
    if selected {
        el.current(Current::Page)
    } else {
        el
    }
}

/// A project's exact lead has its own conversation entry, independent of the burst filters.
fn team_lead_row(
    s: &Shell,
    session: &Session,
    worker: &Worker,
    open: Option<&Target>,
    p: &Palette,
) -> El {
    let target = Target::worker(&session.host, &session.id, &worker.id);
    let status = session.status_of(worker);
    let attention = Attention::of(s, session);
    let mut description = format!(
        "Open the Team Lead conversation (worker {}) for {} on host {}. Status: {}.",
        worker.id,
        s.session_display_name(session),
        session.host,
        status.label()
    );
    let said = attention.said();
    if !said.is_empty() {
        description = format!("{description} {said}");
    }
    let row = nav_row(target.clone(), "Team Lead", description, open, 8.0, p)
        .w_full()
        .h(32.0)
        .pl(10.0)
        .gap(10.0)
        .center_y()
        .child(icon(&theme::BOT, 12.0).color(p.muted.alpha(0.6)))
        .child(
            text("Team Lead")
                .font(SM_MEDIUM)
                .color(p.fg)
                .grow(1.0)
                .truncate(),
        );
    attention.show(row, &target, true, p)
}

/// `SidebarThreadRow`: bot icon, name and status, its title past the folder's icon (`ps-9`).
/// The status pill is `useBlockTopStatus`: the shared status, and Done only while its report
/// is unread.
fn worker_row(
    s: &Shell,
    session: &Session,
    worker: &Worker,
    open: Option<&Target>,
    op: &Operator,
    p: &Palette,
    ordered: &[String],
) -> El {
    let target = Target::worker(&session.host, &session.id, &worker.id);
    let status = session.status_of(worker);
    let sent = !matches!(status, Status::NeedsYou | Status::Working)
        && op.sent_pending(&target, worker.since.as_deref());
    let label = if sent { "Sent" } else { status.label() };
    let unread =
        matches!(status, Status::Done | Status::Accepted) && op.unread_report(session, &worker.id);
    let selecting = s.worker_selection.selecting(&target);
    let description = format!(
        "{} {} (worker {}) in {} on host {}.{} Status: {}.",
        if selecting {
            "Toggle selection for"
        } else {
            "Open the conversation with"
        },
        worker.name,
        worker.id,
        session.name,
        session.host,
        if sent {
            " A message was sent; awaiting a new worker status."
        } else if status == Status::Idle {
            " No completion has been reported."
        } else if unread {
            " Unread completion report."
        } else {
            ""
        },
        label
    );
    // Idle rows recede; a recent send, current work or real question remains prominent.
    let recede = worker.state == "idle"
        && !sent
        && !matches!(status, Status::NeedsYou | Status::Working)
        && open != Some(&target);
    let wrapper_key = target.key("worker-row-container");
    let menu_open = s.menu.as_ref() == Some(&target);
    let mut row = nav_row(target.clone(), &worker.name, description, open, 6.0, p)
        .w_full()
        .h(36.0)
        .pl(36.0)
        .pr(10.0)
        .gap(10.0)
        .center_y()
        .child(
            icon(
                if s.sidebar_burst_worker(session, worker) {
                    &theme::BOT
                } else {
                    &theme::TERMINAL_THIN
                },
                12.0,
            )
            .color(p.muted.alpha(0.6)),
        )
        .child(
            text(worker.name.as_str())
                .font(if recede { SM } else { SM_MEDIUM })
                .color(if recede { p.fg.alpha(0.75) } else { p.fg })
                .grow(1.0)
                .min_w(0.0)
                .truncate(),
        );
    let pill = match status {
        Status::NeedsYou => Some((&theme::MESSAGE_CIRCLE_QUESTION, p.warning_fg)),
        Status::Unfinished => Some((&theme::CIRCLE_ALERT, p.warning_fg)),
        Status::Exited => Some((&theme::CIRCLE_ALERT, p.error_fg)),
        Status::Done | Status::Accepted if unread => Some((&theme::CIRCLE_CHECK, p.success_fg)),
        _ => None,
    };
    let mut indicator = row_slot()
        .key(target.key("worker-status"))
        .group_opacity(if menu_open { 0.0 } else { 1.0 }, 0.0)
        .a11y_hidden();
    let color = if sent || status == Status::Working {
        indicator = indicator.child(
            icon(&theme::CIRCLE_DASHED, 12.0)
                .color(p.info)
                // `animate-[spin_3s_linear_infinite]`, which has no reduced-motion override.
                .looping(LoopSpec::rotation(3.0).essential(true)),
        );
        p.info
    } else if let Some((glyph, color)) = pill {
        indicator = indicator.child(icon(glyph, 12.0).color(color));
        color
    } else {
        p.muted
    };
    row = row.child(
        indicator.child(
            text(label)
                .key(target.key("worker-status-label"))
                .font(XS)
                .color(color),
        ),
    );
    let selected = s.worker_selection.contains(&target);
    if s.worker_selection.active() {
        // Current::Page and the active row's focus/paint stay with navigation, even when it
        // is explicitly deselected. AccessKit maps checked on an option to selected.
        row = row.checked(selected);
    }
    if selected && open != Some(&target) {
        row = row.fill(p.row_selected).hover_fill(p.row_selected);
        if let Some(ring) = p.row_active_ring {
            row = row.border(1.0, ring).no_focus_ring();
        }
    }
    let ordered = ordered.to_vec();
    let toggle = target.clone();
    let range = target.clone();
    let toggle_order = ordered.clone();
    let activate = target.clone();
    let activate_order = ordered.clone();
    let menu_target = target.clone();
    let option = row
        .on_press(move |s: &mut Shell, tx: &mut Tx| {
            if s.worker_selection.selecting(&activate) {
                s.toggle_worker_in_mode(&activate, &activate_order);
            } else {
                s.open(activate.clone(), tx);
            }
        })
        .on_press_with(Mods::CMD, move |s: &mut Shell, _tx: &mut Tx| {
            s.select_worker(&toggle, &toggle_order, false);
        })
        .on_press_with(Mods::SHIFT, move |s: &mut Shell, _tx: &mut Tx| {
            s.select_worker(&range, &ordered, true);
        })
        .on_secondary_press(move |s: &mut Shell, _, tx: &mut Tx| {
            s.toggle_menu(menu_target.clone(), tx);
        });
    let trailing = rune::row().pin(None, Some(6.0), Some(6.0), None).child(icon_button(
            rune::row()
                .key(target.key("row-menu"))
                .role("button")
                .label(format!("{}: actions", worker.name))
                .description(format!("Opens the actions for {} ({}) in {} on host {}. Mark completion read or unread, copy the block ID, or inspect other actions.", worker.name, worker.id, session.name, session.host))
                .expanded(menu_open)
                .radius(8.0)
                .fill(if menu_open { p.accent } else { rune::Color::TRANSPARENT })
                .hover_fill(p.accent)
                .on_press(move |s: &mut Shell, tx: &mut Tx| s.toggle_menu(target.clone(), tx)),
            &theme::ELLIPSIS, 24.0, 14.0, p.muted,
        ).group_opacity(if menu_open { 1.0 } else { 0.0 }, 1.0));
    rune::row()
        .key(wrapper_key)
        .hover_group_pointer()
        .child(option)
        .child(trailing)
}

/// The trailing status slot (`ml-auto flex h-6 gap-1.5`).
fn row_slot() -> El {
    row().h(24.0).gap(6.0).center_y()
}

/// A selectable sidebar row: an option that opens its target. Selection paints
/// `bg-sidebar-row-active`; keyboard focus adds the 2 pt inset ring.
fn nav_row(
    target: Target,
    name: &str,
    description: String,
    open: Option<&Target>,
    radius: f32,
    p: &Palette,
) -> El {
    let selected = open == Some(&target);
    let purpose = if target.worker.is_some() {
        "worker"
    } else {
        "session"
    };
    let mut el = row()
        .key(target.key(purpose))
        .role("option")
        .label(name)
        .description(description)
        .checked(selected)
        .focus_selected(selected)
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .radius(radius)
        .fill(if selected {
            p.row_active
        } else {
            rune::Color::TRANSPARENT
        })
        .hover_fill(if selected { p.row_active } else { p.row_hover })
        .on_focus_change_any({
            let key = target.key(purpose);
            move |focused, tx| {
                if focused {
                    reveal_row(key.clone(), tx);
                }
            }
        })
        .on_press(move |s: &mut Shell, tx: &mut Tx| s.open_sidebar_result(target.clone(), tx));
    if selected {
        el = el.current(Current::Page);
        if let Some(ring) = p.row_active_ring {
            // `light:ring-1` and `focus-visible:ring-2` set the same box-shadow, and the light
            // active ring wins: the renderer's selected light row keeps only its gray inset ring.
            el = el.border(1.0, ring).no_focus_ring();
        }
    }
    el
}

/// Chromium scrolls a focused element into view only when part of it is hidden, and then centres
/// it (`focus()`'s center-if-needed). This does the same against the sidebar's presented viewport.
fn reveal_row(key: String, tx: &mut Tx) {
    tx.read_elements(move |_: &mut Shell, elements, tx| {
        let rect = |k: &str| {
            elements
                .iter()
                .find(|e| e.key.as_deref() == Some(k))
                .map(|e| e.rect)
        };
        let (Some([_, vy, _, vh]), Some([_, y, _, h])) = (rect("sidebar-list"), rect(&key)) else {
            return;
        };
        if y < vy || y + h > vy + vh {
            // focus() scrolls at once, without a smooth glide.
            tx.instant();
            tx.scroll_center_in("sidebar-list", key);
        }
    });
}

/// `SidebarChromeFooter`: the setup guide and the settings button.
fn sidebar_footer(s: &Shell, p: &Palette) -> El {
    col()
        .key("sidebar-footer")
        .px(8.0)
        .pt(4.0)
        .pb(8.0)
        .gap(8.0)
        .children(s.live.as_ref().and_then(|live| live.client.local_owner_upgrade()).map(|upgrade| {
            text(upgrade.message())
                .key("local-owner-upgrade-needed")
                .role("status")
                .label("Effort engine update required")
                .description("The current local Effort engine lacks capabilities required by this Rune preview. Until then some features are unavailable; supported actions still work. Settings, About shows both builds.")
                .live_region(rune::LiveRegion::Polite)
                .font(XS)
                .wrap()
                .color(p.warning)
        }))
        .child(crate::settings::setup::guide(&s.global_setup, p))
        .child(row().child(icon_button(
            row()
                .key("settings")
                .role("button")
                .label("Settings")
                .description(
                    "Opens Settings, starting with Appearance on this device. Includes local setup, connections, and the shown effort's settings.",
                )
                .focusable(true)
                .press_on_return()
                .focus_ring(2.0, -2.0, p.ring)
                .hover_fill(p.row_hover)
                .on_press(|s: &mut Shell, tx: &mut Tx| s.open_settings("settings", tx)),
            &theme::SETTINGS,
            32.0,
            16.0,
            p.sidebar_icon,
        )))
}

// ---- Conversation --------------------------------------------------------------------------

fn conversation(s: &Shell, docked: bool, inset: f32, window: f32, zoom: f32, p: &Palette) -> El {
    let pane = col()
        .key("conversation")
        .role("main")
        .label("Conversation")
        .grow(1.0)
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .fill(p.bg);
    match &s.nav.selection {
        Selection::Project(..) | Selection::NewEffort(_) => {
            crate::provision::page(s, pane, inset, window, p)
        }
        Selection::None | Selection::AddProject => pane
            .child(header(None, docked, inset))
            .child(crate::start::page(s, window, p)),
        Selection::Unresolved(target, _) if s.nav.closed.contains_key(target) => {
            crate::closed_worker::page(s, pane, target, docked, inset, window, p)
        }
        Selection::Unresolved(target, error) => pane
            .child(header(
                Some(from_start(breadcrumb(
                    target_path(target),
                    target_path(target),
                    "Can't open this link",
                    None,
                    p,
                ))),
                docked,
                inset,
            ))
            .child(
                col()
                    .px(theme::CHAT_LANE_INSET + 4.0)
                    .pt(24.0)
                    .gap(8.0)
                    .child(status(s, p))
                    .child(
                        text(error.to_string())
                            .key("link-error")
                            .font(theme::MESSAGE)
                            .color(p.fg),
                    ),
            ),
        Selection::Open(target) => {
            let session = s.nav.open_session().expect("an open target resolves");
            match s.nav.worker(target) {
                Some(worker) => {
                    let shown = s.presentation.get(target);
                    let mut bar = from_start(breadcrumb(
                        s.session_display_name(session).to_owned(),
                        format!("{} · {}", s.session_display_name(session), session.host),
                        if s.team_lead_worker(session)
                            .is_some_and(|lead| lead.id == worker.id)
                        {
                            "Team Lead"
                        } else {
                            &worker.name
                        },
                        shown.map(|shown| harness_label(target, worker, shown, p)),
                        p,
                    ))
                    .child(row().grow(1.0))
                    .child(open_in_rex(s, target, session, worker, p))
                    .children(crate::terminal::view::toggle(s, target, session, worker, p));
                    if let Some(shown) = shown {
                        bar = bar.child(checkout_chip(target, worker, shown, p));
                    }
                    let pane = pane.child(header(Some(bar), docked, inset));
                    // `LiveTerminal` covers the chat and its composer; the draft stays as it was.
                    if s.terminal_shown(target) {
                        return pane.child(crate::terminal::view::surface(s, target, worker, p));
                    }
                    // The renderer keeps the conversation it holds when its host cannot be read.
                    let pane = pane.children(s.nav.stale_reason(&target.host).map(|why| {
                        let title = format!("Showing the last conversation with {}", worker.name);
                        row().px(theme::CHAT_LANE_INSET).pt(8.0).child(
                            load_error(target.key("conversation-away"), title, why, None, p)
                                .grow(1.0),
                        )
                    }));
                    let body = if s.live.is_some() && worker.shows_screen() {
                        screen(s, target, session, worker, p)
                    } else {
                        transcript(s, target, session, worker, window, p)
                    };
                    pane.child(body)
                        .child(composer(s, target, session, worker, zoom, p))
                }
                None => {
                    // `EffortDashboard`'s breadcrumb: the session's label, then Dashboard, or
                    // the Dashboard and Orchestrator tabs where the effort has a lead.
                    let display_name = s.session_display_name(session);
                    let named = format!("{} · {}", display_name, host_label(&session.host));
                    let mut crumbs = match crate::dashboard::view_toggle(s, target, p) {
                        Some(toggle) => row()
                            .gap(12.0)
                            .center_y()
                            .child(
                                text(display_name.to_owned())
                                    .key("conversation-subtitle")
                                    .label(named)
                                    .font(SM_MEDIUM)
                                    .color(p.muted)
                                    .min_w(40.0)
                                    .shrink()
                                    .truncate(),
                            )
                            .child(toggle),
                        None => from_start(breadcrumb(
                            display_name.to_owned(),
                            named,
                            "Dashboard",
                            None,
                            p,
                        )),
                    };
                    if session.kind == SessionKind::Plain {
                        // ChatView's badge for a plain session (`bg-muted/60 px-1 text-xs`).
                        crumbs = crumbs.child(
                            text("Not an effort")
                                .font(XS)
                                .color(p.muted)
                                .px(4.0)
                                .radius(2.0)
                                .fill(p.muted_surface),
                        );
                    }
                    let bar = row()
                        .gap(12.0)
                        .center_y()
                        .child(crumbs.grow(1.0).min_w(0.0))
                        .child(crate::dashboard::actions(s, target, session, p));
                    pane.child(header(Some(bar), docked, inset))
                        .child(crate::dashboard::page(s, target, session, window, p))
                }
            }
        }
    }
}

/// The chat header (`h-[--workspace-topbar-height] px-5`), its content reserving room for the
/// panel toggle: `pr-24`, or `pr-10` while the inspector is docked open. `inset` is its left
/// padding ([`titlebar_inset`]).
pub(crate) fn header(content: Option<El>, docked: bool, inset: f32) -> El {
    let bar = row()
        .key("conversation-header")
        .h(theme::TOPBAR_H)
        .min_h(theme::TOPBAR_H)
        .pl(inset)
        .pr(20.0)
        .center_y();
    match content {
        Some(content) => {
            bar.child(
                content
                    .grow(1.0)
                    .min_w(0.0)
                    .pr(if docked { 40.0 } else { 96.0 }),
            )
        }
        None => bar,
    }
}

/// ChatHeader's harness label after the title (`gap-1 text-xs text-muted-foreground`): `·`, the
/// mark at `size-3`, then the name.
fn harness_label(target: &Target, worker: &Worker, shown: &Presentation, p: &Palette) -> El {
    let name = harness_name(&shown.harness);
    row()
        .key(target.key("harness"))
        .label(name.to_owned())
        .description(format!(
            "{} runs in {name}. Demonstration metadata from the fixture, as the renderer's sample shows it.",
            worker.name
        ))
        .min_w(24.0)
        // `shrink-[1000]`: the harness name gives way before the block's title loses a letter.
        .shrink_by(1000.0)
        .gap(4.0)
        .center_y()
        .child(text("·").font(XS).color(p.muted).a11y_hidden())
        // The wrapper's `[&>svg]:fill-current` paints even Claude's mark in the muted text colour.
        .child(
            harness_mark(&shown.harness, 12.0, p)
                .color(p.muted)
                .a11y_hidden(),
        )
        .child(
            text(name.to_owned())
                .font(XS)
                .color(p.muted)
                .truncate()
                .a11y_hidden(),
        )
}

/// `CheckoutChip`: the checkout's folder name in mono, its branch where it differs, and the
/// block's role there (`bg-muted/60 px-1 text-xs`, a helper's outlined instead).
fn checkout_chip(target: &Target, worker: &Worker, shown: &Presentation, p: &Palette) -> El {
    let path = shown.checkout_path.as_str();
    let name = path
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or(path);
    let branch = shown.checkout_branch.as_deref().filter(|b| *b != name);
    let role = shown.checkout_role.as_deref();
    let words = [Some(name), branch, role]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" · ");
    let mut chip = row()
        .key(target.key("checkout"))
        .label(format!("Checkout {words}"))
        .description(format!(
            "{} works in {path}{}{}. Demonstration metadata from the fixture, as the renderer's sample shows it.",
            worker.name,
            shown.checkout_branch.as_deref().map(|b| format!(" on {b}")).unwrap_or_default(),
            role.map(|r| format!(", {r}")).unwrap_or_default(),
        ))
        .min_w(24.0)
        .max_w(256.0)
        // The trailing chips shrink with weights so large that the breadcrumb loses no sliver.
        .shrink_by(1000.0)
        .px(4.0)
        .gap(4.0)
        .center_y()
        .radius(4.0)
        .child(icon(&theme::FOLDER_GIT_2, 12.0).color(p.muted).a11y_hidden())
        .child(
            text(name.to_owned())
                // `font-mono`: Chromium resolves its list to Menlo, which the mono slot holds
                // unless Settings → Appearance names another family.
                .font(XS.family(rune::tok::Family::Mono))
                .color(p.muted)
                .shrink()
                .truncate()
                .a11y_hidden(),
        );
    if let Some(branch) = branch {
        chip = chip.child(
            text(branch.to_owned())
                .font(XS)
                .color(p.muted.alpha(0.8))
                .shrink()
                .truncate()
                .a11y_hidden(),
        );
    }
    if let Some(role) = role {
        chip = chip.child(text(role.to_owned()).font(XS).color(p.muted).a11y_hidden());
    }
    if role == Some("helper") {
        chip.border(1.0, p.border)
    } else {
        chip.fill(p.muted_surface)
    }
}

/// ChatHeader's Open in Rex (`size="icon-xs" variant="ghost"`, `RexIcon` at `size-4`), which
/// Effort shows for every live worker.
fn open_in_rex(s: &Shell, target: &Target, session: &Session, worker: &Worker, p: &Palette) -> El {
    let description = format!(
        "Opens the Rex block for {} in {} on host {}.",
        worker.name, session.name, session.host
    );
    crate::worker_actions::open_rex::control(
        s,
        Some(target.clone()),
        icon_button(
            row()
                .key(target.key("open-in-rex"))
                .role("button")
                .label("Open in Rex")
                .aria_disabled(true),
            &theme::REX,
            24.0,
            16.0,
            if p.dark {
                rune::Color::WHITE
            } else {
                rune::Color::BLACK
            },
        ),
        description,
        target.key("open-in-rex"),
        false,
        p,
    )
}

/// `PanelLayoutControls` in `WorkspaceTitlebarControls`: fixed at `right-3 mr-px` (12 + 1), a
/// ghost `Toggle` (foreground, its icon at `opacity-80`), pressed (`bg-accent`) while the panel is
/// open. `docked` says which panel it toggles while a worker is open: the docked one or the sheet.
fn panel_toggle(docked: Option<bool>, pressed: bool, p: &Palette) -> El {
    let el = row()
        .key("right-panel-toggle")
        .role("button")
        .label("Toggle right panel")
        .checked(pressed)
        .radius(6.0);
    let el = match docked {
        Some(docked) => el
            .description(
                "Shows or hides the workspace panel: Session, Inbox, Work, Blocks and Bursts.",
            )
            .focusable(true)
            .press_on_return()
            .focus_ring(2.0, -2.0, p.ring)
            .hover_fill(p.accent)
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                if docked {
                    s.dock_closed = !s.dock_closed;
                } else {
                    s.sheet_open = !s.sheet_open;
                    if !s.sheet_open {
                        // The toggle outside the closed sheet takes focus back, as on Escape.
                        tx.focus("right-panel-toggle", false);
                    }
                }
            }),
        None => el
            .description(format!(
                "Shows or hides the workspace panel of an open worker. {NOT_CONNECTED}"
            ))
            .aria_disabled(true),
    };
    icon_button(
        if pressed { el.fill(p.accent) } else { el },
        &theme::PANEL_RIGHT,
        28.0,
        16.0,
        p.fg.alpha(0.8),
    )
    .pin(None, Some(12.0), Some(13.0), None)
}

/// `WorkspaceBreadcrumb` (`gap-3 text-sm font-medium`): the earlier segment muted, the current
/// one in the foreground. `name` is the earlier segment's accessible name (its tooltip).
///
/// React's list is end-aligned and caps the current segment at `100% - 4.5rem`, so the earlier
/// segment (`min-w-10`), the separator and both gaps always fill 72 points, pushed to the end:
/// here, an end-aligned 60-point group before the last gap.
pub(crate) fn breadcrumb(
    earlier: String,
    name: String,
    current: &str,
    extra: Option<El>,
    p: &Palette,
) -> El {
    let title = text(current.to_owned())
        .key("conversation-title")
        .role("heading")
        .font(SM_MEDIUM)
        .color(p.fg)
        // `shrink-0`, capped by its row: the effort's name and the chips give way first, so the
        // block stays named at 200 % text and in an intermediate window (EFT-340).
        .shrink_by(0.001)
        .truncate();
    // `[&>ol]:justify-end`: what overflows is cut at the start, the effort's name, not the block's.
    row()
        .gap(12.0)
        .justify_end()
        .center_y()
        .child(
            row()
                .min_w(60.0)
                .gap(12.0)
                .justify_end()
                .center_y()
                .child(
                    text(earlier)
                        .key("conversation-subtitle")
                        .label(name)
                        .font(SM_MEDIUM)
                        .color(p.muted)
                        .min_w(40.0)
                        .shrink()
                        .truncate(),
                )
                .child(text("/").font(SM_MEDIUM).color(p.muted).a11y_hidden()),
        )
        .child(match extra {
            // The current segment (`grow gap-1.5`): the title, then the harness mark.
            Some(extra) => row()
                .grow(1.0)
                .min_w(0.0)
                .gap(6.0)
                .center_y()
                .child(title)
                .child(extra),
            None => title,
        })
}

/// A header bar (ChatHeader's `sm:gap-3`) that starts with `crumbs`. Their own row is end-aligned,
/// so it keeps its width (`flex-auto`) instead of growing, and what follows gives way first.
pub(crate) fn from_start(crumbs: El) -> El {
    row()
        .gap(12.0)
        .center_y()
        .child(crumbs.shrink().clip_corners([0.0; 4]))
}

fn target_path(target: &Target) -> String {
    let worker = target
        .worker
        .as_deref()
        .map(|w| format!(" / {w}"))
        .unwrap_or_default();
    format!("{} / {}{worker}", target.host, target.session)
}

/// The worker's state, or the link error. A working worker shows the timeline's `WorkingLine`
/// (`pt-1 pb-2 px-1 gap-1.5`, a size-3.5 spinner and `Working`); other states show their name.
fn status(s: &Shell, p: &Palette) -> El {
    let state = s.nav.status().unwrap_or_default();
    let line = row()
        .key("conversation-status")
        .role("status")
        .label(state.to_owned())
        .live_region(LiveRegion::Polite)
        .px(4.0)
        .pt(4.0)
        .pb(8.0)
        .gap(6.0)
        .center_y();
    if state == "working" {
        // `animate-spin motion-reduce:animate-none`
        line.child(
            icon(&theme::LOADER_CIRCLE, 14.0)
                .color(p.info)
                .looping(LoopSpec::rotation(1.0)),
        )
        .child(text("Working").font(XS_MEDIUM).color(p.fg.alpha(0.8)))
    } else {
        let said = if state == "closed" { "Closed" } else { state };
        line.child(text(said.to_owned()).font(XS_MEDIUM).color(p.muted))
    }
}

/// Recorded transcript for the read-only archived chat.
pub(crate) fn transcript_messages(
    s: &Shell,
    target: &Target,
    effort_name: &str,
    worker_name: &str,
    output: &[crate::model::Line],
    p: &Palette,
) -> El {
    let messages = target.key("message");
    let mut lane = col()
        .w_full()
        .max_w(s.appearance.prefs.chat_width.max_w())
        .self_center();
    let rows = crate::tool_rows::timeline(
        output
            .iter()
            .map(|line| line.id.as_deref().zip(line.tool.as_ref())),
    );
    for row in rows {
        let i = match row {
            crate::tool_rows::Row::Work(group) => {
                lane = lane.child(crate::tool_rows::view::group(
                    s,
                    target,
                    worker_name,
                    &group,
                    p,
                ));
                continue;
            }
            crate::tool_rows::Row::Message(i) => i,
        };
        let line = &output[i];
        let next = output.get(i + 1);
        // TimelineAssistantRows reserves the hover metadata even when it is invisible.
        // A work group breaks the run of consecutive assistant replies.
        let ends_run = match line.author {
            Author::Assistant => !next.is_some_and(|line| line.author == Author::Assistant),
            _ => next.is_none(),
        };
        let bottom = if ends_run {
            2.0 + 6.0 + 24.0 + 8.0 // py-0.5, mt-1.5, Copy message button, pb-2
        } else {
            2.0 + 4.0 // py-0.5, pb-1
        };
        let to = format!("{} in {} on host {}", worker_name, effort_name, target.host);
        let body = crate::code_block::view::message(
            s,
            target,
            line.id.as_deref(),
            i,
            format!("{messages}:{i}"),
            &line.text,
            &to,
            false,
            p,
        );
        let author = format!("{}:{i}", target.key("message-author"));
        let row = match &line.author {
            Author::Assistant | Author::Worker => col().child(body),
            Author::You => you_bubble(author, body, p),
            Author::Sent(label) => sent_card(author, label, body, p),
        };
        lane = lane.child(row.px(4.0).pt(2.0).pb(bottom));
    }
    lane
}

/// `MessagesTimeline`: a 24 pt fade header, then each line in the `--chat-content-max-width`
/// lane: the worker's as assistant rows, the person's as a `You` bubble, and a turn Effort or
/// another block typed as a `SentMessageRow` card headed by its sender. Then this window's sends
/// that the transcript does not show yet, and the working line.
pub(crate) fn transcript(
    s: &Shell,
    target: &Target,
    session: &Session,
    worker: &Worker,
    window: f32,
    p: &Palette,
) -> El {
    let width = if window < 640.0 {
        crate::transcript_rows::Width::Compact
    } else {
        crate::transcript_rows::Width::Desktop
    };
    let mut lane = col()
        .w_full()
        .max_w(s.appearance.prefs.chat_width.max_w())
        .self_center()
        .children(crate::transcript_view::rows(
            s, target, session, worker, width, p,
        ));
    lane = deliveries(s, target, worker, lane, p);
    // An unreported worker state has no status line in the renderer. Even an empty
    // padded row would move all bottom-aligned transcript content above the composer.
    if s.nav.status().is_some_and(|state| !state.is_empty()) {
        lane = lane.child(status(s, p));
    }
    let lane = crate::transcript_view::watch_scrollbar(lane, target);
    let mut log = col()
        .key(target.key("transcript"))
        .role("log")
        .label(format!(
            "Transcript with {} in {} on host {}",
            worker.name, session.name, session.host
        ))
        .grow(1.0)
        .min_h(0.0)
        .pl(theme::CHAT_LANE_INSET)
        .pr(theme::CHAT_LANE_INSET + crate::transcript_view::scrollbar_gutter(s))
        .scroll(ScrollSpec {
            stick_bottom: !s.scroll.contains_key(target),
        })
        .child(row().h(24.0)) // --workspace-titlebar-scroll-fade-height
        .children(crate::transcript_view::earlier(s, target, worker, p))
        .child(lane)
        // ChatView's composer overlay adds pt-1.5 sm:pt-2 (6/8 pt), and
        // MessagesTimeline's footer adds h-3 sm:h-4 (12/16 pt). The native
        // composer already occupies its own height outside this scroller.
        .child(row().h(if window < 640.0 { 18.0 } else { 24.0 }));
    if let Some(&y) = s.scroll.get(target) {
        let key = target.key("transcript");
        log = log
            .on_mount(move |_: &mut Shell, tx: &mut Tx| tx.scroll_to_instant(key.clone(), 0.0, y));
    }
    crate::transcript_view::watch_scrollbar(crate::transcript_view::read_back(log), target)
}

/// `BlockScreen`, which `ChatView` shows for a worker with no conversation: its state, role and
/// folder (`pb-2 gap-x-3 text-xs text-muted-foreground`), then its terminal text read-only in a
/// `rounded-lg` panel (`bg-secondary border-border/70`, dark `bg-input/32`) that follows the end.
/// This window's unsettled sends stay under it, so a lost reply can still be checked here.
pub(crate) fn screen(
    s: &Shell,
    target: &Target,
    session: &Session,
    worker: &Worker,
    p: &Palette,
) -> El {
    let (text_now, error) = s.screen(target);
    let state = s
        .nav
        .status()
        .filter(|state| !state.is_empty())
        .unwrap_or("idle");
    let said = match &worker.role {
        Some(role) => format!("{state} · {role}"),
        None => state.to_owned(),
    };
    let mono = XS.family(rune::tok::Family::Mono);
    let mut head = row()
        .key(target.key("screen-header"))
        .pb(8.0)
        .gap(12.0)
        .center_y()
        .child(
            row()
                .key("conversation-status")
                .role("status")
                .label(state.to_owned())
                .live_region(LiveRegion::Polite)
                .gap(6.0)
                .center_y()
                .child(state_dot(state, p))
                .child(text(said).font(XS).color(p.muted)),
        );
    if let Some(cwd) = &worker.cwd {
        head = head.child(
            text(cwd.clone())
                .key(target.key("screen-folder"))
                .font(mono)
                .color(p.muted)
                .grow(1.0)
                .min_w(0.0)
                .truncate(),
        );
    }
    let mut lane = col()
        .w_full()
        .max_w(s.appearance.prefs.chat_width.max_w())
        .self_center()
        .grow(1.0)
        .min_h(0.0)
        .child(head);
    if let Some(code) = error {
        lane = lane.child(
            text(format!("Could not read {}'s screen ({code}).", worker.name))
                .key(target.key("screen-error"))
                .role("alert")
                .font(XS)
                .color(p.destructive)
                .wrap()
                .pb(8.0),
        );
    }
    let mut panel = col()
        .key(target.key("screen"))
        .role("log")
        .label(format!("{} screen", worker.name))
        .description(format!(
            "The terminal of {} in {} on host {}, read-only. Read again while it shows.",
            worker.name, session.name, session.host
        ))
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .grow(1.0)
        .min_h(0.0)
        .radius(8.0)
        .scroll(ScrollSpec { stick_bottom: true })
        .child(
            text(text_now.unwrap_or(if error.is_some() {
                ""
            } else if s.nav.open_target() != Some(target)
                || s.nav.stale_reason(&target.host).is_some()
            {
                "This screen has not been read."
            } else {
                "Reading the screen…"
            }))
            .key(target.key("screen-text"))
            .font(mono.lh(19.5)) // `text-xs leading-relaxed`
            .color(p.fg)
            .padding(12.0),
        );
    panel = if p.dark {
        panel.fill(p.input.alpha(p.input.a * 0.32))
    } else {
        panel.fill(p.card).border(1.0, p.border.alpha(0.7))
    };
    let lane = deliveries(s, target, worker, lane.child(panel), p);
    col()
        .key(target.key("transcript"))
        .grow(1.0)
        .min_h(0.0)
        .px(theme::CHAT_LANE_INSET)
        .pt(12.0)
        .pb(8.0)
        .child(lane)
}

/// `TimelineUserMessageRow`: right-aligned, `max-w-[80%] rounded-2xl bg-message p-3`, under
/// the screen-reader heading `You` (here the group's name).
fn you_bubble(author: String, body: El, p: &Palette) -> El {
    col().items_end().child(
        col()
            .key(author)
            .role("group")
            .label("You")
            .max_w_frac(0.8)
            .radius(16.0)
            .fill(p.message)
            .padding(12.0)
            .child(body),
    )
}

/// `SentMessageRow`: `rounded-xl border border-border/65 bg-card px-3 py-2`, its `text-2xs`
/// heading naming who sent it and why.
pub(crate) fn sent_card(author: String, label: &str, body: El, p: &Palette) -> El {
    col().child(
        col()
            .radius(12.0)
            .border(1.0, p.border.alpha(0.65))
            .fill(p.card)
            .px(12.0)
            .py(8.0)
            .child(
                row()
                    .min_h(20.0)
                    .gap(6.0)
                    .center_y()
                    .child(icon(&theme::SEND, 12.0).color(p.muted).a11y_hidden())
                    .child(
                        text(label.to_owned())
                            .key(author)
                            .role("heading")
                            .font(rune::tok::TextStyle::new(11.0, 500.0).lh(16.0))
                            .color(p.muted)
                            .truncate(),
                    ),
            )
            .child(body.mt(4.0)),
    )
}

/// The sends to this worker on this host that are not settled, or that the transcript does not
/// show yet: what they said (while this window still holds it) and where delivery stands. A lost
/// reply is never sent again from here: the operator checks the worker, then dismisses it.
fn deliveries(s: &Shell, target: &Target, worker: &Worker, mut lane: El, p: &Palette) -> El {
    let Some(live) = &s.live else { return lane };
    let ours = live.client.submissions().iter().filter(|e| {
        e.host == target.host
            && e.op == "block.send"
            && e.params["effort"] == target.session.as_str()
            && target
                .worker
                .as_deref()
                .is_some_and(|w| e.params["block"] == w)
    });
    for entry in ours {
        let sent = s
            .operator
            .sent
            .iter()
            .find(|sent| sent.id == entry.id)
            .map(|sent| sent.text.as_str());
        let (label, line) = match &entry.state {
            State::Settled(_) if sent.is_some() => (
                "Sent",
                "Delivered. It shows here once the conversation records it.".to_owned(),
            ),
            // The composer held something else, so the text waits here.
            State::Refused(code) if sent.is_some() => {
                ("Not sent", crate::live::not_sent(entry.reason(), code))
            }
            State::Settled(_) | State::Refused(_) => continue,
            State::Sending => ("Sending", "Sending…".to_owned()),
            // The model picker's own line: it never had a bubble.
            _ if s.composer.chose(&entry.id) => (
                "Delivery not confirmed",
                format!(
                    "Delivery not confirmed for a model or effort choice. {}Check {}'s conversation or terminal before choosing again.",
                    entry.reason().map_or(String::new(), |why| why + " "),
                    worker.name
                ),
            ),
            // The journal keeps no words, so nothing is left to show after a restart but this.
            _ if sent.is_none() => (
                "Delivery not confirmed",
                format!(
                    "Delivery not confirmed for a message sent before Effort restarted. Its text was not kept. {}Check {}'s conversation or terminal for it before sending it again.",
                    entry.reason().map_or(String::new(), |why| why + " "),
                    worker.name
                ),
            ),
            _ => (
                "Delivery not confirmed",
                format!(
                    "Delivery not confirmed. {}Check {}'s conversation or terminal for this message before sending it again.",
                    entry.reason().map_or(String::new(), |why| why + " "),
                    worker.name
                ),
            ),
        };
        let status = item_key("delivery", target, &entry.id);
        if let Some(text) = sent {
            let body = text_owned(text, item_key("pending", target, &entry.id), p);
            lane = lane.child(
                you_bubble(item_key("pending-author", target, &entry.id), body, p)
                    .px(4.0)
                    .pt(2.0),
            );
        }
        let uncertain = !matches!(entry.state, State::Sending | State::Settled(_));
        let blocked = s.dismiss_blocked(&entry.id);
        let mut meta = row()
            .key(status)
            .role("status")
            .label(label)
            .description(line.clone())
            .live_region(LiveRegion::Polite)
            .justify_end()
            .gap(8.0)
            .center_y()
            .px(4.0)
            .pt(4.0)
            .pb(8.0)
            .child(
                text(blocked.map_or(line.clone(), |why| format!("{line} {why}")))
                    .font(XS)
                    .color(if uncertain { p.warning_fg } else { p.muted })
                    .wrap()
                    // A long notice wraps under the bubble instead of running off the lane.
                    .max_w_frac(0.8)
                    .min_w(0.0),
            );
        if uncertain {
            let id = entry.id.clone();
            let composer = target.key("composer");
            let about = if matches!(entry.state, State::Refused(_)) {
                format!("Close this message to {}, which was not sent.", worker.name)
            } else {
                format!(
                    "Forget this unconfirmed message to {} after you checked its conversation.",
                    worker.name
                )
            };
            let what = if sent.is_some() {
                format!(
                    "{about} Its text returns to the composer, ahead of any newer draft. Sends nothing."
                )
            } else {
                format!("{about} Sends nothing.")
            };
            let dismiss = small_button(
                item_key("delivery-dismiss", target, &entry.id),
                "Dismiss",
                blocked.map_or(what.clone(), |why| format!("{what} {why}")),
                None,
                p,
            );
            meta = meta.child(if blocked.is_some() {
                dismiss.aria_disabled(true).opacity(0.64)
            } else {
                dismiss.on_press(move |s: &mut Shell, tx: &mut Tx| {
                    s.dismiss_delivery(&id);
                    tx.focus(composer.clone(), false);
                })
            });
        }
        lane = lane.child(meta);
    }
    for notice in crate::code_block::run_recoveries(s, target, p) {
        lane = lane.child(notice);
    }
    lane
}

fn text_owned(line: &str, key: String, p: &Palette) -> El {
    text(line.to_owned())
        .key(key)
        .wrap_anywhere()
        .font(theme::MESSAGE)
        .color(p.fg)
}

/// `ChatComposer` in `ComposerSurface`: the Terminal peek button, then the 16 pt-round card
/// (`p-px`, its 1 pt outline drawn inside) with the textarea and the footer row.
fn composer(
    s: &Shell,
    target: &Target,
    session: &Session,
    worker: &Worker,
    zoom: f32,
    p: &Palette,
) -> El {
    let empty = TextEdit::default();
    let draft = s.drafts.get(target).unwrap_or(&empty);
    let attached = s.attachments.get(target).map_or(&[][..], Vec::as_slice);
    let has_draft = !draft.text.trim().is_empty() || !attached.is_empty();
    let name = if s
        .team_lead_worker(session)
        .is_some_and(|lead| lead.id == worker.id)
    {
        "Team Lead"
    } else {
        &worker.name
    };
    let to = format!(
        "{} in {} on host {}",
        name,
        s.session_display_name(session),
        session.host
    );
    let edits = target.clone();
    let field = text_input(draft, theme::PROMPT)
        .key(target.key("composer"))
        .label(format!("Message {name}"))
        .description(format!(
            "Draft a message to {to}. The draft stays with this worker on this host."
        ))
        .placeholder(format!("Message {name}…"), p.muted)
        .on_edit(move |s: &mut Shell| s.drafts.entry(edits.clone()).or_default())
        .on_key_preview({
            let target = target.clone();
            move |s: &mut Shell, event: &KeyEvent, tx: &mut Tx| s.composer_key(&target, event, tx)
        })
        .on_input_paste({
            let target = target.clone();
            move |s: &mut Shell, content, _: &mut Tx| s.paste(&target, content)
        })
        // Return sends, Shift+Return starts a new line, as in `ChatComposer`. While the mic
        // records, Return stops it instead (`DictateButton`); while macOS asks for the
        // microphone, it does nothing. Neither sends.
        .on_submit({
            let target = target.clone();
            move |s: &mut Shell, _: &mut Tx| {
                if s.mic.asking(&target) {
                } else if s.mic.recording(&target) {
                    s.mic.stop();
                } else {
                    s.send(&target)
                }
            }
        })
        .no_focus_ring()
        .w_full()
        .wrap_anywhere()
        .min_h(50.0) // 2lh + --spacing(2)
        .padding(4.0)
        .color(p.fg);
    let fixture = s.live.is_none();
    let tool = |key: String, label: &'static str, what: String, glyph: &'static Icon| {
        icon_button(chrome(key, label, &what), glyph, 28.0, 16.0, p.muted)
    };
    // The fixture has no engine; a live window says why the host cannot take a message now.
    let blocked = match &s.live {
        None => Some(UNAVAILABLE.to_owned()),
        Some(_) => s.send_blocked(target),
    };
    let what = format!(
        "Send the draft to {to}. It goes to this worker on this host only, and a lost reply is never sent again by itself."
    );
    let mut send = row()
        .key(target.key("send"))
        .role("button")
        .label("Send")
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .size(32.0, 32.0)
        .radius(16.0)
        .center()
        .ml(8.0);
    send = match &blocked {
        Some(why) => send
            .description(format!("{what} {why}"))
            .aria_disabled(true),
        None if !has_draft => send
            .description(format!("{what} The draft is empty."))
            .aria_disabled(true),
        None => {
            let target = target.clone();
            send.description(what)
                .on_press(move |s: &mut Shell, _: &mut Tx| s.send(&target))
        }
    };
    // The fixture paints it as the renderer paints it for this draft, which it can send.
    let send = if has_draft && (fixture || blocked.is_none()) {
        send.fill(p.fg)
            .box_shadow(Shadow {
                x: 0.0,
                y: 1.0,
                blur: 2.0,
                spread: 0.0,
                color: p.fg.alpha(0.24 * 0.05),
                inset: false,
            })
            .child(icon(&theme::ARROW_UP, 14.0).color(p.bg))
    } else {
        send.fill(p.fg.alpha(0.12))
            .child(icon(&theme::ARROW_UP, 14.0).color(p.muted))
    };
    let mut card = col()
        .key(target.key("composer-row"))
        .on_layout_tx({
            let target = target.clone();
            move |s: &mut Shell, [_, _, width, _], tx| {
                if !s.composer.measure_card(&target, width / zoom) {
                    tx.live_only();
                }
            }
        })
        // A drop takes what the paperclip takes, where the paperclip is.
        .on_drop_files({
            let target = target.clone();
            move |s: &mut Shell, files, tx: &mut Tx| s.drop_attachments(&target, files, tx)
        })
        .accepts_drag({
            let target = target.clone();
            move |s: &Shell, _| s.can_attach(&target)
        })
        .on_drop_hover({
            let target = target.clone();
            move |s: &mut Shell, over, _: &mut Tx| s.drop_over = over.then(|| target.clone())
        })
        .w_full()
        .radius(16.0)
        .fill(if s.drop_over.as_ref() == Some(target) {
            theme::over(p.accent, 0.6, p.composer) // bg-accent/60 while files are over it
        } else {
            p.composer
        })
        .border(1.0, p.composer_outline)
        .padding(1.0)
        // `data-composer-reason` (`px-4 pt-3 text-xs text-muted-foreground`): why Send and
        // Return do nothing.
        .children(blocked.as_ref().filter(|_| !fixture).map(|why| {
            text(why.clone())
                .key(target.key("send-blocked"))
                .role("status")
                .live_region(LiveRegion::Polite)
                .font(XS)
                .color(p.muted)
                .wrap()
                .px(16.0)
                .pt(12.0)
        }))
        // body: px-4 pt-4 pb-2, less the textarea's -m-1
        .child(
            col()
                .px(12.0)
                .pt(12.0)
                .pb(4.0)
                .children((!attached.is_empty()).then(|| attachment_rows(target, attached, p)))
                .child(field),
        )
        .child(
            row()
                .px(8.0)
                .pb(8.0)
                .center_y()
                // `ChatComposer` offers the paperclip only where the client can upload, and the
                // mic only where it can dictate. The fixture renderer's bridge offers both, so the
                // fixture draws them, not connected; a live window asks the installed app.
                .children(fixture.then(|| {
                    tool(
                        target.key("attach"),
                        "Attach files",
                        format!("Attaches files to the draft for {to}."),
                        &theme::PAPERCLIP,
                    )
                    .pt(1.0) // translate-y-px
                }))
                .children(s.can_attach(target).then(|| {
                    let target = target.clone();
                    icon_button(row(), &theme::PAPERCLIP, 28.0, 16.0, p.muted)
                        .key(target.key("attach"))
                        .role("button")
                        .label("Attach files")
                        .description(format!(
                            "Choose files on this Mac to send with the draft for {to}."
                        ))
                        .focusable(true)
                        .focus_ring(2.0, -2.0, p.ring)
                        .hover_fill(p.accent)
                        .pt(1.0) // translate-y-px
                        .on_press(move |_: &mut Shell, tx: &mut Tx| {
                            Shell::pick_attachments(&target, tx)
                        })
                }))
                .child(row().grow(1.0))
                .children(
                    s.presentation
                        .get(target)
                        .map(|shown| model_picker(target, &to, shown, p)),
                )
                .children(
                    (!fixture
                        && matches!(
                            worker.role.as_deref(),
                            None | Some("agent" | "orchestrator")
                        ))
                    .then(|| crate::composer::model_control(s, target, &to, p)),
                )
                .children(if fixture {
                    Some(tool(
                        target.key("dictate"),
                        "Dictate",
                        format!("Dictates into the draft for {to}."),
                        &theme::MIC,
                    ))
                } else {
                    mic_button(s, target, &to, blocked.as_deref(), p)
                })
                .child(send),
        );
    card = if p.dark {
        // dark:inset-shadow-2xs in --chat-composer-highlight
        card.box_shadow(Shadow {
            x: 0.0,
            y: 1.0,
            blur: 0.0,
            spread: 0.0,
            color: rune::Color::WHITE.alpha(0.03),
            inset: true,
        })
    } else {
        // --shadow-composer
        card.box_shadow(Shadow {
            x: 0.0,
            y: 1.0,
            blur: 2.0,
            spread: 0.0,
            color: rune::Color::BLACK.alpha(0.05),
            inset: false,
        })
    };
    col()
        .key(target.key("composer-lane"))
        .px(theme::CHAT_LANE_INSET)
        // In a short window the approval cards give way, never the composer.
        .shrink()
        .min_h(0.0)
        .child(
            col()
                .shrink()
                .min_h(0.0)
                .w_full()
                .max_w(s.appearance.prefs.chat_width.max_w())
                .self_center()
                // ChatView offers the peek only where it has no native terminal.
                .children(
                    (s.terminal_offer(target) == crate::terminal::Offer::Hidden).then(|| {
                        row().justify_end().pb(4.0).child(
                            chrome(
                                target.key("terminal"),
                                "Terminal",
                                &format!("Peeks at the Rex terminal of {to}."),
                            )
                            .h(24.0)
                            .px(8.0)
                            .gap(6.0)
                            .center_y()
                            .radius(8.0)
                            .child(icon(&theme::TERMINAL, 14.0).color(p.muted).mx(-2.0))
                            .child(text("Terminal").font(XS_MEDIUM).color(p.muted)),
                        )
                    }),
                )
                .children(
                    crate::approvals::cards(s, target, worker, p)
                        .into_iter()
                        .map(|card| card.mb(8.0)),
                )
                .child(card)
                .children(crate::composer::command_menu(s, target, &to, p)),
        )
        .child(row().h(20.0)) // sm:h-[calc(env(safe-area-inset-bottom)+1.25rem)]
}

/// The error toast `ChatComposer` and `DictateButton` raise (`Could not send`, `Cannot record`,
/// `Dictation failed`, `Speech model`), top right over the window (measured from the renderer at
/// 1280 × 800). It stays until dismissed; dismissing returns the caret to the draft.
/// shortcut: no Copy error button and no timeout, until Rune has the app's toast stack.
#[allow(clippy::too_many_arguments)]
fn toast(
    target: &Target,
    name: &str,
    title: &'static str,
    why: &str,
    what: &'static str,
    dismissing: &'static str,
    close_to: String,
    dismiss: impl Fn(&mut Shell) + 'static,
    p: &Palette,
) -> El {
    toast_card(
        target,
        name,
        title,
        why,
        dismissing,
        move |s: &mut Shell, tx: &mut Tx| {
            dismiss(s);
            tx.focus(close_to.clone(), false);
        },
        p,
    )
    .role("alert")
    .description_static(what)
    .pin(None, Some(85.0), Some(32.0), None)
}

fn toast_card(
    target: &Target,
    name: &str,
    title: &'static str,
    why: &str,
    dismissing: &'static str,
    dismiss: impl Fn(&mut Shell, &mut Tx) + 'static,
    p: &Palette,
) -> El {
    col()
        .key(target.key(name))
        .label(why.to_owned())
        .w(360.0)
        .gap(2.0)
        .padding(14.0) // p-3.5, inside the 1 pt border
        .radius(8.0)
        .fill(p.popover)
        .border(1.0, p.popover_border)
        .border_layout()
        .box_shadow(Shadow {
            x: 0.0,
            y: 10.0,
            blur: 30.0,
            spread: 0.0,
            color: rune::Color::BLACK.alpha(0.25),
            inset: false,
        })
        .child(
            row()
                .gap(8.0)
                .center_y()
                .child(icon(&theme::CIRCLE_ALERT, 16.0).color(p.destructive))
                .child(text(title).font(SM_MEDIUM).color(p.fg)),
        )
        .child(text(why.to_owned()).font(SM).color(p.muted).wrap())
        .child(
            icon_button(row(), &theme::X, 22.0, 12.0, p.muted)
                .key(target.key(&format!("{name}-dismiss")))
                .role("button")
                .label("Dismiss")
                .description(dismissing)
                .focusable(true)
                .focus_ring(2.0, -2.0, p.ring)
                .hover_fill(p.accent)
                .on_press(dismiss)
                .pin(None, Some(-6.0), Some(-6.0), None)
                .radius(11.0)
                .fill(p.popover)
                .border(1.0, p.popover_border)
                .border_layout(),
        )
}

/// `DictateButton`, beside Send: hidden until the installed Effort app's helper and the effort's
/// model answer. Before the model is ready it offers the model's action (download, try again,
/// check again); then it starts and stops a recording into this worker's draft, a toggle that
/// shows its timer and level while on, and a spinner while text is still coming.
pub(crate) fn mic_button(
    s: &Shell,
    target: &Target,
    to: &str,
    blocked: Option<&str>,
    p: &Palette,
) -> Option<El> {
    let model = s.mic.shown()?;
    let recording = s.mic.recording(target);
    let asking = s.mic.asking(target);
    let mut el = row()
        .key(target.key(if target.worker.is_some() {
            "dictate"
        } else {
            "burst-task-dictate"
        }))
        .role("button")
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .h(28.0)
        .min_w(28.0)
        .center()
        .gap(6.0)
        .radius(8.0);
    let into = format!("the draft for {to}");
    let (label, what) = match model {
        Model::Missing { bytes } => {
            let mb = (*bytes as f64 / 1e6).round();
            el = el.child(icon(&theme::DOWNLOAD, 16.0).color(p.muted));
            (
                format!("Download speech model ({mb} MB)"),
                format!(
                    "Downloads the speech model to this Mac; then the mic dictates into {into}."
                ),
            )
        }
        Model::Downloading { progress } => {
            let pct = (progress * 100.0).round();
            el = el
                .px(9.0)
                .child(
                    icon(&theme::LOADER_CIRCLE, 14.0)
                        .color(p.muted)
                        .looping(LoopSpec::rotation(1.0))
                        .a11y_hidden(),
                )
                .child(text(format!("{pct}%")).font(XS).color(p.fg));
            (
                format!("Downloading the speech model: {pct}%"),
                format!("The mic dictates into {into} once the model is here."),
            )
        }
        Model::Error(why) | Model::Unavailable(why) => {
            let retry = matches!(model, Model::Error(_));
            el = el.child(icon(&theme::MIC_OFF, 16.0).color(p.error_fg));
            (
                format!(
                    "{why} {}",
                    if retry {
                        "Press to try again."
                    } else {
                        "Press to refresh."
                    }
                ),
                format!(
                    "{} The draft for {to} is kept.",
                    if retry {
                        "Tries the speech model's download again."
                    } else {
                        "Checks the selected dictation model again."
                    }
                ),
            )
        }
        Model::Ready if recording => {
            let secs = s.mic.since.map_or(0.0, |at| (s.mic.now() - at).max(0.0)) as u64;
            let ring = (1.0 + s.mic.level * 60.0).min(8.0);
            el = el
                .px(9.0)
                .radius(14.0) // rounded-full
                .fill(p.destructive)
                .box_shadow(Shadow {
                    x: 0.0,
                    y: 0.0,
                    blur: 0.0,
                    spread: ring,
                    color: p.destructive.alpha(0.28),
                    inset: false,
                })
                .child(icon(&theme::SQUARE_FILLED, 12.0).color(rune::Color::WHITE))
                .child(
                    text(format!("{}:{:02}", secs / 60, secs % 60))
                        .font(XS)
                        .color(rune::Color::WHITE),
                );
            (
                "Stop dictating (Enter); Esc discards".to_owned(),
                format!("Recording into {into}. Stopping keeps what was said; Esc discards it."),
            )
        }
        Model::Ready if asking => {
            el = el.child(icon(&theme::MIC, 16.0).color(p.muted));
            (
                crate::integrations::mic::ASKING.to_owned(),
                format!(
                    "macOS is asking whether this app may use the microphone, to dictate into {into}. Press the mic or Esc cancels; the draft is kept."
                ),
            )
        }
        Model::Ready => {
            let (glyph, color) = if s.mic.transcribing() {
                (&theme::LOADER_CIRCLE, p.muted)
            } else if s.mic.denied.is_some() {
                (&theme::MIC_OFF, p.muted)
            } else {
                (&theme::MIC, p.muted)
            };
            let mut glyph = icon(glyph, 16.0).color(color);
            if s.mic.transcribing() {
                glyph = glyph.looping(LoopSpec::rotation(1.0));
            }
            el = el.child(glyph);
            (
                s.mic
                    .denied
                    .clone()
                    .unwrap_or_else(|| "Dictate (hold to talk)".to_owned()),
                format!(
                    "Records with this Mac's microphone and types what is said into {into}. Press to start and stop, or hold to talk; Return stops; Esc discards."
                ),
            )
        }
    };
    el = el.label(label.clone()).help(label);
    if matches!(model, Model::Ready) {
        el = el.checked(recording);
    }
    if !recording {
        el = el.hover_fill(p.accent);
    }
    Some(if let (Some(why), false) = (blocked, recording || asking) {
        el.description(format!("{what} {why}")).aria_disabled(true)
    } else {
        let (down, target) = (target.clone(), target.clone());
        el.description(what)
            .on_any_press(
                move |s: &mut Shell, button, e: rune::PointerEvent, _: &mut Tx| {
                    let inside = (0.0..e.w).contains(&e.x) && (0.0..e.h).contains(&e.y);
                    if button == rune::PointerButton::Primary && inside {
                        s.mouse_down_mic(&down);
                    }
                },
            )
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                // Some only for a mouse press's release; the keyboard and accessibility toggle.
                s.click_mic(&target, tx.press_activation().is_some());
                let purpose = if target.worker.is_some() {
                    "composer"
                } else {
                    "burst-task"
                };
                tx.focus(target.key(purpose), false);
            })
    })
}

/// `ChatComposer`'s file rows: each file's icon, name and size, and its Remove button.
fn attachment_rows(target: &Target, attached: &[Attachment], p: &Palette) -> El {
    col()
        .key(target.key("attachments"))
        .role("list")
        .label("Attached files")
        .gap(4.0)
        .mb(12.0)
        .children(attached.iter().map(|a| {
            let (id, name) = (a.id, a.name());
            let remove = {
                let target = target.clone();
                icon_button(row(), &theme::X, 24.0, 16.0, p.fg)
                    .key(item_key("attachment-remove", &target, &id.to_string()))
                    .role("button")
                    .label(format!("Remove {name}"))
                    .description(if a.pasted.is_some() {
                        "Takes this pasted image out of the draft."
                    } else {
                        "Takes this file out of the draft. The file itself stays where it is."
                    })
                    .focusable(true)
                    .focus_ring(2.0, -2.0, p.ring)
                    .hover_fill(p.accent)
                    .on_press(move |s: &mut Shell, _: &mut Tx| s.detach(&target, id))
            };
            row()
                .key(item_key("attachment", target, &id.to_string()))
                .role("listitem")
                .label(name.clone())
                .description(match &a.pasted {
                    Some(_) => format!("{} pasted image", format_size(a.size)),
                    None => format!("{} from {}", format_size(a.size), a.source.display()),
                })
                .gap(8.0)
                .py(4.0)
                .center_y()
                .child(icon(&theme::FILE, 16.0).color(p.muted).a11y_hidden())
                .child(
                    text(name)
                        .font(SM)
                        .color(p.fg)
                        .grow(1.0)
                        .min_w(0.0)
                        .truncate(),
                )
                .child(text(format_size(a.size)).font(XS).color(p.muted))
                .child(remove)
        }))
}

/// `ModelPicker`'s trigger (`h-7 px-2 gap-1.5 text-sm font-medium text-foreground/80`): the
/// harness mark at `size-3.5`, the model, then `· effort` in the muted regular weight.
fn model_picker(target: &Target, to: &str, shown: &Presentation, p: &Palette) -> El {
    let effort = shown.effort.as_deref().map(|e| {
        if e == "xhigh" {
            "Extra high".to_owned()
        } else {
            let mut c = e.chars();
            c.next()
                .map(|f| f.to_uppercase().chain(c).collect())
                .unwrap_or_default()
        }
    });
    let label = [
        Some(harness_name(&shown.harness).to_owned()),
        Some(shown.model.clone()),
        effort.clone(),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join(" · ");
    let mut el = row()
        .key(target.key("model"))
        .role("button")
        .label(format!("Model: {label}"))
        .description(format!(
            "Chooses the model and effort for {to}; the fixture's demonstration values. {UNAVAILABLE}"
        ))
        .aria_disabled(true)
        .h(28.0)
        .px(9.0) // px-2 inside a transparent 1 pt border
        .mr(8.0)
        .gap(6.0)
        .center_y()
        .radius(8.0)
        .min_w(0.0)
        .shrink()
        .child(harness_mark(&shown.harness, 14.0, p).a11y_hidden())
        .child(
            text(shown.model.clone())
                .font(SM_MEDIUM)
                .color(p.fg.alpha(0.8))
                .truncate()
                .a11y_hidden(),
        );
    if let Some(effort) = effort {
        el = el.child(
            text(format!("· {effort}"))
                .font(SM)
                .color(p.muted)
                .a11y_hidden(),
        );
    }
    el
}

/// `ChatRightPanel`: the tab bar (`h-[52px] pl-2 gap-1 pr-10`, an inactive tab only its icon),
/// then the open surface. Docked it sits beside the conversation (`PreviewPanelShell`,
/// `border-l`); as a sheet (`RightPanelSheet`, `border-s shadow-lg/5`) it covers the
/// window's right edge over the backdrop, its open tab focused, and Escape or a press outside
/// closes it. Tabs switch locally; each surface shows the renderer's state for this fixture.
fn inspector_panel(s: &Shell, target: &Target, width: f32, sheet: bool, p: &Palette) -> El {
    let session = s.nav.session(&target.host, &target.session);
    let bursts = session.map_or(0, |x| x.workers.len());
    let inbox = session.map_or(0, |x| s.operator.active(x));
    // ChatRightPanel counts open PRs and every block without a chat.
    let (work, blocks) = s.dashboard.home(target).map_or((0, 0), |home| {
        let work = home.prs.iter().filter(|pr| pr.state == "open").count();
        let blocks = home
            .blocks
            .iter()
            .filter(|block| !matches!(block.role.as_deref(), Some("agent" | "orchestrator")))
            .count();
        (work, blocks)
    });
    // `ChatRightPanel`: the Inbox count needs attention while an active question waits.
    let asking = session.is_some_and(|x| {
        x.inbox
            .iter()
            .any(|i| i.kind == InboxKind::Ask && !s.operator.is_archived(x, i))
    });
    let shown = s.panel;
    let active_file = s.live_files.active(target);
    let tab = |panel: Panel, id: &str, title: &'static str, glyph: &'static Icon, count: usize| {
        let active = !active_file && shown == panel;
        let mut el = row()
            .key(format!("inspector-tab:{id}"))
            .role("tab")
            .label(title)
            .description(format!(
                "Shows the {title} surface of the workspace panel. Left and Right move between tabs; Return or Space opens one."
            ))
            .controls(format!("inspector-{id}"))
            .checked(active)
            .focusable(true)
            // Base UI's tabs: Tab reaches the open one, arrows move focus, Return or Space opens.
            .focus_selected(active)
            .focus_ring(2.0, -2.0, p.ring)
            .hover_fill(p.accent)
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                // Tabs swap their panel at once; a fading one would paint over the new surface.
                tx.instant();
                s.leave_live_file_tab();
                s.panel = panel;
                // Recorded @ lasts while the tab is open; opening it reads afresh.
                if panel == Panel::Changes {
                    s.changes.stale = true;
                } else {
                    s.changes.set_recorded(false);
                }
            })
            .h(24.0)
            .pl(6.0) // pl-1.5
            .pr(8.0) // pr-2
            .gap(4.0)
            .center_y()
            .radius(6.0) // rounded-md
            .child(
                row()
                    .size(16.0, 16.0)
                    .center()
                    .child(icon(glyph, 12.0).color(if active { p.fg } else { p.muted })),
            );
        if active {
            el = el.fill(p.accent).child(text(title).font(XS).color(p.fg));
            if sheet {
                el = el.autofocus();
            }
        }
        if count > 0 {
            // `text-3xs tabular-nums` (10 / 14); `font-medium text-warning-foreground` for attention.
            let attention = panel == Panel::Inbox && asking;
            el = el.child(
                text(count.to_string())
                    .key(format!("inspector-tab-count:{id}"))
                    .font(
                        rune::tok::TextStyle::new(10.0, if attention { 500.0 } else { 400.0 })
                            .lh(14.0)
                            .features("'tnum' 1"),
                    )
                    .color(if attention { p.warning_fg } else { p.muted }),
            );
        }
        el
    };
    let file_tab = s.live_files.filename(target).map(|name| {
        let context = s.nav.worker(target).map_or("worker", |worker| worker.name.as_str());
        let select = target.clone();
        let close = target.clone();
        let mut tab = row()
            .key(target.key("live-file-tab"))
            .role("tab")
            .label(format!("File: {name}"))
            .description(format!("Shows the File preview for {context} in effort {} on host {}.", target.session, target.host))
            .controls(target.key("file-region"))
            .checked(active_file)
            .focusable(true)
            .focus_selected(active_file)
            .press_on_return()
            .focus_ring(2.0, -2.0, p.ring)
            .radius(6.0)
            .h(24.0)
            .px(6.0)
            .gap(4.0)
            .center_y()
            .hover_fill(p.accent)
            .child(icon(&theme::FILE_TEXT, 12.0).color(p.fg).a11y_hidden())
            .child(text(name.to_owned()).font(XS).truncate())
            .on_press(move |s: &mut Shell, tx: &mut Tx| s.select_live_file(&select, tx));
        if active_file {
            tab = tab.fill(p.accent);
            if sheet {
                tab = tab.autofocus();
            }
        }
        row().min_w(0.0).center_y().child(tab).child(
            row()
                .key(target.key("live-file-close"))
                .role("button")
                .label("Close File")
                .description(format!("Closes {name} and leaves the conversation with {context} in effort {} on host {} open.", target.session, target.host))
                .focusable(true)
                .press_on_return()
                .focus_ring(2.0, -2.0, p.ring)
                .hover_fill(p.accent)
                .size(24.0, 24.0)
                .center()
                .radius(6.0)
                .child(icon(&theme::X, 12.0).color(p.muted).a11y_hidden())
                .on_press(move |s: &mut Shell, tx: &mut Tx| s.close_live_file(&close, tx)),
        )
    });
    let (title, surface) = match shown {
        Panel::Session => ("Session", crate::inspector::session(s, target, p)),
        Panel::Inbox => ("Inbox", inbox_surface(s, target, width, p)),
        Panel::Work => ("Work", crate::inspector::work(s, target, p)),
        Panel::Blocks => ("Blocks", crate::inspector::blocks(s, target, p)),
        Panel::Bursts => ("Bursts", bursts_surface(s, target, p)),
        Panel::Changes => ("Changes", crate::changes::surface(s, target, p)),
    };
    let (title, body) = if let Some(file) = active_file
        .then(|| crate::live_file::region(s, target, p))
        .flatten()
    {
        ("File", file)
    } else {
        (
            title,
            col()
                .key(format!("inspector-{}", title.to_lowercase()))
                .role("tabpanel")
                .label(title)
                .grow(1.0)
                .min_h(0.0)
                .scroll(ScrollSpec::default())
                .pb(16.0)
                .child(surface),
        )
    };
    s.changes.shown.set(true);
    let panel = col()
        .key(target.key("inspector"))
        // What went unread while it was hidden is read now.
        .on_mount(|_: &mut Shell, tx: &mut Tx| tx.request_poll())
        .w(width)
        .h_full()
        .shrink_by(0.0)
        .border_layout()
        .child(
            row()
                .key("inspector-tabs")
                .role("tablist")
                .label("Workspace panel")
                .focus_group()
                .focus_group_axis(FocusGroupAxis::Horizontal)
                .no_focus_follows()
                .h(theme::TOPBAR_H)
                .pl(8.0)
                .pr(40.0)
                .gap(4.0)
                .center_y()
                .children(file_tab)
                .child(tab(
                    Panel::Session,
                    "session",
                    "Session",
                    &theme::ACTIVITY,
                    0,
                ))
                .child(tab(Panel::Inbox, "inbox", "Inbox", &theme::INBOX, inbox))
                .child(tab(Panel::Work, "work", "Work", &theme::LIST_TODO, work))
                .child(tab(
                    Panel::Blocks,
                    "blocks",
                    "Blocks",
                    &theme::BOXES,
                    blocks,
                ))
                .child(tab(Panel::Bursts, "bursts", "Bursts", &theme::ZAP, bursts))
                .children(
                    // `hasChanges`: a source or a jj project, or the tab already open.
                    (shown == Panel::Changes
                        || s.changes
                            .of(target)
                            .0
                            .is_some_and(|d| d.source.is_some() || d.jj.is_some()))
                    .then(|| {
                        let files = s.changes.of(target).0.map_or(0, |d| d.files.len());
                        tab(
                            Panel::Changes,
                            "changes",
                            "Changes",
                            &theme::FILE_DIFF,
                            files,
                        )
                    }),
                ),
        )
        .child(body);
    if !sheet {
        return panel
            .role("complementary")
            .label(format!("Workspace panel: {title}"))
            .fill(p.bg)
            .border_sides([0.0, 0.0, 0.0, 1.0], p.border);
    }
    panel
        .role("dialog")
        .label("Workspace panel")
        .pin(None, Some(0.0), Some(0.0), Some(0.0))
        // `bg-popover`, covered by the panel's own `bg-background`.
        .fill(p.bg)
        .border_sides([0.0, 0.0, 0.0, 1.0], p.border)
        .box_shadow(Shadow {
            x: 0.0,
            y: 10.0,
            blur: 15.0,
            spread: -3.0,
            color: rune::Color::BLACK.alpha(0.05),
            inset: false,
        })
        .modal_tx(true, |s: &mut Shell, tx: &mut Tx| {
            s.sheet_open = false;
            tx.focus("right-panel-toggle", false);
        })
}

/// `EmptyRow` (`px-2.5 py-1.5 text-xs text-muted-foreground`).
pub(crate) fn empty_row(key: &str, line: &str, p: &Palette) -> El {
    text(line.to_owned())
        .key(key.to_owned())
        .font(XS)
        .color(p.muted)
        .wrap()
        .px(10.0)
        .py(6.0)
}

/// `InboxSurface`: its three filters (`grid-cols-3 gap-1 px-2.5 pt-2 pb-1`, each a `text-2xs`
/// label over a compact `SelectTrigger`), then Questions, Merge decisions and Completion reports.
/// Read and archive are this device's marks; only the engine resolves a question.
fn inbox_surface(s: &Shell, target: &Target, width: f32, p: &Palette) -> El {
    // The panel's inner width less its 1 pt border, the grid's padding and two gaps.
    let column = ((width - 1.0 - 20.0 - 8.0) / 3.0).max(0.0);
    let filter = |n: usize| {
        let (id, label, options) = FILTERS[n];
        let value = options[s.operator.filters[n]].1;
        let select = row()
            .key(format!("inbox-filter:{id}"))
            .role("button")
            .label(label)
            .description(format!(
                "Filters the inbox by {}; shows {value}. Opens its options.",
                label.to_lowercase()
            ))
            .expanded(s.operator.filter_menu == Some(n))
            .focusable(true)
            .press_on_return()
            .focus_ring(2.0, -2.0, p.ring)
            .on_press(move |s: &mut Shell, _: &mut Tx| {
                s.operator.filter_menu = (s.operator.filter_menu != Some(n)).then_some(n);
            })
            .h(28.0)
            .px(7.0)
            .gap(4.0)
            .center_y()
            .radius(6.0)
            .border(1.0, p.input)
            .border_layout()
            .fill(if p.dark {
                p.input.alpha(0.11 * 0.32)
            } else {
                p.bg
            })
            .child(
                text(value.to_owned())
                    .font(SM)
                    .color(p.fg)
                    .grow(1.0)
                    .truncate(),
            )
            .child(
                icon(&theme::CHEVRON_DOWN, 14.0)
                    .color(p.muted.alpha(0.7))
                    .mr(-4.0),
            );
        col()
            .w(column)
            .child(
                text(label)
                    .font(rune::tok::TextStyle::new(11.0, 400.0).lh(16.0))
                    .color(p.muted)
                    .a11y_hidden(),
            )
            .child(select)
    };
    let mut surface = col().child(
        row()
            .px(10.0)
            .pt(8.0)
            .pb(4.0)
            .gap(4.0)
            .child(filter(0))
            .child(filter(1))
            .child(filter(2)),
    );
    let Some(session) = s.nav.session(&target.host, &target.session) else {
        return surface.child(empty_row("inbox-empty", "No notifications yet.", p));
    };
    let shown = s.operator.shown(session);
    surface = surface.children(crate::work_review::orphans(
        s,
        session,
        &shown,
        Place::Inbox,
        p,
    ));
    if shown.is_empty() {
        let line = if session.inbox.is_empty() {
            "No notifications yet."
        } else {
            "No notifications match these filters. Change Archive status to find archived notifications."
        };
        return surface.child(empty_row("inbox-empty", line, p));
    }
    let scope = Target::session(&session.host, &session.id);
    for (kind, id, title) in [
        (InboxKind::Ask, "ask", "Questions"),
        (InboxKind::Merge, "merge", "Merge decisions"),
        (InboxKind::Done, "done", "Completion reports"),
    ] {
        let items: Vec<_> = shown.iter().filter(|i| i.kind == kind).collect();
        if items.is_empty() {
            continue;
        }
        let mut section = panel_section(scope.key(&format!("inbox-{id}")), title, p);
        for item in items {
            section = section.child(inbox_item(s, session, item, Place::Inbox, p));
        }
        surface = surface.child(section);
    }
    surface
}

/// One notification: its title (opening the worker it names), its text, Read or Unread, and
/// `InboxNotificationActions`. Keys carry the place, host, effort and the engine's item ID.
pub(crate) fn inbox_item(
    s: &Shell,
    session: &Session,
    item: &InboxItem,
    place: Place,
    p: &Palette,
) -> El {
    let scope = Target::session(&session.host, &session.id);
    let key = |purpose: &str| item_key(&place.purpose(purpose), &scope, &item.id);
    let read = s.operator.is_read(session, item);
    let archived = s.operator.is_archived(session, item);
    let markable = item.key(&session.host, &session.id).is_some();
    let worker = item
        .block
        .as_deref()
        .and_then(|b| session.workers.iter().find(|w| w.id == b));
    let on = format!("{} on host {}", session.name, session.host);
    let (glyph, tint) = match item.kind {
        InboxKind::Ask => (&theme::MESSAGE_CIRCLE_QUESTION, p.warning),
        InboxKind::Merge => (&theme::GIT_MERGE, p.violet),
        InboxKind::Done => (&theme::FILE_TEXT, p.muted),
    };
    let kind = match item.kind {
        InboxKind::Ask => "Question",
        InboxKind::Merge => "Merge decision",
        InboxKind::Done => "Completion report",
    };
    let from = worker.map_or("no worker on this board".to_owned(), |w| w.name.clone());
    // `ThreadDetailsControl part="title"`: `min-h-8 gap-2.5 px-2.5 pt-1.5 text-[13px]`.
    let mut title = row()
        .key(key("inbox-item"))
        .role("button")
        .label(item.title.clone())
        .description(format!(
            "{kind} from {from} in {on}. {}{}",
            if read { "Read" } else { "Unread" },
            if worker.is_some() {
                ". Opens its conversation."
            } else {
                "."
            }
        ))
        .min_h(32.0)
        .px(10.0)
        .pt(6.0)
        .gap(10.0)
        .radius(8.0)
        .child(icon(glyph, 16.0).color(tint).mt(1.0).a11y_hidden())
        .child(
            text(item.title.clone())
                .font(rune::tok::TextStyle::new(13.0, 500.0).lh(18.0))
                .color(if item.kind == InboxKind::Done && read {
                    p.muted
                } else {
                    p.fg.alpha(0.8)
                })
                .wrap()
                .grow(1.0)
                .min_w(0.0),
        );
    title = match worker {
        Some(w) => {
            let open = Target::worker(&session.host, &session.id, &w.id);
            title
                .focusable(true)
                .focus_ring(2.0, -2.0, p.ring)
                .hover_fill(p.panel_current)
                .on_press(move |s: &mut Shell, tx: &mut Tx| s.open(open.clone(), tx))
        }
        None => title.aria_disabled(true),
    };
    // `ThreadDetailsMeta`: `min-h-5 gap-1.5 ps-9 pe-2.5 text-xs text-muted-foreground`.
    let meta = |el: El| {
        row()
            .min_h(20.0)
            .pl(36.0)
            .pr(10.0)
            .gap(6.0)
            .center_y()
            .child(el)
    };
    let mark_label = if read { "Mark unread" } else { "Mark read" };
    let archive_label = if archived { "Restore" } else { "Archive" };
    let mut actions = row().pl(36.0).pr(10.0).pt(6.0).gap(6.0).center_y();
    let item_id = item.id.clone();
    let mut mark = small_button(
        key("inbox-read"),
        mark_label,
        format!(
            "{mark_label}: {}. Only this device's mark; the {} stays as the engine reports it.",
            item.title,
            kind.to_lowercase()
        ),
        Some(if read {
            &theme::MAIL
        } else {
            &theme::MAIL_OPEN
        }),
        p,
    );
    mark = if markable {
        let (host, effort, id) = (session.host.clone(), session.id.clone(), item_id.clone());
        mark.on_press(move |s: &mut Shell, _: &mut Tx| {
            s.mark_inbox(&host, &effort, &id, Some(!read), None)
        })
    } else {
        mark.aria_disabled(true)
    };
    let mut archive = small_button(
        key("inbox-archive"),
        archive_label,
        format!(
            "{archive_label}: {}. Archiving hides it from Active on this device and does not answer it.",
            item.title
        ),
        Some(if archived {
            &theme::ARCHIVE_RESTORE
        } else {
            &theme::ARCHIVE
        }),
        p,
    )
    .border(1.0, rune::Color::TRANSPARENT)
    .fill(rune::Color::TRANSPARENT);
    archive = if markable {
        let (host, effort, id) = (session.host.clone(), session.id.clone(), item_id);
        archive.on_press(move |s: &mut Shell, _: &mut Tx| {
            s.mark_inbox(&host, &effort, &id, None, Some(!archived))
        })
    } else {
        archive.aria_disabled(true)
    };
    actions = actions.child(mark).child(archive);
    if !markable {
        actions = actions.child(text("Archive unavailable").font(XS).color(p.muted));
    }
    let body = meta(
        text(item.text.clone())
            .key(key("inbox-text"))
            .font(XS)
            .color(p.muted)
            .wrap()
            .grow(1.0)
            .min_w(0.0),
    );
    let state = meta(
        text(if read { "Read" } else { "Unread" })
            .key(key("inbox-state"))
            .font(XS)
            .color(p.muted),
    );
    // `InboxCompletion` states a report's read state above its text; questions and merge
    // decisions state it below.
    let (first, second) = if item.kind == InboxKind::Done {
        (state, body)
    } else {
        (body, state)
    };
    col()
        .pb(6.0)
        .child(title)
        .child(first)
        .child(second)
        .child(actions)
        .children(crate::work_review::actions(s, session, item, place, p))
}

/// A filter's options (`SelectPopup`): each option checks the current one; choosing closes it
/// and returns focus to its trigger.
fn filter_menu(s: &Shell, n: usize, p: &Palette) -> El {
    let (id, label, options) = FILTERS[n];
    let trigger = format!("inbox-filter:{id}");
    let mut menu = col()
        .key(format!("inbox-filter-options:{id}"))
        .role("listbox")
        .label(label)
        .anchored(trigger.clone(), rune::Side::Bottom, rune::Align::Start, 4.0)
        .anchored_round()
        .modal_tx(true, {
            let trigger = trigger.clone();
            move |s: &mut Shell, tx: &mut Tx| {
                s.operator.filter_menu = None;
                tx.focus(trigger.clone(), false);
            }
        })
        .min_w(128.0)
        .padding(4.0)
        .radius(8.0)
        .backdrop_blur(BackdropBlur::new(12.0).saturate(1.14))
        .fill(p.popover)
        .border(1.0, p.popover_border)
        .border_layout();
    for (i, (value, title)) in options.iter().enumerate() {
        let chosen = s.operator.filters[n] == i;
        let trigger = trigger.clone();
        let mut option = row()
            .key(format!("inbox-filter-option:{id}:{value}"))
            .role("option")
            .label(*title)
            .description(format!(
                "Shows {} notifications by {}.",
                title.to_lowercase(),
                label.to_lowercase()
            ))
            .checked(chosen)
            .focusable(true)
            .no_focus_ring()
            .focus_fill(p.accent)
            .hover_fill(p.accent)
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                s.operator.filters[n] = i;
                s.operator.filter_menu = None;
                tx.focus(trigger.clone(), false);
            })
            .min_h(28.0)
            .px(8.0)
            .gap(8.0)
            .center_y()
            .radius(6.0)
            .child(text(*title).font(SM).color(p.fg).grow(1.0));
        if chosen {
            option = option.autofocus();
        }
        menu = menu.child(option);
    }
    menu
}

/// A `ThreadDetailsSection` (`px-2 pt-2 pb-2.5`) under its `text-2xs` heading row.
pub(crate) fn panel_section(key: String, title: &str, p: &Palette) -> El {
    col().key(key).px(8.0).pt(8.0).pb(10.0).child(
        row().min_h(32.0).mb(4.0).px(10.0).center_y().child(
            text(title.to_owned())
                .role("heading")
                .font(rune::tok::TextStyle::new(11.0, 500.0).lh(16.0))
                .color(p.muted)
                .truncate(),
        ),
    )
}

/// `StateDot` for the Rex block's raw state (as used by the conversation's
/// terminal header and action-card endpoint).
pub(crate) fn state_dot(state: &str, p: &Palette) -> El {
    let tone = match state {
        "working" => p.info,
        "blocked" | "asking" => p.warning,
        "done" => p.success,
        "exited" => p.destructive,
        _ => p.muted.alpha(p.muted.a * 0.4),
    };
    row().size(6.0, 6.0).radius(3.0).fill(tone).a11y_hidden()
}

/// `StatusDot` (`size-1.5 rounded-full`, `STATUS_TONE`) for a worker's shared status.
pub(crate) fn status_dot(status: Status, p: &Palette) -> El {
    let tone = match status {
        Status::Working => p.info,
        Status::NeedsYou | Status::Unfinished => p.warning,
        Status::Done | Status::Accepted => p.success,
        Status::Exited => p.destructive,
        Status::Idle => p.muted.alpha(0.4),
    };
    row().size(6.0, 6.0).radius(3.0).fill(tone).a11y_hidden()
}

/// `BurstsSurface` for an open burst: its `BurstDetails` (profile row, the Config disclosure),
/// then every running burst of the session (`BurstRow`), the open one marked current.
fn bursts_surface(s: &Shell, target: &Target, p: &Palette) -> El {
    let Some(session) = s.nav.session(&target.host, &target.session) else {
        return col();
    };
    let Some(open) = s.nav.worker(target) else {
        return col();
    };
    let label = rune::tok::TextStyle::new(13.0, 500.0).lh(16.0);
    let config_open = s.burst_config;
    let mut config = col().px(10.0).pb(6.0).child(
        row()
            .key(target.key("burst-config"))
            .role("button")
            .label("Config")
            .description(format!(
                "Shows the startup folder for {} (worker {}) in {} (session {}) on host {}.",
                open.name, open.id, session.name, session.id, session.host
            ))
            .expanded(config_open)
            .focusable(true)
            .focus_ring(2.0, -2.0, p.ring)
            .on_press(|s: &mut Shell, _: &mut Tx| s.burst_config = !s.burst_config)
            .h(28.0)
            .gap(4.0)
            .center_y()
            .child(
                icon(
                    if config_open {
                        &theme::CHEVRON_DOWN
                    } else {
                        &theme::CHEVRON_RIGHT
                    },
                    14.0,
                )
                .color(p.muted),
            )
            .child(text("Config").font(XS).color(p.muted)),
    );
    if config_open {
        // The fixture's block has a folder (`cwd`) and nothing else to list.
        let folder = s
            .presentation
            .get(target)
            .map_or("", |shown| shown.checkout_path.as_str());
        config = config.child(
            row()
                .pt(4.0)
                .pl(18.0)
                .gap(12.0)
                .child(text("Folder").font(XS).color(p.muted))
                .child(text(folder.to_owned()).font(XS).color(p.fg)),
        );
    }
    let details = panel_section(target.key("burst-details"), &open.name, p)
        .child(
            row()
                .h(32.0)
                .px(10.0)
                .gap(10.0)
                .center_y()
                .child(icon(&theme::GIT_BRANCH, 16.0).color(p.muted))
                .child(
                    text("no profile")
                        .font(label)
                        .color(p.fg.alpha(0.8))
                        .grow(1.0)
                        .truncate(),
                )
                .child(status_dot(session.status_of(open), p)),
        )
        .child(config);
    let mut all = panel_section(target.key("all-bursts"), "All bursts", p)
        .border_sides([1.0, 0.0, 0.0, 0.0], p.panel_rule)
        .border_layout();
    for worker in &session.workers {
        let to = Target::worker(&session.host, &session.id, &worker.id);
        let current = &to == target;
        let opens = to.clone();
        let link = if current {
            row().current(Current::Page)
        } else {
            row()
        };
        all = all.child(
            col()
                .pb(4.0)
                .child(
                    link.key(to.key("burst"))
                        .role("button")
                        .label(worker.name.as_str())
                        .description(format!(
                            "Opens the conversation with {} in {} on host {}. Status: {}.",
                            worker.name,
                            session.name,
                            session.host,
                            session.status_of(worker).label()
                        ))
                        .focusable(true)
                        .focus_ring(2.0, -2.0, p.ring)
                        .on_press(move |s: &mut Shell, tx: &mut Tx| s.open(opens.clone(), tx))
                        .min_h(32.0)
                        .px(10.0)
                        .gap(10.0)
                        .radius(8.0)
                        .fill(if current {
                            p.panel_current
                        } else {
                            rune::Color::TRANSPARENT
                        })
                        .hover_fill(p.panel_current)
                        // `items-start pt-1.5`, the icon `mt-px` and the label trimmed to its caps.
                        .child(icon(&theme::ZAP, 16.0).color(p.muted).mt(7.0))
                        .child(
                            text(worker.name.as_str())
                                .font(label)
                                .color(p.fg.alpha(0.8))
                                .grow(1.0)
                                .truncate()
                                .mt(4.0),
                        )
                        .child(status_dot(session.status_of(worker), p).mt(7.0)),
                )
                // `ThreadDetailsMeta`: no profile and nothing it is doing now, so empty.
                .child(row().min_h(20.0)),
        );
    }
    // Profile and folder are not read from the engine yet.
    if s.live.is_some() {
        return all;
    }
    col().child(details).child(all)
}
