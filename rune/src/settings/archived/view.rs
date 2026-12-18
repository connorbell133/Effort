//! `ArchivedBlocksPanel` in `SettingsPageContainer`: one `SettingsSection` per effort with
//! closed blocks, titled with its monogram, or one Archived section saying the archive is loading
//! or empty. Every control is keyed by purpose and the block's host, effort and ID
//! ([`Target::key`]), so a namesake block in a namesake effort on another host never shares one.

use rune::{Color, El, LoopSpec, Tx, col, icon, oklch, row, text};

use super::Page;
use crate::Shell;
use crate::dashboard::Listing;
use crate::engine::{ArchivedBlock, ArchivedPr};
use crate::model::{Target, item_key};
use crate::settings::view::{BASE_SEMIBOLD, card, group, note};
use crate::theme::{self, Palette, SM_MEDIUM, XS};

/// The page's sections, under the container's `gap-8`.
pub fn page(s: &Shell, page: &Page, p: &Palette) -> Vec<El> {
    if s.live.is_none() {
        return vec![note(
            "archived-offline",
            "This window shows the reference fixture, not an engine, so no archive is read.",
            p,
        )];
    }
    match page.groups(&s.dashboard.portfolio, &s.nav.hosts) {
        Some(groups) if !groups.is_empty() => groups
            .into_iter()
            .map(|(effort, blocks)| effort_archive(effort, blocks, p))
            .collect(),
        groups => vec![empty(groups.is_none(), p)],
    }
}

/// `Loading archived blocks` with a spinner while any archive is unread, else `No archived blocks`.
fn empty(loading: bool, p: &Palette) -> El {
    let (key, title, description) = if loading {
        (
            "archived-loading",
            "Loading archived blocks",
            "Reading every effort's archive.",
        )
    } else {
        (
            "archived-empty",
            "No archived blocks",
            "Blocks an effort closes (retire, sweep, close effort) appear here, their chats still readable.",
        )
    };
    let glyph = if loading {
        // `Spinner size="sm" tone="muted"`.
        icon(&theme::LOADER_CIRCLE, 14.0)
            .color(p.muted)
            .looping(LoopSpec::rotation(1.0))
    } else {
        icon(&theme::ARCHIVE, 14.0).color(p.muted)
    };
    let heading = row()
        .gap(8.0)
        .center_y()
        .child(glyph.a11y_hidden())
        .child(text(title).font(SM_MEDIUM).color(p.fg));
    let said = text(description).wrap().font(XS.lh(18.0)).color(p.muted);
    let status = archived_row(key.into(), heading, vec![said], None)
        .role("status")
        .label(title)
        .description(description);
    group("archived", "Archived", "", vec![status], p)
}

/// `EffortArchive`: the effort's session label, `(closed)` once its session is gone, then a row
/// per closed block, newest first.
fn effort_archive(effort: &Listing, blocks: &[ArchivedBlock], p: &Palette) -> El {
    let shown = Target::session(&effort.host, &effort.name);
    let title = format!(
        "{}{}",
        effort.label,
        if effort.live { "" } else { " (closed)" }
    );
    let rows = blocks
        .iter()
        .map(|b| block_row(&Target::worker(&effort.host, &effort.name, &b.id), b, p))
        .collect();
    let header = col().px(16.0).child(
        row()
            .min_h(28.0)
            .gap(8.0)
            .center_y()
            .child(monogram(effort, p).a11y_hidden())
            .child(
                text(title.clone())
                    .role("heading")
                    .font(BASE_SEMIBOLD)
                    .color(p.fg)
                    .min_w(0.0)
                    .truncate(),
            ),
    );
    col()
        .key(shown.key("archived-effort"))
        .role("group")
        .label(title)
        .description(format!(
            "Blocks {} closed on host {}. Read-only.",
            effort.name, effort.host
        ))
        .gap(10.0)
        .child(header)
        .child(card(&shown.key("archived-effort"), rows, p))
}

/// One closed block: its name; its profile (else role), when it closed and its task; the report
/// it wrote; its PRs and Open.
fn block_row(block: &Target, b: &ArchivedBlock, p: &Palette) -> El {
    let mut line = format!(
        "{} · Closed {}",
        b.profile.as_deref().unwrap_or(&b.role),
        when(&b.closed_at)
    );
    if !b.task.is_empty() {
        line.push_str(" · ");
        line.push_str(&b.task);
    }
    let mut description = vec![
        text(line)
            .key(block.key("archived-meta"))
            .wrap()
            .font(XS.lh(18.0))
            .color(p.muted),
    ];
    if let Some(report) = &b.report {
        let target = block.clone();
        description.push(
            text(report.clone())
                .key(block.key("archived-report"))
                .role("link")
                .label(format!("Report of {}", b.name))
                .description(format!(
                    "Opens the read-only report for {} in effort {} on host {}.",
                    b.name, block.session, block.host
                ))
                .focusable(true)
                .press_on_return()
                .focus_ring(2.0, -2.0, p.ring)
                .on_press(move |s: &mut Shell, tx: &mut Tx| s.open_archived_report(&target, tx))
                .font(XS.lh(18.0).family(rune::tok::Family::Mono))
                .color(p.info)
                .min_w(0.0)
                .truncate(),
        );
    }
    let control = row()
        .gap(8.0)
        .center_y()
        .children(
            b.prs
                .iter()
                .enumerate()
                // The same PR listed twice is one link, as one key.
                .filter(|(i, pr)| !b.prs[..*i].iter().any(|o| o.repo == pr.repo && o.n == pr.n))
                .map(|(_, pr)| pr_link(block, &b.name, pr, p)),
        )
        .child(open(block, &b.name, p));
    archived_row(
        block.key("archived-block"),
        text(b.name.clone()).font(SM_MEDIUM).color(p.fg),
        description,
        Some(control),
    )
    .role("group")
    .label(b.name.clone())
}

/// `#N state`, `font-mono text-xs text-muted-foreground`: opens the PR in the browser.
fn pr_link(block: &Target, name: &str, pr: &ArchivedPr, p: &Palette) -> El {
    let label = format!("#{} {}", pr.n, pr.state);
    let mut link = text(label.clone())
        // The repository and number identify it: the same number in two repositories is two PRs.
        .key(pr_key(block, pr))
        .role("link")
        .label(format!("PR {label}"))
        .description(format!(
            "Opens pull request #{} of {name} in {}, {}, for effort {} on host {}, in the browser.",
            pr.n, pr.repo, pr.state, block.session, block.host
        ))
        .font(XS.family(rune::tok::Family::Mono))
        .color(p.muted)
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring);
    // Only a web address leaves the app.
    if pr.url.starts_with("https://") {
        let url = pr.url.clone();
        link = link.on_press(move |_: &mut Shell, tx: &mut Tx| {
            let _ = tx.open_url_redacted(&url);
        });
    }
    link
}

/// `archived-pr:HOST:EFFORT:BLOCK:REPO#N`, each part encoded as [`Target::key`] encodes IDs.
pub fn pr_key(block: &Target, pr: &ArchivedPr) -> String {
    item_key("archived-pr", block, &format!("{}#{}", pr.repo, pr.n))
}

/// `Button size="sm" variant="outline"` (`h-7 px-2.5 gap-1.5`, a `size-4` icon) with
/// `MessageSquare` and Open: a separate immutable conversation.
fn open(block: &Target, name: &str, p: &Palette) -> El {
    let target = block.clone();
    row()
        .key(block.key("archived-open"))
        .role("button")
        .label("Open")
        .description(format!(
            "Opens {name}'s archived chat in effort {} on host {}, read-only.",
            block.session, block.host
        ))
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, 1.0, p.ring)
        .on_press(move |s: &mut Shell, tx: &mut Tx| s.open_archived_chat(&target, tx))
        .h(28.0)
        .px(9.0)
        .gap(6.0)
        .center_y()
        .radius(8.0)
        .border(1.0, p.input)
        .border_layout()
        .hover_fill(p.accent)
        .child(
            icon(&theme::MESSAGE_SQUARE, 16.0)
                .color(p.fg)
                .mx(-2.0)
                .a11y_hidden(),
        )
        .child(text("Open").font(SM_MEDIUM).color(p.fg).a11y_hidden())
}

/// `SettingsRow` (`py-3 px-4`, `gap-8` before its control) whose title and description are
/// nodes, as `ArchivedBlocksPanel` passes them.
fn archived_row(key: String, title: El, description: Vec<El>, control: Option<El>) -> El {
    let left = col()
        .grow(1.0)
        .min_w(0.0)
        .gap(4.0)
        .child(row().min_h(20.0).center_y().child(title))
        .child(col().max_w(672.0).min_w(0.0).children(description));
    let mut line = row().px(16.0).py(12.0).gap(32.0).center_y().child(left);
    if let Some(control) = control {
        line = line.child(row().shrink().gap(8.0).center_y().child(control));
    }
    col().key(key).child(line)
}

/// `ProjectMonogram` (`size-4`, a `rounded-[25%]` tile of its colour at 14 %, a bold mono letter)
/// in `effortIconColor(name)`.
fn monogram(effort: &Listing, p: &Palette) -> El {
    let color = effort_icon_color(effort, p.dark);
    let letter: String = effort
        .label
        .chars()
        .take(1)
        .flat_map(char::to_uppercase)
        .collect();
    row()
        .size(16.0, 16.0)
        .radius(4.0)
        .fill(color.alpha(0.14))
        .center()
        .child(
            text(letter)
                .font(rune::tok::TextStyle::new(8.25, 700.0).mono())
                .color(color),
        )
}

/// `summaryFromHost` qualifies remote names for the renderer's `effortIconColor` input.
pub(super) fn effort_icon_color(effort: &Listing, dark: bool) -> Color {
    if effort.host == "local" {
        icon_color(&effort.name, dark)
    } else {
        icon_color(&format!("{}@{}", effort.name, effort.host), dark)
    }
}

/// `effortIconColor`: the name hashed over its UTF-16 lead units onto `PROJECT_ICON_COLORS`
/// after gray, as `text-*-600` (`dark:text-*-400`).
pub fn icon_color(name: &str, dark: bool) -> Color {
    let mut h: i32 = 0;
    for c in name.chars() {
        let mut units = [0u16; 2];
        let unit = c.encode_utf16(&mut units)[0];
        h = h.wrapping_mul(31).wrapping_add(i32::from(unit));
    }
    let (light, dark_c) = PALETTE[(i64::from(h).unsigned_abs() % PALETTE.len() as u64) as usize];
    let (l, c, hue) = if dark { dark_c } else { light };
    oklch(l, c, hue)
}

type Lch = (f32, f32, f32);

/// Tailwind's `-600` and `-400` of red through rose, as `projectIconColors.ts` lists them.
const PALETTE: [(Lch, Lch); 17] = [
    ((0.577, 0.245, 27.325), (0.704, 0.191, 22.216)),
    ((0.646, 0.222, 41.116), (0.75, 0.183, 55.934)),
    ((0.666, 0.179, 58.318), (0.828, 0.189, 84.429)),
    ((0.681, 0.162, 75.834), (0.852, 0.199, 91.936)),
    ((0.648, 0.2, 131.684), (0.841, 0.238, 128.85)),
    ((0.627, 0.194, 149.214), (0.792, 0.209, 151.711)),
    ((0.596, 0.145, 163.225), (0.765, 0.177, 163.223)),
    ((0.6, 0.118, 184.704), (0.777, 0.152, 181.912)),
    ((0.609, 0.126, 221.723), (0.789, 0.154, 211.53)),
    ((0.588, 0.158, 241.966), (0.746, 0.16, 232.661)),
    ((0.546, 0.245, 262.881), (0.707, 0.165, 254.624)),
    ((0.511, 0.262, 276.966), (0.673, 0.182, 276.935)),
    ((0.541, 0.281, 293.009), (0.702, 0.183, 293.541)),
    ((0.558, 0.288, 302.321), (0.714, 0.203, 305.504)),
    ((0.591, 0.293, 322.896), (0.74, 0.238, 322.16)),
    ((0.592, 0.249, 0.584), (0.718, 0.202, 349.761)),
    ((0.586, 0.253, 17.585), (0.712, 0.194, 13.428)),
];

/// `toLocaleString([], { dateStyle: "medium", timeStyle: "short" })` in Electron's en-US: "Dec
/// 13, 2026, 10:00 AM" on this Mac's clock (Chromium keeps a plain space before AM). An
/// unreadable time shows as the engine sent it.
pub fn when(iso: &str) -> String {
    let Some(ms) = crate::operator::iso_ms(iso) else {
        return iso.to_owned();
    };
    format_local(rune::LocalTime::at(ms as i64))
}

pub fn format_local(t: rune::LocalTime) -> String {
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let hour = match t.hour % 12 {
        0 => 12,
        h => h,
    };
    format!(
        "{} {}, {}, {hour}:{:02} {}",
        MONTHS[(t.month as usize).saturating_sub(1).min(11)],
        t.day,
        t.year,
        t.minute,
        if t.hour < 12 { "AM" } else { "PM" }
    )
}
