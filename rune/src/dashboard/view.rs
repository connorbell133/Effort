//! The effort dashboard page (`EffortDashboard.tsx`): header actions, the intro, the At a
//! glance metrics, the checkout map (`CheckoutMap.tsx`) and the Archive effort dialog. Sizes in
//! comments name the renderer's Tailwind classes. Every row and control is keyed by its purpose
//! and the engine's host, effort and checkout IDs ([`item_key`]), never by a name.

use rune::{El, Icon, ScrollSpec, Shadow, Tx, col, icon, row, text};

use super::map::{self, AgentState, Lane, Origin, RowKind, Trouble};
use super::{Upkeep, archive, engine_metric, kpis, upkeeps};
use crate::Shell;
use crate::model::{Session, SessionKind, Target, item_key};
use crate::theme::{self, Palette, SM, SM_MEDIUM, XS, XS_MEDIUM};
use crate::view::{UNAVAILABLE, small_button};

const H2: rune::tok::TextStyle = rune::tok::TextStyle::new(16.0, 600.0).lh(24.0);
const METRIC: rune::tok::TextStyle = rune::tok::TextStyle::new(16.0, 500.0).lh(24.0);
/// `COLUMN`: points per tree level.
const COLUMN: f32 = 16.0;

fn upkeep_text(u: Upkeep) -> (&'static str, &'static str, &'static Icon) {
    match u {
        Upkeep::Sweep => ("sweep", "Sweep", &theme::BRUSH_CLEANING),
        Upkeep::Retire => ("retire", "Retire", &theme::POWER),
        Upkeep::Archive => ("archive-effort", "Archive effort", &theme::ARCHIVE),
    }
}

/// `HeaderActions`: Sweep and Retire, Burst, then More actions with every upkeep. A plain
/// session has none of them but Burst. Archive effort opens its preview; the rest, and the
/// preview's confirmation, are unavailable in this build.
pub fn actions(s: &Shell, target: &Target, session: &Session, p: &Palette) -> El {
    let on = format!("{} on host {}", session.name, session.host);
    let all = upkeeps(session.kind);
    let mut bar = row().gap(4.0).center_y();
    for &u in all.iter().filter(|u| **u != Upkeep::Archive) {
        let (purpose, label, glyph) = upkeep_text(u);
        bar = bar.child(
            small_button(
                target.key(&format!("dashboard-{purpose}")),
                label,
                format!(
                    "Preview {} in the {on} effort before anything changes. {UNAVAILABLE}",
                    label.to_lowercase()
                ),
                Some(glyph),
                p,
            )
            .aria_disabled(true)
            .opacity(0.64),
        );
    }
    bar = bar.child(
        small_button(
            target.key("dashboard-burst"),
            "Burst",
            format!("Start a new agent block in {on}. {UNAVAILABLE}"),
            Some(&theme::ZAP),
            p,
        )
        .aria_disabled(true)
        .opacity(0.64),
    );
    if !all.is_empty() {
        let open = s.dashboard.menu.as_ref() == Some(target);
        let toggle = target.clone();
        bar = bar.child(
            row()
                .key(target.key("dashboard-more"))
                .role("button")
                .label("More actions")
                .description(format!("Opens Sweep, Retire and Archive effort for {on}."))
                .expanded(open)
                .focusable(true)
                .focus_ring(2.0, -2.0, p.ring)
                .on_press(move |s: &mut Shell, _: &mut Tx| {
                    s.dashboard.menu = if s.dashboard.menu.as_ref() == Some(&toggle) {
                        None
                    } else {
                        Some(toggle.clone())
                    };
                })
                .size(24.0, 24.0)
                .center()
                .radius(8.0)
                .fill(if open {
                    p.accent
                } else {
                    rune::Color::TRANSPARENT
                })
                .hover_fill(p.accent)
                .child(icon(&theme::ELLIPSIS, 14.0).color(if open { p.fg } else { p.muted })),
        );
    }
    bar
}

/// The More actions popup: Sweep and Retire unavailable, Archive effort opens its preview.
pub fn more_menu(d: &super::Dashboard, target: &Target, session: &Session, p: &Palette) -> El {
    let on = format!("{} on host {}", session.name, session.host);
    let close_to = target.key("dashboard-more");
    let mut menu = col()
        .key(target.key("dashboard-more-popup"))
        .role("menu")
        // Up and Down move between the items, Home and End to the ends, as Base UI's menu.
        .focus_group()
        .label("More actions")
        .anchored(
            target.key("dashboard-more"),
            rune::Side::Bottom,
            rune::Align::End,
            4.0,
        )
        .anchored_round()
        .modal_tx(true, move |s: &mut Shell, tx: &mut Tx| {
            s.dashboard.menu = None;
            tx.focus(close_to.clone(), false);
        })
        .min_w(128.0)
        .padding(4.0)
        .radius(8.0)
        .fill(p.popover)
        .border(1.0, p.popover_border)
        .border_layout()
        .box_shadow(popup_shadow(p));
    for (i, &u) in upkeeps(session.kind).iter().enumerate() {
        let (purpose, label, glyph) = upkeep_text(u);
        let enabled = u == Upkeep::Archive && d.previewable(target);
        let opens = target.clone();
        let tone = if u == Upkeep::Archive {
            p.destructive
        } else {
            p.fg
        };
        let mut item = row()
            .key(target.key(&format!("dashboard-menu-{purpose}")))
            .role("menuitem")
            .label(label)
            .description(if enabled {
                format!("Preview archiving the {on} effort and what it leaves on disk.")
            } else if u == Upkeep::Archive {
                format!("Preview archiving the {on} effort. Its Board has not been read, so there is nothing to preview yet.")
            } else {
                format!(
                    "Preview {} in the {on} effort. {UNAVAILABLE}",
                    label.to_lowercase()
                )
            })
            .focusable(true)
            .no_focus_ring()
            .focus_fill(p.accent)
            .hover_fill(p.accent)
            .min_h(28.0)
            .px(8.0)
            .py(4.0)
            .gap(8.0)
            .center_y()
            .radius(6.0)
            .child(icon(glyph, 16.0).color(tone.alpha(0.8)).mx(-2.0))
            .child(text(label).font(SM).color(tone));
        item = if enabled {
            item.on_press(move |s: &mut Shell, tx: &mut Tx| {
                if s.dashboard.open_archive(&opens) {
                    s.read_preview(&opens);
                }
                tx.focus(opens.key("archive-cancel"), false);
            })
        } else {
            item.aria_disabled(true).opacity(0.64)
        };
        if i == 0 {
            item = item.autofocus();
        }
        menu = menu.child(item);
    }
    menu
}

fn popup_shadow(p: &Palette) -> Shadow {
    Shadow {
        x: 0.0,
        y: 18.0,
        blur: 44.0,
        spread: -18.0,
        color: rune::Color::BLACK.alpha(if p.dark { 0.8 } else { 0.55 }),
        inset: false,
    }
}

/// `SettingsSection`: a heading (`text-base font-semibold`, `min-h-7`), an optional line under it
/// and its rows (`space-y-2.5`).
fn section(key: String, title: &str, description: Option<String>, p: &Palette) -> El {
    let mut head = col().px(16.0).gap(4.0).child(
        row().min_h(28.0).center_y().child(
            text(title.to_owned())
                .role("heading")
                .font(H2)
                .color(p.fg)
                .truncate(),
        ),
    );
    if let Some(d) = description {
        head = head.child(text(d).font(XS).color(p.muted).wrap());
    }
    col()
        .key(key)
        .role("group")
        .label(title.to_owned())
        .gap(10.0)
        .child(head)
}

/// The page under the header: `SettingsPageContainer width="expanded"` (`max-w-6xl px-6 pt-6
/// pb-12 gap-8`) with the intro, the metrics and the checkout map.
pub fn page(s: &Shell, target: &Target, session: &Session, p: &Palette) -> El {
    let mut body = col()
        .w_full()
        .max_w(1152.0)
        .self_center()
        .px(24.0)
        .pt(24.0)
        .pb(48.0)
        .gap(32.0);
    let intro = match session.kind {
        SessionKind::Effort => "Effort dashboard · Current work toward this outcome.",
        SessionKind::Plain => "Not an effort: Effort doesn't manage this Rex session.",
    };
    let mut head = section(
        target.key("dashboard-intro"),
        &session.name,
        Some(intro.into()),
        p,
    );
    if session.kind == SessionKind::Plain {
        head = head.child(
            row().px(16.0).child(
                small_button(
                    target.key("dashboard-make-effort"),
                    "Make this an effort",
                    format!("Turn the plain Rex session {} on host {} into an effort with a lead. {UNAVAILABLE}", session.name, session.host),
                    None,
                    p,
                )
                .aria_disabled(true)
                .opacity(0.64),
            ),
        );
    }
    body = body.child(head);
    match s.dashboard.home(target) {
        None => {
            body = body.child(
                text("Loading…")
                    .key(target.key("dashboard-loading"))
                    .font(SM)
                    .color(p.muted)
                    .px(16.0),
            )
        }
        Some(home) => {
            body = body.child(metrics(target, home, session.kind, p));
            if home.checkouts.is_some() {
                body = body.child(checkout_map(s, target, p));
            }
        }
    }
    col()
        .key(target.key("dashboard"))
        .role("main")
        .label(format!("{} dashboard", session.name))
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec::default())
        .child(body)
}

/// `Kpis` (`grid grid-cols-4 gap-x-6 gap-y-4 px-4 py-1`): Working, Needs you, Done, Ready to
/// merge, Live bursts and Engine. Each value says its count without colour.
fn metrics(target: &Target, home: &super::home::Home, kind: SessionKind, p: &Palette) -> El {
    let k = kpis(home);
    let mut cells: Vec<(&str, String, Option<rune::Color>)> = vec![
        (
            "Working",
            k.working.to_string(),
            (k.working > 0).then_some(p.info),
        ),
        (
            "Needs you",
            k.needs_you.to_string(),
            (k.needs_you > 0).then_some(p.warning_fg),
        ),
        (
            "Done",
            k.done.to_string(),
            (k.done > 0).then_some(p.success_fg),
        ),
        (
            "Ready to merge",
            k.merge_ready.to_string(),
            (k.merge_ready > 0).then_some(p.success_fg),
        ),
        ("Live bursts", k.live_bursts.to_string(), None),
    ];
    if let Some((value, warn)) = engine_metric(home, kind) {
        cells.push(("Engine", value.into(), warn.then_some(p.warning_fg)));
    }
    let mut grid = col()
        .key(target.key("dashboard-glance"))
        .role("group")
        .label("At a glance")
        .px(16.0)
        .py(4.0)
        .gap(16.0);
    for chunk in cells.chunks(4) {
        let mut line = row().gap(24.0);
        for (label, value, tone) in chunk {
            let purpose = format!("metric-{}", label.to_lowercase().replace(' ', "-"));
            line = line.child(
                col()
                    .key(target.key(&purpose))
                    .label(format!("{label}: {value}"))
                    .grow(1.0)
                    .flex_basis(0.0)
                    .min_w(0.0)
                    .gap(2.0)
                    .child(text(*label).font(XS).color(p.muted).a11y_hidden())
                    .child(
                        text(value.clone())
                            .font(METRIC)
                            .color(tone.unwrap_or(p.fg))
                            .a11y_hidden(),
                    ),
            );
        }
        for _ in chunk.len()..4 {
            line = line.child(row().grow(1.0).flex_basis(0.0));
        }
        grid = grid.child(line);
    }
    grid
}

/// `CheckoutMapSection`: the project's checkouts on this host (or only this effort's), as a
/// tree. Each lane names the efforts that know it and the effort whose burst made it; each
/// agent dot its own effort and state. Lane actions and dot links are not connected here.
fn checkout_map(s: &Shell, target: &Target, p: &Palette) -> El {
    let homes = s.dashboard.map_efforts(target);
    let project = homes.len() > 1;
    let lanes = map::lanes(&homes);
    let effort = (project && s.dashboard.effort_scope).then_some(target.session.as_str());
    let rows = map::rows(&lanes, effort, &s.dashboard.expanded);
    let description = if project {
        format!(
            "Every checkout of this project's {} efforts. A fork hangs under the checkout it came from; a dashed line is off a base. A dot opens its agent's chat; a checkout's name, what you can do with it.",
            homes.len()
        )
    } else {
        "Every checkout of this effort. A fork hangs under the checkout it came from; a dashed line is off a base. A dot opens its agent's chat; a checkout's name, what you can do with it.".into()
    };
    let mut sec = section(target.key("checkouts"), "Checkouts", Some(description), p);
    if project {
        let scope = |effort_scope: bool, label: &'static str, what: &str| {
            let on = s.dashboard.effort_scope == effort_scope;
            row()
                .key(target.key(if effort_scope {
                    "checkouts-scope-effort"
                } else {
                    "checkouts-scope-project"
                }))
                .role("button")
                .label(label)
                .description(what.to_owned())
                .checked(on)
                .focusable(true)
                .focus_ring(2.0, -2.0, p.ring)
                .on_press(move |s: &mut Shell, _: &mut Tx| s.dashboard.effort_scope = effort_scope)
                .h(24.0)
                .px(7.0)
                .center_y()
                .radius(6.0)
                .fill(if on {
                    p.accent
                } else {
                    rune::Color::TRANSPARENT
                })
                .hover_fill(p.accent)
                .child(
                    text(label)
                        .font(XS_MEDIUM)
                        .color(if on { p.fg } else { p.muted }),
                )
        };
        sec = sec.child(
            row()
                .key(target.key("checkouts-scope"))
                .role("group")
                .label("Checkouts shown")
                .mx(16.0)
                .self_start()
                .padding(2.0)
                .radius(6.0)
                .border(1.0, p.border)
                .border_layout()
                .child(scope(
                    false,
                    "Project",
                    "Show every checkout of this project's efforts on this host.",
                ))
                .child(scope(
                    true,
                    "This effort",
                    "Show only the checkouts this effort knows, with the lanes above them.",
                )),
        );
    }
    let mut list = col()
        .key(target.key("checkout-map"))
        .role("list")
        .label("Checkout map")
        .py(4.0);
    if rows.is_empty() {
        list = list.child(
            text("No checkouts yet.")
                .font(SM)
                .color(p.muted)
                .px(16.0)
                .py(12.0),
        );
    }
    for (i, r) in rows.iter().enumerate() {
        let down = rows.get(i + 1).is_some_and(|n| n.depth > r.depth)
            && matches!(r.kind, RowKind::Lane(_));
        list = list.child(match &r.kind {
            RowKind::Fold {
                parent_key,
                count,
                open,
            } => fold_row(target, r, parent_key, *count, *open, p),
            RowKind::Lane(l) => lane_row(target, r, l, &lanes, down, p),
        });
    }
    sec.child(list)
}

/// `TreeGutter`: the rails of lanes above, the elbow from the parent and, for a lane, its node.
/// Each line is pinned to the row's full height; what sits at `top-1/2` is centred in it.
fn gutter(r: &map::Row, lane: Option<&Lane>, down: bool, p: &Palette) -> El {
    let x = |column: usize| column as f32 * COLUMN + COLUMN / 2.0;
    let line = p.border;
    // A strip from `left` the row's height tall; its content centred vertically.
    let strip = |left: f32, width: f32| row().pin(Some(left), Some(0.0), None, Some(0.0)).w(width);
    let mut g = row()
        .w((r.depth + 1) as f32 * COLUMN + COLUMN)
        .self_stretch()
        .a11y_hidden();
    for (j, on) in r.rails.iter().enumerate().skip(1) {
        if *on {
            g = g.child(strip(x(j - 1), 1.0).fill(line));
        }
    }
    if r.depth > 0 {
        let column = x(r.depth - 1);
        // A lane off its base hangs on a dashed line in the renderer, a fork on a solid one.
        let tone = if lane.is_some_and(|l| l.origin == Origin::Base) {
            line.alpha(0.6)
        } else {
            line
        };
        g = g
            .child(if r.last {
                col()
                    .pin(Some(column), Some(0.0), None, Some(0.0))
                    .w(1.0)
                    .child(row().h_frac(0.5).w_full().fill(tone))
            } else {
                strip(column, 1.0).fill(tone)
            })
            .child(
                strip(column, x(r.depth) - column)
                    .center_y()
                    .child(row().h(1.0).w_full().fill(tone)),
            );
    }
    if down {
        g = g.child(
            col()
                .pin(Some(x(r.depth)), Some(0.0), None, Some(0.0))
                .w(1.0)
                .child(row().h_frac(0.5))
                .child(row().h_frac(0.5).w_full().fill(line)),
        );
    }
    if let Some(l) = lane {
        let c = &l.checkout;
        let (fill, border) = if c.missing {
            (p.bg, p.destructive)
        } else if !l.trouble.is_empty() {
            (p.warning, p.warning)
        } else if l.finished {
            (p.bg, p.muted.alpha(0.5))
        } else {
            (p.fg.alpha(0.7), p.fg.alpha(0.7))
        };
        let lane_line = line.alpha(if l.finished { 0.5 } else { 1.0 });
        g = g
            .child(
                row()
                    .pin(Some(x(r.depth)), Some(0.0), Some(0.0), Some(0.0))
                    .center_y()
                    .child(row().h(2.0).w_full().fill(lane_line)),
            )
            .child(
                strip(x(r.depth) - 5.0, 10.0).center_y().child(
                    row()
                        .size(10.0, 10.0)
                        .radius(if c.kind == super::home::Kind::Main {
                            2.0
                        } else {
                            5.0
                        })
                        .fill(fill)
                        .border(2.0, border)
                        .border_layout(),
                ),
            );
    }
    g
}

fn fold_row(
    target: &Target,
    r: &map::Row,
    parent_key: &str,
    count: usize,
    open: bool,
    p: &Palette,
) -> El {
    let toggle = parent_key.to_owned();
    let noun = if count == 1 { "checkout" } else { "checkouts" };
    row()
        .key(item_key("checkout-fold", target, parent_key))
        .role("listitem")
        .min_h(32.0)
        .px(16.0)
        .child(gutter(r, None, false, p))
        .child(
            row()
                .key(item_key("checkout-fold-toggle", target, parent_key))
                .role("button")
                .label(format!("{count} finished {noun}"))
                .description(if open {
                    format!("Folds the {count} finished {noun} under this lane again.")
                } else {
                    format!("Shows the {count} finished {noun} whose PR is merged or closed and nobody works in.")
                })
                .expanded(open)
                .focusable(true)
                .focus_ring(2.0, -2.0, p.ring)
                .on_press(move |s: &mut Shell, _: &mut Tx| {
                    if !s.dashboard.expanded.remove(&toggle) {
                        s.dashboard.expanded.insert(toggle.clone());
                    }
                })
                .self_center()
                .gap(4.0)
                .center_y()
                .radius(4.0)
                .child(icon(if open { &theme::CHEVRON_DOWN } else { &theme::CHEVRON_RIGHT }, 14.0).color(p.muted))
                .child(
                    text(format!("{count} finished {noun}{}", if open { " · fold" } else { "" }))
                        .font(XS)
                        .color(p.muted),
                ),
        )
}

/// Who a lane belongs to, in words: the efforts that know it and the one whose burst made it.
fn owners(l: &Lane) -> String {
    let known = l.efforts.join(", ");
    match &l.made_in {
        Some(made) => format!("Made by a burst of {made}. Known to {known}."),
        None if known.is_empty() => "No effort claims it.".into(),
        None => format!("Known to {known}; no burst of these efforts made it."),
    }
}

fn lane_row(
    target: &Target,
    r: &map::Row,
    l: &Lane,
    lanes: &[Lane],
    down: bool,
    p: &Palette,
) -> El {
    let c = &l.checkout;
    let origin = format!(
        "{}{}",
        map::origin_text(l, lanes),
        if l.finished { " · finished" } else { "" }
    );
    // The lane's own key (host and path), percent-encoded into each item key.
    let id = l.key.clone();
    let mut detail = row().grow(1.0).min_w(0.0).gap(16.0).py(6.0).center_y();
    let mut name = row().gap(4.0).center_y().child(
        text(l.name.clone())
            .font(rune::tok::TextStyle::new(14.0, 500.0).lh(20.0).mono())
            .color(p.fg)
            .truncate(),
    );
    if l.host != "local" {
        name = name.child(text(format!("@{}", l.host)).font(XS).color(p.muted));
    }
    detail = detail.child(
        col().w(176.0).min_w(0.0).child(name).child(
            text(origin.clone())
                .key(item_key("checkout-origin", target, &id))
                .font(XS)
                .color(p.muted)
                .truncate(),
        ),
    );
    let tip = map::tip(l);
    detail = detail.child(
        text(tip.join(" · "))
            .font(XS)
            .color(p.muted)
            .truncate()
            .shrink(),
    );
    for t in &l.trouble {
        detail = detail.child(
            row()
                .gap(4.0)
                .px(4.0)
                .radius(4.0)
                .center_y()
                .fill(if matches!(t, Trouble::Missing | Trouble::TwoWriters) {
                    p.destructive.alpha(0.12)
                } else {
                    p.warning.alpha(0.16)
                })
                .child(icon(&theme::TRIANGLE_ALERT, 12.0).color(p.warning_fg))
                .child(text(t.label()).font(XS_MEDIUM).color(p.warning_fg)),
        );
    }
    if !l.agents.is_empty() {
        let mut dots = row()
            .key(item_key("checkout-agents", target, &id))
            .role("group")
            .label(format!("Agents in {}", l.name))
            .gap(10.0)
            .center_y();
        for a in &l.agents {
            let agent = Target::worker(&a.host, &a.effort, &a.id);
            let (tone, mark) = match a.state {
                AgentState::Working => (p.info, "●"),
                AgentState::NeedsYou => (p.warning, "▲"),
                AgentState::Unfinished => (p.warning, "!"),
                AgentState::Idle => (p.muted, "○"),
                AgentState::Done => (p.success, "✓"),
            };
            let part = if a.writer { "writer" } else { "helper" };
            dots = dots.child(
                row()
                    .key(item_key("checkout-agent", &agent, &id))
                    .role("button")
                    .label(a.name.clone())
                    .description(format!(
                        "{} of {} on host {}, {part} in {}: {}. Opening its chat is not connected in this build.",
                        a.name,
                        a.effort,
                        a.host,
                        l.name,
                        a.state.label()
                    ))
                    .aria_disabled(true)
                    .focusable(true)
                    .focus_ring(2.0, -2.0, p.ring)
                    .min_h(24.0)
                    .px(2.0)
                    .gap(4.0)
                    .center_y()
                    .radius(4.0)
                    .hover_fill(p.accent)
                    .child(text(mark).font(XS).color(tone).a11y_hidden())
                    .child(text(a.name.clone()).font(XS).color(p.fg.alpha(0.85)).truncate().max_w(128.0))
                    .child(
                        text(a.state.label())
                            .font(if a.state == AgentState::NeedsYou { XS_MEDIUM } else { XS })
                            .color(if a.state == AgentState::NeedsYou { p.warning_fg } else { p.muted }),
                    ),
            );
        }
        detail = detail.child(row().grow(1.0)).child(dots);
    }
    let mut lane = row()
        .key(item_key("checkout-lane", target, &id))
        .role("listitem")
        .label(l.name.clone())
        .description(format!(
            "{} on host {}: {origin}; {}. Merge back and Abandon run in {}. {}",
            c.path,
            l.host,
            tip.join(", "),
            map::lane_effort(l, &target.session, true),
            owners(l)
        ))
        .min_h(44.0)
        .px(16.0)
        .child(gutter(r, Some(l), down, p))
        .child(detail);
    if l.finished {
        lane = lane.opacity(0.55);
    }
    lane
}

/// `UpkeepDialog` for Archive effort: the engine's preview in the app's words, what it leaves on
/// disk, and the confirmation it binds. Confirming is unavailable in this build; its description
/// names exactly what it would send, or why the preview confirms nothing now.
pub fn archive_dialog(s: &Shell, p: &Palette) -> Option<El> {
    let (target, preview) = s.dashboard.archive.as_ref()?;
    let shown = s
        .nav
        .open_target()
        .cloned()
        .unwrap_or_else(|| target.clone());
    let close_to = target.key("dashboard-more");
    let mut panel = col()
        .key(target.key("archive-dialog"))
        .role("dialog")
        .label("Archive effort")
        .description(format!("Archive the {} effort on host {}.", target.session, target.host))
        .modal_tx(true, move |s: &mut Shell, tx: &mut Tx| {
            s.dashboard.archive = None;
            tx.focus(close_to.clone(), false);
        })
        .w(512.0)
        .max_w_frac(0.9)
        .padding(24.0)
        .gap(16.0)
        .radius(16.0)
        // `dialog-glass`: --background at --glass-opacity over blur(--glass-blur) saturate.
        .backdrop_blur(rune::BackdropBlur::new(12.0).saturate(1.14))
        .fill(p.bg.alpha(0.8))
        .border(1.0, p.popover_border)
        .border_layout()
        .box_shadow(popup_shadow(p))
        .child(text("Archive effort").role("heading").font(rune::tok::TextStyle::new(18.0, 600.0).lh(28.0)).color(p.fg))
        .child(
            text("Write the final handoff, keep every block's chat in the archive and kill the Rex session (if it is still there). This ends every block in it and is not undone. The effort moves to Archived in the sidebar, its chats still readable. Its worktrees, branches and config file stay on disk, listed below.")
                .font(SM)
                .color(p.muted)
                .wrap(),
        );
    let request = s.dashboard.archive_request(&shown);
    let d = &s.dashboard;
    if let Some(failure) = &d.apply_failure {
        panel = panel.child(
            text(failure.clone())
                .key(target.key("archive-failure"))
                .role("alert")
                .font(SM)
                .color(p.error_fg)
                .wrap(),
        );
    }
    if !d.outcomes.is_empty() {
        let mut list = col()
            .key(target.key("archive-outcomes"))
            .role("list")
            .label("Cleanup results")
            .gap(4.0);
        for (i, o) in d.outcomes.iter().enumerate() {
            list = list.child(
                text(o.clone())
                    .key(item_key("archive-outcome", target, &i.to_string()))
                    .font(SM)
                    .color(if o.ends_with("· Applied") {
                        p.fg
                    } else {
                        p.warning_fg
                    })
                    .wrap(),
            );
        }
        panel = panel.child(list);
    }
    if let Some((steps, kept)) = &d.done {
        return Some(done_dialog(panel, target, steps, kept, p));
    }
    match preview {
        None => {
            panel = panel.child(match &s.dashboard.archive_error {
                Some(code) => text(format!("The preview could not be read ({code})."))
                    .key(target.key("archive-error"))
                    .role("alert")
                    .font(SM)
                    .color(p.error_fg)
                    .wrap(),
                None => text("Looking for what it would do…")
                    .font(SM)
                    .color(p.muted),
            });
        }
        Some(preview) => {
            let (steps, kept) = preview.sentences();
            let mut does = col()
                .key(target.key("archive-steps"))
                .role("list")
                .label("What Archive does")
                .gap(4.0);
            for (i, step) in steps.iter().enumerate() {
                // `list-disc pl-5`: the bullet is drawn, not read.
                does = does.child(
                    row()
                        .gap(10.0)
                        .pl(6.0)
                        .child(text("•").font(SM).color(p.fg).a11y_hidden())
                        .child(
                            text(step.clone())
                                .key(item_key("archive-step", target, &i.to_string()))
                                .font(SM)
                                .color(p.fg)
                                .wrap(),
                        ),
                );
            }
            panel = panel.child(does);
            if !kept.is_empty() {
                // `Kept on disk N`, its note, then the items in a bordered box.
                let mut left = col()
                    .key(target.key("archive-kept"))
                    .role("list")
                    .label("Kept on disk")
                    .gap(4.0)
                    .px(12.0)
                    .py(8.0)
                    .radius(8.0)
                    .border(1.0, p.border.alpha(0.7));
                for (i, k) in kept.iter().enumerate() {
                    left = left.child(
                        text(k.clone())
                            .key(item_key("archive-kept-item", target, &i.to_string()))
                            .font(XS)
                            .color(p.muted)
                            .wrap(),
                    );
                }
                panel = panel.child(
                    col()
                        .gap(6.0)
                        .child(
                            row()
                                .gap(6.0)
                                .child(text("Kept on disk").font(XS_MEDIUM).color(p.muted))
                                .child(text(kept.len().to_string()).font(XS_MEDIUM).color(p.muted)),
                        )
                        .child(text("Archive leaves these in place. Sweep first to remove merged worktrees and branches.").font(XS).color(p.muted).wrap())
                        .child(left),
                );
            }
        }
    }
    let live = d.live;
    // Fixture mode has no engine: Confirm only says what it would send.
    let suffix = if live { "" } else { UNAVAILABLE };
    let sending = d.applying.is_some();
    let ready = live && !sending && matches!(request, Some(Ok(_)));
    let confirm_note = match &request {
        _ if sending && d.apply_failure.is_none() => format!(
            "Archiving {} on host {}: waiting for the engine. Nothing else is sent.",
            target.session, target.host
        ),
        _ if sending => {
            "The last Archive's reply was lost. Dismiss it before archiving again.".into()
        }
        Some(Ok(params)) if live => format!(
            "Archives {} on host {}: sends upkeep.apply once, with only the {} resource{} this preview listed.",
            params["effort"].as_str().unwrap_or_default(),
            target.host,
            params["expected"].as_array().map_or(0, Vec::len),
            if params["expected"].as_array().map_or(0, Vec::len) == 1 {
                ""
            } else {
                "s"
            },
        ),
        Some(Ok(params)) => format!(
            "Would send upkeep.apply for {} on host {} with the {} resource{} this preview listed. {UNAVAILABLE}",
            params["effort"].as_str().unwrap_or_default(),
            target.host,
            params["expected"].as_array().map_or(0, Vec::len),
            if params["expected"].as_array().map_or(0, Vec::len) == 1 {
                ""
            } else {
                "s"
            },
        ),
        Some(Err(refusal)) if d.reading => {
            format!("{} Reading the preview again. {suffix}", refusal.text())
        }
        Some(Err(refusal)) => format!("{} {suffix}", refusal.text()),
        None => format!("The preview is still being read. {suffix}"),
    };
    let confirm_note = confirm_note.trim_end().to_owned();
    if let Some(Err(refusal)) = request
        .as_ref()
        .filter(|r| !matches!(r, Err(archive::Refusal::Reading)))
    {
        panel = panel.child(
            text(refusal.text())
                .key(target.key("archive-stale"))
                .role("alert")
                .font(SM)
                .color(p.error_fg)
                .wrap(),
        );
    }
    let cancel_to = target.key("dashboard-more");
    panel = panel.child(
        row()
            .justify_end()
            .gap(8.0)
            .child(
                row()
                    .key(target.key("archive-cancel"))
                    .role("button")
                    .label("Cancel")
                    .description("Closes the preview. Nothing changes.")
                    .focusable(true)
                    .focus_ring(2.0, -2.0, p.ring)
                    .on_press(move |s: &mut Shell, tx: &mut Tx| {
                        s.dashboard.archive = None;
                        tx.focus(cancel_to.clone(), false);
                    })
                    .h(32.0)
                    .px(11.0)
                    .center_y()
                    .radius(8.0)
                    .hover_fill(p.accent)
                    .child(text("Cancel").font(SM_MEDIUM).color(p.fg)),
            )
            .children((sending && d.apply_failure.is_some()).then(|| {
                small_dialog_button(
                    target.key("archive-dismiss"),
                    "Dismiss",
                    "Forget the lost Archive and read the preview again. Sends nothing.",
                    p,
                )
                .on_press(|s: &mut Shell, _: &mut Tx| s.dismiss_archive())
            }))
            .child({
                let shown = shown.clone();
                let button = row()
                    .key(target.key("archive-confirm"))
                    .role("button")
                    .label(if sending {
                        "Archiving…"
                    } else {
                        "Archive effort"
                    })
                    .description(confirm_note)
                    .focusable(true)
                    .focus_ring(2.0, -2.0, p.ring)
                    .h(32.0)
                    .px(11.0)
                    .center_y()
                    .radius(8.0)
                    .fill(p.destructive)
                    .child(
                        text(if sending {
                            "Archiving…"
                        } else {
                            "Archive effort"
                        })
                        .font(SM_MEDIUM)
                        .color(rune::Color::WHITE),
                    );
                if ready {
                    button.on_press(move |s: &mut Shell, _: &mut Tx| s.confirm_archive(&shown))
                } else {
                    button.aria_disabled(true).opacity(0.64)
                }
            }),
    );
    Some(
        col()
            .key("archive-overlay")
            .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
            // `dialog-backdrop`: --background at 64 % (dark) over blur(4px).
            .fill(p.bg.alpha(0.64))
            .backdrop_blur(rune::BackdropBlur::new(4.0))
            .center()
            .child(panel),
    )
}

/// A ghost dialog button (`Button variant="ghost"`).
fn small_dialog_button(key: String, label: &str, about: &str, p: &Palette) -> El {
    row()
        .key(key)
        .role("button")
        .label(label)
        .description(about)
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .h(32.0)
        .px(11.0)
        .center_y()
        .radius(8.0)
        .hover_fill(p.accent)
        .child(text(label.to_owned()).font(SM_MEDIUM).color(p.fg))
}

/// Archive ran (`Archive effort done`): its steps and what it kept, then Close.
fn done_dialog(panel: El, target: &Target, steps: &[String], kept: &[String], p: &Palette) -> El {
    let mut list = col()
        .key(target.key("archive-done"))
        .role("list")
        .label("Archive effort done")
        .gap(4.0);
    for (i, line) in steps.iter().chain(kept).enumerate() {
        list = list.child(
            text(line.clone())
                .key(item_key("archive-done-item", target, &i.to_string()))
                .font(SM)
                .color(p.fg)
                .wrap(),
        );
    }
    let close_to = target.key("dashboard-more");
    let panel = panel
        .child(
            text("Archive effort done")
                .role("status")
                .font(SM_MEDIUM)
                .color(p.fg),
        )
        .child(list)
        .child(
            row().justify_end().child(
                small_dialog_button(
                    target.key("archive-close"),
                    "Close",
                    "Closes this summary.",
                    p,
                )
                .on_press(move |s: &mut Shell, tx: &mut Tx| {
                    s.dashboard.archive = None;
                    s.dashboard.done = None;
                    tx.focus(close_to.clone(), false);
                }),
            ),
        );
    col()
        .key("archive-overlay")
        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .fill(p.bg.alpha(0.64))
        .backdrop_blur(rune::BackdropBlur::new(4.0))
        .center()
        .child(panel)
}
