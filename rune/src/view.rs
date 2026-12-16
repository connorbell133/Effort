//! The sidebar and conversation: a pure function of [`Shell`], drawn to the React renderer's
//! geometry (`packages/ui/src/components/Sidebar.tsx`, `sidebar/*`, `ChatView.tsx`, `chat/*`).
//! Sizes in comments name the Tailwind class they come from.
//!
//! Every control and region is keyed by [`Target::key`], so agents and assistive technology
//! find the same element on the same host after reordering, and namesakes never share a key.
//! This build has no engine: mutating controls are present for inspection but unavailable, and
//! chrome the renderer shows (search, setup guide, panel toggles) is drawn but not connected.

use rune::{
    Current, Cx, El, Icon, LiveRegion, ScrollSpec, Shadow, TextEdit, Tx, col, icon, row, text,
    text_input,
};

use crate::Shell;
use crate::model::{Selection, Session, SessionKind, Target, Worker, host_key};
use crate::theme::{self, Palette, SM, SM_MEDIUM, XS, XS_MEDIUM};

const UNAVAILABLE: &str =
    "Unavailable in this fixture build: no engine is connected, so nothing is sent.";
const NOT_CONNECTED: &str = "Shown as Effort shows it, but not connected in this fixture build.";

pub fn view(s: &Shell, cx: &mut Cx<Shell>) -> El {
    let p = Palette::new(cx.system_dark());
    let inspector = inspector_width(cx.window_size().0)
        .filter(|_| s.nav.open_target().is_some_and(|t| t.worker.is_some()));
    let mut shell = row()
        .key("effort-shell")
        .w_full()
        .h_full()
        .fill(p.bg)
        .child(sidebar(s, &p))
        .child(conversation(s, inspector.is_some(), &p));
    if let (Some(width), Some(Selection::Open(target))) = (inspector, Some(&s.nav.selection)) {
        shell = shell.child(inspector_panel(s, target, width, &p));
    }
    if let Some(menu) = s.menu.as_ref().and_then(|t| {
        s.nav
            .session(&t.host, &t.session)
            .map(|session| (t, session))
    }) {
        shell = shell.child(row_menu(menu.0, menu.1, &p));
    }
    shell.child(panel_toggle(inspector.is_some(), &p))
}

/// The docked inspector's width in a `window` points wide, or `None` where React makes it a sheet
/// (closed until opened) instead (`rightPanelLayout.ts`).
pub fn inspector_width(window: f32) -> Option<f32> {
    let row = window - theme::SIDEBAR_W;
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

/// A square icon button (`size="icon*"`): `size` points with an `glyph`-point icon centred.
fn icon_button(el: El, glyph: &'static Icon, size: f32, icon_size: f32, color: rune::Color) -> El {
    el.size(size, size)
        .center()
        .radius(8.0)
        .child(icon(glyph, icon_size).color(color))
}

fn chevron(p: &Palette) -> El {
    icon(&theme::CHEVRON_DOWN, 12.0).color(p.muted)
}

// ---- Sidebar -------------------------------------------------------------------------------

fn sidebar(s: &Shell, p: &Palette) -> El {
    col()
        .key("sidebar")
        .role("navigation")
        .label("Sidebar")
        .w(theme::SIDEBAR_W)
        .h_full()
        .min_h(0.0)
        .fill(p.sidebar)
        .pixels_tile(&s.grain, [theme::GRAIN_TILE as f32; 2])
        .border_sides([0.0, 1.0, 0.0, 0.0], p.border)
        .border_layout()
        .child(sidebar_header(p))
        .child(scope_and_search(p))
        .child(sidebar_list(s, p))
        .child(sidebar_footer(p))
}

/// `SidebarChromeHeader`: the toggle at `--workspace-controls-left` (8) and the wordmark at
/// `--workspace-titlebar-content-left` (52), in a `--workspace-topbar-height` bar.
fn sidebar_header(p: &Palette) -> El {
    let (w, h) = theme::WORDMARK_SIZE;
    row()
        .key("sidebar-header")
        .h(theme::TOPBAR_H)
        .center_y()
        .child(
            icon_button(
                chrome(
                    "sidebar-toggle",
                    "Toggle main sidebar",
                    "Hides or shows the sidebar.",
                ),
                &theme::PANEL_LEFT_CLOSE,
                32.0,
                16.0,
                p.muted,
            )
            .ml(8.0),
        )
        .child(
            // An icon fits its viewBox in a `w`-point square, centred, so the 20-point-high
            // wordmark sits (w - h) / 2 down inside it.
            row()
                .key("wordmark")
                .role("img")
                .label("Effort")
                .size(w, h)
                // `--workspace-titlebar-content-left` at `sm`: 10 + 28 + 12 = x50, 10 past the
                // 32-point toggle that ends at x40.
                .ml(10.0)
                .child(
                    icon(&theme::WORDMARK, w)
                        .color(p.fg)
                        .absolute(0.0, -(w - h) / 2.0)
                        .a11y_hidden(),
                ),
        )
}

/// The fixed group above the list (`SidebarGroup gap-1`): the project select and search.
fn scope_and_search(p: &Palette) -> El {
    let select = chrome(
        "project-scope",
        "Project",
        "Choose the project the sidebar lists; Other sessions is chosen.",
    )
    .h(32.0)
    .pl(9.0)
    .pr(5.0) // px-2 inside a 1 px border, and the icon's -me-1
    .gap(8.0)
    .center_y()
    .radius(8.0)
    .child(
        text("Other sessions")
            .font(SM)
            .color(p.fg)
            .grow(1.0)
            .truncate(),
    )
    .child(icon(&theme::CHEVRON_DOWN, 14.0).color(p.muted).opacity(0.7));
    let search = row()
        .key("sidebar-search")
        .role("searchbox")
        .label("Search efforts and blocks")
        .description(format!(
            "Filters efforts and blocks by name. {NOT_CONNECTED}"
        ))
        .aria_disabled(true)
        .h(32.0)
        .px(8.0)
        .gap(8.0)
        .center_y()
        .radius(6.0)
        .grow(1.0)
        .min_w(0.0)
        .child(icon(&theme::SEARCH, 16.0).color(p.sidebar_icon))
        .child(
            text("Search")
                .font(SM_MEDIUM)
                .color(p.muted)
                .grow(1.0)
                .a11y_hidden(),
        );
    col()
        .key("sidebar-scope")
        .padding(8.0)
        .gap(4.0)
        .child(select)
        .child(row().gap(4.0).center_y().child(search).child(icon_button(
            chrome("new-effort", "New effort", "Starts a new effort."),
            &theme::PLUS,
            28.0,
            16.0,
            p.sidebar_icon,
        )))
}

fn host_label(host: &str) -> &str {
    if host == "local" { "This Mac" } else { host }
}

/// Sessions grouped under their host as `Other sessions` lists them, each with its workers.
fn sidebar_list(s: &Shell, p: &Palette) -> El {
    let open = s.nav.open_target();
    let mut list = col()
        .key("sidebar-list")
        .role("listbox")
        .label("Sessions and workers")
        .description_static("Up and Down move between sessions and workers on every host; Return opens the focused one.")
        .focus_group()
        .gap(1.0) // gap-px
        .px(8.0)
        .pb(8.0)
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec::default())
        .scroll_edge_fade(12.0); // --fade-size
    let hosts: Vec<&str> = s
        .nav
        .hosts
        .iter()
        .map(|(id, _)| id.as_str())
        .filter(|h| s.nav.sessions.iter().any(|x| x.host == *h))
        .collect();
    for host in &hosts {
        let sessions: Vec<&Session> = s.nav.sessions.iter().filter(|x| x.host == *host).collect();
        if hosts.len() > 1 || *host != "local" {
            list = list.child(shelf(host, sessions.len(), p));
        }
        for session in sessions {
            list = list.child(session_row(
                session,
                open,
                s.menu.as_ref() == Some(&Target::session(&session.host, &session.id)),
                p,
            ));
            list = session_children(list, session, open, p);
        }
    }
    list
}

/// A host shelf (`CollapsibleSectionHeader tone="muted"`, `mx-0.5 h-8`).
fn shelf(host: &str, count: usize, p: &Palette) -> El {
    chrome(
        host_key("shelf", host),
        "Host",
        &format!("Collapses the sessions on host {host}."),
    )
    .label(host_label(host).to_owned())
    .expanded(true)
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
    .child(chevron(p))
}

/// A session's folder row (`SidebarProjectFolderHeader`): the effort or terminal icon, its name,
/// and the collapse chevron with the hidden row menu's place beside it (`end-1.5`, two size-6).
fn session_row(session: &Session, open: Option<&Target>, menu_open: bool, p: &Palette) -> El {
    let target = Target::session(&session.host, &session.id);
    let (what, glyph) = match session.kind {
        SessionKind::Effort => ("effort", &theme::EFFORT),
        SessionKind::Plain => ("plain Rex session", &theme::TERMINAL_THIN),
    };
    let description = format!(
        "Open the {} {what} (session {}) on host {}.",
        session.name, session.id, session.host
    );
    let mut option = nav_row(target.clone(), &session.name, description, open, 8.0, p)
        .w_full()
        .h(32.0)
        .pl(10.0) // --sidebar-row-content-inset
        .pr(64.0) // pe-16: the trailing chevron and menu
        .gap(10.0)
        .center_y()
        .child(icon(glyph, 12.0).color(p.muted.alpha(0.6)))
        .child(
            text(session.name.as_str())
                .font(SM_MEDIUM)
                .color(p.fg.alpha(0.9))
                .grow(1.0)
                .min_w(0.0)
                .truncate(),
        );
    let mut trailing = row()
        .pin(None, Some(4.0), Some(6.0), None) // absolute inset-y-0 end-1.5, items-center
        .child(icon_button(
            chrome(
                target.key("collapse"),
                "Collapse",
                &format!("Collapses {} in the sidebar.", session.name),
            )
            .label(format!("Collapse {}", session.name))
            .expanded(true)
            .radius(6.0),
            &theme::CHEVRON_DOWN,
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
                    .label(format!("{}: actions", session.name))
                    .description(format!(
                        "Opens the actions for the {} effort on host {}: Sweep finished work… and Archive effort….",
                        session.name, session.host
                    ))
                    .expanded(menu_open)
                    .radius(8.0)
                    .hover_fill(p.accent)
                    .on_press(move |s: &mut Shell, tx: &mut Tx| s.toggle_menu(menu_target.clone(), tx)),
                &theme::ELLIPSIS,
                24.0,
                14.0,
                p.muted,
            )
            .group_opacity(if menu_open { 1.0 } else { 0.0 }, 1.0),
        );
    }
    row()
        .mt(8.0) // mt-2
        .hover_group_pointer()
        .child(option)
        .child(trailing)
}

/// `SidebarRowMenu`'s popup for an effort row: Sweep, a separator, then the destructive Archive,
/// each unavailable here. Escape or a press outside closes it and returns focus to the row.
fn row_menu(target: &Target, session: &Session, p: &Palette) -> El {
    let on = format!("{} on host {}", session.name, session.host);
    let close_to = target.key("session");
    col()
        .key(target.key("row-menu-popup"))
        .role("menu")
        .label(format!("{}: actions", session.name))
        .anchored(target.key("row-menu"), rune::Side::Bottom, rune::Align::End, 4.0)
        .anchored_round()
        .modal_tx(true, move |s: &mut Shell, tx: &mut Tx| {
            s.menu = None;
            tx.focus(close_to.clone(), false);
        })
        .min_w(128.0)
        .padding(4.0) // p-1
        .radius(8.0) // rounded-lg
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
        .child(
            menu_item(
                target.key("open-in-rex"),
                "Open in Rex",
                format!("Opens the {on} effort's lead block in Rex. {UNAVAILABLE}"),
                &theme::REX,
                p.fg,
                // `RexIcon` is an image, so the item's `[&>svg]:opacity-80` does not dim it.
                if p.dark {
                    rune::Color::WHITE
                } else {
                    rune::Color::BLACK
                },
                p,
            )
            // Out of the menu's focus order, which starts at Sweep.
            .focusable(false),
        )
        .child(
            menu_item(
                target.key("sweep"),
                "Sweep finished work…",
                format!("Preview cleaning up merged work in the {on} effort before anything changes. {UNAVAILABLE}"),
                &theme::BRUSH_CLEANING,
                p.fg,
                p.fg.alpha(0.8),
                p,
            )
            .autofocus(),
        )
        // `MenuSeparator`: `mx-2 my-1 h-px bg-border`.
        .child(row().h(1.0).mx(8.0).my(4.0).fill(p.border).a11y_hidden())
        .child(menu_item(
            target.key("archive-effort"),
            "Archive effort…",
            format!("Preview archiving the {on} effort and what it leaves on disk. {UNAVAILABLE}"),
            &theme::ARCHIVE,
            p.destructive,
            p.destructive.alpha(0.8),
            p,
        ))
}

/// A `MenuItem` (`min-h-7 px-2 py-1 gap-2 text-sm`, icon `size-4`), disabled
/// (`opacity-64`). It stays focusable so its target can be read, but cannot be activated.
fn menu_item(
    key: String,
    label: &'static str,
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
        .focus_ring(2.0, -2.0, p.ring)
        .min_h(28.0)
        .px(8.0)
        .py(4.0)
        .gap(8.0)
        .center_y()
        .radius(6.0)
        .opacity(0.64)
        .child(icon(glyph, 16.0).color(icon_color).mx(-2.0))
        .child(text(label).font(SM).color(color))
}

/// What `EffortFolderRows` lists under an open folder: a plain session's promotion, its Bursts
/// header and workers, or a line saying it has none.
fn session_children(mut list: El, session: &Session, open: Option<&Target>, p: &Palette) -> El {
    let target = Target::session(&session.host, &session.id);
    let make_effort =
        (session.kind == SessionKind::Plain).then(|| make_effort(&target, session, p));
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
    list = list.child(bursts_header(&target, session, p));
    for worker in &session.workers {
        list = list.child(worker_row(session, worker, open, p));
    }
    list
}

/// `Make this an effort`: a text button under the plain session (`px-2.5 ps-9 py-1`, `min-h-6`).
/// The inline button sits on a 24 pt line box, which makes the item 34 pt tall in the renderer.
fn make_effort(target: &Target, session: &Session, p: &Palette) -> El {
    let on = format!("{} on host {}", session.name, session.host);
    row()
        .key(target.key("make-effort"))
        .role("button")
        .label("Make this an effort")
        .description(format!(
            "Turn the plain Rex session {on} into an effort with a lead. {UNAVAILABLE}"
        ))
        .aria_disabled(true)
        .h(34.0)
        .pl(36.0)
        .pr(10.0)
        .pt(4.0)
        .pb(6.0)
        .center_y()
        .child(text("Make this an effort").font(XS).color(p.muted))
}

/// `SidebarSectionHeader` for Bursts (`ps-7 h-8`): label, count before the quick action and the
/// Show / Sort menu (`end-6`, two `icon-xs`), and the chevron.
fn bursts_header(target: &Target, session: &Session, p: &Palette) -> El {
    let on = format!("{} on host {}", session.name, session.host);
    let small = |key: String, label: &'static str, what: String, glyph: &'static Icon| {
        icon_button(chrome(key, label, &what), glyph, 24.0, 14.0, p.muted)
    };
    row()
        .key(target.key("bursts-section"))
        .ml(28.0)
        .h(32.0)
        .pr(8.0)
        .center_y()
        .child(
            chrome(
                target.key("bursts"),
                "Bursts",
                &format!("Collapses the bursts of {on}."),
            )
            .expanded(true)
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
            .child(
                text(session.workers.len().to_string())
                    .font(XS)
                    .color(p.muted)
                    .ml(8.0),
            ),
        )
        .child(
            small(
                target.key("mark-read"),
                "Mark all read",
                format!("Marks every burst of {on} read."),
                &theme::CHECK_CHECK,
            )
            .ml(8.0),
        )
        .child(
            small(
                target.key("bursts-menu"),
                "Bursts: show, sort and actions",
                format!("Chooses which bursts of {on} show and their order."),
                &theme::LIST_FILTER,
            )
            .ml(4.0),
        )
        .child(chevron(p).ml(4.0).a11y_hidden())
}

/// `SidebarThreadRow`: bot icon, name and status, its title past the folder's icon (`ps-9`).
fn worker_row(session: &Session, worker: &Worker, open: Option<&Target>, p: &Palette) -> El {
    let target = Target::worker(&session.host, &session.id, &worker.id);
    let description = format!(
        "Open the conversation with {} (worker {}) in {} on host {}. Status: {}.",
        worker.name, worker.id, session.name, session.host, worker.state
    );
    // An idle row recedes unless it is open (`shouldRecede`).
    let recede = worker.state == "idle" && open != Some(&target);
    let mut row = nav_row(target, &worker.name, description, open, 6.0, p)
        .h(36.0)
        .pl(36.0)
        .pr(10.0)
        .gap(10.0)
        .center_y()
        .child(icon(&theme::BOT, 12.0).color(p.muted.alpha(0.6)))
        .child(
            text(worker.name.as_str())
                .font(if recede { SM } else { SM_MEDIUM })
                .color(if recede { p.fg.alpha(0.75) } else { p.fg })
                .grow(1.0)
                .min_w(0.0)
                .truncate(),
        );
    if worker.state == "working" {
        row = row.child(
            row_slot()
                .child(icon(&theme::CIRCLE_DASHED, 12.0).color(p.info))
                .a11y_hidden(),
        );
    }
    row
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
        .on_press(move |s: &mut Shell, tx: &mut Tx| s.open(target.clone(), tx));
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
fn sidebar_footer(p: &Palette) -> El {
    let setup = chrome_on(
        col(),
        "setup-guide",
        "Setup guide",
        "Opens the setup checklist; 0/1 is the reference fixture's state, not a check of this Mac.",
    );
    col()
        .key("sidebar-footer")
        .px(8.0)
        .pt(4.0)
        .pb(8.0)
        .gap(8.0)
        .child(
            setup
                .border(1.0, p.border)
                .border_layout()
                .radius(6.0)
                .px(10.0)
                .py(8.0)
                .child(
                    row()
                        .gap(8.0)
                        .center_y()
                        .child(icon(&theme::CIRCLE_ALERT, 14.0).color(p.destructive))
                        .child(text("Setup guide").font(XS_MEDIUM).color(p.fg).grow(1.0))
                        .child(text("0/1").font(XS).color(p.fg.alpha(0.7))),
                )
                .child(row().mt(8.0).h(2.0).radius(1.0).fill(p.muted_surface)),
        )
        .child(row().child(icon_button(
            chrome("settings", "Settings", "Opens Settings."),
            &theme::SETTINGS,
            32.0,
            16.0,
            p.sidebar_icon,
        )))
}

// ---- Conversation --------------------------------------------------------------------------

fn conversation(s: &Shell, docked: bool, p: &Palette) -> El {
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
        Selection::None => pane.child(header(None, docked)).child(
            col().grow(1.0).center().child(
                text("Select a session or worker in the sidebar.")
                    .key("conversation-empty")
                    .font(SM)
                    .color(p.muted),
            ),
        ),
        Selection::Unresolved(target, error) => pane
            .child(header(
                Some(breadcrumb(
                    target_path(target),
                    target_path(target),
                    "Can't open this link",
                    p,
                )),
                docked,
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
                Some(worker) => pane
                    .child(header(
                        Some(
                            row()
                                .gap(12.0) // ChatHeader's sm:gap-3
                                .center_y()
                                .child(
                                    breadcrumb(
                                        session.name.clone(),
                                        format!("{} · {}", session.name, session.host),
                                        &worker.name,
                                        p,
                                    )
                                    .grow(1.0)
                                    .min_w(0.0),
                                )
                                .child(open_in_rex(target, session, worker, p)),
                        ),
                        docked,
                    ))
                    .child(transcript(s, target, session, worker, p))
                    .child(composer(s, target, session, worker, p)),
                None => {
                    let mut crumbs = breadcrumb(
                        host_label(&session.host).to_owned(),
                        format!("Session {} · {}", session.id, session.host),
                        &session.name,
                        p,
                    );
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
                    pane.child(header(Some(crumbs), docked))
                }
            }
        }
    }
}

/// The chat header (`h-[--workspace-topbar-height] px-5`), its content reserving room for the
/// panel toggle: `pr-24`, or `pr-10` while the inspector is docked open.
fn header(content: Option<El>, docked: bool) -> El {
    let bar = row()
        .key("conversation-header")
        .h(theme::TOPBAR_H)
        .min_h(theme::TOPBAR_H)
        .pl(20.0)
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

/// ChatHeader's Open in Rex (`size="icon-xs" variant="ghost"`, `RexIcon` at `size-4`), which
/// Effort shows for every live worker. The harness mark, checkout chip and model picker beside
/// it in the renderer need metadata the shared fixture does not carry, so they are not drawn.
fn open_in_rex(target: &Target, session: &Session, worker: &Worker, p: &Palette) -> El {
    let description = format!(
        "Opens the Rex block for {} in {} on host {}. {UNAVAILABLE}",
        worker.name, session.name, session.host
    );
    icon_button(
        row()
            .key(target.key("open-in-rex"))
            .role("button")
            .label("Open in Rex")
            .description(description)
            .aria_disabled(true),
        &theme::REX,
        24.0,
        16.0,
        if p.dark {
            rune::Color::WHITE
        } else {
            rune::Color::BLACK
        },
    )
}

/// `PanelLayoutControls` in `WorkspaceTitlebarControls`: fixed at `right-3 mr-px` (12 + 1), a
/// ghost `Toggle` (foreground, its icon at `opacity-80`), pressed (`bg-accent`) while docked open.
fn panel_toggle(pressed: bool, p: &Palette) -> El {
    let el = chrome(
        "right-panel-toggle",
        "Toggle right panel",
        "Shows or hides the session inspector.",
    )
    .checked(pressed)
    .radius(6.0);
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
fn breadcrumb(earlier: String, name: String, current: &str, p: &Palette) -> El {
    row()
        .gap(12.0)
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
        .child(
            text(current.to_owned())
                .key("conversation-title")
                .role("heading")
                .font(SM_MEDIUM)
                .color(p.fg)
                .shrink()
                .truncate(),
        )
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
        line.child(icon(&theme::LOADER_CIRCLE, 14.0).color(p.info))
            .child(text("Working").font(XS_MEDIUM).color(p.fg.alpha(0.8)))
    } else {
        line.child(text(state.to_owned()).font(XS_MEDIUM).color(p.muted))
    }
}

/// `MessagesTimeline`: a 24 pt fade header, then each line as an assistant row in the
/// `--chat-content-max-width` lane, then the working line.
fn transcript(s: &Shell, target: &Target, session: &Session, worker: &Worker, p: &Palette) -> El {
    let messages = target.key("message");
    let mut lane = col().w_full().max_w(theme::CHAT_MAX_W).self_center();
    let last = worker.output.len().saturating_sub(1);
    for (i, line) in worker.output.iter().enumerate() {
        // `px-1 py-0.5`; a row grouped with the next takes `pb-1`, the last keeps its hover
        // meta row's room (`mt-1.5`, 24) and `pb-2`.
        let bottom = if i == last {
            2.0 + 6.0 + 24.0 + 8.0
        } else {
            2.0 + 4.0
        };
        lane = lane.child(
            col().px(4.0).pt(2.0).pb(bottom).child(
                text(line.as_str())
                    .key(format!("{messages}:{i}"))
                    .wrap()
                    .font(theme::MESSAGE)
                    .color(p.fg),
            ),
        );
    }
    lane = lane.child(status(s, p));
    let mut log = col()
        .key(target.key("transcript"))
        .role("log")
        .label(format!(
            "Transcript with {} in {} on host {}",
            worker.name, session.name, session.host
        ))
        .grow(1.0)
        .min_h(0.0)
        .px(theme::CHAT_LANE_INSET)
        .scroll(ScrollSpec {
            stick_bottom: !s.scroll.contains_key(target),
        })
        .child(row().h(24.0)) // --workspace-titlebar-scroll-fade-height
        .child(lane)
        .child(row().h(16.0));
    if let Some(&y) = s.scroll.get(target) {
        let key = target.key("transcript");
        log = log
            .on_mount(move |_: &mut Shell, tx: &mut Tx| tx.scroll_to_instant(key.clone(), 0.0, y));
    }
    log
}

/// `ChatComposer` in `ComposerSurface`: the Terminal peek button, then the 16 pt-round card
/// (`p-px`, its 1 pt outline drawn inside) with the textarea and the footer row.
fn composer(s: &Shell, target: &Target, session: &Session, worker: &Worker, p: &Palette) -> El {
    let empty = TextEdit::default();
    let draft = s.drafts.get(target).unwrap_or(&empty);
    let has_draft = !draft.text.trim().is_empty();
    let to = format!(
        "{} in {} on host {}",
        worker.name, session.name, session.host
    );
    let edits = target.clone();
    let field = text_input(draft, theme::PROMPT)
        .key(target.key("composer"))
        .label(format!("Message {}", worker.name))
        .description(format!(
            "Draft a message to {to}. The draft stays with this worker on this host."
        ))
        .placeholder(format!("Message {}…", worker.name), p.muted)
        .on_edit(move |s: &mut Shell| s.drafts.entry(edits.clone()).or_default())
        .no_focus_ring()
        .w_full()
        .min_h(50.0) // 2lh + --spacing(2)
        .padding(4.0)
        .color(p.fg);
    let tool = |key: String, label: &'static str, what: String, glyph: &'static Icon| {
        icon_button(chrome(key, label, &what), glyph, 28.0, 16.0, p.muted)
    };
    let send = row()
        .key(target.key("send"))
        .role("button")
        .label("Send")
        .description(format!("Send the draft to {to}. {UNAVAILABLE}"))
        .focusable(true)
        .aria_disabled(true)
        .focus_ring(2.0, -2.0, p.ring)
        .size(32.0, 32.0)
        .radius(16.0)
        .center()
        .ml(8.0);
    // Painted as the renderer paints it for this draft; the accessibility state stays disabled.
    let send = if has_draft {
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
        .w_full()
        .radius(16.0)
        .fill(p.composer)
        .border(1.0, p.composer_outline)
        .padding(1.0)
        // body: px-4 pt-4 pb-2, less the textarea's -m-1
        .child(col().px(12.0).pt(12.0).pb(4.0).child(field))
        .child(
            row()
                .px(8.0)
                .pb(8.0)
                .center_y()
                .child(
                    tool(
                        target.key("attach"),
                        "Attach files",
                        format!("Attaches files to the draft for {to}."),
                        &theme::PAPERCLIP,
                    )
                    .pt(1.0), // translate-y-px
                )
                .child(row().grow(1.0))
                .child(tool(
                    target.key("dictate"),
                    "Dictate",
                    format!("Dictates into the draft for {to}."),
                    &theme::MIC,
                ))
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
        .child(
            col()
                .w_full()
                .max_w(theme::CHAT_MAX_W)
                .self_center()
                .child(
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
                    ),
                )
                .child(card),
        )
        .child(row().h(20.0)) // sm:h-[calc(env(safe-area-inset-bottom)+1.25rem)]
}

/// `ChatRightPanel` docked (`PreviewPanelShell`, `border-l`): the tab bar (`h-[52px] pl-2 gap-1
/// pr-10`) with Session open, then `SessionSurface`. This build reads no harness session, so the
/// surface says what React says when none is recorded; the other tabs are drawn, not connected.
fn inspector_panel(s: &Shell, target: &Target, width: f32, p: &Palette) -> El {
    let session = s.nav.session(&target.host, &target.session);
    let worker = s.nav.worker(target);
    let bursts = session.map_or(0, |x| x.workers.len());
    let name = worker.map_or("", |w| w.name.as_str());
    let tab = |id: &str, title: &'static str, glyph: &'static Icon, count: usize, active: bool| {
        let mut el = chrome(
            format!("inspector-tab:{id}"),
            title,
            &format!("Shows the {title} surface."),
        )
        .role("tab")
        .checked(active)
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
        }
        if count > 0 {
            // `text-3xs` (10 / 14)
            el = el.child(
                text(count.to_string())
                    .font(rune::tok::TextStyle::new(10.0, 400.0).lh(14.0))
                    .color(p.muted),
            );
        }
        el
    };
    col()
        .key(target.key("inspector"))
        .role("complementary")
        .label("Workspace panel: Session")
        .w(width)
        .h_full()
        .shrink_by(0.0)
        .fill(p.bg)
        .border_sides([0.0, 0.0, 0.0, 1.0], p.border)
        .border_layout()
        .child(
            row()
                .key("inspector-tabs")
                .role("tablist")
                .label("Workspace panel")
                .h(theme::TOPBAR_H)
                .pl(8.0)
                .pr(40.0)
                .gap(4.0)
                .center_y()
                .child(tab("session", "Session", &theme::ACTIVITY, 0, true))
                .child(tab("inbox", "Inbox", &theme::INBOX, 0, false))
                .child(tab("work", "Work", &theme::LIST_TODO, 0, false))
                .child(tab("blocks", "Blocks", &theme::BOXES, 0, false))
                .child(tab("bursts", "Bursts", &theme::ZAP, bursts, false)),
        )
        .child(
            col().key("inspector-session").role("tabpanel").label("Session").pb(16.0).child(
                text(format!(
                    "No harness session recorded for {name}: a shell, or an agent whose harness keeps no transcript the app can read."
                ))
                .key("session-note")
                .font(rune::tok::TextStyle::new(12.0, 400.0).lh(18.0))
                .color(p.muted)
                .wrap()
                .px(10.0) // px-2.5
                .py(6.0), // py-1.5
            ),
        )
}
