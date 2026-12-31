//! The effort dashboard page (`EffortDashboard.tsx`): header actions, the intro, the At a
//! glance metrics, the checkout map (`CheckoutMap.tsx`) and the Archive effort dialog. Sizes in
//! comments name the renderer's Tailwind classes. Every row and control is keyed by its purpose
//! and the engine's host, effort and checkout IDs ([`item_key`]), never by a name.

use rune::{Current, El, Icon, ScrollSpec, Shadow, Tx, col, icon, row, text};

use super::map::{self, AgentState, Lane, Origin, RowKind, Trouble};
use super::metrics::{ago, metrics};
use super::{Upkeep, archive, upkeeps};
use crate::Shell;
use crate::model::{InboxKind, Session, SessionKind, Status, Target, item_key};
use crate::theme::{self, Palette, SM, SM_MEDIUM, XS, XS_MEDIUM};
use crate::view::{UNAVAILABLE, small_button, status_dot};
use crate::work_review::Place;

#[cfg(test)]
pub use super::metrics::grid_columns;

const H2: rune::tok::TextStyle = rune::tok::TextStyle::new(16.0, 600.0).lh(24.0);
/// `COLUMN`: points per tree level.
const COLUMN: f32 = 16.0;

fn upkeep_text(u: Upkeep) -> (&'static str, &'static str, &'static Icon) {
    match u {
        Upkeep::Doctor => ("doctor", "Doctor", &theme::STETHOSCOPE),
        Upkeep::Sweep => ("sweep", "Sweep", &theme::BRUSH_CLEANING),
        Upkeep::Retire => ("retire", "Retire", &theme::POWER),
        Upkeep::Archive => ("archive-effort", "Archive effort", &theme::ARCHIVE),
    }
}

/// `HeaderActions`: supported upkeep operations and their previews, Burst, and More actions.
pub fn actions(s: &Shell, target: &Target, session: &Session, p: &Palette) -> El {
    // An away host's last Board offers nothing to act on (`HeaderActions` needs a current one).
    if away(s, &session.host) {
        return row();
    }
    let on = format!("{} on host {}", session.name, session.host);
    let all = available_upkeeps(s, session);
    let mut bar = row().gap(4.0).center_y();
    for &u in all.iter().filter(|u| **u != Upkeep::Archive) {
        let (purpose, label, glyph) = upkeep_text(u);
        let key = target.key(&format!("dashboard-{purpose}"));
        let unavailable = upkeep_unavailable(s, target, u);
        let button = small_button(
            key.clone(),
            label,
            format!(
                "Preview {} in the {on} effort before anything changes. {}",
                label.to_lowercase(),
                unavailable.unwrap_or_default()
            ),
            Some(glyph),
            p,
        );
        bar = bar.child(if unavailable.is_some() {
            button.aria_disabled(true).opacity(0.64)
        } else {
            let target = target.clone();
            button.on_press(move |s: &mut Shell, tx: &mut Tx| open_upkeep(s, tx, &target, u, &key))
        });
    }
    let unavailable = s.burst_opener_unavailable(target);
    let burst = small_button(
        target.key("dashboard-burst"),
        "Burst",
        format!(
            "Start a new agent block in {on}. {}",
            unavailable.unwrap_or_default()
        ),
        Some(&theme::ZAP),
        p,
    )
    .press_on_return();
    let scope = target.clone();
    bar = bar.child(if unavailable.is_some() {
        burst.aria_disabled(true).opacity(0.64)
    } else {
        burst.on_press(move |s: &mut Shell, tx: &mut Tx| s.open_burst(&scope, tx))
    });
    if !all.is_empty() {
        let open = s.dashboard.menu.as_ref() == Some(target);
        let toggle = target.clone();
        bar = bar.child(
            row()
                .key(target.key("dashboard-more"))
                .role("button")
                .label("More actions")
                .description(format!("Opens available upkeep actions for {on}."))
                .expanded(open)
                .focusable(true)
                .focus_ring(2.0, -2.0, p.ring)
                .on_press(move |s: &mut Shell, _: &mut Tx| {
                    let open = s.dashboard.menu.as_ref() == Some(&toggle);
                    s.dashboard.close_operator_popups();
                    if !open && s.nav.open_target() == Some(&toggle) {
                        s.dashboard.menu = Some(toggle.clone());
                    }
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

/// More actions opens the exact selected upkeep preview.
pub fn more_menu(s: &Shell, target: &Target, session: &Session, p: &Palette) -> El {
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
    for (i, &u) in available_upkeeps(s, session).iter().enumerate() {
        let (purpose, label, glyph) = upkeep_text(u);
        let unavailable = upkeep_unavailable(s, target, u);
        let enabled = unavailable.is_none();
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
            .description(format!(
                "Preview {} in the {on} effort before anything changes. {}",
                label.to_lowercase(),
                unavailable.unwrap_or_default()
            ))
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
                let opener = opens.key("dashboard-more");
                open_upkeep(s, tx, &opens, u, &opener);
            })
        } else {
            item.aria_disabled(true).opacity(0.64)
        };
        if i == 0 {
            item = item.autofocus();
        }
        menu = menu.child(item);
    }
    for toast in s
        .dashboard
        .successes
        .iter()
        .filter(|toast| toast.target == *target)
    {
        let action = toast.action;
        let scope = target.clone();
        let focus = target.key("dashboard-more");
        menu=menu.child(row().key(target.key(&format!("dashboard-review-{}-result",action.prefix())))
            .role("menuitem").label(format!("Review {} result",action.label()))
            .description(format!("Show the completed {} result for {} on host {} again without repeating the operation.",action.label(),target.session,target.host))
            .focusable(true).no_focus_ring().focus_fill(p.accent).hover_fill(p.accent).min_h(28.0).px(8.0).py(4.0).radius(6.0).gap(8.0).center_y()
            .child(icon(&theme::CIRCLE_CHECK,16.0).color(p.success_fg))
            .child(text(format!("Review {} result",action.label())).font(SM).color(p.fg))
            .on_press(move |s:&mut Shell,tx:&mut Tx|{
                if let Some(toast)=s.dashboard.successes.iter_mut().find(|toast|toast.target==scope && toast.action==action) {
                    toast.visible=true;toast.since=None;
                }
                s.dashboard.menu=None;tx.focus(focus.clone(),false);
            }));
    }
    menu
}

fn available_upkeeps(s: &Shell, session: &Session) -> Vec<Upkeep> {
    let mut actions = Vec::new();
    if session.host == "local"
        && s.live
            .as_ref()
            .is_some_and(|live| live.client.offers("local", "effort.diagnosis"))
    {
        actions.push(Upkeep::Doctor);
    }
    actions.extend_from_slice(upkeeps(session.kind));
    actions
}

fn upkeep_unavailable(s: &Shell, target: &Target, action: Upkeep) -> Option<&'static str> {
    if let Some(live) = &s.live {
        if action == Upkeep::Doctor {
            return if target.host == "local"
                && live
                    .client
                    .usable("local", "effort.diagnosis", false)
                    .is_ok()
            {
                None
            } else {
                Some("Diagnosis is unavailable on this host.")
            };
        }
        if !s.dashboard.previewable(target) {
            return Some("This effort’s Board has not been read.");
        }
        live.client
            .usable(&target.host, "upkeep.preview", false)
            .err()
            .or_else(|| live.client.writable(&target.host, "upkeep.apply").err())
            .map(|code| match code {
                "unsupported_operation" => {
                    "This host does not offer the required upkeep operations."
                }
                "no_journal" => "The recovery journal is not available.",
                _ => "This host is unavailable for upkeep.",
            })
    } else if action == Upkeep::Archive && s.dashboard.previewable(target) {
        None
    } else {
        Some(UNAVAILABLE)
    }
}

/// The sidebar always opens the exact effort's preview, not the currently visible conversation.
/// The engine must still offer the preview and apply operations backed by a current Board.
pub(crate) fn sidebar_effort_upkeep_unavailable(
    s: &Shell,
    target: &Target,
    action: Upkeep,
) -> Option<&'static str> {
    let Some(live) = &s.live else {
        return Some(UNAVAILABLE);
    };
    if target.worker.is_some() || !matches!(action, Upkeep::Sweep | Upkeep::Archive) {
        return Some("This action is only available for an effort.");
    }
    let Some(listing) = s.dashboard.listing(target).filter(|row| row.effort) else {
        return Some("The owner no longer lists this effort.");
    };
    // Sweep requires a live session. Archive can close an effort whose session already ended.
    if action == Upkeep::Sweep && !listing.live {
        return Some("Sweep requires a live effort session.");
    }
    // The current native preview adapter needs a Ready link, even for Archive.
    if live.client.usable(&target.host, "upkeep.preview", true) == Err("unavailable") {
        return Some("This host is unavailable for upkeep.");
    }
    upkeep_unavailable(s, target, action)
}

/// Only the owner Board that still describes this exact visible worker may supply its close
/// preview. The same negotiated read/apply and journal requirements apply as for upkeep.
pub(crate) fn worker_close_unavailable(
    s: &Shell,
    close: &crate::worker_actions::CloseTarget,
) -> Option<&'static str> {
    if s.dashboard.exact_close_target(&close.target).as_ref() != Some(close) {
        return Some(
            "The owning Board does not confirm this exact worker. Refresh the effort and try again.",
        );
    }
    upkeep_unavailable(s, &close.target, Upkeep::Retire).or_else(|| {
        s.live
            .as_ref()
            .is_some_and(|live| !live.client.exact_upkeep(&close.target.host))
            .then_some(
                "This host does not offer closing one worker from another host. Update Effort there.",
            )
    })
}

/// A sidebar activation opens a preview, not a write. Re-resolve the visible recipient and
/// explicit selection before closing the menu, in case either changed after rendering it.
pub(crate) fn open_worker_close(
    s: &mut Shell,
    tx: &mut Tx,
    close: &crate::worker_actions::CloseTarget,
) {
    let target = &close.target;
    if s.menu.as_ref() != Some(target) || worker_close_unavailable(s, close).is_some() {
        return;
    }
    let Some(session) = s.nav.session(&target.host, &target.session) else {
        return;
    };
    let targets = s.worker_selection.targets(target, &session.workers);
    if targets.len() != 1
        || crate::worker_actions::close_targets(&s.nav, target, &targets).as_slice()
            != std::slice::from_ref(close)
    {
        return;
    }
    let opener = if s.sidebar.drawer_open {
        "sidebar-toggle".to_owned()
    } else {
        target.key("worker")
    };
    s.menu = None;
    s.close_drawer(tx);
    open_upkeep_preview(s, tx, target, Upkeep::Retire, &opener);
}

/// Resolve the sidebar menu's owner again at activation. Leave the current route and draft
/// in place, exactly as the renderer's sidebar-owned UpkeepDialog does.
pub(crate) fn open_sidebar_effort_upkeep(
    s: &mut Shell,
    tx: &mut Tx,
    target: &Target,
    action: Upkeep,
) {
    if s.menu.as_ref() != Some(target)
        || sidebar_effort_upkeep_unavailable(s, target, action).is_some()
        || !s
            .nav
            .session(&target.host, &target.session)
            .is_some_and(|row| row.kind == SessionKind::Effort)
    {
        return;
    }
    let opener = if s.sidebar.drawer_open {
        "sidebar-toggle".to_owned()
    } else {
        target.key("session")
    };
    let origin = s.nav.selection.clone();
    s.menu = None;
    s.close_drawer(tx);
    open_upkeep_preview(s, tx, target, action, &opener);
    s.dashboard.upkeep_sidebar_origin = Some(origin);
}

fn open_upkeep(s: &mut Shell, tx: &mut Tx, target: &Target, action: Upkeep, opener: &str) {
    if target.worker.is_some()
        || upkeep_unavailable(s, target, action).is_some()
        || s.nav.open_target() != Some(target)
    {
        return;
    }
    open_upkeep_preview(s, tx, target, action, opener);
}

fn open_upkeep_preview(s: &mut Shell, tx: &mut Tx, target: &Target, action: Upkeep, opener: &str) {
    let read = s.dashboard.open_upkeep(target, action);
    s.dashboard.upkeep_opener = Some(opener.to_owned());
    if read {
        s.read_preview(target);
    }
    tx.focus(dialog_key(target, action, "cancel"), false);
}

fn dialog_key(target: &Target, action: Upkeep, purpose: &str) -> String {
    target.key(&format!("{}-{purpose}", action.prefix()))
}

fn dialog_item(target: &Target, action: Upkeep, purpose: &str, id: &str) -> String {
    item_key(&format!("{}-{purpose}", action.prefix()), target, id)
}

pub(super) fn popup_shadow(p: &Palette) -> Shadow {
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
pub fn page(s: &Shell, target: &Target, session: &Session, window: f32, p: &Palette) -> El {
    let mut body = col()
        .w_full()
        .max_w(1152.0)
        .self_center()
        .px(24.0)
        .pt(24.0)
        .pb(48.0)
        .gap(32.0);
    let refreshing = s.adoption_refreshing(target);
    let intro = match session.kind {
        SessionKind::Effort => "Effort dashboard · Current work toward this outcome.",
        SessionKind::Plain if refreshing => "Registered as an effort. Refreshing the session list…",
        SessionKind::Plain => "Not an effort: Effort doesn't manage this Rex session.",
    };
    let mut head = section(
        target.key("dashboard-intro"),
        &session.name,
        Some(intro.into()),
        p,
    );
    if session.kind == SessionKind::Plain {
        let enabled = s.can_adopt_session(target);
        let selected = target.clone();
        head = head.child(
            row().px(16.0).child(
                small_button(
                    target.key("dashboard-make-effort"),
                    if refreshing {
                        "Registered · refreshing…"
                    } else {
                        "Make this an effort"
                    },
                    if refreshing {
                        "The owner confirmed registration; waiting for its session list to refresh."
                            .into()
                    } else {
                        format!(
                            "Register the exact Rex session {} on host {} as an effort.",
                            session.name, session.host
                        )
                    },
                    None,
                    p,
                )
                .aria_disabled(!enabled)
                .focusable(enabled)
                .press_on_return()
                .opacity(if enabled { 1.0 } else { 0.64 })
                .on_press(move |s: &mut Shell| s.adopt_session(selected.clone())),
            ),
        );
    }
    if let Some(why) = s.nav.stale_reason(&session.host)
        && s.dashboard.home(target).is_some()
    {
        // `LoadError` over the last Board when its host stops answering (EFT-277, EFT-373).
        let title = format!("Showing the last Board of {}", session.name);
        body = body.child(
            crate::components::load_error(target.key("dashboard-away"), title, why, None, p)
                .mx(16.0),
        );
    }
    if session.kind == SessionKind::Effort
        && let Some(why) = s.burst_profiles_problem(target)
    {
        let again = target.clone();
        let retry = small_button(
            target.key("dashboard-burst-retry"),
            "Retry",
            format!(
                "Read the burst profiles of {} on host {} again.",
                session.name, session.host
            ),
            None,
            p,
        )
        .on_press(move |s: &mut Shell, _: &mut Tx| s.retry_burst_profiles(&again));
        body = body.child(
            crate::components::load_error(
                target.key("dashboard-burst-unavailable"),
                "Burst is unavailable".into(),
                why.into(),
                Some(retry),
                p,
            )
            .mx(16.0),
        );
    }
    let listing = s.dashboard.listing(target);
    if let Some(project) = listing.filter(|l| l.project.is_some()) {
        // `SettingsRow`: the project's name, then a way to its page, which Rune does not have yet.
        let name = project.project_name.as_deref().unwrap_or("Project");
        head = head.child(
            row()
                .key(target.key("dashboard-project"))
                .role("group")
                .label(name.to_owned())
                .px(16.0)
                .py(12.0)
                .gap(16.0)
                .center_y()
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(2.0)
                        .child(text(name.to_owned()).font(SM_MEDIUM).color(p.fg).truncate())
                        .child(
                            text("Shared context folders and burst profiles")
                                .font(XS)
                                .color(p.muted)
                                .truncate(),
                        ),
                )
                .child(
                    small_button(
                        target.key("dashboard-project-open"),
                        "Project dashboard",
                        format!("Opens the {name} project's dashboard. {UNAVAILABLE}"),
                        None,
                        p,
                    )
                    .aria_disabled(true)
                    .opacity(0.64),
                ),
        );
    }
    let home = s.dashboard.home(target);
    let lead = home.and_then(|h| lead(h));
    if let Some(task) = lead.map(|(_, d)| &d.task).filter(|t| !t.is_empty()) {
        head = head.child(
            text(task.clone())
                .key(target.key("dashboard-task"))
                .font(SM)
                .color(p.fg)
                .wrap()
                .px(16.0)
                .py(12.0),
        );
    }
    body = body.child(head);
    if let Some(recovery) = super::checkout_actions::recovery(s, target, p) {
        body = body.child(recovery);
    }
    match home {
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
            let last = listing.and_then(|l| l.last_activity.as_deref());
            body = body.child(metrics(
                target,
                home,
                last,
                session.kind,
                away(s, &target.host),
                window,
                p,
            ));
            if let Some((host, at)) = &home.observed {
                let place = if host == "local" { "this Mac" } else { host };
                body = body.child(
                    text(format!("Board observed on {place} {}", ago(Some(at))))
                        .key(target.key("dashboard-observed"))
                        .font(XS)
                        .color(p.muted)
                        .px(16.0),
                );
            }
            body = body.child(needs_you(target, home, p));
            body = body.children(unread_reports(s, target, session, p));
            body = body.child(blocks(s, target, home, p));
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

/// Its host stopped answering: what the dashboard shows is the last Board it sent.
pub(super) fn away(s: &Shell, host: &str) -> bool {
    s.nav.away(host)
}

/// The effort's lead and what the Board says of it.
fn lead(home: &super::home::Home) -> Option<(&crate::model::Worker, &super::home::Detail)> {
    let id = home.orchestrator.as_ref()?;
    Some((
        home.blocks.iter().find(|b| &b.id == id)?,
        home.details.get(id)?,
    ))
}

/// `EffortViewToggle`: Dashboard, current, and Orchestrator, which opens the lead's chat. Only an
/// effort with a lead that is not its project's lead has the tabs.
pub fn view_toggle(s: &Shell, target: &Target, p: &Palette) -> Option<El> {
    let home = s.dashboard.home(target)?;
    if s.dashboard.listing(target).is_some_and(|l| l.project_lead) {
        return None;
    }
    let (orchestrator, _) = lead(home)?;
    let status = home.status(orchestrator);
    let item = |key: String, label: &str| {
        row()
            .key(key)
            .role("button")
            .label(label.to_owned())
            .focusable(true)
            .press_on_return()
            .focus_ring(2.0, -2.0, p.ring)
            .h(32.0)
            .px(7.0)
            .gap(8.0)
            .center_y()
            .radius(8.0)
            .hover_fill(p.accent)
            .child(
                text(label.to_owned())
                    .font(SM_MEDIUM)
                    .color(p.fg)
                    .a11y_hidden(),
            )
    };
    let open = crate::model::Target::worker(&target.host, &target.session, &orchestrator.id);
    let mut lead = item(target.key("dashboard-tab-orchestrator"), "Orchestrator")
        .description(format!(
            "Opens {}'s chat (worker {}) in {} on host {}.",
            orchestrator.name, orchestrator.id, target.session, target.host
        ))
        .on_press(move |s: &mut Shell, tx: &mut Tx| s.open(open.clone(), tx));
    if status != Status::Idle {
        lead = lead
            .label(format!("Orchestrator, {}", status.label()))
            .child(status_dot(status, p));
    }
    Some(
        row()
            .key(target.key("dashboard-tabs"))
            .role("group")
            .label("Effort page")
            .gap(2.0)
            .child(
                item(target.key("dashboard-tab-dashboard"), "Dashboard")
                    .current(Current::Page)
                    .description(format!(
                        "The dashboard for {} on host {}, currently shown.",
                        target.session, target.host
                    ))
                    // `onValueChange` ignores the shown tab.
                    .on_press(|_: &mut Shell, _: &mut Tx| {})
                    .fill(p.input.alpha(p.input.a * 0.64)),
            )
            .child(lead),
    )
}

/// `InboxSection`: asks and merge decisions, asks first, each with its block's chat a press away.
/// Replies, choices and the merge buttons are the Inbox's, not here yet.
fn needs_you(target: &Target, home: &super::home::Home, p: &Palette) -> El {
    let count = home.needs.iter().filter(|n| n.actionable).count();
    let out = section(target.key("dashboard-needs-you"), "Needs you", None, p)
        .label(format!("Needs you, {count}"));
    if home.needs.is_empty() {
        return out.child(group(
            vec![
                text("Nothing needs you.")
                    .font(SM)
                    .color(p.muted)
                    .px(16.0)
                    .py(12.0),
            ],
            p,
        ));
    }
    let mut items = Vec::new();
    for need in &home.needs {
        let mut title = row().gap(8.0).center_y().child(
            text(need.title.clone())
                .font(SM_MEDIUM)
                .color(p.fg)
                .shrink()
                .truncate(),
        );
        if let Some(worker) = need
            .block
            .as_ref()
            .and_then(|block| home.blocks.iter().find(|worker| &worker.id == block))
        {
            let open = crate::model::Target::worker(&target.host, &target.session, &worker.id);
            title = title.child(
                text("Open chat")
                    .key(item_key("needs-you-open", target, &need.id))
                    .role("link")
                    .label(format!("Open chat for {}", need.title))
                    .description(format!(
                        "Open {}'s chat (worker {}) in {} on host {} to review {}.",
                        worker.name, worker.id, target.session, target.host, need.title
                    ))
                    .focusable(true)
                    .press_on_return()
                    .focus_ring(2.0, -2.0, p.ring)
                    .font(XS)
                    .color(p.muted)
                    .on_press(move |s: &mut Shell, tx: &mut Tx| s.open(open.clone(), tx)),
            );
        }
        items.push(
            col()
                .key(item_key("needs-you-item", target, &need.id))
                .role("group")
                .label(need.title.clone())
                .description(need.text.clone())
                .px(16.0)
                .py(12.0)
                .gap(8.0)
                .child(title)
                .child(
                    text(need.text.clone())
                        .font(XS)
                        .color(p.muted)
                        .wrap()
                        .a11y_hidden(),
                ),
        );
    }
    out.child(group(items, p))
}

/// `InboxSection` with `reports`: the completion reports not read on this Mac, each with the
/// Inbox's actions and its verdict. A verdict left unconfirmed shows here too once its report is
/// gone. Nothing to judge draws no section.
fn unread_reports(s: &Shell, target: &Target, session: &Session, p: &Palette) -> Option<El> {
    let reports: Vec<_> = session
        .inbox
        .iter()
        .filter(|item| item.kind == InboxKind::Done && !s.operator.is_read(session, item))
        .collect();
    let rows: Vec<_> = crate::work_review::orphans(s, session, &reports, Place::Dashboard, p)
        .into_iter()
        .map(|row| row.pb(6.0))
        .chain(
            reports
                .iter()
                .map(|item| crate::view::inbox_item(s, session, item, Place::Dashboard, p)),
        )
        .collect();
    if rows.is_empty() {
        return None;
    }
    Some(
        section(
            target.key("dashboard-unread-reports"),
            "Unread reports",
            None,
            p,
        )
        .label(format!("Unread reports, {}", reports.len()))
        .child(group(rows, p)),
    )
}

/// `SettingsGroup` (grouped, divided): `rounded-xl border border-border/60 bg-card/40`, each row
/// after the first under a `border-t border-border/50`.
fn group(rows: Vec<El>, p: &Palette) -> El {
    let mut card = col()
        .radius(12.0)
        // Rows are square (`rounded-none`): a hovered first or last row keeps the card's corners.
        .clip_rounded(12.0)
        .fill(p.card.alpha(0.4))
        .border(1.0, p.border.alpha(0.6))
        .border_layout();
    for (i, r) in rows.into_iter().enumerate() {
        card = card.child(if i == 0 {
            r
        } else {
            r.border_sides([1.0, 0.0, 0.0, 0.0], p.border.alpha(0.5))
        });
    }
    card
}

/// `CheckoutChip`: the checkout's folder name in mono, the branch where it differs, the block's
/// role there (`bg-muted/60 px-1 text-xs`, a helper's outlined), and its words for the row.
fn block_chip(
    home: &super::home::Home,
    d: &super::home::Detail,
    p: &Palette,
) -> Option<(El, String)> {
    let path = d.checkout.as_deref()?;
    let name = path
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or(path);
    // `blockChip`: the checkout's own branch, else the one the Board saw the block on.
    let branch = home
        .checkouts
        .iter()
        .flatten()
        .find(|c| c.path == path)
        .and_then(|c| c.branch.clone())
        .or_else(|| d.branch.clone());
    let role = d.checkout_role.as_deref();
    let words = [Some(name), branch.as_deref(), role]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" · ");
    let mut chip = row()
        .min_w(0.0)
        .shrink()
        .px(4.0)
        .gap(4.0)
        .center_y()
        .radius(4.0)
        .child(icon(&theme::FOLDER_GIT_2, 12.0).color(p.muted))
        .child(
            text(name.to_owned())
                .font(XS.family(rune::tok::Family::Mono))
                .color(p.muted)
                .truncate(),
        );
    if let Some(b) = branch.as_deref().filter(|b| *b != name) {
        chip = chip.child(
            text(b.to_owned())
                .font(XS)
                .color(p.muted.alpha(0.8))
                .truncate(),
        );
    }
    if let Some(r) = role {
        chip = chip.child(text(r.to_owned()).font(XS).color(p.muted));
    }
    let chip = if role == Some("helper") {
        chip.border(1.0, p.border)
    } else {
        chip.fill(p.muted_surface.alpha(p.muted_surface.a * 0.6))
    };
    Some((chip.a11y_hidden(), format!("Checkout {words}")))
}

/// `BlocksSection`: the orchestrator, then every burst nested under whoever started it (13rem
/// name, 6.5rem state, then what it is doing). A row opens its chat.
fn blocks(s: &Shell, target: &Target, home: &super::home::Home, p: &Palette) -> El {
    let out = section(
        target.key("dashboard-blocks"),
        "Blocks",
        Some("The orchestrator and every burst, nested under whoever started it. A row opens its chat.".into()),
        p,
    );
    let rows = home.agent_rows();
    if rows.is_empty() {
        return out.child(group(
            vec![
                text("No orchestrator or bursts.")
                    .font(SM)
                    .color(p.muted)
                    .px(16.0)
                    .py(12.0),
            ],
            p,
        ));
    }
    let mut cards = Vec::new();
    for (block, depth) in rows {
        let status = home.status(block);
        let detail = home.details.get(&block.id).cloned().unwrap_or_default();
        // `statusLine`
        let now = match &detail.unfinished {
            Some(u) if status == Status::Unfinished => format!("Unfinished: {u}"),
            _ if block.state == "blocked" && status != Status::NeedsYou => detail.task.clone(),
            _ if !detail.now.is_empty() => detail.now.clone(),
            _ => detail.task.clone(),
        };
        let tone = match status {
            Status::Working => p.info,
            Status::NeedsYou | Status::Unfinished => p.warning_fg,
            Status::Done | Status::Accepted => p.success_fg,
            _ => p.muted,
        };
        let open = crate::model::Target::worker(&target.host, &target.session, &block.id);
        let chip = block_chip(home, &detail, p);
        let now = if now.is_empty() { None } else { Some(now) };
        let mut description = format!(
            "{}. {}",
            status.label(),
            now.as_deref().unwrap_or("Nothing reported.")
        );
        if let Some((_, words)) = &chip {
            if !description.ends_with('.') {
                description.push('.');
            }
            description = format!("{description} {words}");
        }
        if !description.ends_with('.') {
            description.push('.');
        }
        description.push_str(&format!(
            " Open {}'s chat (worker {}) in {} on host {}.",
            block.name, block.id, target.session, target.host
        ));
        // The harness it runs, as the sidebar marks it; one whose harness is unknown keeps its
        // role's icon (`ROLE_ICON`).
        let mark = match &detail.harness {
            Some(h) => crate::view::harness_mark(h, 16.0, p),
            None => icon(
                match block.role.as_deref() {
                    Some("orchestrator") => &theme::BOT,
                    Some("shell") => &theme::TERMINAL,
                    _ => &theme::ZAP,
                },
                16.0,
            )
            .color(p.muted),
        };
        let mut doing = col().grow(1.0).min_w(0.0).gap(2.0).child(
            text(now.unwrap_or_else(|| "—".into()))
                .font(XS)
                .color(if status == Status::Unfinished {
                    p.warning_fg
                } else {
                    p.fg.alpha(0.8)
                })
                .truncate()
                .a11y_hidden(),
        );
        if let Some((chip, _)) = chip {
            doing = doing.child(row().min_w(0.0).child(chip));
        }
        let rex = if p.dark {
            rune::Color::WHITE
        } else {
            rune::Color::BLACK
        };
        cards.push(
            row()
                .hover_fill(p.accent)
                .pr(16.0)
                .gap(16.0)
                .center_y()
                .child(
                    row()
                        .key(item_key("dashboard-block", target, &block.id))
                        .role("button")
                        .label(block.name.clone())
                        .description(description)
                        .focusable(true)
                        .press_on_return()
                        .focus_ring(2.0, -2.0, p.ring)
                        .on_press(move |s: &mut Shell, tx: &mut Tx| s.open(open.clone(), tx))
                        .grow(1.0)
                        .min_w(0.0)
                        .pl(16.0)
                        .py(8.0)
                        .gap(16.0)
                        .center_y()
                        .child(
                            row()
                                .w(208.0)
                                .pl(depth as f32 * 16.0)
                                .gap(8.0)
                                .center_y()
                                .child(mark.a11y_hidden())
                                .child(
                                    text(block.name.clone())
                                        .font(SM_MEDIUM)
                                        .color(p.fg)
                                        .truncate()
                                        .a11y_hidden(),
                                ),
                        )
                        .child(
                            row().w(104.0).child(
                                text(status.label())
                                    .font(XS_MEDIUM)
                                    .color(tone)
                                    .a11y_hidden(),
                            ),
                        )
                        .child(doing),
                )
                // `OpenInRexButton` (`size="icon-xs" variant="ghost-muted"`, `RexIcon` at `size-4`).
                .child(crate::worker_actions::open_rex::control(
                    s,
                    Some(Target::worker(&target.host, &target.session, &block.id)),
                    row()
                        .key(item_key("dashboard-block-rex", target, &block.id))
                        .role("button")
                        .label(format!("Open {} in Rex", block.name))
                        .aria_disabled(true)
                        .size(24.0, 24.0)
                        .center()
                        .radius(8.0)
                        .child(icon(&theme::REX, 16.0).color(rex).a11y_hidden()),
                    format!(
                        "Opens {}'s Rex block in {} on host {}.",
                        block.name, home.name, target.host
                    ),
                    item_key("dashboard-block-rex", target, &block.id),
                    false,
                    p,
                )),
        );
    }
    out.child(group(cards, p))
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
            } => fold_row(
                target,
                r,
                parent_key,
                lanes
                    .iter()
                    .find(|lane| lane.key.as_str() == parent_key.as_str()),
                *count,
                *open,
                p,
            ),
            RowKind::Lane(l) => lane_row(s, target, r, l, &lanes, down, p),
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
    parent: Option<&Lane>,
    count: usize,
    open: bool,
    p: &Palette,
) -> El {
    let toggle = parent_key.to_owned();
    let (noun, reason) = if count == 1 {
        (
            "checkout",
            "Its PR is merged or closed and nobody works in it.",
        )
    } else {
        (
            "checkouts",
            "Their PRs are merged or closed and nobody works in them.",
        )
    };
    let lane = parent.map_or_else(
        || "the parent checkout".to_owned(),
        |lane| format!("checkout {} on host {}", lane.name, lane.host),
    );
    let scope = format!(
        "{lane} in the dashboard for {} on host {}",
        target.session, target.host
    );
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
                    format!("Fold the {count} finished {noun} under {scope} again.")
                } else {
                    format!("Show the {count} finished {noun} under {scope}. {reason}")
                })
                .expanded(open)
                .focusable(true)
                .press_on_return()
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
                .child(
                    icon(
                        if open {
                            &theme::CHEVRON_DOWN
                        } else {
                            &theme::CHEVRON_RIGHT
                        },
                        14.0,
                    )
                    .color(p.muted),
                )
                .child(
                    text(format!(
                        "{count} finished {noun}{}",
                        if open { " · fold" } else { "" }
                    ))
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
    s: &Shell,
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
        col()
            .w(176.0)
            .min_w(0.0)
            .child(super::checkout_actions::trigger(s, target, l, name, p))
            .child(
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
            let unavailable = away(s, &a.host);
            let control = row()
                .key(item_key("checkout-agent", &agent, &id))
                .role("button")
                .label(a.name.clone())
                .description(format!(
                    "{} of {} on host {}, {part} in {}: {}. {}",
                    a.name,
                    a.effort,
                    a.host,
                    l.name,
                    a.state.label(),
                    if unavailable {
                        "The host is unavailable."
                    } else {
                        "Open this agent’s chat."
                    }
                ))
                .focusable(true)
                .focus_ring(2.0, -2.0, p.ring)
                .min_h(24.0)
                .px(2.0)
                .gap(4.0)
                .center_y()
                .radius(4.0)
                .hover_fill(p.accent)
                .child(text(mark).font(XS).color(tone).a11y_hidden())
                .child(
                    text(a.name.clone())
                        .font(XS)
                        .color(p.fg.alpha(0.85))
                        .truncate()
                        .max_w(128.0),
                )
                .child(
                    text(a.state.label())
                        .font(if a.state == AgentState::NeedsYou {
                            XS_MEDIUM
                        } else {
                            XS
                        })
                        .color(if a.state == AgentState::NeedsYou {
                            p.warning_fg
                        } else {
                            p.muted
                        }),
                );
            dots = dots.child(if unavailable {
                control.aria_disabled(true)
            } else {
                control.on_press(move |s: &mut Shell, tx: &mut Tx| s.open(agent.clone(), tx))
            });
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
/// disk, and the confirmation it binds. Confirm's description names exactly what it sends, or why
/// the preview confirms nothing now; what came of it is this dialog's effort's alone.
pub fn archive_dialog(s: &Shell, p: &Palette, height: f32) -> Option<El> {
    if let Some(batch) = super::retire_batch::dialog(s, p) {
        return Some(batch);
    }
    let (target, preview) = s.dashboard.archive.as_ref()?;
    if target.worker.is_some() {
        return s
            .dashboard
            .exact_close
            .as_ref()
            .filter(|close| &close.target == target)
            .map(|close| exact_worker_close_dialog(s, close, p));
    }
    let action = s.dashboard.upkeep_action;
    let action_title = action.label();
    let opener = s
        .dashboard
        .upkeep_opener
        .clone()
        .unwrap_or_else(|| target.key("dashboard-more"));
    let sidebar_origin = s.dashboard.upkeep_sidebar_origin.as_ref();
    let close_to = opener.clone();
    let frame = col()
        .key(dialog_key(target, action, "dialog"))
        .role("dialog")
        .label(action_title)
        .description(format!(
            "{} for the {} effort on host {}.",
            action_title, target.session, target.host
        ))
        .modal_tx(true, move |s: &mut Shell, tx: &mut Tx| {
            s.dashboard.archive = None;
            s.dashboard.upkeep_sidebar_origin = None;
            tx.focus(close_to.clone(), false);
        })
        .w(512.0)
        .max_w_frac(0.9)
        .min_h(0.0)
        // DialogViewport's 16pt top and bottom padding bounds even the longest preview.
        .max_h((height - 32.0).max(0.0))
        .radius(16.0)
        // The footer's fill follows the popup's rounded corners (`sm:rounded-b-[…]`).
        .clip_rounded(16.0)
        // `dialog-glass`: --background at --glass-opacity over blur(--glass-blur) saturate.
        .backdrop_blur(rune::BackdropBlur::new(12.0).saturate(1.14))
        .fill(p.bg.alpha(0.8))
        .border(1.0, p.popover_border)
        .border_layout()
        .box_shadow(popup_shadow(p));
    // DialogHeader's gap-2, text-xl/leading-snug, then its 12pt bottom padding plus
    // DialogPanel's 4pt top padding. The footer contributes its real 1pt top border.
    let header = col().px(24.0).pt(24.0).pb(12.0).gap(8.0).shrink_by(0.0)
        .child(text(action_title).key(dialog_key(target,action,"title")).role("heading")
            .font(rune::tok::TextStyle::new(20.0, 600.0).lh(27.5)).color(p.fg))
        .child(
            text(match action { Upkeep::Archive => "Write the final handoff, keep every block's chat in the archive and kill the Rex session (if it is still there). This ends every block in it and is not undone. The effort moves to Archived in the sidebar, its chats still readable. Its worktrees, branches and config file stay on disk, listed below.", Upkeep::Sweep => "Clear finished work: retire done blocks, remove merged worktrees and branches, update checkouts.", Upkeep::Retire => "Close blocks that are done.", Upkeep::Doctor => "What is broken in this effort." })
                .key(dialog_key(target,action,"description")).font(SM).color(p.muted).wrap(),
        );
    let frame = frame.child(header);
    let mut panel = col().px(24.0).pt(4.0).pb(24.0).gap(16.0);
    let preview_body = |panel| {
        col()
            .key(dialog_key(target, action, "body"))
            .role("region")
            .label(format!("{action_title} preview"))
            .description(format!(
                "Scroll to review the {action_title} details for {} on host {}.",
                target.session, target.host
            ))
            // Rune's base flex items do not shrink. Only the scroll viewport yields height.
            .shrink()
            .min_h(0.0)
            .scroll(ScrollSpec::default())
            .child(panel)
    };
    let request = match sidebar_origin {
        Some(origin) if origin == &s.nav.selection => s.dashboard.archive_request(target),
        Some(_) => Some(Err(archive::Refusal::OtherEffort)),
        None => s
            .nav
            .open_target()
            .and_then(|t| s.dashboard.archive_request(t)),
    };
    let d = &s.dashboard;
    // Only this effort's own Archive: another effort's answer never shows here.
    let none = super::Apply::default();
    let a = d.applied(target).unwrap_or(&none);
    if let Some(failure) = &a.failure {
        panel = panel.child(
            text(failure.clone())
                .key(dialog_key(target, action, "failure"))
                .role("alert")
                .font(SM)
                .color(p.error_fg)
                .wrap(),
        );
    }
    if !a.outcomes.is_empty() {
        let mut list = col()
            .key(dialog_key(target, action, "outcomes"))
            .role("list")
            .label("Cleanup results")
            .gap(4.0);
        for (i, o) in a.outcomes.iter().enumerate() {
            list = list.child(
                text(o.clone())
                    .key(dialog_item(target, action, "outcome", &i.to_string()))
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
    let mut plan_count = 0;
    match preview {
        None => {
            panel = panel.child(match &s.dashboard.archive_error {
                Some(code) => text(format!("The preview could not be read ({code})."))
                    .key(dialog_key(target, action, "error"))
                    .role("alert")
                    .font(SM)
                    .color(p.error_fg)
                    .wrap(),
                None => text(if action == Upkeep::Doctor {
                    "Checking…"
                } else {
                    "Looking for what it would do…"
                })
                .font(SM)
                .color(p.muted),
            });
        }
        Some(preview) => {
            if action == Upkeep::Doctor {
                let mut problems = col()
                    .key(dialog_key(target, action, "problems"))
                    .role("list")
                    .label("Diagnosis problems")
                    .gap(4.0)
                    .px(12.0)
                    .py(8.0)
                    .radius(8.0)
                    .fill(p.muted_surface);
                if preview.lines.is_empty() {
                    problems = col()
                        .key(dialog_key(target, action, "problems"))
                        .child(text("Nothing is broken.").font(SM).color(p.muted));
                }
                for (i, problem) in preview.lines.iter().enumerate() {
                    problems = problems.child(
                        text(problem.clone())
                            .key(dialog_item(target, action, "problem", &i.to_string()))
                            .font(rune::tok::TextStyle::new(12.0, 400.0).lh(16.0).mono())
                            .color(p.fg)
                            .wrap(),
                    );
                }
                let close_to = opener.clone();
                let close = move |s: &mut Shell, tx: &mut Tx| {
                    s.dashboard.archive = None;
                    tx.focus(close_to.clone(), false);
                };
                let buttons = footer(
                    p,
                    row().justify_end().child(
                        small_dialog_button(
                            dialog_key(target, action, "cancel"),
                            "Close",
                            "Close this read-only diagnosis.",
                            p,
                        )
                        .on_press(close.clone()),
                    ),
                )
                .key(dialog_key(target, action, "footer"))
                .shrink_by(0.0);
                let x = close_x(target, action, "Close the diagnosis.", p).on_press(close);
                return Some(overlay(
                    frame
                        .child(preview_body(panel.child(problems)))
                        .child(buttons)
                        .child(x),
                    action,
                    p,
                ));
            }
            if matches!(action, Upkeep::Sweep | Upkeep::Retire) {
                let (plans, count) = upkeep_plan_view(s, target, action, preview, p);
                plan_count = count;
                panel = panel.child(plans);
            } else {
                let (steps, kept) = preview.sentences();
                let mut does = col()
                    .key(dialog_key(target, action, "steps"))
                    .role("list")
                    .label(format!("What {action_title} does"))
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
                                    .key(dialog_item(target, action, "step", &i.to_string()))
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
                        .key(dialog_key(target, action, "kept"))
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
                                .key(dialog_item(target, action, "kept-item", &i.to_string()))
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
                        .children((action == Upkeep::Archive).then(|| text("Archive leaves these in place. Sweep first to remove merged worktrees and branches.").font(XS).color(p.muted).wrap()))
                        .child(left),
                );
                }
            }
        }
    }
    let live = d.live;
    // Fixture mode has no engine: Confirm only says what it would send.
    let suffix = if live { "" } else { UNAVAILABLE };
    let sending = a.id.is_some();
    let checkout_unsettled = super::checkout_actions::unsettled(s, target);
    let unavailable = if sidebar_origin.is_some() {
        sidebar_effort_upkeep_unavailable(s, target, action)
    } else {
        upkeep_unavailable(s, target, action)
    };
    let ready = live
        && !sending
        && checkout_unsettled.is_none()
        && (!matches!(action, Upkeep::Sweep | Upkeep::Retire) || plan_count > 0)
        && unavailable.is_none()
        && matches!(request, Some(Ok(_)));
    let confirm_note = match &request {
        _ if sidebar_origin.is_some() && unavailable.is_some() && !sending => {
            format!("{} Nothing is sent.", unavailable.unwrap_or_default())
        }
        _ if sending && a.failure.is_none() => format!(
            "{} {} on host {}: waiting for the engine. Nothing else is sent.",
            action.busy(),
            target.session,
            target.host
        ),
        _ if sending => {
            format!("The last {action_title} reply was lost. Dismiss it before confirming again.")
        }
        _ if checkout_unsettled.is_some() => checkout_unsettled.unwrap().to_owned(),
        Some(Ok(params)) if live => format!(
            "{} {} on host {}: sends upkeep.apply once, with only the {} resource{} this preview listed.",
            if action == Upkeep::Archive {
                "Archives"
            } else {
                action_title
            },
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
    let confirm_label = if sending {
        action.busy().to_owned()
    } else if action == Upkeep::Sweep && plan_count > 0 {
        format!("Sweep {plan_count}")
    } else {
        action_title.to_owned()
    };
    // A plan with nothing to do already says so; only a plan with work it cannot apply is an alert.
    let nothing = plan_count == 0 && matches!(action, Upkeep::Sweep | Upkeep::Retire);
    if let Some(Err(refusal)) = request.as_ref().filter(|r| match r {
        Err(archive::Refusal::Reading) => false,
        Err(archive::Refusal::Empty) => !nothing,
        _ => true,
    }) {
        panel = panel.child(
            text(refusal.text())
                .key(dialog_key(target, action, "stale"))
                .role("alert")
                .font(SM)
                .color(p.error_fg)
                .wrap(),
        );
    }
    let cancel_to = opener.clone();
    let cancel = move |s: &mut Shell, tx: &mut Tx| {
        s.dashboard.archive = None;
        s.dashboard.upkeep_sidebar_origin = None;
        tx.focus(cancel_to.clone(), false);
    };
    let footer = footer(
        p,
        row()
            .justify_end()
            .gap(8.0)
            .child(
                row()
                    .key(dialog_key(target, action, "cancel"))
                    .role("button")
                    .press_on_return()
                    .label(if action == Upkeep::Doctor {
                        "Close"
                    } else {
                        "Cancel"
                    })
                    .description("Closes the preview. Nothing changes.")
                    .focusable(true)
                    .focus_ring(2.0, -2.0, p.ring)
                    .on_press(cancel.clone())
                    .h(32.0)
                    .px(12.0)
                    .center_y()
                    .radius(8.0)
                    .hover_fill(p.accent)
                    .child(
                        text(if action == Upkeep::Doctor {
                            "Close"
                        } else {
                            "Cancel"
                        })
                        .font(SM_MEDIUM)
                        .color(p.fg),
                    ),
            )
            .children((sending && a.failure.is_some()).then(|| {
                small_dialog_button(
                    dialog_key(target, action, "dismiss"),
                    "Dismiss",
                    "Forget the lost reply and read the preview again. Sends nothing.",
                    p,
                )
                .on_press({
                    let own = target.clone();
                    move |s: &mut Shell, _: &mut Tx| s.dismiss_upkeep(&own, action)
                })
            }))
            .children((action != Upkeep::Doctor).then(|| {
                let shown = target.clone();
                let button = row()
                    .key(dialog_key(target, action, "confirm"))
                    .role("button")
                    .press_on_return()
                    .label(confirm_label.clone())
                    .description(confirm_note)
                    .focusable(true)
                    .focus_ring(2.0, -2.0, p.ring)
                    .h(32.0)
                    .px(12.0)
                    .center_y()
                    .radius(8.0)
                    .fill(if action == Upkeep::Archive {
                        p.destructive
                    } else {
                        p.fg
                    })
                    .child(text(confirm_label.clone()).font(SM_MEDIUM).color(
                        if action == Upkeep::Archive {
                            rune::Color::WHITE
                        } else {
                            p.bg
                        },
                    ));
                if ready {
                    button
                        .on_press(move |s: &mut Shell, _: &mut Tx| s.confirm_upkeep(&shown, action))
                } else {
                    button.aria_disabled(true).opacity(0.64)
                }
            })),
    )
    .key(dialog_key(target, action, "footer"))
    .shrink_by(0.0);
    let close = close_x(
        target,
        action,
        "Closes the preview, as Cancel does. Nothing changes.",
        p,
    )
    .on_press(cancel);
    Some(overlay(
        frame.child(preview_body(panel)).child(footer).child(close),
        action,
        p,
    ))
}

/// `CloseBlocksDialog` for a single exact worker. The owner preview supplies the one resource
/// for Confirm, while the displayed recipient and verb stay bound to the opening Board.
fn exact_worker_close_dialog(
    s: &Shell,
    close: &crate::worker_actions::CloseTarget,
    p: &Palette,
) -> El {
    let target = &close.target;
    let action = Upkeep::Retire;
    let title = format!("{} {}?", close.verb, close.name);
    let scope = format!(
        "{} ({}, {}) in {} on host {}",
        close.name,
        close.role,
        target.worker.as_deref().unwrap_or_default(),
        target.session,
        target.host
    );
    let description = "Closes the Rex block, ending what runs there. Its chat or screen stays readable under Archived; worktrees and branches stay for sweep.";
    let none = super::Apply::default();
    let apply = s.dashboard.applied(target).unwrap_or(&none);
    let unsettled = apply.id.is_some();
    let closing = unsettled && apply.failure.is_none();
    let request = s.dashboard.archive_request(target);
    let unavailable = upkeep_unavailable(s, target, action);
    let ready =
        s.dashboard.live && !unsettled && unavailable.is_none() && matches!(request, Some(Ok(_)));
    let dispositional_lines = if matches!(
        &request,
        Some(Err(
            super::archive::Refusal::Empty | super::archive::Refusal::InvalidResource
        ))
    ) {
        s.dashboard
            .archive
            .as_ref()
            .and_then(|(_, preview)| preview.as_ref())
            .map(|preview| preview.lines.as_slice())
            .unwrap_or_default()
    } else {
        &[]
    };
    let reason = if closing {
        "Waiting for the owner’s exact-block result. Nothing else is sent."
    } else if unsettled {
        "Inspect and dismiss the earlier uncertain reply before confirming again."
    } else if let Some(why) = unavailable {
        why
    } else {
        match &request {
            Some(Ok(_)) => "Sends the confirmed exact owner resource once.",
            Some(Err(why)) => why.text(),
            None => "Reading the exact owner preview.",
        }
    };
    let own = target.clone();
    let opener = s
        .dashboard
        .upkeep_opener
        .clone()
        .unwrap_or_else(|| target.key("worker"));
    let cancel = move |s: &mut Shell, tx: &mut Tx| {
        if s.dashboard
            .archive
            .as_ref()
            .is_some_and(|(target, _)| target == &own)
            && !s
                .dashboard
                .applied(&own)
                .is_some_and(|entry| entry.id.is_some() && entry.failure.is_none())
        {
            s.dashboard.dismiss_worker_close();
            tx.focus(opener.clone(), false);
        }
    };
    let header = col()
        .padding(24.0)
        .gap(8.0)
        .child(
            text(title.clone())
                .key(dialog_key(target, action, "title"))
                .role("heading")
                .font(rune::tok::TextStyle::new(20.0, 600.0).lh(27.5))
                .color(p.fg)
                .wrap(),
        )
        .child(
            text(description)
                .key(dialog_key(target, action, "description"))
                .font(SM)
                .color(p.muted)
                .wrap(),
        );
    let mut frame = col()
        .key(dialog_key(target, action, "dialog"))
        .role("dialog")
        .label(title)
        .description(format!("Confirm {} for {scope}. {description}", close.verb))
        .modal_tx(true, cancel.clone())
        .w(512.0)
        .max_w_frac(0.9)
        .radius(16.0)
        .clip_rounded(16.0)
        .backdrop_blur(rune::BackdropBlur::new(12.0).saturate(1.14))
        .fill(p.bg.alpha(0.8))
        .border(1.0, p.popover_border)
        .border_layout()
        .box_shadow(popup_shadow(p))
        .child(header);
    let error = apply
        .failure
        .clone()
        .or_else(|| {
            s.dashboard
                .archive_error
                .as_ref()
                .map(|code| format!("The exact preview could not be read ({code})."))
        })
        .or_else(|| match request {
            Some(Err(why)) if why != super::archive::Refusal::Reading => {
                Some(why.text().to_owned())
            }
            _ => None,
        });
    if let Some(error) = error {
        frame = frame.child(
            text(error)
                .key(dialog_key(target, action, "failure"))
                .role("alert")
                .font(SM)
                .color(p.error_fg)
                .wrap()
                .px(24.0)
                .pb(12.0),
        );
    }
    for (index, line) in dispositional_lines.iter().enumerate() {
        frame = frame.child(
            text(line.clone())
                .key(dialog_item(
                    target,
                    action,
                    "preview-disposition",
                    &index.to_string(),
                ))
                .role("status")
                .font(SM)
                .color(p.warning_fg)
                .wrap()
                .px(24.0)
                .pb(8.0),
        );
    }
    for (index, outcome) in apply.outcomes.iter().enumerate() {
        frame = frame.child(
            text(outcome.clone())
                .key(dialog_item(target, action, "outcome", &index.to_string()))
                .font(SM)
                .color(p.warning_fg)
                .wrap()
                .px(24.0)
                .pb(8.0),
        );
    }
    let cancel_button = small_dialog_button(
        dialog_key(target, action, "cancel"),
        "Cancel",
        &format!(
            "Cancels the {} confirmation for {scope}. Nothing is sent.",
            close.verb
        ),
        p,
    );
    let cancel_button = if closing {
        cancel_button
            .aria_disabled(true)
            .focusable(false)
            .opacity(0.64)
    } else {
        cancel_button.on_press(cancel.clone()).autofocus()
    };
    let confirm_label = if closing { "Closing…" } else { close.verb };
    let help = if dispositional_lines.is_empty() {
        reason.to_owned()
    } else {
        format!("{reason} Owner preview: {}", dispositional_lines.join(" "))
    };
    let confirm = row()
        .key(dialog_key(target, action, "confirm"))
        .role("button")
        .label(confirm_label)
        .description(format!("{} {scope}. {help}", close.verb))
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .h(32.0)
        .px(12.0)
        .center_y()
        .radius(8.0)
        .fill(p.destructive)
        .child(
            text(confirm_label)
                .font(SM_MEDIUM)
                .color(rune::Color::WHITE),
        );
    let confirm = if ready {
        let own = target.clone();
        confirm.on_press(move |s: &mut Shell, _: &mut Tx| s.confirm_upkeep(&own, action))
    } else {
        confirm.aria_disabled(true).focusable(false).opacity(0.64)
    };
    let buttons = row().justify_end().gap(8.0).child(cancel_button)
        .children((unsettled && apply.failure.is_some()).then(|| {
            let own = target.clone();
            small_dialog_button(dialog_key(target, action, "dismiss"), "Dismiss", &format!("After inspecting the original Board and Archived, forget the uncertain {} reply for {scope}. Sends no close request.", close.verb), p)
                .on_press(move |s: &mut Shell, _: &mut Tx| s.dismiss_upkeep(&own, action))
        })).child(confirm);
    let x = close_x(
        target,
        action,
        &format!(
            "Closes the {} confirmation for {scope} when no close is in progress.",
            close.verb
        ),
        p,
    );
    let x = if closing {
        x.aria_disabled(true).focusable(false).opacity(0.64)
    } else {
        x.on_press(cancel)
    };
    overlay(
        frame
            .child(footer(p, buttons).key(dialog_key(target, action, "footer")))
            .child(x),
        action,
        p,
    )
}

/// `DialogFooter`: `border-t bg-muted/72 px-6 py-4`, its buttons at the end.
pub(super) fn footer(p: &Palette, buttons: El) -> El {
    buttons
        .px(24.0)
        .py(16.0)
        .fill(p.muted_surface.alpha(p.muted_surface.a * 0.72))
        .border_sides([1.0, 0.0, 0.0, 0.0], p.border)
        .border_layout()
}

/// `DialogPopup`'s close button: a ghost `size="icon"` (32 points) `XIcon` at `end-2 top-2`,
/// last in the focus order as the renderer places it.
fn close_x(target: &Target, action: Upkeep, about: &str, p: &Palette) -> El {
    row()
        .key(dialog_key(target, action, "dialog-close"))
        .role("button")
        .label("Close")
        .description(about)
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .pin(None, Some(8.0), Some(8.0), None)
        .size(32.0, 32.0)
        .center()
        .radius(8.0)
        .hover_fill(p.accent)
        .child(icon(&theme::X, 16.0).color(p.fg).a11y_hidden())
}

/// The renderer's titled plan sections; one interactive checkbox per authoritative skip group.
fn upkeep_plan_view(
    s: &Shell,
    target: &Target,
    action: Upkeep,
    preview: &super::archive::Preview,
    p: &Palette,
) -> (El, usize) {
    use super::plan::Kind;
    let sections = if action == Upkeep::Sweep {
        super::plan::for_preview(preview)
    } else {
        super::plan::sections(&preview.lines)
    };
    let mut container = col().gap(16.0);
    if sections.iter().all(|s| s.kind == Kind::Kept) {
        container = container.child(
            text(if action == Upkeep::Sweep || !sections.is_empty() {
                "Nothing to sweep."
            } else {
                "Nothing to retire."
            })
            .font(SM)
            .color(p.muted),
        );
    }
    let mut count = 0;
    let sending = s.dashboard.applied(target).is_some_and(|a| a.id.is_some());
    for section in sections {
        let mut list = col()
            .key(dialog_item(target, action, "plan", section.kind.key()))
            .role("list")
            .label(section.kind.label())
            .radius(8.0)
            .border(1.0, p.border.alpha(0.7))
            .border_layout()
            .clip_rounded(8.0);
        let title = row()
            .key(dialog_item(
                target,
                action,
                "plan-heading",
                section.kind.key(),
            ))
            .gap(6.0)
            .center_y()
            .child(text(section.kind.label()).font(XS_MEDIUM).color(p.muted))
            .child(
                text(section.items.len().to_string())
                    .font(XS_MEDIUM)
                    .color(p.muted),
            );
        for (index, item) in section.items.iter().enumerate() {
            let mut row_el = row().gap(12.0).px(12.0).py(6.0).center_y().min_h(32.0);
            let owner = item.owner.as_ref();
            let skipped = owner
                .and_then(|r| r.skip_key.as_ref())
                .is_some_and(|k| s.dashboard.upkeep_skip.contains(k));
            if section.kind != Kind::Kept && !skipped {
                count += 1;
            }
            let key = format!("{}:{index}", section.kind.key());
            if action == Upkeep::Sweep {
                let selected = owner.is_some() && !skipped;
                let mut mark = row()
                    .size(16.0, 16.0)
                    .radius(4.0)
                    .border(1.0, if selected { p.fg } else { p.input })
                    .center()
                    .fill(if selected {
                        p.fg
                    } else {
                        rune::Color::TRANSPARENT
                    })
                    .children(
                        selected.then(|| icon(&theme::CHECK, 12.0).color(p.bg).a11y_hidden()),
                    );
                mark = mark.a11y_hidden();
                row_el = row_el.child(mark);
                if let Some(resource) = owner {
                    let skip = resource.skip_key.clone().expect("Bound owner group");
                    let scope = target.clone();
                    row_el=row_el.key(dialog_item(target,action,"pick",&resource.id)).role("checkbox").label(format!("{}: {}",section.kind.label(),item.name))
                        .description(format!("{} for {} on host {}. Uncheck to leave the exact owner resource group {} alone. {}",resource.label,target.session,target.host,skip,item.title.as_deref().unwrap_or_default()))
                        .checked(selected).focusable(true).focus_ring(2.0,-2.0,p.ring).hover_fill(p.accent);
                    row_el = if sending {
                        row_el.aria_disabled(true)
                    } else {
                        row_el.on_press(move |s: &mut Shell, _: &mut Tx| {
                            if s.dashboard.upkeep_action == Upkeep::Sweep
                                && s.dashboard
                                    .archive
                                    .as_ref()
                                    .is_some_and(|(t, _)| t == &scope)
                                && !s.dashboard.applied(&scope).is_some_and(|a| a.id.is_some())
                                && !s.dashboard.upkeep_skip.remove(&skip)
                            {
                                s.dashboard.upkeep_skip.insert(skip.clone());
                            }
                        })
                    };
                } else {
                    row_el = row_el
                        .key(dialog_item(target, action, "plan-static", &key))
                        .role("checkbox")
                        .label(format!("{}: {}", section.kind.label(), item.name))
                        .description(format!(
                            "{} in {} on host {}. The owner supplied no selectable skip group. {}",
                            item.name,
                            target.session,
                            target.host,
                            item.title.as_deref().unwrap_or_default()
                        ))
                        .checked(false)
                        .aria_disabled(true);
                }
            } else {
                row_el = row_el
                    .key(dialog_item(target, action, "plan-row", &key))
                    .role("listitem")
                    .label(item.name.clone());
            }
            if let Some(title) = &item.title {
                row_el = row_el.help(title.clone());
            }
            let color = if section.kind == Kind::Kept || skipped {
                p.muted
            } else {
                p.fg
            };
            // `flex-wrap gap-x-3 wrap-anywhere`: a reason too long to sit beside the name goes under
            // it. The space is the name's margin, since a gap would also part the two lines.
            let name = text(item.name.clone())
                .font(SM_MEDIUM)
                .color(color)
                .wrap_anywhere()
                .shrink();
            let detail = item.detail.clone().map(|detail| {
                text(detail)
                    .font(XS)
                    .color(p.muted)
                    .wrap_anywhere()
                    .shrink()
            });
            row_el = row_el.child(
                row()
                    .flex_wrap()
                    .center_y()
                    .grow(1.0)
                    .min_w(0.0)
                    .child(if detail.is_some() {
                        name.mr(12.0)
                    } else {
                        name
                    })
                    .children(detail),
            );
            if index > 0 {
                list = list.child(
                    row()
                        .h(1.0)
                        .w_full()
                        .fill(p.border.alpha(0.6))
                        .a11y_hidden(),
                );
            }
            list = list.child(row_el);
        }
        container = container.child(col().gap(6.0).child(title).child(list));
    }
    (container, count)
}

/// `dialog-backdrop`: --background at 64 % (dark) over blur(4px), the popup centred on it.
pub(super) fn overlay(popup: El, action: Upkeep, p: &Palette) -> El {
    col()
        .key(format!("{}-overlay", action.prefix()))
        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .fill(p.bg.alpha(0.64))
        .backdrop_blur(rune::BackdropBlur::new(4.0))
        .center()
        .child(popup)
}

/// A ghost dialog button (`Button variant="ghost"`).
pub(super) fn small_dialog_button(key: String, label: &str, about: &str, p: &Palette) -> El {
    row()
        .key(key)
        .role("button")
        .label(label)
        .description(about)
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .h(32.0)
        .px(12.0)
        .center_y()
        .radius(8.0)
        .hover_fill(p.accent)
        .child(text(label.to_owned()).font(SM_MEDIUM).color(p.fg))
}

/// Success follows the owner operation as a scoped top-right toast, rather than retaining
/// the preview indefinitely. The result item IDs stay stable across the layout change.
pub fn success_toasts(s: &Shell, p: &Palette) -> Option<El> {
    let recovery = super::retire_batch::recovery_card(s, p);
    let mut checkout_cards = super::checkout_actions::success_cards(s, p);
    checkout_cards.extend(super::burst::success_cards(s, p));
    if recovery.is_none()
        && checkout_cards.is_empty()
        && !s.dashboard.successes.iter().any(|toast| toast.visible)
    {
        return None;
    }
    let reserved = checkout_cards.len().min(3);
    let mut stack = col()
        .key("upkeep-success-toasts")
        .pin(None, Some(85.0), Some(32.0), None)
        .w(360.0)
        .gap(8.0)
        .children(recovery)
        .children(checkout_cards.into_iter().take(3));
    for toast in s
        .dashboard
        .successes
        .iter()
        .rev()
        .filter(|t| t.visible)
        .take(3 - reserved)
    {
        let target = &toast.target;
        let action = toast.action;
        let scope = target.clone();
        let title = toast.close.as_ref().map_or_else(
            || format!("{} done", action.label()),
            |close| {
                format!(
                    "{} {}",
                    if close.verb == "Stop" {
                        "Stopped"
                    } else {
                        "Retired"
                    },
                    close.name
                )
            },
        );
        let description = toast.close.as_ref().map_or_else(
            || format!("{} for {} on host {}.", title, target.session, target.host),
            |close| {
                format!(
                    "{title} ({}, {}) in {} on host {}. Its chat stays readable under Archived.",
                    close.role,
                    target.worker.as_deref().unwrap_or_default(),
                    target.session,
                    target.host
                )
            },
        );
        let dismiss_description = toast.close.as_ref().map_or_else(
            || {
                format!(
                    "Dismiss the {} result for {} on host {}. Sends nothing.",
                    action.label(),
                    target.session,
                    target.host
                )
            },
            |close| {
                format!(
                    "Dismiss the {} result for {} ({}, {}) in {} on host {}. Sends nothing.",
                    close.verb,
                    close.name,
                    close.role,
                    target.worker.as_deref().unwrap_or_default(),
                    target.session,
                    target.host
                )
            },
        );
        let mut card = col()
            .key(dialog_key(target, action, "done"))
            .role("status")
            .label(title.clone())
            .description(description)
            .padding(14.0)
            .gap(2.0)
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
                    .child(icon(&theme::CIRCLE_CHECK, 16.0).color(p.success_fg))
                    .child(text(title).font(SM_MEDIUM).color(p.fg)),
            );
        if !s
            .nav
            .open_target()
            .is_some_and(|open| open.host == target.host && open.session == target.session)
        {
            card = card.child(
                text(format!("{} on host {}", target.session, target.host))
                    .font(XS)
                    .color(p.muted),
            );
        }
        for (i, line) in toast.lines.iter().enumerate() {
            card = card.child(
                text(line.clone())
                    .key(dialog_item(target, action, "done-item", &i.to_string()))
                    .font(SM)
                    .color(p.muted)
                    .wrap(),
            );
        }
        card = card.child(
            row()
                .key(dialog_key(target, action, "close"))
                .role("button")
                .label("Dismiss")
                .description(dismiss_description)
                .focusable(true)
                .focus_ring(2.0, -2.0, p.ring)
                .pin(None, Some(-6.0), Some(-6.0), None)
                .size(22.0, 22.0)
                .center()
                .radius(11.0)
                .fill(p.popover)
                .border(1.0, p.popover_border)
                .hover_fill(p.accent)
                .child(icon(&theme::X, 12.0).color(p.muted))
                .on_press(move |s: &mut Shell, _: &mut Tx| {
                    if let Some(toast) = s
                        .dashboard
                        .successes
                        .iter_mut()
                        .find(|toast| toast.target == scope && toast.action == action)
                    {
                        toast.visible = false;
                    }
                }),
        );
        stack = stack.child(card);
    }
    Some(stack)
}
