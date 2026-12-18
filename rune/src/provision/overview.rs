//! The project dashboard's attention summary and owner-bound navigation.

use rune::{El, GridTrack, Tx, col, text};

use crate::Shell;
use crate::components::small_button;
use crate::dashboard::Listing;
use crate::model::{InboxItem, InboxKind, ProjectRef, Target, encode_key};
use crate::settings::view::{group, section, setting_row_with};
use crate::theme::{Palette, SM, SM_MEDIUM, XS};

fn label(member: &Listing) -> &str {
    if member.project_lead {
        "Team lead"
    } else {
        &member.label
    }
}

fn reports<'a>(s: &Shell, member: &'a Listing) -> impl Iterator<Item = &'a InboxItem> {
    member.signals.inbox.iter().flatten().filter(|item| {
        item.kind == InboxKind::Done
            && (item.block.is_none() || !s.operator.item_is_read(&member.host, &member.name, item))
    })
}

pub(super) fn attention(
    s: &Shell,
    project: &ProjectRef,
    name: &str,
    members: &[&Listing],
    narrow: bool,
    p: &Palette,
) -> El {
    let active = members
        .iter()
        .copied()
        .filter(|member| member.effort && !member.signals.archived);
    let stats = [
        (
            "needs-you",
            "Needs you",
            active.clone().map(|m| m.signals.actionable()).sum(),
        ),
        (
            "problems",
            "Problems",
            active
                .clone()
                .filter(|m| !m.signals.problems.is_empty())
                .count() as u64,
        ),
        (
            "unread",
            "Unread reports",
            active.clone().map(|m| reports(s, m).count() as u64).sum(),
        ),
        (
            "ready",
            "Ready to merge",
            active.clone().map(|m| m.signals.ready).sum(),
        ),
        (
            "active",
            "Active efforts",
            active.clone().filter(|m| m.live && !m.project_lead).count() as u64,
        ),
    ];
    let owner_key = members
        .iter()
        .find_map(|member| member.project.as_ref())
        .unwrap_or(&project.key);
    let summary = summary_section(project, owner_key, name, stats, narrow, p);
    let mut needs = vec![];
    let mut unread = vec![];
    for member in active {
        let session = Target::session(&member.host, &member.name);
        let asks = member.signals.actionable();
        let problem = member.signals.problems.first();
        if asks > 0 || problem.is_some() {
            let mut detail = Vec::new();
            if asks > 0 {
                detail.push(if asks == 1 {
                    "1 needs attention".into()
                } else {
                    format!("{asks} need attention")
                });
            }
            if member.signals.ready > 0 {
                detail.push(format!("{} ready to merge", member.signals.ready));
            }
            if let Some(problem) = problem {
                let extra = member.signals.problems.len() - 1;
                detail.push(if extra > 0 {
                    format!("Problem: {problem} (+{extra} more)")
                } else {
                    format!("Problem: {problem}")
                });
            }
            needs.push(attention_row(
                session.clone(),
                member,
                &detail.join(" · "),
                "review",
                "Review",
                problem.is_some(),
                p,
            ));
        }
        let count = reports(s, member).count();
        if count > 0 {
            let destination = reports(s, member)
                .find_map(|report| report.block.as_deref())
                .map_or(session, |block| {
                    Target::worker(&member.host, &member.name, block)
                });
            unread.push(attention_row(
                destination,
                member,
                &format!("{count} unread reports"),
                "read-report",
                "Read report",
                false,
                p,
            ));
        }
    }
    if needs.is_empty() {
        needs.push(
            text("Nothing needs you.")
                .font(SM)
                .color(p.muted)
                .px(16.0)
                .py(12.0),
        );
    }
    let mut sections = vec![
        summary,
        group(
            "project-needs-you",
            "Needs you",
            "Questions, merge decisions and problems across the project, the Team Lead's too. Completion reports stay separate.",
            needs,
            p,
        ),
    ];
    if !unread.is_empty() {
        sections.push(group(
            "project-unread-reports",
            "Unread reports",
            "Completed work to read; these reports do not count as asks.",
            unread,
            p,
        ));
    }
    col()
        .key("project-attention-sections")
        .gap(32.0)
        .px(6.0)
        .children(sections)
}

fn summary_section(
    project: &ProjectRef,
    owner_key: &String,
    name: &str,
    stats: [(&str, &str, u64); 5],
    narrow: bool,
    p: &Palette,
) -> El {
    let columns = [GridTrack::fr(1.0); 5];
    let scope = [&project.host, owner_key];
    let description = if name.starts_with('/') {
        format!("Project on host {}.", project.host)
    } else {
        format!("Project {name} on host {}.", project.host)
    };
    section(
        format!("project-attention:{}", project.key()),
        name,
        "Project dashboard · Attention and outcomes across this project's efforts.",
        None,
        p,
    )
    .child(
        col()
            .key(encode_key("project-attention-totals", scope))
            .role("group")
            .label("Project attention totals")
            .description(description.clone())
            .grid_columns(&columns[..if narrow { 2 } else { 5 }])
            .gap(16.0)
            .px(if narrow { 12.0 } else { 16.0 })
            .py(12.0)
            .children(stats.map(|(id, label, count)| {
                col()
                    .key(encode_key(
                        "project-total",
                        [&project.host, owner_key, &id.to_owned()],
                    ))
                    .label(format!("{label}: {count}"))
                    .description(description.clone())
                    .min_w(0.0)
                    .gap(4.0)
                    .child(text(label).font(XS).color(p.muted).wrap().a11y_hidden())
                    .child(
                        text(count.to_string())
                            .font(SM_MEDIUM)
                            .color(p.fg)
                            .a11y_hidden(),
                    )
            })),
    )
}

fn attention_row(
    destination: Target,
    member: &Listing,
    detail: &str,
    purpose: &str,
    action_label: &str,
    warning: bool,
    p: &Palette,
) -> El {
    let canonical = Target::session(&member.host, &member.name);
    let host = &member.host;
    let effort = &member.name;
    let help = match &destination.worker {
        Some(worker) => {
            format!("Read the completion report from {worker} for effort {effort} on host {host}.")
        }
        None => format!("{action_label} for effort {effort} on host {host}."),
    };
    setting_row_with(
        canonical.key(&format!("project-{purpose}-row")),
        label(member),
        Some(
            text(detail.to_owned())
                .font(XS.lh(18.0))
                .max_w(672.0)
                .color(if warning { p.warning_fg } else { p.muted })
                .wrap(),
        ),
        None,
        small_button(
            destination.key(&format!("project-{purpose}")),
            action_label,
            help,
            None,
            p,
        )
        .role("link")
        .press_on_return()
        .on_press(move |s: &mut Shell, tx: &mut Tx| s.open(destination.clone(), tx)),
        None,
        p,
    )
}
