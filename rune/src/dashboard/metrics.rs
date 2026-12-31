//! At-a-glance dashboard metrics (`Kpis` and `Metric` in `EffortDashboard.tsx`). The
//! same relative-time formatter is used by the dashboard's Board observation age.

use rune::{El, col, row, text};

use super::{engine_metric, kpis};
use crate::model::{SessionKind, Target};
use crate::theme::{Palette, XS};

const METRIC: rune::tok::TextStyle = rune::tok::TextStyle::new(16.0, 500.0).lh(24.0);

/// `Kpis` (`grid grid-cols-3 gap-x-6 gap-y-4 px-4 py-1 md:grid-cols-4 xl:grid-cols-8`): Working,
/// Needs you, Done, Ready to merge, Live bursts, Last activity, PRs checked and Engine. Each value
/// says its count without colour.
pub(super) fn metrics(
    target: &Target,
    home: &super::home::Home,
    last: Option<&str>,
    kind: SessionKind,
    away: bool,
    window: f32,
    p: &Palette,
) -> El {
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
        ("Last activity", ago(last.or(home.at.as_deref())), None),
    ];
    if let Some(at) = &home.prs_at {
        cells.push(("PRs checked", ago(at.as_deref()), None));
    }
    if let Some((value, warn)) = engine_metric(home, kind) {
        // The last Board's word for the engine is out of date once its host stops answering.
        let (value, warn) = if away {
            ("Not answering", true)
        } else {
            (value, warn)
        };
        cells.push(("Engine", value.into(), warn.then_some(p.warning_fg)));
    }
    let mut grid = col()
        .key(target.key("dashboard-glance"))
        .role("group")
        .label("At a glance")
        .px(16.0)
        .py(4.0)
        .gap(16.0);
    let columns = grid_columns(window);
    for chunk in cells.chunks(columns) {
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
        for _ in chunk.len()..columns {
            line = line.child(row().grow(1.0).flex_basis(0.0));
        }
        grid = grid.child(line);
    }
    grid
}

/// The metric grid's columns at Tailwind's `md` (768) and `xl` (1280) viewport breakpoints.
pub fn grid_columns(window: f32) -> usize {
    match window {
        w if w >= 1280.0 => 8,
        w if w >= 768.0 => 4,
        _ => 3,
    }
}

/// `ago`: "4m ago" from an ISO time, "—" without one.
pub(super) fn ago(iso: Option<&str>) -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64);
    let Some(at) = iso.and_then(crate::operator::iso_ms) else {
        return "—".into();
    };
    match now.saturating_sub(at) / 1000 {
        s if s < 60 => "just now".into(),
        s if s < 3600 => format!("{}m ago", s / 60),
        s if s < 86_400 => format!("{}h ago", s / 3600),
        s => format!("{}d ago", s / 86_400),
    }
}
