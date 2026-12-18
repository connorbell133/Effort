//! Work and Blocks share the reconciled Board. Session follows the open worker's own harness.
use std::collections::{HashMap, HashSet};

use rune::{Current, El, Tx, col, icon, row, text};
use serde_json::Value;
use sha2::{Digest as _, Sha256};

use crate::dashboard::home::{Home, Pr};
use crate::engine::{HostStatus, Read, Update};
use crate::model::{Target, item_key};
use crate::theme::{self, Palette, XS};
use crate::view::{empty_row, harness_mark, panel_section, status_dot};
use crate::{Panel, Shell};

#[derive(Default)]
pub struct Inspector {
    target: Option<Target>,
    details: Option<Result<Value, String>>,
    at: Option<f64>,
    other_prs: bool,
    work_refresh: Option<(Target, Option<String>)>,
    finished: bool,
}

impl Inspector {
    pub fn reset_work(&mut self) {
        self.other_prs = false;
        self.work_refresh = None;
    }

    pub fn target(&self) -> Option<&Target> {
        self.target.as_ref()
    }

    pub fn follow(&mut self, target: Option<&Target>) -> bool {
        if self.target.as_ref() == target {
            return false;
        }
        self.target = target.cloned();
        self.details = None;
        self.at = None;
        self.finished = false;
        true
    }

    pub fn elapsed(&mut self, now: f64) -> bool {
        if self.target.is_none()
            || matches!(self.details.as_ref(), Some(Err(code)) if code == "unsupported_operation")
        {
            return false;
        }
        let Some(at) = self.at else {
            self.at = Some(now);
            return false;
        };
        if now - at < 30.0 {
            return false;
        }
        self.at = Some(now);
        true
    }

    pub fn refreshing_work(&mut self, target: Target) {
        self.work_refresh = Some((target, None));
    }

    pub fn receive(&mut self, update: &Update) {
        if let Some((target, error)) = &mut self.work_refresh {
            match update {
                Update::Workers { host, session, .. }
                    if *host == target.host && *session == target.session =>
                {
                    self.work_refresh = None
                }
                Update::Failed {
                    host,
                    read: Read::Board { session },
                    code,
                } if *host == target.host && *session == target.session => {
                    *error = Some(code.clone())
                }
                Update::Host {
                    host,
                    status: HostStatus::Disconnected | HostStatus::Unsupported | HostStatus::RexDown,
                } if *host == target.host => *error = Some("unavailable".into()),
                _ => {}
            }
        }
        let Some(current) = &self.target else { return };
        match update {
            Update::Session { target, details } if current == target => {
                self.details = Some(Ok(details.clone()));
            }
            Update::Failed {
                host,
                read: Read::Board { session },
                code,
            } if current.host == *host
                && current.session == *session
                && code == "ambiguous_session" =>
            {
                self.details = Some(Err(code.clone()));
            }
            Update::Failed {
                host,
                read: Read::Session { session, block },
                code,
            } if current.host == *host
                && current.session == *session
                && current.worker.as_ref() == Some(block) =>
            {
                if !matches!(self.details, Some(Ok(_)))
                    || matches!(code.as_str(), "unsupported_operation" | "ambiguous_session")
                {
                    self.details = Some(Err(code.clone()));
                }
            }
            Update::Host {
                host,
                status: HostStatus::Disconnected | HostStatus::Unsupported,
            } if current.host == *host => {
                self.details = Some(Err("disconnected".into()));
            }
            _ => {}
        }
    }
}

fn section(target: &Target, key: &str, title: &str, separated: bool, p: &Palette) -> El {
    let section = panel_section(target.key(key), title, p);
    if separated {
        section.border_sides([1.0, 0.0, 0.0, 0.0], p.border.alpha(0.6))
    } else {
        section
    }
}

fn text_status(target: &Target, key: &str, label: &str, p: &Palette) -> El {
    empty_row(&target.key(key), label, p)
        .role("status")
        .label(label.to_owned())
}

fn static_row(key: String, label: &str, value: &str, glyph: El, p: &Palette) -> El {
    row()
        .key(key)
        .role("group")
        .label(label.to_owned())
        .description(value.to_owned())
        .h(32.0)
        .px(10.0)
        .gap(10.0)
        .center_y()
        .child(glyph.a11y_hidden())
        .child(
            text(label.to_owned())
                .font(rune::tok::TextStyle::new(13.0, 500.0).lh(18.0))
                .color(p.fg.alpha(0.8))
                .min_w(0.0)
                .grow(1.0)
                .truncate(),
        )
        .child(text(value.to_owned()).font(XS).color(p.muted).truncate())
}

fn link(key: String, name: &str, help: String, glyph: El, p: &Palette) -> El {
    row()
        .key(key)
        .role("link")
        .label(name.to_owned())
        .description(help.clone())
        .help(help)
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .radius(8.0)
        .hover_fill(p.accent)
        .min_h(32.0)
        .px(10.0)
        .gap(10.0)
        .center_y()
        .child(glyph.a11y_hidden())
        .child(
            text(name.to_owned())
                .font(rune::tok::TextStyle::new(13.0, 500.0).lh(18.0))
                .color(p.fg.alpha(0.8))
                .min_w(0.0)
                .grow(1.0)
                .truncate(),
        )
}

fn disclosure(key: String, name: &str, help: String, count: usize, open: bool, p: &Palette) -> El {
    row()
        .key(key)
        .role("button")
        .label(name.to_owned())
        .description(help.clone())
        .help(help)
        .expanded(open)
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .hover_fill(p.accent)
        .radius(6.0)
        .h(32.0)
        .px(10.0)
        .center_y()
        .child(
            icon(
                if open {
                    &theme::CHEVRON_DOWN
                } else {
                    &theme::CHEVRON_RIGHT
                },
                12.0,
            )
            .color(p.muted),
        )
        .gap(6.0)
        .child(text(name.to_owned()).grow(1.0).font(XS).color(p.muted))
        .child(text(count.to_string()).font(XS).color(p.muted))
}

fn source_label(status: &str, source: &str) -> Option<String> {
    Some(match status {
        "ready" => return None,
        "unconfigured" if source == "Linear" => "No Linear project mapped.".into(),
        "unconfigured" => "No GitHub repository linked.".into(),
        "disconnected" => format!("{source} is disconnected."),
        "loading" => format!("Loading {source}…"),
        "stale" => format!("{source} is unavailable. Showing the last available results."),
        _ => format!("{source} is unavailable."),
    })
}

pub fn work(s: &Shell, target: &Target, p: &Palette) -> El {
    let Some(home) = s.dashboard.home(target) else {
        return if s.live.is_some() {
            text_status(target, "work-loading", "Reading work…", p)
        } else {
            empty_row("work-empty", "No tickets or PRs yet.", p)
        };
    };
    let home_target = Target::session(&target.host, &target.session);
    let mut surface = col();
    let warnings: Vec<_> = home
        .work_sources
        .iter()
        .zip(["GitHub", "Linear"])
        .filter_map(|(status, source)| source_label(status.as_deref()?, source))
        .collect();
    if !warnings.is_empty() {
        surface = surface.child(text_status(
            &home_target,
            "work-sources",
            &warnings.join(" "),
            p,
        ));
        let refresh = s
            .inspector
            .work_refresh
            .as_ref()
            .filter(|(at, _)| at == &home_target);
        if refresh.is_some_and(|(_, error)| error.is_some()) {
            surface = surface.child(text_status(
                &home_target,
                "work-refresh-error",
                "Refresh failed.",
                p,
            ));
        }
        if s.live.is_some()
            && home
                .work_sources
                .iter()
                .flatten()
                .any(|state| matches!(state.as_str(), "stale" | "unavailable" | "disconnected"))
        {
            let into = home_target.clone();
            let help = format!(
                "Refreshes Work for effort {} on host {}.",
                into.session, into.host
            );
            surface = surface.child(
                text("Retry work data")
                    .key(home_target.key("work-refresh"))
                    .role("button")
                    .label("Retry work data")
                    .description(help.clone())
                    .help(help)
                    .font(XS)
                    .color(p.muted)
                    .px(10.0)
                    .py(4.0)
                    .radius(6.0)
                    .focusable(true)
                    .press_on_return()
                    .focus_ring(2.0, -2.0, p.ring)
                    .hover_fill(p.accent)
                    .on_press(move |s: &mut Shell, _: &mut Tx| s.refresh_inspector_work(&into)),
            );
        }
    }
    if home.tickets.is_empty() && home.prs.is_empty() {
        return if warnings.is_empty() {
            surface.child(empty_row("work-empty", "No tickets or PRs yet.", p))
        } else {
            surface
        };
    }

    let by_url: HashMap<_, _> = home.prs.iter().map(|pr| (pr.url.as_str(), pr)).collect();
    let mut ticketed = HashSet::new();
    let mut tickets = section(&home_target, "work-tickets", "Tickets", false, p);
    for ticket in &home.tickets {
        let key = item_key("work-ticket", &home_target, &ticket.id);
        let mut ticket_row = col().pb(4.0);
        if ticket.parent.is_some() {
            ticket_row = ticket_row
                .ml(16.0)
                .border_sides([0.0, 0.0, 0.0, 1.0], p.border.alpha(0.65));
        }
        ticket_row = ticket_row.child(static_row(
            key,
            &ticket.title,
            &ticket.state,
            icon(&theme::TICKET, 16.0).color(p.muted),
            p,
        ));
        let mut shown = HashSet::new();
        for url in &ticket.prs {
            ticketed.insert(url.as_str());
            if shown.insert(url)
                && let Some(pr) = by_url.get(url.as_str())
            {
                ticket_row = ticket_row.child(pr_row(&home_target, pr, &ticket.id, home, p));
            }
        }
        tickets = tickets.child(ticket_row);
    }
    let has_tickets = !home.tickets.is_empty();
    let (loose, other): (Vec<_>, Vec<_>) = home
        .prs
        .iter()
        .filter(|pr| !ticketed.contains(pr.url.as_str()))
        .partition(|pr| pr.linked);
    let has_prs = !loose.is_empty() || !other.is_empty();
    let mut prs = section(
        &home_target,
        "work-pull-requests",
        "Pull requests",
        has_tickets,
        p,
    );
    for pr in loose {
        prs = prs.child(pr_row(&home_target, pr, "unticketed", home, p));
    }
    if !other.is_empty() {
        prs = prs.child(
            disclosure(
                home_target.key("work-other-prs"),
                "Other PRs in these repos",
                format!(
                    "Shows or hides Other PRs in these repos ({}) in Work for effort {} on host {}.",
                    other.len(),
                    home_target.session,
                    home_target.host
                ),
                other.len(),
                s.inspector.other_prs,
                p,
            )
            .on_press(|s: &mut Shell, tx: &mut Tx| {
                s.inspector.other_prs = !s.inspector.other_prs;
                tx.instant();
            }),
        );
        if s.inspector.other_prs {
            for pr in other {
                prs = prs.child(pr_row(&home_target, pr, "unticketed", home, p));
            }
        }
    }
    surface
        .children(has_tickets.then_some(tickets))
        .children(has_prs.then_some(prs))
}

fn pr_status(pr: &Pr, p: &Palette) -> (&'static str, &'static rune::Icon, rune::Color) {
    match (pr.state.as_str(), pr.review.as_deref(), pr.ci.as_deref()) {
        ("merged", _, _) => (
            "Merged",
            &theme::GIT_MERGE,
            if p.dark {
                rune::oklch(0.702, 0.183, 293.541)
            } else {
                rune::oklch(0.491, 0.27, 292.581)
            },
        ),
        ("closed", _, _) => ("Closed without merging", &theme::CIRCLE_X, p.muted),
        ("open", Some("changes requested"), Some("fail")) => (
            "Changes requested and CI failed",
            &theme::CIRCLE_X,
            p.destructive,
        ),
        ("open", Some("changes requested"), _) => {
            ("Changes requested", &theme::CIRCLE_X, p.destructive)
        }
        ("open", _, Some("fail")) => ("CI failed", &theme::CIRCLE_X, p.destructive),
        ("open", _, Some("pending")) => {
            ("CI queued or running", &theme::CIRCLE_DASHED, p.warning_fg)
        }
        ("open", _, _) if pr.draft => ("Draft pull request", &theme::CIRCLE, p.muted),
        ("open", _, _) if pr.merge_ready => ("Ready to merge", &theme::CIRCLE_CHECK, p.success),
        ("open", _, Some("pass")) => (
            "CI passed · Merge readiness unconfirmed",
            &theme::CIRCLE_CHECK,
            p.muted,
        ),
        _ => ("Merge readiness unknown", &theme::CIRCLE, p.muted),
    }
}

fn pr_row(target: &Target, pr: &Pr, placement: &str, home: &Home, p: &Palette) -> El {
    let (status, mark, color) = pr_status(pr, p);
    let glyph = icon(mark, 16.0).color(color);
    let title = pr.title.as_deref().unwrap_or("Pull request");
    let Some((repo, number)) = pr.repo.as_ref().zip(pr.number) else {
        // The owner always supplies a URL. Keep row identity stable without exposing it in AX.
        let digest = Sha256::digest(pr.url.as_bytes());
        let id = format!("{placement}/{digest:x}");
        return static_row(
            item_key("work-pr-unidentified", target, &id),
            title,
            status,
            glyph,
            p,
        );
    };
    let id = format!("{placement}/{repo}#{number}");
    let url = pr.url.clone();
    let section = if placement != "unticketed" {
        format!("Work Tickets ({placement})")
    } else if pr.linked {
        "Work Pull requests".into()
    } else {
        "Work Pull requests, Other PRs in these repos".into()
    };
    let help = format!(
        "Opens pull request #{number} in repository {repo} in the browser. {section} for effort {} on host {}. {status}.",
        target.session, target.host
    );
    let title = if url.starts_with("https://") && !url.chars().any(char::is_control) {
        link(item_key("work-pr", target, &id), title, help, glyph, p)
            .label(format!("#{number} {title} · {status}"))
            .on_press(move |_: &mut Shell, tx: &mut Tx| {
                let _ = tx.open_url_redacted(&url);
            })
    } else {
        static_row(item_key("work-pr", target, &id), title, status, glyph, p)
    };
    let mut meta = row()
        .key(item_key("work-pr-meta", target, &id))
        .min_h(20.0)
        .pl(36.0)
        .pr(10.0)
        .gap(6.0)
        .center_y()
        .child(text(format!("#{number}")).font(XS).color(color));
    if let Some(review) = &pr.review {
        meta = meta.child(text(review.clone()).font(XS).color(p.muted).truncate());
    }
    meta = meta.child(row().grow(1.0));
    if let Some(worker) = &pr.block
        && home.blocks.iter().any(|row| &row.id == worker)
    {
        let block = Target::worker(&target.host, &target.session, worker);
        let help = format!(
            "Shows Changes for worker {worker} associated with pull request #{number} in repository {repo}. {section} for effort {} on host {}.",
            block.session, block.host
        );
        meta = meta.child(
            row()
                .key(item_key("work-pr-changes", &block, &id))
                .role("link")
                .label("Changes")
                .h(24.0)
                .px(6.0)
                .gap(4.0)
                .radius(6.0)
                .center_y()
                .hover_fill(p.accent)
                .child(icon(&theme::FILE_DIFF, 12.0).color(p.muted).a11y_hidden())
                .child(text("Changes").font(theme::XS_MEDIUM).color(p.muted))
                .description(help.clone())
                .help(help)
                .focusable(true)
                .press_on_return()
                .focus_ring(2.0, -2.0, p.ring)
                .on_press(move |s: &mut Shell, tx: &mut Tx| {
                    s.open(block.clone(), tx);
                    s.panel = Panel::Changes;
                    s.changes.stale = true;
                    tx.request_poll();
                }),
        );
    }
    if status == "Ready to merge" {
        meta = meta.child(inspector_badge(
            "ready",
            color,
            color.alpha(if p.dark { 0.16 } else { 0.08 }),
        ));
    }
    col().pb(6.0).child(title).child(meta)
}

fn inspector_badge(label: &str, color: rune::Color, fill: rune::Color) -> El {
    text(label.to_owned())
        .font(rune::tok::TextStyle::new(10.0, 500.0).lh(14.0))
        .color(color)
        .fill(fill)
        .radius(4.0)
        .min_w(16.0)
        .h(16.0)
        .px(4.0)
}

pub fn blocks(s: &Shell, target: &Target, p: &Palette) -> El {
    let Some(home) = s.dashboard.home(target) else {
        return if s.live.is_some() {
            text_status(target, "blocks-loading", "Reading blocks…", p)
        } else {
            empty_row("blocks-empty", "No services, recorders or shells.", p)
        };
    };
    let groups = [
        ("service", "Services", &theme::SERVER),
        ("recorder", "Recorders", &theme::VIDEO),
        ("shell", "Shells", &theme::TERMINAL),
        ("cockpit", "Board", &theme::LAYOUT_DASHBOARD),
    ];
    let mut groups = groups
        .into_iter()
        .filter_map(|(role, title, mark)| {
            let mut blocks = home
                .blocks
                .iter()
                .filter(|b| b.role.as_deref() == Some(role))
                .peekable();
            blocks.peek()?;
            Some((role, title, mark, blocks))
        })
        .peekable();
    if groups.peek().is_none() {
        return empty_row("blocks-empty", "No services, recorders or shells.", p);
    }
    let effort = Target::session(&target.host, &target.session);
    let mut surface = col();
    for (index, (role, title, mark, blocks)) in groups.enumerate() {
        let mut group = section(
            &effort,
            &format!("inspector-blocks-{role}"),
            title,
            index > 0,
            p,
        );
        for block in blocks {
            let to = Target::worker(&target.host, &target.session, &block.id);
            let status = home.status(block);
            let open = to.clone();
            let open_in_rex = row()
                .key(to.key("inspector-block-rex"))
                .role("button")
                .label("Open in Rex")
                .aria_disabled(true)
                .radius(6.0)
                .description(format!(
                    "Open {} on host {} in Rex. This action is unavailable in Rune.",
                    block.name, to.host
                ))
                .size(24.0, 24.0)
                .center()
                .child(icon(&theme::REX, 16.0).color(p.muted));
            let block_link = link(
                to.key("inspector-block"),
                &block.name,
                format!(
                    "Opens {} (worker {}) from Blocks, {title}, in effort {} on host {}. State: {}.",
                    block.name, block.id, to.session, to.host, block.state
                ),
                icon(mark, 16.0)
                    .color(p.muted)
                    .key(to.key("inspector-block-role-icon")),
                p,
            )
            .grow(1.0)
            .min_w(0.0)
            .child(status_dot(status, p))
            .on_press(move |s: &mut Shell, tx: &mut Tx| s.open(open.clone(), tx));
            let block_link = if to == *target {
                block_link.current(Current::Page)
            } else {
                block_link
            };
            let mut row = col().pb(6.0).child(
                row()
                    .gap(4.0)
                    .pr(4.0)
                    .center_y()
                    .child(block_link)
                    .child(open_in_rex),
            );
            if let Some(detail) = home.details.get(&block.id) {
                let mut seen = HashSet::new();
                let ports = detail
                    .ports
                    .iter()
                    .map(|port| format!(":{port}"))
                    .filter(|port| seen.insert(port.clone()))
                    .collect::<Vec<_>>();
                let holds = detail
                    .holds
                    .iter()
                    .filter(|hold| seen.insert((*hold).clone()));
                let badges = ports
                    .iter()
                    .map(|port| {
                        inspector_badge(
                            port,
                            p.info,
                            p.info.alpha(if p.dark { 0.16 } else { 0.08 }),
                        )
                        .key(item_key("inspector-block-port", &to, port))
                        .font(rune::tok::TextStyle::new(10.0, 500.0).mono())
                    })
                    .chain(holds.map(|hold| {
                        inspector_badge(hold, p.fg, if p.dark { p.input.alpha(0.32) } else { p.bg })
                            .key(item_key("inspector-block-hold", &to, hold))
                            .border(1.0, p.input)
                    }))
                    .collect::<Vec<_>>();
                if !badges.is_empty() {
                    row = row.child(
                        rune::row()
                            .key(to.key("inspector-block-resources"))
                            .min_h(20.0)
                            .pl(36.0)
                            .pr(10.0)
                            .gap(4.0)
                            .center_y()
                            .flex_wrap()
                            .children(badges),
                    );
                }
                if !detail.now.is_empty() {
                    row = row.child(
                        text(detail.now.clone())
                            .key(to.key("inspector-block-now"))
                            .font(XS)
                            .color(p.muted)
                            .truncate()
                            .pl(36.0)
                            .pr(10.0),
                    );
                }
            }
            group = group.child(row);
        }
        surface = surface.child(group);
    }
    surface
}

pub fn session(s: &Shell, target: &Target, p: &Palette) -> El {
    let mount = target.clone();
    let unmount = target.clone();
    col()
        .key(target.key("session-surface"))
        .on_mount(move |s: &mut Shell, tx: &mut Tx| {
            s.inspect_session(Some(&mount));
            tx.request_poll();
        })
        .on_unmount(move |s: &mut Shell, _: &mut Tx| {
            if s.inspector.target() == Some(&unmount) {
                s.inspect_session(None);
            }
        })
        .child(session_content(s, target, p))
}

fn session_content(s: &Shell, target: &Target, p: &Palette) -> El {
    let Some(worker) = s.nav.worker(target) else {
        return text_status(
            target,
            "session-empty",
            "Open a chat to see its session.",
            p,
        );
    };
    let details = s
        .inspector
        .details
        .as_ref()
        .filter(|_| s.inspector.target.as_ref() == Some(target));
    match details {
        Some(Ok(details)) if !details.is_null() => session_details(s, target, details, p),
        Some(Err(code)) => {
            let message = match code.as_str() {
                "unsupported_operation" => format!(
                    "Session information is unavailable on host {}.",
                    target.host
                ),
                "disconnected" => format!("Waiting for the engine on host {}.", target.host),
                _ => format!(
                    "Could not read the session on host {} ({code}).",
                    target.host
                ),
            };
            text_status(target, "session-unavailable", &message, p)
        }
        _ if details.is_some() || s.live.is_none() => empty_row(
            "session-note",
            &format!(
                "No harness session recorded for {}: a shell, or an agent whose harness keeps no transcript the app can read.",
                worker.name
            ),
            p,
        ),
        _ => text_status(target, "session-loading", "Reading the session…", p),
    }
}

fn items(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

fn string(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

fn tokens(n: u64) -> String {
    match n {
        0..=999 => n.to_string(),
        1000..=9999 => format!("{}k", ((n + 50) / 100) as f64 / 10.0),
        10000..=999499 => format!("{}k", (n + 500) / 1000),
        999500..=9999999 => format!("{}M", ((n + 50000) / 100000) as f64 / 10.0),
        _ => format!("{}M", (n + 500000) / 1000000),
    }
}

fn duration(ms: u64) -> String {
    let minutes = ms / 60_000;
    match (minutes / 1440, minutes % 1440 / 60, minutes % 60) {
        (days, hours, _) if days > 0 => format!("{days}d {hours}h"),
        (_, hours, minutes) if hours > 0 => format!("{hours}h {minutes}m"),
        (_, _, minutes) => format!("{minutes}m"),
    }
}

fn ago(at: &Value, now: u64) -> Option<String> {
    let diff = now.saturating_sub(crate::operator::iso_ms(at.as_str()?)?);
    Some(if diff < 60_000 {
        "just now".into()
    } else {
        format!("{} ago", duration(diff))
    })
}

fn usage(
    key: String,
    label: &str,
    value: &str,
    percentage: Option<(f32, rune::Color)>,
    p: &Palette,
) -> El {
    let help = percentage.map_or_else(
        || value.to_owned(),
        |(fill, _)| format!("{value}. {fill:.0}%."),
    );
    let mut row = row()
        .key(key)
        .role("group")
        .label(label.to_owned())
        .description(help.clone())
        .help(help)
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .hover_fill(p.accent)
        .h(24.0)
        .px(10.0)
        .gap(12.0)
        .radius(8.0)
        .center_y()
        .child(
            text(label.to_owned())
                .font(XS)
                .color(p.muted)
                .min_w(0.0)
                .truncate(),
        );
    row = row.child(match percentage {
        Some((fill, color)) => row_track(fill, color, p),
        None => rune::row().grow(1.0),
    });
    row.child(text(value.to_owned()).font(XS).color(p.fg).truncate())
}

fn row_track(fill: f32, color: rune::Color, p: &Palette) -> El {
    row()
        .min_w(24.0)
        .grow(1.0)
        .h(3.0)
        .radius(1.5)
        .fill(p.muted.alpha(0.28))
        .child(row().w_frac(fill / 100.0).h_full().radius(1.5).fill(color))
        .a11y_hidden()
}

fn session_details(s: &Shell, target: &Target, details: &Value, p: &Palette) -> El {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as u64);
    let data_id = details["session"]
        .as_str()
        .map(|id| id.chars().take(8).collect::<String>());
    let harness = match string(&details["harness"]) {
        "claude" => "Claude Code",
        "codex" => "Codex",
        "opencode" => "OpenCode",
        _ => "Harness",
    };
    let note = |key, text: &str| empty_row(&target.key(key), text, p);
    let caption = data_id.map_or_else(|| harness.to_owned(), |id| format!("{harness} · {id}"));
    let current = section(target, "session-current", "Session", false, p)
        .child(static_row(
            target.key("session-model"),
            details["model"].as_str().unwrap_or(harness),
            &ago(&details["updatedAt"], now).unwrap_or_default(),
            match string(&details["harness"]) {
                "codex" => icon(&theme::CODEX, 16.0).color(p.fg),
                "opencode" => icon(&theme::OPENCODE, 16.0).color(p.fg),
                other => harness_mark(other, 16.0, p),
            },
            p,
        ))
        .child(note("session-harness", &caption));

    let context = &details["context"];
    let used = context["used"].as_u64();
    let window = context["window"].as_u64().filter(|size| *size > 0);
    let fill = used.zip(window).map(|(used, window)| {
        (100.0 * used as f32 / window as f32)
            .clamp(0.0, 100.0)
            .round()
    });
    let value = match (used, window) {
        (Some(used), Some(window)) => format!("{} / {}", tokens(used), tokens(window)),
        (Some(used), None) => tokens(used),
        _ => "Not reported yet".into(),
    };
    let mut context_panel =
        section(target, "session-context", "Context window", true, p).child(usage(
            target.key("session-context-usage"),
            "Context",
            &value,
            fill.map(|fill| {
                (
                    fill,
                    if fill >= 90.0 {
                        p.destructive
                    } else if fill >= 80.0 {
                        p.warning_fg
                    } else {
                        p.info
                    },
                )
            }),
            p,
        ));
    if used.is_some() && window.is_none() && harness == "Claude Code" {
        context_panel = context_panel.child(note(
            "session-context-missing",
            "Window size not recorded: run /context in this chat and it shows here.",
        ));
    }
    let compactions = items(&details["compactions"]);
    for (index, c) in compactions.iter().enumerate().rev().take(3) {
        let label = c["trigger"]
            .as_str()
            .map_or("Compacted".into(), |t| format!("Compacted · {t}"));
        let value = match (c["before"].as_u64(), c["after"].as_u64()) {
            (Some(before), Some(after)) => format!("{} → {}", tokens(before), tokens(after)),
            (Some(before), None) => format!("{} before", tokens(before)),
            (None, Some(after)) => format!("{} after", tokens(after)),
            _ => ago(&c["at"], now).unwrap_or_default(),
        };
        context_panel = context_panel.child(usage(
            item_key("session-compaction", target, &index.to_string()),
            &label,
            &value,
            None,
            p,
        ));
    }
    if compactions.len() > 3 {
        context_panel = context_panel.child(note(
            "session-earlier-compactions",
            &format!("{} earlier compactions", compactions.len() - 3),
        ));
    }

    let mut budget = section(target, "session-limits", "Account limits", true, p);
    let limits = &details["limits"];
    if let Some(warning) = details["limitNote"]["text"].as_str() {
        let at = ago(&details["limitNote"]["at"], now)
            .map(|ago| format!(" · {ago}"))
            .unwrap_or_default();
        budget = budget.child(note("session-limit-notice", &format!("{warning}{at}")));
    }
    if limits.is_null() {
        budget = budget.child(usage(target.key("session-limits-missing"), "Limits", "Not recorded", None, p))
            .child(note("session-limits-description", &if harness == "Claude Code" {
                "Claude Code shows the account's 5-hour and weekly limits only in its status line; it writes them to no file.".into()
            } else {
                format!("{harness} reports the account's limits with each turn; none has yet.")
            }));
    } else {
        for entry in items(&limits["windows"]) {
            let label = string(&entry["label"]);
            let Some(pct) = entry["usedPercent"].as_f64() else {
                continue;
            };
            let left = (100.0 - pct).clamp(0.0, 100.0).round() as f32;
            let reset = entry["resetsAt"].as_str().and_then(crate::operator::iso_ms);
            let passed = reset.is_some_and(|at| at <= now);
            let bar = (!passed).then_some((
                left,
                if left <= 10.0 {
                    p.destructive
                } else if left <= 20.0 {
                    p.warning_fg
                } else {
                    p.info
                },
            ));
            let value = if passed {
                "reset".into()
            } else {
                format!("{left:.0}% left")
            };
            budget = budget.child(usage(
                item_key("session-limit", target, label),
                label,
                &value,
                bar,
                p,
            ));
            if let Some(reset) = reset {
                let when = if passed {
                    format!(
                        "Reset {} ago: its new usage comes with the next turn",
                        duration(now - reset)
                    )
                } else {
                    format!("Resets in {}", duration(reset - now))
                };
                budget = budget.child(empty_row(
                    &item_key("session-limit-reset", target, label),
                    &when,
                    p,
                ));
            }
        }
        if let Some(credits) = limits["credits"].as_str() {
            budget = budget.child(usage(
                target.key("session-credits"),
                "Credits",
                credits,
                None,
                p,
            ));
        }
        if let Some(reached) = limits["reached"].as_str() {
            budget = budget.child(note(
                "session-limit-reached",
                &format!("{harness} reports the {reached} limit reached."),
            ));
        }
        let plan = limits["plan"]
            .as_str()
            .map(|value| format!(" ({value})"))
            .unwrap_or_default();
        let by = limits["source"].as_str().unwrap_or("a session");
        let when = ago(&limits["at"], now)
            .map(|ago| format!(" {ago}"))
            .unwrap_or_default();
        budget = budget.child(note(
            "session-limits-source",
            &format!(
                "Shared by every {harness} session on this account{plan}. Reported by {by}{when}."
            ),
        ));
    }

    let mut usage_panel = section(target, "session-tokens", "Tokens this session", true, p);
    let spent = items(&details["tokens"]);
    if spent.is_empty() {
        usage_panel = usage_panel.child(note("session-tokens-empty", "No turns yet."));
    }
    for entry in spent {
        let label = string(&entry["label"]);
        let Some(value) = entry["value"].as_u64() else {
            continue;
        };
        let part = &entry["part"];
        let part = part["value"]
            .as_u64()
            .map(|n| format!(" · {} {}", tokens(n), string(&part["label"])))
            .unwrap_or_default();
        usage_panel = usage_panel.child(usage(
            item_key("session-token", target, label),
            label,
            &format!("{}{part}", tokens(value)),
            None,
            p,
        ));
    }
    col()
        .child(current)
        .child(context_panel)
        .child(budget)
        .child(usage_panel)
        .child(subagents(s, target, items(&details["subagents"]), now, p))
}

fn subagents(s: &Shell, target: &Target, agents: &[Value], now: u64, p: &Palette) -> El {
    let mut section = section(target, "session-subagents", "Subagents", true, p);
    let (running, finished): (Vec<_>, Vec<_>) =
        agents.iter().partition(|agent| agent["state"] == "running");
    if running.is_empty() {
        section = section.child(empty_row(
            &target.key("session-subagents-empty"),
            if finished.is_empty() {
                "None started in this session."
            } else {
                "None running."
            },
            p,
        ));
    } else {
        section = section.child(
            text(format!("{} running", running.len()))
                .key(target.key("session-subagents-running"))
                .font(XS)
                .color(p.muted)
                .px(10.0),
        );
    }
    let agent_row = |agent: &Value| {
        let id = string(&agent["id"]);
        let state = string(&agent["state"]);
        let when = match (state, ago(&agent["updatedAt"], now)) {
            ("running", time) => time.map(|ago| format!("active {ago}")),
            (_, Some(ago)) => Some(format!("{state} {ago}")),
            (_, None) => Some(state.to_owned()),
        };
        let (mark, color) = match state {
            "running" => (&theme::LOADER_CIRCLE, p.muted),
            "completed" => (&theme::CIRCLE_CHECK, p.success),
            "interrupted" => (&theme::CIRCLE_X, p.warning_fg),
            _ => (&theme::CIRCLE_HELP, p.muted),
        };
        let meta = [
            agent["type"].as_str(),
            agent["model"].as_str(),
            (agent["background"] == true).then_some("background"),
            when.as_deref(),
        ]
        .into_iter()
        .flatten()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" · ");
        col()
            .pb(4.0)
            .child(static_row(
                item_key("session-subagent", target, id),
                string(&agent["name"]),
                state,
                icon(mark, 16.0).color(color),
                p,
            ))
            .child(
                text(meta)
                    .key(item_key("session-subagent-meta", target, id))
                    .font(XS)
                    .color(p.muted)
                    .wrap()
                    .pl(36.0)
                    .pr(10.0),
            )
    };
    for agent in running {
        section = section.child(agent_row(agent));
    }
    if !finished.is_empty() {
        section = section.child(
            disclosure(
                target.key("session-finished"),
                "Finished",
                format!(
                    "Shows or hides Finished subagents ({}) in Session for worker {} in effort {} on host {}.",
                    finished.len(),
                    target.worker.as_deref().unwrap_or_default(),
                    target.session,
                    target.host
                ),
                finished.len(),
                s.inspector.finished,
                p,
            )
            .on_press(|s: &mut Shell, tx: &mut Tx| {
                s.inspector.finished = !s.inspector.finished;
                tx.instant();
            }),
        );
        if s.inspector.finished {
            for agent in finished {
                section = section.child(agent_row(agent));
            }
        }
    }
    section
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ambiguous_owner_revokes_only_its_cached_session() {
        let local = Target::worker("local", "Atlas", "block:a");
        let studio = Target::worker("studio", "Atlas", "block:a");
        let mut inspector = Inspector::default();
        inspector.follow(Some(&studio));
        let details = serde_json::json!({"harness": "codex"});
        inspector.receive(&Update::Session {
            target: studio.clone(),
            details: details.clone(),
        });
        let failure = |target: &Target| Update::Failed {
            host: target.host.clone(),
            read: Read::Board {
                session: target.session.clone(),
            },
            code: "ambiguous_session".into(),
        };
        inspector.receive(&failure(&local));
        assert_eq!(inspector.details, Some(Ok(details)));
        inspector.receive(&failure(&studio));
        assert_eq!(inspector.details, Some(Err("ambiguous_session".into())));
    }
}
