//! ChatView's **Conversation view** toggle and `LiveTerminal`, measured from the renderer.

use rune::{El, Tx, col, row, text};

use super::Offer;
use crate::Shell;
use crate::model::{Session, Target, Worker};
use crate::theme::{Palette, XS, XS_MEDIUM};

/// `text-zinc-300` on the terminal's `bg-[#1d1f21]` (Gespenst's background).
const TERMINAL_FG: u32 = 0xd4d4d8;
const TERMINAL_BG: u32 = 0x1d1f21;

/// `role="group" aria-label="Conversation view"` (`flex shrink-0 rounded-md border p-0.5`) with
/// its two `Button size="xs"`: the pressed one `secondary`, the other `ghost-muted`. `None` where
/// the renderer offers no native terminal.
pub fn toggle(
    s: &Shell,
    target: &Target,
    session: &Session,
    worker: &Worker,
    p: &Palette,
) -> Option<El> {
    let offer = s.terminal_offer(target);
    if offer == Offer::Hidden {
        return None;
    }
    let shown = s.terminal_shown(target);
    let to = format!(
        "{} in {} on host {}",
        worker.name, session.name, target.host
    );
    let chat = button(
        target.key("terminal-chat"),
        "Chat",
        format!("Shows the conversation with {to} and closes its terminal. The draft is kept."),
        !shown,
        p,
    )
    .on_press({
        let target = target.clone();
        move |s: &mut Shell, tx: &mut Tx| s.choose_terminal(&target, false, tx)
    });
    let what = format!(
        "Shows the live Rex terminal of {to}. Typing there goes to this worker on this host only."
    );
    let terminal = button(target.key("terminal"), "Terminal", String::new(), shown, p);
    let t = &s.terminal.core;
    let terminal = match offer {
        Offer::Unavailable(why) => terminal
            .description(format!("{what} Unavailable: {why}"))
            .aria_disabled(true),
        _ => terminal
            .description(if !shown {
                what
            } else if t.attached() {
                format!("{what} Attached; press to type in it.")
            } else if t.failed {
                format!("{what} Disconnected: {} Press to attach again.", t.status)
            } else {
                format!("{what} Connecting to Rex.")
            })
            .on_press({
                let target = target.clone();
                move |s: &mut Shell, tx: &mut Tx| s.choose_terminal(&target, true, tx)
            }),
    };
    Some(
        row()
            .key(target.key("conversation-view"))
            .role("group")
            .label("Conversation view")
            .shrink_by(0.0)
            .padding(2.0)
            .radius(6.0)
            .border(1.0, p.border)
            .border_layout()
            .child(chat)
            .child(terminal),
    )
}

/// `Button size="xs"` (`h-6 px-[7px] text-xs font-medium`): `secondary` when pressed, else
/// `ghost-muted` (muted text, `bg-accent` on hover).
fn button(key: String, label: &'static str, description: String, pressed: bool, p: &Palette) -> El {
    let el = row()
        .key(key)
        .role("button")
        .label(label)
        .description(description)
        .checked(pressed)
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .h(24.0)
        .px(7.0)
        .center()
        .radius(8.0);
    if pressed {
        el.fill(p.secondary)
            .child(text(label).font(XS_MEDIUM).color(p.fg))
    } else {
        el.hover_fill(p.accent)
            .child(text(label).font(XS_MEDIUM).color(p.muted))
    }
}

/// `LiveTerminal`: `p-2`, then a `rounded-lg border` card in the terminal's colours with its
/// status line (`min-h-8 px-3 py-2 text-xs text-zinc-300`) over the grid.
pub fn surface(s: &Shell, target: &Target, worker: &Worker, p: &Palette) -> El {
    let t = &s.terminal.core;
    let busy = t.frame.is_none() && !t.failed;
    let fg = rune::Color::srgb(TERMINAL_FG);
    let status = if t.frame.is_some() {
        worker.name.clone()
    } else {
        t.status.clone()
    };
    let mut line = row()
        .min_h(32.0)
        .px(12.0)
        .py(8.0)
        .gap(8.0)
        .center_y()
        .child(
            text(status)
                .key(target.key("terminal-status"))
                .role("status")
                .font(XS)
                .color(fg)
                .shrink()
                .wrap(),
        )
        .child(row().grow(1.0));
    if t.failed {
        let offer = s.terminal_offer(target);
        let what = format!(
            "Attaches to the live Rex terminal of {} on host {} again, with a fresh screen. Nothing typed before is sent again.",
            worker.name, target.host
        );
        let reconnect = crate::view::small_button(
            target.key("terminal-reconnect"),
            "Reconnect",
            what.clone(),
            None,
            p,
        );
        line = line.child(match offer {
            Offer::Ready => reconnect.on_press({
                let target = target.clone();
                move |s: &mut Shell, tx: &mut Tx| s.reconnect_terminal(&target, tx)
            }),
            Offer::Unavailable(why) => reconnect
                .description(format!("{what} Unavailable: {why}"))
                .aria_disabled(true),
            Offer::Hidden => reconnect.aria_disabled(true),
        });
    } else if t.frame.is_some() {
        line = line.child(text("Shift + Tab to controls").font(XS).color(fg));
    }
    col()
        .key(target.key("terminal-surface"))
        .role("region")
        .label(format!("{} live terminal", worker.name))
        .grow(1.0)
        .min_h(0.0)
        .padding(8.0)
        .fill(if busy { p.card } else { p.bg })
        .child(
            col()
                .grow(1.0)
                .min_h(0.0)
                .radius(8.0)
                .border(1.0, p.border)
                .border_layout()
                .fill(if busy {
                    p.card
                } else {
                    rune::Color::srgb(TERMINAL_BG)
                })
                .clip_corners([8.0; 4])
                .child(line)
                .child(super::core::viewport::<Shell>(t)),
        )
}
