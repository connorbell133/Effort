//! The redesign's chat on sample data (`--scene glass-chat-burst-working` and its siblings):
//! each chat as Paper's Screens and States pages draw it, assembled only from the parts in
//! `ui/chat`, so it can be put beside its drawing. Nothing here is connected: a press does
//! nothing. This file is scaffolding and goes when the real chat is rebuilt from `ui/chat`.

use rune::{El, col, el, row};

use crate::glass_chat_gallery::{
    COMMANDS, Draft, FILES, MessageBox, activity, grid, message_box, running_turn, sample_diff,
    stepped_question, top_bar, typed_menu,
};
use crate::glass_gallery::{Gallery, button};
use crate::ui::chat::{self, Activity, Frame, Sending};
use crate::ui::marks::{PixelKind, PixelStatus};
use crate::ui::surface;
use crate::ui::tokens::{self, Theme};

/// Which of Paper's chat drawings the preview shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scene {
    /// Screens, "Window · burst working": the chat between the sidebar and the panel.
    BurstWorking,
    /// States, "Chat · turns, questions and menus", 1: a running turn as one live line, with
    /// two messages queued.
    Running,
    /// The same, 2: the running turn opened to its steps.
    Steps,
    /// 3: a finished turn, opened.
    FinishedTurn,
    /// 4: one of several questions, pinned and joined to the composer.
    Questions,
    /// 5: the engine stopped, the chat so far kept.
    StoppedKept,
    /// 6: context is low.
    LowContext,
    /// 7: the slash menu.
    SlashMenu,
    /// 8: the @ menu.
    FileMenu,
    /// 9: a burst that has just started.
    JustStarted,
}

/// The room left around a chat that is a card of its own.
const MARGIN: f32 = 12.0;

/// How far a block under an activity row sits in, to line up with the row's label.
const UNDER_LABEL: f32 = tokens::TIGHT + tokens::MARK + tokens::GAP;

const EFFORT: &str = "Checkout redesign";
const NONE: (&str, &str) = ("", "");

/// A chat's frame, top bar, timeline and foot.
type Parts = (Frame, El, Vec<El>, Vec<El>);

/// An activity row that is not live.
fn step(
    key: &str,
    kind: Activity,
    label: &str,
    detail: &str,
    counts: (&str, &str),
    fold: &str,
    theme: &Theme,
) -> El {
    activity(key, kind, label, detail, counts, fold, false, theme)
}

fn burst_working(g: &Gallery, theme: &Theme) -> Parts {
    let timeline = vec![
        step(
            "kickoff",
            Activity::Brief,
            "Kickoff from Effort",
            "Show tax and shipping in the cart summary, with a totals reducer the payment form \
             can reuse",
            NONE,
            ">",
            theme,
        ),
        chat::agent_text(
            "Both screens compute totals on their own. I can move that into one reducer and \
             have each read from it.",
            theme,
        ),
        step(
            "worked",
            Activity::Summary,
            "Worked for 4m",
            "2 commands, 3 files read",
            NONE,
            ">",
            theme,
        ),
        chat::user_bubble(
            "Yes, do that. Keep the old summary behind checkout_v2 so we can switch back.",
            None,
            None,
            theme,
        ),
        step(
            "images",
            Activity::Image,
            "Viewed 5 images",
            "designs/, 1.2 MB",
            NONE,
            "v",
            theme,
        ),
        grid("designs", 5, false, theme),
        step(
            "edit-totals",
            Activity::Edit,
            "Edit",
            "src/checkout/totals.ts",
            ("+12", "−3"),
            "v",
            theme,
        ),
        col()
            .pl(UNDER_LABEL)
            .pb(tokens::GAP)
            .child(sample_diff(theme)),
        step(
            "edit-summary",
            Activity::Edit,
            "Edit",
            "src/checkout/CartSummary.tsx",
            ("+4", "−1"),
            "",
            theme,
        ),
        step(
            "run",
            Activity::Command,
            "Run",
            "pnpm test src/checkout --run",
            NONE,
            "",
            theme,
        ),
        chat::agent_text(
            "The reducer is in and the cart summary reads from it. One test still fails on \
             rounding:",
            theme,
        ),
        chat::code_block(
            Some(("ts", button("g-scene-copy", "Copy the code"))),
            "expect(totals.tax).toBe(4.13)\n// received 4.12: tax is rounded per line, not on \
             the subtotal",
            theme,
        ),
        el().h(tokens::PAD).shrink_by(0.0),
        chat::state_line(
            PixelKind::Burst,
            PixelStatus::Running,
            "Working",
            "1m 05s, reading src/checkout/PaymentForm.tsx",
            None,
            None,
            theme,
        ),
    ];
    let foot = vec![message_box(
        g,
        "scene",
        MessageBox {
            placeholder: "Message cart-summary… Return adds it to the queue",
            sending: Sending::Working,
            queue: &[
                "Also update the snapshot tests for the cart summary",
                "Run the checkout tests again",
            ],
            ..MessageBox::default()
        },
        theme,
    )];
    (
        Frame::Window,
        top_bar("scene", EFFORT, "cart-summary", "", true, true, theme),
        timeline,
        foot,
    )
}

/// One of the examples on "Chat · turns, questions and menus": a card 380 wide, as tall as
/// what is in it, for the block `name`.
fn example(name: &str, timeline: Vec<El>, foot: Vec<El>, theme: &Theme) -> Parts {
    (
        Frame::Card {
            width: 380.0,
            height: None,
        },
        top_bar("scene", EFFORT, name, "", true, false, theme),
        timeline,
        foot,
    )
}

/// The composer of an example, on the gallery's default words where `says` leaves them.
fn foot_box(g: &Gallery, says: MessageBox, theme: &Theme) -> El {
    message_box(g, "scene", says, theme)
}

const CART: &str = "Message cart-summary…";
const ROUNDED: &str = "Totals now round to cents before tax. Both test suites pass.";

fn turn(scene: Scene, g: &Gallery, theme: &Theme) -> Parts {
    let asked = || chat::user_bubble("Round the totals to cents before tax.", None, None, theme);
    let working = |placeholder| MessageBox {
        placeholder,
        sending: Sending::Working,
        ..MessageBox::default()
    };
    let ready = |draft| MessageBox {
        draft,
        sending: Sending::Ready,
        ..MessageBox::default()
    };
    let waiting = || vec![chat::agent_text("Ready when you are.", theme)];
    match scene {
        Scene::Running => example(
            "cart-summary",
            vec![
                asked(),
                activity(
                    "live",
                    Activity::Edit,
                    "Editing",
                    "totals.ts · 6 steps so far",
                    NONE,
                    ">",
                    true,
                    theme,
                ),
            ],
            vec![foot_box(
                g,
                MessageBox {
                    queue: &[
                        "Also check the gift card path",
                        "Run the checkout tests again",
                    ],
                    ..working(CART)
                },
                theme,
            )],
            theme,
        ),
        Scene::Steps => example(
            "cart-summary",
            running_turn(theme),
            vec![foot_box(g, working(CART), theme)],
            theme,
        ),
        Scene::FinishedTurn => example(
            "cart-summary",
            vec![
                step(
                    "worked",
                    Activity::Summary,
                    "Worked for 4m",
                    "2 commands, 3 files read, 2 edited",
                    NONE,
                    "v",
                    theme,
                ),
                col().pl(tokens::INDENT).children([
                    step("read", Activity::Read, "Read", "3 files", NONE, ">", theme),
                    step(
                        "edit-totals",
                        Activity::Edit,
                        "Edit",
                        "src/checkout/totals.ts",
                        ("+12", "−3"),
                        ">",
                        theme,
                    ),
                    step(
                        "edit-tax",
                        Activity::Edit,
                        "Edit",
                        "src/checkout/tax.ts",
                        ("+4", "−1"),
                        ">",
                        theme,
                    ),
                    step(
                        "test",
                        Activity::Command,
                        "Run",
                        "pnpm test totals",
                        NONE,
                        "",
                        theme,
                    ),
                    step(
                        "typecheck",
                        Activity::Command,
                        "Run",
                        "pnpm typecheck",
                        NONE,
                        "",
                        theme,
                    ),
                ]),
                chat::agent_text(ROUNDED, theme),
            ],
            vec![foot_box(
                g,
                MessageBox {
                    placeholder: CART,
                    ..MessageBox::default()
                },
                theme,
            )],
            theme,
        ),
        Scene::Questions => example(
            "Orchestrator",
            vec![
                step(
                    "answered",
                    Activity::Summary,
                    "You answered gift-cards",
                    "Store credit now · 2:14 PM",
                    NONE,
                    "",
                    theme,
                ),
                step(
                    "allowed",
                    Activity::Summary,
                    "You allowed payment-form",
                    "git rebase main · 2:16 PM",
                    NONE,
                    "",
                    theme,
                ),
            ],
            vec![
                stepped_question(theme),
                foot_box(
                    g,
                    MessageBox {
                        placeholder: "Message the orchestrator…",
                        joined: true,
                        ..MessageBox::default()
                    },
                    theme,
                ),
            ],
            theme,
        ),
        Scene::StoppedKept => example(
            "cart-summary",
            vec![
                asked(),
                step(
                    "worked",
                    Activity::Summary,
                    "Worked for 4m",
                    "2 commands, 2 edited",
                    NONE,
                    ">",
                    theme,
                ),
                chat::agent_text(ROUNDED, theme),
            ],
            vec![
                col().pb(tokens::GAP).child(chat::notice(
                    None,
                    "The engine on this Mac stopped",
                    "This is the chat as of 3:10 PM. Nothing new will show until it starts.",
                    Some((
                        button("g-scene-start", "Start the engine"),
                        "Start the engine",
                    )),
                    None,
                    theme,
                )),
                foot_box(
                    g,
                    MessageBox {
                        placeholder: CART,
                        reason: "You can send again once the engine is running.",
                        ..MessageBox::default()
                    },
                    theme,
                ),
            ],
            theme,
        ),
        Scene::LowContext => example(
            "gift-cards",
            vec![chat::agent_text(
                "The redemption form is wired to the store credit endpoint.",
                theme,
            )],
            vec![foot_box(
                g,
                MessageBox {
                    placeholder: "Message gift-cards…",
                    context: "12% left",
                    action: "Compact",
                    harness: "codex",
                    model: "GPT-5.2",
                    effort: "",
                    ..MessageBox::default()
                },
                theme,
            )],
            theme,
        ),
        Scene::SlashMenu => example(
            "cart-summary",
            waiting(),
            vec![
                typed_menu("scene", "Commands", &COMMANDS, theme),
                foot_box(g, ready(Draft::Slash), theme),
            ],
            theme,
        ),
        Scene::FileMenu => example(
            "cart-summary",
            waiting(),
            vec![
                typed_menu("scene", "Files", &FILES, theme),
                foot_box(g, ready(Draft::Mention), theme),
            ],
            theme,
        ),
        Scene::JustStarted => example(
            "totals-rounding",
            vec![
                step(
                    "kickoff",
                    Activity::Brief,
                    "Kickoff from Effort",
                    "Round the totals to cents before tax…",
                    NONE,
                    ">",
                    theme,
                ),
                chat::state_line(
                    PixelKind::Burst,
                    PixelStatus::Running,
                    "Starting",
                    "Its first step will show here",
                    None,
                    None,
                    theme,
                ),
            ],
            vec![foot_box(g, working("Message totals-rounding…"), theme)],
            theme,
        ),
        Scene::BurstWorking => burst_working(g, theme),
    }
}

/// Shows `scene` in the window, for a `--scene`.
pub fn show(shell: &mut crate::Shell, scene: Scene) {
    shell.gallery = Some(Gallery::new(crate::glass_gallery::Page::ChatScene(scene)));
}

pub fn view(scene: Scene, g: &Gallery, window: [f32; 2], theme: &Theme) -> El {
    let (frame, bar, timeline, foot) = turn(scene, g, theme);
    let column = chat::chat_column(frame, bar, col().children(timeline), foot, theme)
        .key("glass-chat-column");
    let room = row().w_full().h_full().items_start();
    el().key("glass-chat-preview")
        .w_full()
        .h_full()
        .child(surface::backdrop(theme, window))
        .child(match frame {
            // The window this chat sits in is not built yet: its glass and the chat's tint
            // stand in for it, flat, so the chat reads as it will there.
            Frame::Window => room
                .fill(theme.surface)
                .child(row().w_full().h_full().fill(theme.chat_tint).child(column)),
            Frame::Card { .. } => room.padding(MARGIN).child(column),
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::glass_gallery::Page;
    use crate::tests::{rect, window_sized};

    fn shown(scene: Scene, window: (f32, f32)) -> [f32; 4] {
        let mut rt = window_sized(window);
        rt.update(|s, _| s.gallery = Some(Gallery::new(Page::ChatScene(scene))));
        rt.frame(0.0);
        let field = rect(&rt, "g-box-scene");
        let column = rect(&rt, "glass-chat-column");
        // The composer's field sits inside the column's inset and the composer's own padding,
        // and is never wider than the reading width allows.
        let inset = tokens::INDENT + tokens::PAD;
        let reading = column[2].min(tokens::READING_W + 2.0);
        assert!(field[2] <= reading - 2.0 * inset, "{scene:?}");
        column
    }

    /// The chat between the sidebar and the panel fills the room it is given, and its timeline
    /// and composer stop at the reading width, centred.
    #[test]
    fn the_window_chat_fills_its_room_at_the_reading_width() {
        let mut rt = window_sized((876.0, 1198.0));
        rt.update(|s, _| s.gallery = Some(Gallery::new(Page::ChatScene(Scene::BurstWorking))));
        rt.frame(0.0);
        assert_eq!(rect(&rt, "glass-chat-column"), [0.0, 0.0, 876.0, 1198.0]);
        let field = rect(&rt, "g-box-scene");
        let inset = tokens::INDENT + tokens::PAD;
        assert_eq!(
            [field[0], field[2]],
            [28.0 + inset, tokens::READING_W - 2.0 * inset]
        );
    }

    /// Each example's card is as wide and as tall as Paper draws it.
    #[test]
    fn each_chat_is_the_size_paper_draws_it() {
        for (scene, height) in EXAMPLES {
            let column = shown(scene, (404.0, 700.0));
            assert_eq!(column[2], 380.0, "{scene:?}");
            // As in the panel's preview: at the test window's scale 1 a baseline row rounds to
            // a whole point. A missing or extra line is 18 or more.
            let off = column[3] - height;
            assert!((-3.0..=3.0).contains(&off), "{scene:?} is {off} taller");
        }
    }

    const EXAMPLES: [(Scene, f32); 9] = [
        (Scene::Running, 328.0),
        (Scene::Steps, 392.0),
        (Scene::FinishedTurn, 386.0),
        (Scene::Questions, 434.0),
        (Scene::StoppedKept, 467.0),
        (Scene::LowContext, 230.0),
        (Scene::SlashMenu, 320.0),
        (Scene::FileMenu, 320.0),
        (Scene::JustStarted, 226.0),
    ];
}
