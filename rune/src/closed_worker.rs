//! The conversation of a worker that closed while it was open here: what this window last read,
//! read-only, with the draft that was not sent and the way back to its effort. The worker opens
//! as before when its host lists the same ID again.

use rune::{El, Tx, col, icon, row, text};

use crate::Shell;
use crate::components::small_button;
use crate::model::{Closed, SessionKind, Target};
use crate::theme::{self, Palette, SM, XS, XS_MEDIUM};

pub(crate) fn page(
    s: &Shell,
    pane: El,
    target: &Target,
    docked: bool,
    inset: f32,
    window: f32,
    p: &Palette,
) -> El {
    let Closed {
        session: last,
        worker,
    } = &s.nav.closed[target];
    let session = s.nav.session(&target.host, &target.session);
    let name = session.map_or(last.name.as_str(), |now| s.session_display_name(now));
    let badge = text("Closed")
        .key(target.key("closed-badge"))
        .font(XS)
        .color(p.muted)
        .px(4.0)
        .radius(2.0)
        .fill(p.muted_surface);
    let bar = crate::view::from_start(crate::view::breadcrumb(
        name.to_owned(),
        format!("{name} · {}", target.host),
        &worker.name,
        Some(badge),
        p,
    ));
    let body = if s.live.is_some() && worker.shows_screen() {
        crate::view::screen(s, target, last, worker, p)
    } else {
        crate::view::transcript(s, target, last, worker, window, p)
    };
    let mut foot = col()
        .w_full()
        .max_w(s.appearance.prefs.chat_width.max_w())
        .gap(8.0)
        .children(draft(s, target, &worker.name, p));
    let mut line = row()
        .key(target.key("closed-footer"))
        .w_full()
        .min_w(0.0)
        .px(12.0)
        .py(8.0)
        .gap(8.0)
        .center()
        .radius(8.0)
        .border(1.0, p.border)
        .border_layout()
        .fill(p.bg)
        .child(icon(&theme::ARCHIVE, 14.0).color(p.muted).a11y_hidden())
        .child(
            text(format!("{} closed. Read-only.", worker.name))
                .key(target.key("closed-line"))
                .font(XS)
                .color(p.muted)
                .wrap()
                .min_w(0.0)
                .shrink(),
        );
    if let Some(session) = session {
        let effort = Target::session(&target.host, &target.session);
        line = line.child(
            small_button(
                target.key("closed-open-effort"),
                match session.kind {
                    SessionKind::Effort => "Open the effort",
                    SessionKind::Plain => "Open the session",
                },
                format!("Opens {name} on host {}.", target.host),
                None,
                p,
            )
            .press_on_return()
            .on_press(move |s: &mut Shell, tx: &mut Tx| s.open(effort.clone(), tx)),
        );
    }
    foot = foot.child(line);
    pane.child(crate::view::header(Some(bar), docked, inset))
        .child(body)
        .child(
            col()
                .w_full()
                .px(theme::CHAT_LANE_INSET)
                .pb(16.0)
                .items_center()
                .child(foot),
        )
}

/// The text that was still being written, to take elsewhere. It waits in the composer again if
/// the worker returns.
fn draft(s: &Shell, target: &Target, name: &str, p: &Palette) -> Option<El> {
    let draft = &s.drafts.get(target)?.text;
    if draft.trim().is_empty() {
        return None;
    }
    let key = target.key("closed-draft");
    let copied = s.code.copied(&key);
    let copy = {
        let (key, draft) = (key.clone(), draft.clone());
        small_button(
            target.key("closed-draft-copy"),
            if copied { "Copied" } else { "Copy draft" },
            format!("Copies the message to {name} that was not sent."),
            Some(if copied { &theme::CHECK } else { &theme::COPY }),
            p,
        )
        .press_on_return()
        .on_press(move |s: &mut Shell, tx: &mut Tx| s.copy_code(key.clone(), draft.clone(), tx))
    };
    Some(
        col()
            .key(target.key("closed-draft-card"))
            .role("group")
            .label("Draft, not sent")
            .px(12.0)
            .py(8.0)
            .gap(4.0)
            .radius(8.0)
            .border(1.0, p.border)
            .border_layout()
            .child(
                row()
                    .center_y()
                    .gap(8.0)
                    .child(
                        text("Draft, not sent")
                            .font(XS_MEDIUM)
                            .color(p.muted)
                            .grow(1.0)
                            .a11y_hidden(),
                    )
                    .child(copy),
            )
            .child(
                col()
                    .key(target.key("closed-draft-scroll"))
                    .max_h(160.0)
                    .scroll(rune::ScrollSpec::default())
                    .child(
                        text(draft.clone())
                            .key(key)
                            .font(SM)
                            .color(p.fg)
                            .wrap()
                            .selectable(true),
                    ),
            ),
    )
}
