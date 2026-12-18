//! Settings as the renderer's modal route (`_chat.settings.tsx` in `AppRouteModal`) over an empty
//! inset: its section nav, header and Close, and the page in it with `SettingsPageContainer`,
//! `SettingsSection` and `SettingsRow` geometry (`settingsLayout.tsx`), the Checkout policy
//! section of Settings → Agents and Project setup from the project dashboard.
//!
//! Every control is keyed by purpose and the shown effort's host and ID ([`Target::key`]), so
//! the same control on a namesake effort on another host never shares a key.

use rune::{
    BackdropBlur, Current, El, Icon, LiveRegion, ScrollSpec, Shadow, Tx, col, el, icon, row, text,
    text_input,
};

use super::{
    CAP_KEY, CAP_TITLE, DISCARD_EDITS, HEADING, KEEP_EDITING, MODAL, Page, Section, State,
    name_problem, value_text,
};
use crate::Shell;
use crate::engine::config::{READS, SETTING_WRITES, SETUP_WRITE};
use crate::model::Target;
use crate::theme::{self, Palette, SM, SM_MEDIUM, XS, XS_MEDIUM};

/// `text-base font-semibold` section titles.
pub(crate) const BASE_SEMIBOLD: rune::tok::TextStyle =
    rune::tok::TextStyle::new(16.0, 600.0).lh(24.0);
/// `max-w-4xl`.
const PAGE_MAX_W: f32 = 896.0;

/// Tailwind's `sm`, `md` and `lg` breakpoints, in laid-out points.
const BP_SM: f32 = 640.0;
const BP_MD: f32 = 768.0;
const BP_LG: f32 = 1024.0;

/// The `SidebarInset` the modal opens over, left empty as the renderer's Settings route leaves it.
pub fn inset(p: &Palette) -> El {
    col()
        .key("settings-inset")
        .grow(1.0)
        .h_full()
        .min_w(0.0)
        .fill(p.bg)
        .a11y_hidden()
}

/// `AppRouteModal` around `_chat.settings.tsx`'s layout, in a window `window` points wide: the
/// `dialog-backdrop` viewport (`sm:p-6`, `lg:p-10`; Rune's native title bar holds the traffic
/// lights, so the titlebar inset is the browser's 0) and a `max-w-[80rem] max-h-[60rem]
/// rounded-2xl border shadow-2xl/40` popup that fills the window below `sm`. The popup takes
/// focus when Settings opens. Escape, Close and a press on the backdrop close it.
pub fn modal(s: &Shell, state: &State, window: f32, p: &Palette) -> El {
    let full = window < BP_SM;
    let main = col()
        .grow(1.0)
        .min_w(0.0)
        .min_h(0.0)
        .child(header(state.section(), full, p))
        .child(
            col()
                .key("settings-scroll")
                .grow(1.0)
                .min_h(0.0)
                // `scrollbar-gutter: stable both-edges` with the app's 6 px scrollbar.
                .px(6.0)
                .scroll(ScrollSpec::default())
                .child(body(s, state, full, p)),
        );
    let mut popup = row()
        .key(MODAL)
        .role("dialog")
        .label("Settings")
        .description(
            "Settings: this device's appearance, notifications, dictation model, setup and connections, an effort's checkout policy, project setup and execution settings on its own host, and the blocks efforts closed. Escape or Close returns to the conversation.",
        )
        // `initialFocus={popupRef}`: the surface, not its first control, so no ring shows.
        .focusable(true)
        .no_focus_ring()
        .w_full()
        .h_full()
        .max_w(1280.0)
        .max_h(960.0)
        .min_w(0.0)
        .min_h(0.0)
        .fill(p.bg)
        // A press outside is a pointer close: focus does not go back to the opener.
        .modal_tx(true, |s: &mut Shell, tx: &mut Tx| s.close_settings(tx))
        // Escape closes an open select or discards a field's edit first, as the renderer's do,
        // and only then closes.
        .on_escape(|s: &mut Shell, tx: &mut Tx| s.settings_escape(tx))
        .child(nav(state.section(), window < BP_MD, p))
        .child(main);
    if !full {
        popup = popup
            .radius(16.0)
            .clip_rounded(16.0)
            .border(1.0, p.border)
            .border_layout()
            .box_shadow(Shadow {
                x: 0.0,
                y: 25.0,
                blur: 50.0,
                spread: -12.0,
                color: rune::Color::BLACK.alpha(0.4),
                inset: false,
            });
    }
    let pad = if window >= BP_LG {
        40.0
    } else if full {
        0.0
    } else {
        24.0
    };
    col()
        .key("settings-backdrop")
        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .padding(pad)
        .center()
        // `dialog-backdrop`: --background at 60 % (64 % dark) over a 4 px blur.
        .fill(p.bg.alpha(if p.dark { 0.64 } else { 0.6 }))
        .backdrop_blur(BackdropBlur::new(4.0))
        .child(popup)
        .children(match &state.page {
            Page::Appearance(page) => page.menu.map(|m| super::appearance::view::options(s, m, p)),
            Page::Voice(page) => page.menu.then(|| super::voice::view::options(s, page, p)),
            Page::Effort(page) => match &page.source {
                Some(key) => super::effort::view::sources(s, state, key, p),
                None => page.menu.then(|| super::effort::view::options(s, state, p)),
            },
            Page::Notifications
            | Page::Setup
            | Page::Connections
            | Page::Agents
            | Page::Archived(_) => None,
        })
}

/// `SettingsContentLayout`'s header: `h-12 border-b ps-5 pe-2 gap-3`, the breadcrumb, then Close.
fn header(section: Section, full: bool, p: &Palette) -> El {
    row()
        .key("settings-header")
        .h(48.0)
        .min_h(48.0)
        .pl(20.0)
        .pr(8.0)
        .gap(12.0)
        .center_y()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border)
        .border_layout()
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .child(breadcrumb(section, full, p)),
        )
        .child(close(full, p))
}

/// `SettingsBreadcrumb`: `text-sm gap-2 sm:gap-3`, the parent muted, a `/` separator, the
/// current section.
fn breadcrumb(section: Section, full: bool, p: &Palette) -> El {
    row()
        .key("settings-breadcrumb")
        .role("navigation")
        .label("Settings breadcrumb")
        .min_w(0.0)
        .gap(if full { 8.0 } else { 12.0 })
        .center_y()
        .child(text("Settings").font(SM_MEDIUM).color(p.muted))
        .child(text("/").font(SM).color(p.muted).a11y_hidden())
        .child(
            text(section.label())
                .key(HEADING)
                .current(Current::Page)
                .font(SM_MEDIUM)
                .color(p.fg)
                .min_w(0.0)
                .truncate(),
        )
}

/// `AppRouteModalClose`: `Button size="icon-sm" variant="ghost"` (`size-8 sm:size-7`, a
/// `size-4.5 sm:size-4` X). It keeps the Back control's ID, as it closes Settings the same way.
fn close(full: bool, p: &Palette) -> El {
    let (size, glyph) = if full { (32.0, 18.0) } else { (28.0, 16.0) };
    row()
        .key("settings-back")
        .role("button")
        .label("Close")
        .description(
            "Close (Esc): closes Settings and returns to the conversation. Appearance and notification changes are already applied and saved; an unsent cap edit is dropped; an unsaved project name asks first.",
        )
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .hover_fill(p.accent)
        .size(size, size)
        .center()
        .radius(8.0)
        .child(icon(&theme::X, glyph).color(p.muted).a11y_hidden())
        .on_press(|s: &mut Shell, tx: &mut Tx| s.close_settings(tx))
}

/// A nav row: its ID, label and icon.
type NavItem = (&'static str, &'static str, &'static Icon);

/// `SettingsSidebarNav`'s sections, by group, including the unavailable entries.
const SECTIONS: [(&str, &[NavItem]); 2] = [
    (
        "This device",
        &[
            ("appearance", "Appearance", &theme::PALETTE),
            ("notifications", "Notifications", &theme::BELL),
            ("voice", "Voice", &theme::MIC),
        ],
    ),
    (
        "Effort",
        &[
            ("setup", "Setup", &theme::CLIPBOARD_CHECK),
            ("connections", "Connections", &theme::NETWORK),
            ("agents", "Agents", &theme::BOT_2),
            ("effort", "Effort", &theme::ZAP),
            ("archived", "Archived", &theme::ARCHIVE),
        ],
    ),
];

/// `SettingsSidebarNav`: a `w-60 border-e bg-sidebar` column (`max-md:w-14`, icons only, the
/// group headings hidden and the groups ruled apart) of `SidebarMenuButton`s.
fn nav(shown: Section, icons: bool, p: &Palette) -> El {
    let mut groups = col().padding(8.0).gap(16.0);
    for (i, (heading, items)) in SECTIONS.iter().enumerate() {
        let mut group = col()
            .key(format!("settings-nav-group-{i}"))
            .role("group")
            .label(*heading)
            .gap(4.0);
        if icons {
            if i > 0 {
                group = group
                    .pt(16.0)
                    .border_sides([1.0, 0.0, 0.0, 0.0], p.border)
                    .border_layout();
            }
        } else {
            group = group.child(
                text(*heading)
                    .font(XS_MEDIUM)
                    .color(p.muted.alpha(0.8))
                    .px(8.0)
                    .a11y_hidden(),
            );
        }
        let menu = col().gap(4.0).children(
            items
                .iter()
                .map(|&(id, label, glyph)| nav_item(shown, id, label, glyph, icons, p)),
        );
        groups = groups.child(group.child(menu));
    }
    col()
        .key("settings-nav")
        .role("navigation")
        .label("Settings sections")
        .w(if icons { 56.0 } else { 240.0 })
        .h_full()
        .min_h(0.0)
        .fill(p.sidebar)
        .border_sides([0.0, 1.0, 0.0, 0.0], p.border)
        .border_layout()
        .child(
            col()
                .key("settings-nav-scroll")
                .grow(1.0)
                .min_h(0.0)
                .scroll(ScrollSpec::default())
                .child(groups),
        )
}

/// `SidebarMenuButton` (`h-8 px-2.5 gap-2 rounded-lg text-sm font-medium`): the shown section
/// current (`bg-sidebar-row-selected`); the sections with no page in this build drawn, but
/// unavailable.
fn nav_item(
    shown: Section,
    id: &str,
    label: &str,
    glyph: &'static Icon,
    icons: bool,
    p: &Palette,
) -> El {
    let section = Section::ALL.iter().copied().find(|s| s.id() == id);
    let current = section == Some(shown);
    let mut el = row()
        .key(format!("settings-section-{id}"))
        .role("button")
        .label(label.to_owned())
        .h(32.0)
        .px(10.0)
        .gap(8.0)
        .center_y()
        .radius(8.0)
        .child(
            icon(glyph, 16.0)
                .color(if current { p.fg } else { p.sidebar_icon })
                .a11y_hidden(),
        );
    if !icons {
        el = el.child(
            text(label.to_owned())
                .font(SM_MEDIUM)
                .color(if current { p.fg } else { p.muted.alpha(0.8) })
                .min_w(0.0)
                .truncate()
                .a11y_hidden(),
        );
    }
    let Some(section) = section else {
        return el
            .description(format!(
                "The {label} settings section. It has no page in this build, so it does not open."
            ))
            .aria_disabled(true);
    };
    el = el
        .description(match section {
            Section::Appearance => "This device's appearance: light or dark, chat width and fonts.",
            Section::Notifications => {
                "This device's notifications: whether new questions, completions and PRs ready to merge show as macOS notifications."
            }
            Section::Setup => "Local readiness checks, Linear key guidance and read-only incident history for this Mac.",
            Section::Connections => {
                "Connections saved on this device and the status of each remote Effort host."
            }
            Section::Agents => {
                "Settings for the effort shown, on its own host: its checkout policy and project setup."
            }
            Section::Voice => "This Mac's dictation: the model every effort transcribes speech with.",
            Section::Effort => {
                "The execution and lifecycle settings of the effort shown, as its own host resolves them. Read-only here."
            }
            Section::Archived => {
                "The blocks each effort closed, read from the effort's own host and grouped by effort. Read-only."
            }
        })
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .on_press(move |s: &mut Shell, tx: &mut Tx| s.choose_section(section, tx));
    if current {
        el.current(Current::Page)
            .fill(if p.dark { p.fg.alpha(0.07) } else { p.bg })
    } else {
        el.hover_fill(p.row_hover)
    }
}

/// `SettingsPageContainer` (`max-w-4xl px-6 pt-6 pb-12 gap-8`): Appearance, or Checkout policy
/// and Project setup.
fn body(s: &Shell, state: &State, compact: bool, p: &Palette) -> El {
    let body = col()
        .w_full()
        .max_w(PAGE_MAX_W)
        .self_center()
        .px(24.0)
        .pt(24.0)
        .pb(48.0)
        .gap(32.0);
    match &state.page {
        Page::Appearance(page) => return super::appearance::view::page(s, page, body, p),
        Page::Effort(page) => return super::effort::view::page(s, state, page, body, p),
        Page::Notifications => return body.child(super::notifications::view::page(s, p)),
        Page::Voice(page) => return super::voice::view::page(s, page, body, p),
        Page::Setup => return super::setup::view::page(&s.global_setup, body, p),
        Page::Connections => return body.child(super::connections::page(s, compact, p)),
        Page::Archived(page) => return body.children(super::archived::view::page(s, page, p)),
        Page::Agents => {}
    }
    match (&state.target, &s.live) {
        (None, _) => body.child(note("settings-empty", "No live effort to show settings for.", p)),
        (Some(target), None) => body.child(picker(s, target, p)).child(note(
            "settings-offline",
            "This window shows the reference fixture, not an engine, so no settings are read or saved.",
            p,
        )),
        (Some(target), Some(_)) => body
            .child(checkout_policy(s, state, target, p))
            .child(project_setup(s, state, target, p)),
    }
}

/// `SettingsSection`: the title with its action, then the description.
pub(crate) fn section(
    key: String,
    title: &str,
    description: &str,
    action: Option<El>,
    p: &Palette,
) -> El {
    let description = (!description.is_empty())
        .then(|| text(description.to_owned()).wrap().font(XS).color(p.muted));
    section_with(key, title, description, action, p)
}

/// [`section`] with a description of its own making.
pub(super) fn section_with(
    key: String,
    title: &str,
    description: Option<El>,
    action: Option<El>,
    p: &Palette,
) -> El {
    col()
        .key(key)
        .role("group")
        .label(title.to_owned())
        .gap(10.0)
        .child(
            col()
                .px(16.0)
                .gap(4.0)
                .child(
                    row()
                        .min_h(28.0)
                        .gap(16.0)
                        .center_y()
                        .child(
                            text(title.to_owned())
                                .role("heading")
                                .font(BASE_SEMIBOLD)
                                .color(p.fg)
                                .grow(1.0),
                        )
                        .children(action),
                )
                .children(description),
        )
}

/// `EffortPicker`: one button per effort on every host, the shown one current. Picking one reads
/// it from its own host, and writes go there.
fn picker(s: &Shell, shown: &Target, p: &Palette) -> El {
    let mut list = row()
        .key("settings-efforts")
        .role("group")
        .label("Effort")
        .gap(4.0);
    for target in s.efforts() {
        let host = if target.host == "local" {
            String::new()
        } else {
            format!(" · {}", target.host)
        };
        let label = format!("{}{host}", target.session);
        let current = target == *shown;
        let mut b = button(
            target.key("settings-effort"),
            &label,
            format!(
                "Show the settings of {} on host {}. Changes go to that host only.",
                target.session, target.host
            ),
            p,
        )
        .checked(current);
        if current {
            b = b.fill(p.accent);
        }
        list = list.child(
            b.on_press(move |s: &mut Shell, tx: &mut Tx| s.choose_settings(target.clone(), tx)),
        );
    }
    list
}

fn checkout_policy(s: &Shell, state: &State, target: &Target, p: &Palette) -> El {
    let mut section = section(
        target.key("checkout-policy"),
        "Checkout policy",
        "Where bursts work. Automatic: each burst that changes code gets its own worktree from the latest remote default branch, and a new effort gets one too. Ask: a burst that names no checkout waits for your approval of its layout. Manual: every burst names its checkout. Per project: rex-effort project-config.",
        Some(picker(s, target, p)),
        p,
    );
    match &state.rows {
        None => return section.child(note(&target.key("settings-loading"), "Loading…", p)),
        Some(Err(message)) => {
            return section.child(alert(&target.key("settings-error"), message, p));
        }
        Some(Ok(_)) => {}
    }
    let writable = SETTING_WRITES.iter().all(|op| s.settings_offer(op));
    if !writable {
        section = section.child(note(
            &target.key("settings-read-only"),
            &format!(
                "Host {} does not take settings changes from this window, so these values are read-only here.",
                target.host
            ),
            p,
        ));
    }
    let read_only = |key: &str, title: &str, description: &str, fallback: &str| {
        let row = state.row(key);
        let shown = row.map(|r| value_text(&r.value)).filter(|v| !v.is_empty());
        setting_row(
            target.key(&format!("setting-{key}")),
            title,
            description,
            row.map(|r| r.problem.as_str())
                .filter(|t| !t.is_empty())
                .map(|t| problem(t.to_owned(), p)),
            value_chip(
                target.key(&format!("value-{key}")),
                title,
                shown.as_deref().unwrap_or(fallback),
                p,
            ),
            None,
            p,
        )
    };
    section
        .child(read_only(
            "burst.checkout_policy.mode",
            "Mode",
            "Change it in the Effort desktop app or with rex-effort config set.",
            "automatic",
        ))
        .child(cap_row(state, target, writable, p))
        .child(read_only(
            "burst.checkout_policy.protected",
            "Protected checkouts",
            "No burst writes here. main: each repository's main checkout. Empty: none.",
            "none",
        ))
        .child(read_only(
            "burst.checkout_policy.pinned",
            "Pinned checkouts",
            "Checkouts a writing burst reuses, when free, before a new worktree is made.",
            "none",
        ))
}

/// Max parallel checkouts: commits on Return or on leaving the field, never over a value saved
/// elsewhere meanwhile unless Return says so.
fn cap_row(state: &State, target: &Target, writable: bool, p: &Palette) -> El {
    let saved = state.cap_saved();
    let row_info = state.row(CAP_KEY);
    let description =
        "Checkouts made by bursts in use at once: a whole number 0 or more, 0 for no cap.";
    let problem = state.cap_refused.clone().or_else(|| {
        row_info
            .map(|r| r.problem.clone())
            .filter(|t| !t.is_empty())
    });
    // `ValueRow`'s notice, word for word.
    let notice = state.cap.elsewhere(&saved).map(|now| {
        let (named, over, kept) = if now.is_empty() {
            ("not set", "that", "it unset")
        } else {
            (now, now, now)
        };
        format!(
            "Changed elsewhere to {named} while you were editing. Your edit is not saved yet: Enter saves it over {over}, Esc keeps {kept}."
        )
    });
    let (control, reset) = if writable {
        let field = text_input(&state.cap.edit, SM)
            .key(target.key("cap-input"))
            .label(CAP_TITLE)
            .description(format!(
                "{description} Return or leaving the field saves it to {} on host {}.",
                target.session, target.host
            ))
            .placeholder("not set", p.muted)
            .on_edit(|s: &mut Shell| &mut s.settings.as_mut().expect("Settings is open").cap.edit)
            .on_focus_change(|s: &mut Shell, on: bool, _: &mut Tx| s.cap_focus(on))
            .on_submit(|s: &mut Shell, tx: &mut Tx| s.cap_submit(tx));
        let reset = (row_info.is_some_and(|r| r.source == "effort")).then(|| {
            button(
                target.key("cap-reset"),
                "Reset",
                format!(
                    "Reset {CAP_TITLE}: removes this effort's own value on host {}, so the inherited one applies.",
                    target.host
                ),
                p,
            )
            .on_press(|s: &mut Shell, _: &mut Tx| s.reset_setting(CAP_KEY))
        });
        (input(field, 224.0, 26.0, problem.is_some(), p), reset)
    } else {
        let shown = if saved.is_empty() {
            "not set"
        } else {
            saved.as_str()
        };
        (
            value_chip(target.key("cap-value"), CAP_TITLE, shown, p),
            None,
        )
    };
    let mut el = setting_row(
        target.key("setting-cap"),
        CAP_TITLE,
        description,
        None,
        control,
        reset,
        p,
    );
    if let Some(problem) = problem {
        el = el.child(line(
            target.key("cap-problem"),
            "alert",
            problem,
            p.error_fg,
        ));
    } else if let Some(notice) = notice {
        el = el.child(line(
            target.key("cap-elsewhere"),
            "status",
            notice,
            p.warning_fg,
        ));
    }
    el
}

/// A row's status line under its control.
pub(super) fn line(key: String, role: &'static str, words: String, color: rune::Color) -> El {
    text(words)
        .key(key)
        .role(role)
        .live_region(LiveRegion::Polite)
        .wrap()
        .font(XS)
        .color(color)
        .px(16.0)
        .pb(8.0)
}

/// `Input`: a rounded field with the input border, red while its value is refused.
pub(super) fn input(field: El, w: f32, h: f32, invalid: bool, p: &Palette) -> El {
    // An `<input>`: one line, centred in the field.
    field
        .single_line()
        .no_focus_ring()
        .w(w)
        .h(h)
        .px(9.0)
        .radius(8.0)
        .border(
            1.0,
            if invalid {
                p.destructive.alpha(0.36)
            } else {
                p.input
            },
        )
        .border_layout()
        .focus_ring(3.0, 0.0, p.ring.alpha(0.24))
        .fill(if p.dark {
            p.input.alpha(p.input.a * 0.32)
        } else {
            p.bg
        })
        .color(p.fg)
}

/// Project setup: the name, saved with the revision the form loaded (EFT-290). Folders and
/// Linear projects are shown, not edited, in this build.
fn project_setup(s: &Shell, state: &State, target: &Target, p: &Palette) -> El {
    let setup = &state.setup;
    let Some(saved) = &setup.saved else {
        let line = state.project_error.as_deref().unwrap_or("Loading…");
        let section = section(target.key("project-setup"), "Project setup", "", None, p);
        // On a connection, project setup is the host's own (EFT-326): said plainly, not as a fault.
        return if state.project_error.is_some() && target.host != "local" {
            section.child(note(&target.key("setup-on-host"), line, p))
        } else if state.project_error.is_some() {
            section.child(alert(&target.key("setup-read-error"), line, p))
        } else {
            section.child(note(&target.key("setup-loading"), line, p))
        };
    };
    let where_ = if saved.host == "local" || saved.host.is_empty() {
        "this Mac".to_owned()
    } else {
        saved.host.clone()
    };
    let writable = s.settings_offer(SETUP_WRITE) && READS.iter().all(|op| s.settings_offer(op));
    let mut section = section(
        target.key("project-setup"),
        "Project setup",
        &format!(
            "Shared by every effort in {}. Folders are on {where_}.",
            saved.name
        ),
        None,
        p,
    );
    let problem = setup
        .dirty()
        .then(|| name_problem(&setup.name.text))
        .flatten();
    let name_problem_shown = problem.clone();
    let name = if writable {
        let field = text_input(&setup.name, SM)
            .key(target.key("project-name"))
            .label("Project name")
            .description(format!(
                "The project's name, shared by its efforts. Save project setup writes it on host {}.",
                target.host
            ))
            .on_edit(|s: &mut Shell| &mut s.settings.as_mut().expect("Settings is open").setup.name)
            .on_submit(|s: &mut Shell, _: &mut Tx| s.save_setup());
        input(field, 256.0, 30.0, problem.is_some(), p)
    } else {
        value_chip(
            target.key("project-name-value"),
            "Project name",
            &saved.name,
            p,
        )
    };
    section = section.child(setting_row(
        target.key("setting-project-name"),
        "Project name",
        "",
        name_problem_shown.map(|t| self::problem(t, p)),
        name,
        None,
        p,
    ));
    if !writable {
        section = section.child(note(
            &target.key("setup-read-only"),
            &format!(
                "Host {} does not take project setup changes from this window.",
                target.host
            ),
            p,
        ));
    }
    section = section.child(setting_row(
        target.key("setting-project-root"),
        "Project root",
        &saved.root,
        None,
        row(),
        None,
        p,
    ));
    let folders = if saved.folders.is_empty() {
        "No context folders.".to_owned()
    } else {
        saved.folders.join(", ")
    };
    section = section.child(setting_row(
        target.key("setting-project-folders"),
        "Context folders",
        &folders,
        None,
        row(),
        None,
        p,
    ));
    if setup.changed_elsewhere() {
        let renamed = if saved.name == setup.baseline.as_ref().map_or("", |b| b.name.as_str()) {
            "This project's setup".to_owned()
        } else {
            format!("This project's setup (now named {})", saved.name)
        };
        section = section.child(
            col()
                .key(target.key("setup-elsewhere"))
                .role("alert")
                .mx(16.0)
                .px(12.0)
                .py(8.0)
                .gap(8.0)
                .radius(6.0)
                .border(1.0, p.warning.alpha(0.4))
                .fill(p.warning.alpha(0.08))
                .child(
                    text(format!(
                        "{renamed} was saved somewhere else after you started editing. Saving now would replace it."
                    ))
                    .wrap()
                    .font(SM)
                    .color(p.fg),
                )
                .child(
                    row()
                        .gap(8.0)
                        .child(
                            button(
                                target.key("setup-load-saved"),
                                "Load saved setup",
                                "Drops your edits and shows the setup saved elsewhere.".into(),
                                p,
                            )
                            .on_press(|s: &mut Shell, _: &mut Tx| {
                                if let Some(st) = &mut s.settings {
                                    st.setup.take_saved();
                                }
                            }),
                        )
                        .child(
                            button(
                                target.key("setup-keep-edits"),
                                "Keep my edits",
                                "Keeps your edits; Save project setup then replaces the setup saved elsewhere.".into(),
                                p,
                            )
                            .on_press(|s: &mut Shell, _: &mut Tx| {
                                if let Some(st) = &mut s.settings {
                                    st.setup.keep_edits();
                                }
                            }),
                        ),
                ),
        );
    } else if let Some(error) = &setup.error {
        section = section.child(alert(&target.key("setup-error"), error, p));
    } else if setup.confirmed {
        section = section.child(
            text("Project setup saved")
                .key(target.key("setup-saved"))
                .role("status")
                .live_region(LiveRegion::Polite)
                .font(SM)
                .color(p.success_fg)
                .px(16.0),
        );
    }
    let blocked = if !writable {
        Some("This host does not take project setup changes from this window.")
    } else if setup.busy {
        Some("Saving…")
    } else if !setup.dirty() {
        Some("Nothing has changed.")
    } else if problem.is_some() {
        Some("Fix the fields marked above to save.")
    } else if setup.changed_elsewhere() {
        Some("The setup was saved elsewhere: load it or keep your edits first.")
    } else {
        None
    };
    let mut save = button(
        target.key("setup-save"),
        if setup.busy {
            "Saving…"
        } else {
            "Save project setup"
        },
        format!(
            "Saves the project name to {} on host {}. The engine refuses it if the setup was saved elsewhere since this form loaded it.{}",
            target.session,
            target.host,
            blocked.map(|b| format!(" {b}")).unwrap_or_default()
        ),
        p,
    );
    save = match blocked {
        Some(_) => save.aria_disabled(true).opacity(0.64),
        None => save.on_press(|s: &mut Shell, _: &mut Tx| s.save_setup()),
    };
    let mut cancel = button(
        target.key("setup-cancel"),
        "Cancel",
        "Drops your edits to the project setup. Nothing is sent.".into(),
        p,
    );
    cancel = if setup.dirty() && !setup.busy {
        cancel.on_press(|s: &mut Shell, _: &mut Tx| {
            if let Some(st) = &mut s.settings {
                st.setup.take_saved();
            }
        })
    } else {
        cancel.aria_disabled(true).opacity(0.64)
    };
    let mut actions = row().px(16.0).gap(8.0).center_y();
    if setup.dirty() && problem.is_some() {
        actions = actions.child(
            text("Fix the fields marked above to save.")
                .key(target.key("setup-blocked"))
                .font(SM)
                .color(p.muted),
        );
    }
    section.child(actions.child(row().grow(1.0)).child(cancel).child(save))
}

/// `AlertDialogTitle`: `text-xl font-semibold leading-snug`.
const DIALOG_TITLE: rune::tok::TextStyle = rune::tok::TextStyle::new(20.0, 600.0).lh(27.5);

/// `ProjectSetup`'s leave dialog (`AlertDialog`): over the whole window (`bg-background/60`
/// backdrop), a `max-w-lg rounded-2xl border` popup with its header (`p-6 gap-2`, `text-xl
/// font-semibold` title) and a footer (`border-t bg-muted/72 px-6 py-4 gap-2 justify-end`).
/// Escape keeps editing; a press outside does nothing, as Base UI's AlertDialog.
pub fn discard_dialog(state: &State, p: &Palette) -> Option<El> {
    state.leaving.as_ref()?;
    let name = state
        .setup
        .baseline
        .as_ref()
        .map_or("this project", |b| b.name.as_str());
    let keep = button(
        KEEP_EDITING.into(),
        "Keep editing",
        "Closes this dialog and keeps the unsaved project setup edits.".into(),
        p,
    )
    .h(32.0)
    .px(11.0)
    .on_press(|s: &mut Shell, tx: &mut Tx| s.keep_editing(tx));
    let discard = row()
        .key(DISCARD_EDITS)
        .role("button")
        .label("Discard edits")
        .description(format!(
            "Discards the unsaved edits to {name}'s project setup and leaves this page."
        ))
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .h(32.0)
        .px(11.0)
        .center_y()
        .radius(8.0)
        .fill(p.destructive)
        .child(
            text("Discard edits")
                .font(SM_MEDIUM)
                .color(rune::Color::WHITE),
        )
        .on_press(|s: &mut Shell, tx: &mut Tx| s.discard_edits(tx));
    let popup = col()
        .key("settings-discard-dialog")
        .role("alertdialog")
        .label("Discard project setup edits?")
        .description(format!(
            "Your changes to {name}\u{2019}s setup are not saved. Leaving this page discards them."
        ))
        .w(512.0)
        .radius(16.0)
        // `dialog-glass` is see-through only behind a backdrop blur, which Rune does not draw; its
        // fallback without one is `--background`.
        .fill(p.bg)
        .border(1.0, p.popover_border)
        .border_layout()
        .modal_tx(false, |s: &mut Shell, tx: &mut Tx| s.keep_editing(tx))
        .child(
            col()
                .padding(24.0)
                .gap(8.0)
                .child(
                    text("Discard project setup edits?")
                        .font(DIALOG_TITLE)
                        .color(p.fg),
                )
                .child(
                    text(format!(
                        "Your changes to {name}\u{2019}s setup are not saved. Leaving this page discards them."
                    ))
                    .wrap()
                    .font(SM)
                    .color(p.muted),
                ),
        )
        .child(
            row()
                .px(24.0)
                .py(16.0)
                .gap(8.0)
                // `bg-muted/72`: 72 % of `--muted`'s own alpha (`alpha` sets it outright).
                .fill(p.muted_surface.alpha(p.muted_surface.a * 0.72))
                .border_sides([1.0, 0.0, 0.0, 0.0], p.border)
                .child(row().grow(1.0))
                .child(keep)
                .child(discard),
        );
    Some(
        col()
            .key("settings-discard-backdrop")
            .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
            .fill(p.bg.alpha(0.6))
            .center()
            .child(popup),
    )
}

/// `SettingsSection` around a [`card`].
pub(crate) fn group(key: &str, title: &str, description: &str, rows: Vec<El>, p: &Palette) -> El {
    section(key.to_owned(), title, description, None, p).child(card(key, rows, p))
}

/// `SettingsGroup` (`rounded-xl border border-border/60 bg-card/40 shadow-xs/5`), its rows ruled
/// apart (`border-border/50`) and keyed `{key}-group`.
pub(super) fn card(key: &str, rows: Vec<El>, p: &Palette) -> El {
    let mut card = col()
        .key(format!("{key}-group"))
        .radius(12.0)
        .border(1.0, p.border.alpha(0.6))
        .border_layout()
        .fill(p.card.alpha(p.card.a * 0.4))
        .box_shadow(Shadow {
            x: 0.0,
            y: 1.0,
            blur: 2.0,
            spread: 0.0,
            color: rune::Color::BLACK.alpha(0.05),
            inset: false,
        });
    for (i, r) in rows.into_iter().enumerate() {
        card = card.child(rule(i > 0, r, p));
    }
    card
}

/// `*:not-first:border-t *:not-first:border-border/50`.
fn rule(ruled: bool, el: El, p: &Palette) -> El {
    if ruled {
        el.border_sides([1.0, 0.0, 0.0, 0.0], p.border.alpha(0.5))
            .border_layout()
    } else {
        el
    }
}

/// `Switch` (`h-6 w-10.5 p-0.5 rounded-full`, a `size-5` thumb), on or off. The caller adds
/// its press, or `.disabled(true)` (`data-disabled:opacity-64`) when it cannot be changed.
pub(super) fn switch(key: &str, label: &str, description: &str, on: bool, p: &Palette) -> El {
    let thumb = el()
        .size(20.0, 20.0)
        .radius(10.0)
        .box_shadow(Shadow {
            x: 0.0,
            y: 1.0,
            blur: 3.0,
            spread: 0.0,
            color: rune::Color::BLACK.alpha(0.05),
            inset: false,
        })
        .fill(if !on && p.dark { p.muted } else { p.bg });
    row()
        .key(key.to_owned())
        .role("switch")
        .label(label.to_owned())
        .description(description.to_owned())
        .checked(on)
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .size(42.0, 24.0)
        .padding(2.0)
        .radius(12.0)
        .center_y()
        .fill(if on { p.fg } else { p.input })
        .child(thumb.ml(if on { 18.0 } else { 0.0 }))
}

/// `SettingsRow` (`px-4 py-3`, `gap-8` beside its control): the title with its reset, the
/// description (`max-w-2xl text-xs leading-normal`) and a status (`pt-0.5`) on the left.
pub(super) fn setting_row(
    key: String,
    title: &str,
    description: &str,
    status: Option<El>,
    control: El,
    reset: Option<El>,
    p: &Palette,
) -> El {
    let description = (!description.is_empty()).then(|| {
        text(description.to_owned())
            .wrap()
            .max_w(672.0)
            .font(XS.lh(18.0))
            .color(p.muted)
    });
    setting_row_with(key, title, description, status, control, reset, p)
}

/// [`setting_row`] with a description of its own making.
pub(crate) fn setting_row_with(
    key: String,
    title: &str,
    description: Option<El>,
    status: Option<El>,
    control: El,
    reset: Option<El>,
    p: &Palette,
) -> El {
    let mut left = col().grow(1.0).min_w(0.0).gap(4.0).child(
        row()
            .min_h(20.0)
            .gap(6.0)
            .center_y()
            .child(text(title.to_owned()).font(SM_MEDIUM).color(p.fg))
            // `inline-flex h-5 w-5`, the reset button centred in it.
            .children(reset.map(|r| row().size(20.0, 20.0).center().child(r))),
    );
    left = left.children(description);
    if let Some(status) = status {
        left = left.child(row().pt(2.0).child(status));
    }
    col().key(key).child(
        row()
            .px(16.0)
            .py(12.0)
            .gap(32.0)
            .center_y()
            .radius(12.0)
            .child(left)
            .child(row().shrink().gap(8.0).center_y().child(control)),
    )
}

/// A value's problem under its row's description: a circled alert and the reason.
fn problem(problem: String, p: &Palette) -> El {
    row()
        .gap(6.0)
        .child(
            icon(&theme::CIRCLE_ALERT, 14.0)
                .color(p.destructive)
                .a11y_hidden(),
        )
        .child(text(problem).wrap().font(XS).color(p.error_fg))
}

/// A value this window cannot change, shown where the control would be (`ReadOnlyValue`).
fn value_chip(key: String, title: &str, value: &str, p: &Palette) -> El {
    text(value.to_owned())
        .key(key)
        .label(format!("{title} (read-only)"))
        .description(format!("{title}: {value}"))
        .font(XS.family(rune::tok::Family::Mono))
        .color(p.fg)
        .px(8.0)
        .py(4.0)
        .radius(6.0)
        .fill(p.muted_surface)
}

/// `Button size="xs" variant="outline"`.
pub(super) fn button(key: String, label: &str, description: String, p: &Palette) -> El {
    row()
        .key(key)
        .role("button")
        .label(label.to_owned())
        .description(description)
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .h(24.0)
        .px(7.0)
        .center_y()
        .radius(8.0)
        .border(1.0, p.input)
        .border_layout()
        .hover_fill(p.accent)
        .child(text(label.to_owned()).font(XS_MEDIUM).color(p.fg))
}

pub(super) fn note(key: &str, line: &str, p: &Palette) -> El {
    text(line.to_owned())
        .key(key.to_owned())
        .role("status")
        .wrap()
        .font(SM)
        .color(p.muted)
        .px(16.0)
}

pub(super) fn alert(key: &str, line: &str, p: &Palette) -> El {
    text(line.to_owned())
        .key(key.to_owned())
        .role("alert")
        .wrap()
        .font(SM)
        .color(p.error_fg)
        .px(16.0)
}
