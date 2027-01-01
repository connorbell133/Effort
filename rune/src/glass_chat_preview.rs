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
use crate::ui::tokens::{self, Theme};
use crate::ui::{controls, surface};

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
    /// States, "Chat · states", "Team lead, new conversation".
    TeamLead,
    /// The same, "Could not load".
    LoadFailed,
    /// "Engine stopped": nothing to show, the draft kept.
    EngineStopped,
    /// "Host unreachable".
    HostUnreachable,
    /// "Agent exited".
    Exited,
    /// "Finished".
    Finished,
    /// "Scrolled up while it works".
    ScrolledUp,
    /// "Shell, and the closed bar".
    Shell,
    /// "Images at 360 px: two per row".
    NarrowImages,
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

/// The chat of "Window · burst working", in a chat `width` wide.
fn burst_working(g: &Gallery, width: f32, theme: &Theme) -> Parts {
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
        grid("designs", 5, chat::timeline_width(width), theme),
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

/// Which of the chats Paper's whole windows hold.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WindowChat {
    /// "Window · burst working (cart-summary)".
    BurstWorking,
    /// "Window · orchestrator, approval waiting", and the two windows of "Window · panel on
    /// Checkouts, and closed".
    Orchestrator,
    /// "Window · burst asks, context low (gift-cards)".
    BurstAsks,
}

/// The timeline and the foot of one of the windows' chats, in a chat `width` wide. The window
/// brings the top bar, whose panel button it answers.
pub(crate) fn window_chat(
    which: WindowChat,
    g: &Gallery,
    width: f32,
    theme: &Theme,
) -> (Vec<El>, Vec<El>) {
    match which {
        WindowChat::BurstWorking => {
            let (_, _, timeline, foot) = burst_working(g, width, theme);
            (timeline, foot)
        }
        WindowChat::Orchestrator => orchestrator(g, theme),
        WindowChat::BurstAsks => burst_asks(g, theme),
    }
}

/// One answer of a window's pinned question.
fn answer(shortcut: &str, label: &str, note: &str, picked: bool, theme: &Theme) -> El {
    chat::answer_row(
        button(&format!("g-scene-answer-{shortcut}"), label),
        shortcut,
        label,
        note,
        picked,
        theme,
    )
}

/// The orchestrator's chat: what its bursts did, and its own question pinned to the composer.
fn orchestrator(g: &Gallery, theme: &Theme) -> (Vec<El>, Vec<El>) {
    let event = |at: u8, status, name: &str, event: &str, note: &str, link: &'static str, time| {
        chat::event_row(
            &chat::EventRow {
                kind: PixelKind::Burst,
                status,
                name,
                event,
                note,
                time,
            },
            (!link.is_empty()).then(|| (button(&format!("g-scene-event-{at}"), link), link)),
            theme,
        )
    };
    let started = |at, status, name, time| event(at, status, name, "started", "", "Brief", time);
    let timeline = vec![
        chat::user_bubble(
            "Split the checkout work: payment form, cart summary and gift cards. One writer each.",
            None,
            None,
            theme,
        ),
        chat::agent_text(
            "Three bursts, each in its own checkout so they cannot collide. I will check each \
             report before it reaches you.",
            theme,
        ),
        started(0, PixelStatus::Idle, "payment-form", "1:52 PM"),
        started(1, PixelStatus::Running, "cart-summary", "1:52 PM"),
        started(2, PixelStatus::Idle, "gift-cards", "1:53 PM"),
        chat::day_divider("Today 2:14 PM", theme),
        event(
            3,
            PixelStatus::Asks,
            "gift-cards",
            "asked you",
            "Refund to store credit now, or wait for the payments API?",
            "",
            "2:14 PM",
        ),
        event(
            4,
            PixelStatus::Unseen,
            "payment-form",
            "reported done",
            "Form rebuilt on the new fields, 22 tests pass",
            "Report",
            "2:31 PM",
        ),
        el().h(tokens::GAP).shrink_by(0.0),
        step(
            "worked",
            Activity::Summary,
            "Worked for 2m",
            "1 command, 4 files read",
            NONE,
            ">",
            theme,
        ),
    ];
    let foot = vec![
        chat::ask_pin(
            chat::AskPin {
                kind: PixelKind::Effort,
                title: "Run this command?",
                detail: "The orchestrator wants to rebase gift-cards onto payment-form.",
                code: "git -C ../gift-cards rebase payment-form",
                stepper: None,
                attached: true,
            },
            vec![
                answer("1", "Run it", "This once", true, theme),
                answer(
                    "2",
                    "Always run git rebase",
                    "Stops asking for this command in this effort",
                    false,
                    theme,
                ),
                answer(
                    "Esc",
                    "Don't run",
                    "The orchestrator is told and carries on",
                    false,
                    theme,
                ),
            ],
            theme,
        ),
        message_box(
            g,
            "scene",
            MessageBox {
                placeholder: "Message the orchestrator…",
                joined: true,
                ..MessageBox::default()
            },
            theme,
        ),
    ];
    (timeline, foot)
}

/// A burst's chat while it waits on its question, with a reply typed and its context low.
fn burst_asks(g: &Gallery, theme: &Theme) -> (Vec<El>, Vec<El>) {
    let timeline = vec![
        step(
            "worked",
            Activity::Summary,
            "Worked for 11m",
            "6 commands, 9 files read, 4 files edited",
            NONE,
            ">",
            theme,
        ),
        chat::agent_text(
            "Redeeming a gift card works end to end against the sandbox. Partial refunds are the \
             open part: the payments API cannot return money to a gift card yet, and the team \
             that owns it says two weeks.",
            theme,
        ),
        chat::user_bubble(
            "What do the other storefronts do for refunds today?",
            None,
            Some(chat::NotSent {
                reason: "the host did not answer",
                retry: button("g-scene-retry", "Retry"),
                discard: button("g-scene-discard", "Discard"),
            }),
            theme,
        ),
        chat::agent_text(
            "I can ship refunds to store credit now and switch to the card when the API lands, \
             or hold the whole feature until then.",
            theme,
        ),
        chat::state_line(
            PixelKind::Burst,
            PixelStatus::Asks,
            "Asked you",
            "2:14 PM, waiting 6m",
            None,
            None,
            theme,
        ),
    ];
    let foot = vec![
        chat::ask_pin(
            chat::AskPin {
                kind: PixelKind::Burst,
                title: "Refund a gift card purchase to store credit now, or wait for the \
                        payments API to support card refunds?",
                detail: "",
                code: "",
                stepper: None,
                attached: true,
            },
            vec![
                answer(
                    "1",
                    "Store credit now",
                    "Switch to card refunds when the API lands",
                    false,
                    theme,
                ),
                answer(
                    "2",
                    "Wait for the API",
                    "Gift cards ship about two weeks later",
                    false,
                    theme,
                ),
                answer(
                    "3",
                    "Something else",
                    "Type or dictate a reply below",
                    true,
                    theme,
                ),
            ],
            theme,
        ),
        message_box(
            g,
            "scene",
            MessageBox {
                placeholder: "Reply to gift-cards…",
                draft: Draft::Typed,
                sending: Sending::Ready,
                context: "12% context left",
                action: "Compact",
                harness: "codex",
                model: "GPT-5.2",
                effort: "High",
                joined: true,
                ..MessageBox::default()
            },
            theme,
        ),
    ];
    (timeline, foot)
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

fn turn(scene: Scene, g: &Gallery, width: f32, theme: &Theme) -> Parts {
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
        Scene::BurstWorking => burst_working(g, width, theme),
        _ => state(scene, g, theme),
    }
}

/// One of the chats on "Chat · states": a card 360 wide and `height` tall.
fn state(scene: Scene, g: &Gallery, theme: &Theme) -> Parts {
    let act = |label: &'static str| (button(&format!("g-scene-{label}"), label), label);
    let notice = |title: &str, words: &str, action: &'static str, second: &'static str| {
        chat::notice(
            None,
            title,
            words,
            (!action.is_empty()).then(|| act(action)),
            (!second.is_empty()).then(|| act(second)),
            theme,
        )
    };
    let line = |status, word: &str, detail: &str, action: &'static str, second: &'static str| {
        chat::state_line(
            PixelKind::Burst,
            status,
            word,
            detail,
            (!action.is_empty()).then(|| act(action)),
            (!second.is_empty()).then(|| act(second)),
            theme,
        )
    };
    let reason = |reason| MessageBox {
        placeholder: CART,
        reason,
        ..MessageBox::default()
    };
    let working = MessageBox {
        placeholder: CART,
        sending: Sending::Working,
        ..MessageBox::default()
    };
    let (name, machine, height, timeline, foot): (_, _, _, Vec<El>, Vec<El>) = match scene {
        Scene::TeamLead => (
            "Team lead",
            "",
            520.0,
            vec![chat::notice(
                Some(PixelKind::Lead),
                "Ask the Team lead",
                "It knows every effort in storefront and can start one for you.",
                None,
                None,
                theme,
            )],
            vec![foot_box(
                g,
                MessageBox {
                    placeholder: "Message the Team lead…",
                    ..MessageBox::default()
                },
                theme,
            )],
        ),
        Scene::LoadFailed => (
            "cart-summary",
            "",
            520.0,
            vec![notice(
                "This conversation did not load",
                "The engine answered, but the transcript could not be read. Nothing was lost.",
                "Try again",
                "Open terminal",
            )],
            vec![foot_box(
                g,
                reason("Sending is off until this loads"),
                theme,
            )],
        ),
        Scene::EngineStopped => (
            "cart-summary",
            "",
            520.0,
            vec![notice(
                "The engine is not running",
                "Nothing new shows here until it starts. Your draft is kept.",
                "Start the engine",
                "",
            )],
            vec![foot_box(
                g,
                MessageBox {
                    draft: Draft::Kept,
                    ..reason("Sends when the engine starts")
                },
                theme,
            )],
        ),
        Scene::HostUnreachable => (
            "cart-summary",
            "studio",
            520.0,
            vec![notice(
                "studio is not answering",
                "Last heard from it at 2:41 PM. Effort keeps trying every 10 seconds.",
                "Try now",
                "Hosts",
            )],
            vec![foot_box(
                g,
                reason("Sending is off: studio is unreachable"),
                theme,
            )],
        ),
        Scene::Exited => (
            "promo-codes",
            "",
            520.0,
            vec![
                step(
                    "run",
                    Activity::Command,
                    "Run",
                    "pnpm test src/promo --run",
                    NONE,
                    "",
                    theme,
                ),
                chat::agent_text(
                    "Three promo code tests still fail. Trying the stacking rule next.",
                    theme,
                ),
                line(
                    PixelStatus::Failed,
                    "Exited",
                    "code 1 at 3:02 PM",
                    "Restart",
                    "Terminal",
                ),
            ],
            vec![foot_box(
                g,
                MessageBox {
                    placeholder: "Message promo-codes…",
                    harness: "codex",
                    model: "GPT-5.2",
                    ..reason("Sends after a restart")
                },
                theme,
            )],
        ),
        Scene::Finished => (
            "payment-form",
            "",
            520.0,
            vec![
                step(
                    "worked",
                    Activity::Summary,
                    "Worked for 38m",
                    "21 commands, 12 files edited",
                    NONE,
                    ">",
                    theme,
                ),
                chat::agent_text(
                    "Done. The payment form is rebuilt on the new fields, and all 22 tests pass.",
                    theme,
                ),
                line(
                    PixelStatus::Unseen,
                    "Finished",
                    "2:31 PM, accepted",
                    "Report",
                    "",
                ),
            ],
            vec![foot_box(g, MessageBox::default(), theme)],
        ),
        Scene::ScrolledUp => (
            "cart-summary",
            "",
            520.0,
            vec![
                chat::agent_text(
                    "Both screens compute totals on their own. I can move that into one reducer \
                     and have each read from it.",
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
                step(
                    "edit",
                    Activity::Edit,
                    "Edit",
                    "src/checkout/totals.ts",
                    ("+12", "−3"),
                    "",
                    theme,
                ),
            ],
            vec![
                col().pb(tokens::GAP).child(controls::jump_to_latest(
                    button("g-scene-latest", "Latest, 3 new"),
                    "Latest, 3 new",
                    theme,
                )),
                foot_box(g, working, theme),
            ],
        ),
        Scene::Shell => (
            "dev-server",
            "",
            520.0,
            vec![
                line(
                    PixelStatus::Running,
                    "Running",
                    "pnpm dev, localhost:5173",
                    "Stop",
                    "",
                ),
                chat::code_block(
                    None,
                    "VITE v6.2.0 ready in 412 ms\nLocal: http://localhost:5173/\nhmr update \
                     /src/checkout/CartSummary.tsx",
                    theme,
                ),
            ],
            vec![line(
                PixelStatus::Idle,
                "Closed",
                "Dec 28. Read-only.",
                "Report",
                "",
            )],
        ),
        _ => (
            "cart-summary",
            "",
            640.0,
            vec![
                step(
                    "images",
                    Activity::Image,
                    "Viewed 5 images",
                    "designs/, 1.2 MB",
                    NONE,
                    "v",
                    theme,
                ),
                // The card's inside: its border takes a point on each side.
                grid("designs", 5, chat::timeline_width(358.0), theme),
            ],
            vec![foot_box(g, working, theme)],
        ),
    };
    let lead = scene == Scene::TeamLead;
    (
        Frame::Card {
            width: 360.0,
            height: Some(height),
        },
        top_bar(
            "scene",
            if lead { "" } else { EFFORT },
            name,
            machine,
            !lead,
            false,
            theme,
        ),
        timeline,
        foot,
    )
}

/// Shows `scene` in the window, for a `--scene`.
pub fn show(shell: &mut crate::Shell, scene: Scene) {
    shell.gallery = Some(Gallery::new(crate::glass_gallery::Page::ChatScene(scene)));
}

pub fn view(scene: Scene, g: &Gallery, window: [f32; 2], theme: &Theme) -> El {
    // Only the window's chat is as wide as the window; a card says how wide it is.
    let (frame, bar, timeline, foot) = turn(scene, g, window[0], theme);
    let column = chat::chat_column(frame, bar, col().children(timeline), foot, theme)
        .key("glass-chat-column");
    let room = row().w_full().h_full().items_start();
    el().key("glass-chat-preview")
        .w_full()
        .h_full()
        .child(surface::backdrop(theme, window))
        .child(match frame {
            // The chat alone, on the flat glass and tint of the window it sits in.
            // `glass-window-burst-working` shows it in that window.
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
        rect(&rt, "glass-chat-column")
    }

    /// Each chat on "Chat · states" keeps the size it is given, whatever is in it, and its
    /// composer stays at the foot.
    #[test]
    fn a_chat_of_a_set_height_keeps_it() {
        for (scene, height) in [
            (Scene::TeamLead, 520.0),
            (Scene::LoadFailed, 520.0),
            (Scene::EngineStopped, 520.0),
            (Scene::HostUnreachable, 520.0),
            (Scene::Exited, 520.0),
            (Scene::Finished, 520.0),
            (Scene::ScrolledUp, 520.0),
            (Scene::Shell, 520.0),
            (Scene::NarrowImages, 640.0),
        ] {
            let column = shown(scene, (384.0, 700.0));
            assert_eq!(column, [MARGIN, MARGIN, 360.0, height], "{scene:?}");
        }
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
