//! The gallery's chat page (`--scene glass-chat`): every part of the conversation in `ui/chat`
//! in every state, laid out as the Paper file's "Components · chat" sheet is, group for group,
//! so each group can be put beside its drawing. This file is scaffolding and goes when the
//! redesign lands.

use rune::{El, col, el, row, text};

use crate::glass_gallery::{Gallery, button, field};
use crate::ui::chat::{
    self, Activity, ActivityRow, AskPin, ChatTopBar, Composer, ImageSize, NotSent, Queued, Sending,
    Stepper,
};
use crate::ui::marks::{PixelKind, PixelStatus};
use crate::ui::menus::{self, Item};
use crate::ui::panel::{self, Change};
use crate::ui::surface;
use crate::ui::tokens::{self, Theme};

/// The sheet is this wide in Paper; its two columns share it.
pub const SHEET_W: f32 = 1320.0;
/// How wide a group of the sheet is: half the sheet inside its border, less a column's insets.
const GROUP_W: f32 = (SHEET_W - 2.0 * surface::EDGE) / 2.0 - 2.0 * tokens::INDENT;

/// A group of the sheet: its name and what it is for on one line, then its samples. Keyed by
/// its name, so its box can be cut out of a picture.
fn group(name: &str, note: &str, samples: Vec<El>, theme: &Theme) -> El {
    col()
        .key(format!("g-chat-{name}"))
        .py(tokens::PAD)
        .gap(tokens::GAP)
        .child(
            row()
                .gap(tokens::GAP)
                .items_baseline()
                .child(
                    text(name.to_owned())
                        .font(tokens::MENU_SEMIBOLD)
                        .color(theme.text)
                        .wrap()
                        .shrink(),
                )
                .child(
                    text(note.to_owned())
                        .font(tokens::FACT_MENU)
                        .color(theme.quiet)
                        .wrap()
                        .shrink(),
                ),
        )
        .children(samples)
}

fn state_lines(theme: &Theme) -> El {
    let line = |status, word: &str, detail: &str, action: &'static str, second: &'static str| {
        let act = |label: &'static str| {
            (!label.is_empty()).then(|| (button(&format!("g-state-{word}-{label}"), label), label))
        };
        chat::state_line(
            PixelKind::Burst,
            status,
            word,
            detail,
            act(action),
            act(second),
            theme,
        )
    };
    group(
        "State line",
        "The block's state in one line, with the one thing to do next.",
        vec![
            line(
                PixelStatus::Running,
                "Working",
                "1m 05s, reading PaymentForm.tsx",
                "",
                "",
            ),
            line(
                PixelStatus::Asks,
                "Asked you",
                "2:14 PM, waiting 6m",
                "",
                "",
            ),
            line(
                PixelStatus::Failed,
                "Exited",
                "code 1 at 3:02 PM",
                "Restart",
                "Terminal",
            ),
            line(
                PixelStatus::Unseen,
                "Finished",
                "3:20 PM, accepted",
                "Report",
                "",
            ),
            line(
                PixelStatus::Idle,
                "Closed",
                "Dec 28. Read-only.",
                "Report",
                "",
            ),
        ],
        theme,
    )
}

/// A state Paper draws on another page: what it is in small words, then the sample in a keyed
/// box as wide as that drawing.
fn extra(key: &str, words: &str, width: f32, sample: El, theme: &Theme) -> El {
    col()
        .py(tokens::PAD)
        .gap(tokens::GAP)
        .child(
            text(words.to_owned())
                .font(tokens::FACT_MENU)
                .color(theme.quiet),
        )
        .child(
            col()
                .key(format!("g-chat-{key}"))
                .w(width)
                .self_start()
                .child(sample),
        )
}

/// An activity row on sample words. `fold`: `""` for a row that does not open, `">"` closed,
/// `"v"` open.
#[allow(clippy::too_many_arguments)]
pub(crate) fn activity(
    key: &str,
    activity: Activity,
    label: &str,
    detail: &str,
    counts: (&str, &str),
    fold: &str,
    live: bool,
    theme: &Theme,
) -> El {
    let fold = (!fold.is_empty()).then_some(fold == "v");
    chat::activity_row(
        match fold {
            Some(_) => button(&format!("g-activity-{key}"), label),
            None => row(),
        },
        &ActivityRow {
            activity,
            label,
            detail,
            added: counts.0,
            removed: counts.1,
            fold,
            live,
        },
        theme,
    )
}

/// The stand-in Paper draws for a picture: a few bars where a page's lines would be.
fn picture(key: &str, size: ImageSize, theme: &Theme) -> El {
    let bar = |share: f32, tone| el().w_frac(share).h(6.0).radius(3.0).fill(tone);
    let fit = size == ImageSize::Fit;
    let mut page = col()
        .key(format!("g-picture-{key}"))
        .role("img")
        .label("A sample picture")
        .justify_center()
        .gap(tokens::GAP)
        .padding(tokens::PAD)
        .child(bar(0.4, theme.mark))
        .child(bar(0.85, theme.unlit))
        .child(bar(0.7, theme.unlit));
    if fit {
        page = page
            .child(bar(0.85, theme.unlit))
            .child(el().h(1.0).fill(theme.line))
            .child(bar(0.5, theme.mark));
    }
    page.child(
        el().w_frac(0.3)
            .h(if fit { 22.0 } else { 14.0 })
            .radius(tokens::RADIUS_ROW)
            .fill(theme.idle),
    )
}

/// The first `count` of Paper's five sample pictures, as a grid in a timeline `width` wide.
pub(crate) fn grid(key: &str, count: usize, width: f32, theme: &Theme) -> El {
    const NAMES: [&str; 5] = [
        "cart-summary.png",
        "cart-empty.png",
        "payment-form.png",
        "payment-error.png",
        "gift-card.png",
    ];
    let images = NAMES[..count].iter().map(|name| {
        chat::chat_image(
            picture(&format!("{key}-{name}"), ImageSize::Grid, theme),
            ImageSize::Grid,
            name,
            theme,
        )
    });
    chat::image_grid(images.collect(), width)
}

fn activity_rows(theme: &Theme) -> El {
    let line = |key: &str, kind, label: &str, detail: &str, fold: &str| {
        activity(key, kind, label, detail, ("", ""), fold, false, theme)
    };
    group(
        "Activity row",
        "One line per tool call. A finished turn and the kickoff fold to one line.",
        vec![
            line(
                "brief",
                Activity::Brief,
                "Kickoff from Effort",
                "Show tax and shipping in the cart summary",
                ">",
            ),
            line(
                "summary",
                Activity::Summary,
                "Worked for 4m",
                "2 commands, 3 files read",
                ">",
            ),
            line("edit", Activity::Edit, "Edit", "src/checkout/totals.ts", ""),
            line(
                "run",
                Activity::Command,
                "Run",
                "pnpm test src/checkout --run",
                "",
            ),
            line(
                "read",
                Activity::Read,
                "Read",
                "src/checkout/PaymentForm.tsx",
                "",
            ),
            line(
                "image",
                Activity::Image,
                "Viewed",
                "designs/cart-summary.png, 184 KB",
                ">",
            ),
            line(
                "image-open",
                Activity::Image,
                "Viewed",
                "screenshot, 96 KB",
                "v",
            ),
            // Paper draws the one opened picture in a plain layer, inset as a grid is.
            chat::image_grid(
                vec![chat::chat_image(
                    picture("fit", ImageSize::Fit, theme),
                    ImageSize::Fit,
                    "",
                    theme,
                )],
                GROUP_W,
            ),
            line(
                "images-2",
                Activity::Image,
                "Viewed 2 images",
                "designs/, 410 KB",
                "v",
            ),
            grid("two", 2, GROUP_W, theme),
            line(
                "images-5",
                Activity::Image,
                "Viewed 5 images",
                "designs/, 1.2 MB",
                "v",
            ),
            grid("five", 5, GROUP_W, theme),
            line("search", Activity::Search, "Search", "roundTax", ""),
        ],
        theme,
    )
}

/// "Chat · states", "Images at 360 px: two per row".
fn narrow_images(theme: &Theme) -> El {
    extra(
        "narrow-images",
        "Image grid in a narrow chat: two per row (States, \"Chat · states\", \"Images at 360 px\")",
        358.0,
        col()
            .px(tokens::INDENT)
            .pt(tokens::GAP)
            .child(activity(
                "narrow-images",
                Activity::Image,
                "Viewed 5 images",
                "designs/, 1.2 MB",
                ("", ""),
                "v",
                false,
                theme,
            ))
            .child(grid("narrow", 5, chat::timeline_width(358.0), theme)),
        theme,
    )
}

/// A chat image at its two other sizes, each alone: a grid cell as wide as half a row of the
/// sheet, with its name, and a tile.
fn chat_images(theme: &Theme) -> El {
    extra(
        "images",
        "Chat image: one cell of a grid, with its file's name, and a tile",
        420.5,
        row()
            .gap(tokens::GAP)
            .items_start()
            .child(row().w(292.5).child(chat::chat_image(
                picture("grid", ImageSize::Grid, theme),
                ImageSize::Grid,
                "cart-summary.png",
                theme,
            )))
            .child(chat::chat_image(
                picture("tile", ImageSize::Tile, theme),
                ImageSize::Tile,
                "",
                theme,
            )),
        theme,
    )
}

/// The edit Paper's diff block shows, as the chat draws it.
pub(crate) fn sample_diff(theme: &Theme) -> El {
    panel::diff_block(
        vec![
            panel::diff_line(None, Change::Removed, "return subtotal + tax;", theme),
            panel::diff_line(
                None,
                Change::Added,
                "const cents = Math.round(subtotal * 100);",
                theme,
            ),
            panel::diff_line(
                None,
                Change::Added,
                "return (cents + taxCents(cents)) / 100;",
                theme,
            ),
        ],
        theme,
    )
}

/// "Chat · turns, questions and menus", example 2: a running turn's live line, opened, and the
/// steps under it.
pub(crate) fn running_turn(theme: &Theme) -> Vec<El> {
    let steps = col()
        .pl(tokens::INDENT)
        .child(activity(
            "step-thought",
            Activity::Thinking,
            "Thought",
            "Tax is applied before rounding, so…",
            ("", ""),
            ">",
            false,
            theme,
        ))
        .child(activity(
            "step-read",
            Activity::Read,
            "Read",
            "src/checkout/totals.ts",
            ("", ""),
            "",
            false,
            theme,
        ))
        .child(activity(
            "step-edit",
            Activity::Edit,
            "Edit",
            "src/checkout/totals.ts",
            ("+12", "−3"),
            "v",
            false,
            theme,
        ))
        .child(sample_diff(theme))
        .child(activity(
            "step-edit-tax",
            Activity::Edit,
            "Edit",
            "src/checkout/tax.ts",
            ("+4", "−1"),
            ">",
            false,
            theme,
        ))
        .child(activity(
            "step-run",
            Activity::Command,
            "Run",
            "pnpm test totals",
            ("", ""),
            "",
            false,
            theme,
        ));
    vec![
        activity(
            "live",
            Activity::Edit,
            "Editing",
            "totals.ts · 6 steps so far",
            ("", ""),
            "v",
            true,
            theme,
        ),
        steps,
    ]
}

fn activity_steps(theme: &Theme) -> El {
    extra(
        "steps",
        "Activity row: a running turn's live line, opened to its steps (States, \"Chat · turns, questions and menus\", 2)",
        378.0,
        col()
            .px(tokens::INDENT)
            .pt(tokens::GAP)
            .children(running_turn(theme)),
        theme,
    )
}

fn notices(theme: &Theme) -> El {
    group(
        "Notice",
        "Every state that used to show a loading skeleton forever.",
        vec![row().h(150.0).child(chat::notice(
            None,
            "The engine is not running",
            "Nothing new shows here until it starts. Your draft is kept.",
            Some((
                button("g-notice-start", "Start the engine"),
                "Start the engine",
            )),
            Some((button("g-notice-hosts", "Hosts"), "Hosts")),
            theme,
        ))],
        theme,
    )
}

/// A notice in the timeline of a 360-wide chat, `height` tall, as "Chat · states" draws two.
fn notice_in_chat(key: &str, words: &str, height: f32, notice: El, theme: &Theme) -> El {
    extra(
        key,
        words,
        358.0,
        col()
            .h(height)
            .px(tokens::INDENT)
            .pt(tokens::GAP)
            .child(notice),
        theme,
    )
}

fn notices_in_chat(theme: &Theme) -> Vec<El> {
    vec![
        notice_in_chat(
            "notice-lead",
            "Notice with a symbol and no button (States, \"Chat · states\", \"Team lead, new conversation\")",
            354.0,
            chat::notice(
                Some(PixelKind::Lead),
                "Ask the Team lead",
                "It knows every effort in storefront and can start one for you.",
                None,
                None,
                theme,
            ),
            theme,
        ),
        notice_in_chat(
            "notice-one",
            "Notice with one button (States, \"Chat · states\", \"Engine stopped\")",
            319.0,
            chat::notice(
                None,
                "The engine is not running",
                "Nothing new shows here until it starts. Your draft is kept.",
                Some((
                    button("g-notice-one-start", "Start the engine"),
                    "Start the engine",
                )),
                None,
                theme,
            ),
            theme,
        ),
        extra(
            "notice-panel",
            "Notice in the panel (States, \"Panel and chat · where the dashboard's parts went\", the unconfirmed burst)",
            tokens::PANEL_W,
            panel::glass_panel(
                true,
                vec![chat::notice(
                    None,
                    "This Mac has not confirmed the burst totals-rounding",
                    "It may have started. Check Checkouts before you start it again.",
                    Some((button("g-notice-check", "Check again"), "Check again")),
                    Some((button("g-notice-dismiss", "Dismiss"), "Dismiss")),
                    theme,
                )],
                theme,
            ),
            theme,
        ),
    ]
}

/// The three answers Paper's pinned question holds.
fn answers(theme: &Theme) -> Vec<El> {
    let answer = |shortcut: &str, label: &str, note: &str, picked| {
        chat::answer_row(
            button(&format!("g-answer-{shortcut}"), label),
            shortcut,
            label,
            note,
            picked,
            theme,
        )
    };
    vec![
        answer("1", "Run it", "This once", true),
        answer(
            "2",
            "Always run git rebase",
            "Stops asking in this effort",
            false,
        ),
        answer(
            "Esc",
            "Don't run",
            "The orchestrator is told and carries on",
            false,
        ),
    ]
}

fn pinned_question(theme: &Theme) -> El {
    group(
        "Pinned question and answer rows",
        "Stays above the composer until answered. The amber edge is the screen's one coloured thing.",
        vec![chat::ask_pin(
            AskPin {
                kind: PixelKind::Effort,
                title: "Run this command?",
                detail: "The orchestrator wants to rebase gift-cards onto payment-form.",
                code: "git -C ../gift-cards rebase payment-form",
                stepper: None,
                attached: false,
            },
            answers(theme),
            theme,
        )],
        theme,
    )
}

/// "Chat · turns, questions and menus", example 4: one of several questions, joined to the
/// composer under it, its answers without notes.
pub(crate) fn stepped_question(theme: &Theme) -> El {
    let answer = |shortcut: &str, label: &str, picked| {
        chat::answer_row(
            button(&format!("g-stepped-{shortcut}"), label),
            shortcut,
            label,
            "",
            picked,
            theme,
        )
    };
    chat::ask_pin(
        AskPin {
            kind: PixelKind::Burst,
            title: "cart-summary: run this command?",
            detail: "",
            code: "pnpm add decimal.js",
            stepper: Some(Stepper {
                previous: button("g-stepped-previous", "The question before"),
                count: "1 of 3",
                next: button("g-stepped-next", "The next question"),
            }),
            attached: true,
        },
        vec![
            answer("1", "Run it", true),
            answer("2", "Always run pnpm add", false),
            answer("Esc", "Don't run", false),
        ],
        theme,
    )
}

/// Which of the gallery's texts a sample composer holds.
#[derive(Clone, Copy)]
pub(crate) enum Draft {
    Empty,
    Typed,
    Slash,
    Mention,
    Kept,
}

/// A sample composer's words. The default is Paper's: an idle, empty box on Claude.
pub(crate) struct MessageBox<'a> {
    pub placeholder: &'a str,
    pub draft: Draft,
    pub sending: Sending,
    pub queue: &'a [&'a str],
    pub reason: &'a str,
    pub context: &'a str,
    pub action: &'a str,
    pub harness: &'a str,
    pub model: &'a str,
    pub effort: &'a str,
    pub joined: bool,
}

impl Default for MessageBox<'_> {
    fn default() -> Self {
        Self {
            placeholder: "Message payment-form…",
            draft: Draft::Empty,
            sending: Sending::Idle,
            queue: &[],
            reason: "",
            context: "",
            action: "",
            harness: "claude",
            model: "Default",
            effort: "Medium",
            joined: false,
        }
    }
}

/// A composer on sample words, its field and buttons keyed under `key`.
pub(crate) fn message_box(g: &Gallery, key: &str, says: MessageBox, theme: &Theme) -> El {
    let press = |part: &str, name: &str| button(&format!("g-box-{key}-{part}"), name);
    let (edit, pick): (_, fn(&mut Gallery) -> &mut rune::TextEdit) = match says.draft {
        Draft::Empty => (&g.message, |g| &mut g.message),
        Draft::Typed => (&g.draft, |g| &mut g.draft),
        Draft::Slash => (&g.slash, |g| &mut g.slash),
        Draft::Mention => (&g.mention, |g| &mut g.mention),
        Draft::Kept => (&g.kept, |g| &mut g.kept),
    };
    chat::composer(
        Composer {
            field: field(edit, &format!("g-box-{key}"), "Message", pick),
            placeholder: says.placeholder,
            sending: says.sending,
            queue: says
                .queue
                .iter()
                .enumerate()
                .map(|(at, words)| Queued {
                    words,
                    remove: press(&format!("remove-{at}"), "Remove from the queue"),
                })
                .collect(),
            send_now: press("now", "Send now"),
            reason: says.reason,
            context: says.context,
            context_action: (!says.action.is_empty())
                .then(|| (press("context", says.action), says.action)),
            attach: press("attach", "Attach a file"),
            model: press("model", "Choose the model"),
            harness: says.harness,
            model_name: says.model,
            effort: says.effort,
            voice: press("voice", "Dictate"),
            listening: false,
            send: press(
                "send",
                if says.sending == Sending::Working {
                    "Stop"
                } else {
                    "Send"
                },
            ),
            joined: says.joined,
        },
        theme,
    )
}

fn composers(g: &Gallery, theme: &Theme) -> El {
    group(
        "Composer",
        "Idle, typed, working with a queue, low context, and sending off with its reason.",
        vec![
            message_box(g, "idle", MessageBox::default(), theme),
            message_box(
                g,
                "ready",
                MessageBox {
                    draft: Draft::Typed,
                    sending: Sending::Ready,
                    ..MessageBox::default()
                },
                theme,
            ),
            message_box(
                g,
                "working",
                MessageBox {
                    placeholder: "Return adds it to the queue",
                    sending: Sending::Working,
                    queue: &["Also update the snapshot tests"],
                    ..MessageBox::default()
                },
                theme,
            ),
            message_box(
                g,
                "context",
                MessageBox {
                    context: "12% left",
                    action: "Compact",
                    harness: "codex",
                    model: "GPT-5.2",
                    effort: "",
                    ..MessageBox::default()
                },
                theme,
            ),
            message_box(
                g,
                "reason",
                MessageBox {
                    reason: "Sending is off: studio is unreachable",
                    ..MessageBox::default()
                },
                theme,
            ),
        ],
        theme,
    )
}

/// Not in Paper: the maintainer decided a composer with focus has its border in the text
/// colour and no ring. Press its field to see it.
fn focused_composer(g: &Gallery, theme: &Theme) -> El {
    extra(
        "composer-focus",
        "Composer with focus: its border is the text colour (not in Paper; press the field)",
        579.0,
        // A text of its own: a field that shares its text with another cannot take focus.
        message_box(
            g,
            "focus",
            MessageBox {
                draft: Draft::Kept,
                sending: Sending::Ready,
                ..MessageBox::default()
            },
            theme,
        ),
        theme,
    )
}

/// The foot of a 380-wide chat (378 inside its border), as the States page draws it: what sits
/// above the composer.
fn foot(key: &str, words: &str, parts: Vec<El>, theme: &Theme) -> El {
    extra(
        key,
        words,
        378.0,
        col()
            .px(tokens::INDENT)
            .pt(tokens::PAD)
            .pb(tokens::INDENT)
            .children(parts),
        theme,
    )
}

fn messages(theme: &Theme) -> El {
    group(
        "Agent text and user bubble",
        "The agent writes on the panel. Only the user gets a bubble. A failed send says why.",
        vec![
            chat::agent_text(
                "The reducer is in and the cart summary reads from it.",
                theme,
            ),
            chat::user_bubble(
                "Yes, do that.",
                Some(chat::chat_image(
                    picture("attached", ImageSize::Tile, theme),
                    ImageSize::Tile,
                    "",
                    theme,
                )),
                None,
                theme,
            ),
            chat::user_bubble(
                "What do the other storefronts do?",
                None,
                Some(NotSent {
                    reason: "the host did not answer",
                    retry: button("g-bubble-retry", "Retry"),
                    discard: button("g-bubble-discard", "Discard"),
                }),
                theme,
            ),
        ],
        theme,
    )
}

fn code_blocks(theme: &Theme) -> El {
    group(
        "Code block and day divider",
        "Without a language it is a shell's screen.",
        vec![
            chat::code_block(
                Some(("ts", button("g-code-copy", "Copy the code"))),
                "expect(totals.tax).toBe(4.13)\n// received 4.12",
                theme,
            ),
            chat::code_block(None, "VITE v6.2.0 ready in 412 ms", theme),
            chat::day_divider("Today 2:14 PM", theme),
        ],
        theme,
    )
}

/// Not in Paper: the maintainer decided a line too long for its block scrolls sideways inside
/// it and is never wrapped.
fn long_code(theme: &Theme) -> El {
    extra(
        "code-long",
        "Code block with a line too long for it: it scrolls sideways, never wraps (not in Paper)",
        579.0,
        chat::code_block(
            Some(("ts", button("g-code-long-copy", "Copy the code"))),
            "expect(totals.tax).toBe(4.13)\n// received 4.12: tax is rounded on each line of \
             the cart and then added up, where the subtotal is what the tax table is written \
             for\nreturn totals",
            theme,
        ),
        theme,
    )
}

fn event_rows(theme: &Theme) -> El {
    let line = |at: u8, status, name: &str, event: &str, note: &str, link: &'static str, time| {
        chat::event_row(
            &chat::EventRow {
                kind: PixelKind::Burst,
                status,
                name,
                event,
                note,
                time,
            },
            (!link.is_empty()).then(|| (button(&format!("g-event-{at}"), link), link)),
            theme,
        )
    };
    group(
        "Event row",
        "What a burst did, in the orchestrator chat. Only a block's latest row shows its live state.",
        vec![
            line(
                0,
                PixelStatus::Running,
                "cart-summary",
                "started",
                "",
                "Brief",
                "1:52 PM",
            ),
            line(
                1,
                PixelStatus::Asks,
                "gift-cards",
                "asked you",
                "Refund to store credit now, or wait for the payments API?",
                "",
                "2:14 PM",
            ),
            line(
                2,
                PixelStatus::Unseen,
                "payment-form",
                "reported done",
                "Form rebuilt on the new fields, 22 tests pass",
                "Report",
                "2:31 PM",
            ),
            line(
                3,
                PixelStatus::Failed,
                "promo-codes",
                "failed",
                "Exited with code 1",
                "",
                "2:40 PM",
            ),
            line(
                4,
                PixelStatus::Idle,
                "payment-form",
                "started",
                "",
                "Brief",
                "1:52 PM",
            ),
        ],
        theme,
    )
}

/// The sheet: a title, then the timeline's parts on the left and the composer's on the right.
/// A top bar on sample words, its buttons keyed under `key`.
pub(crate) fn top_bar(
    key: &str,
    effort: &str,
    name: &str,
    machine: &str,
    terminal: bool,
    panel_open: bool,
    theme: &Theme,
) -> El {
    chat::chat_top_bar(
        ChatTopBar {
            effort,
            name,
            machine,
            terminal: terminal.then(|| button(&format!("g-bar-{key}-terminal"), "Open terminal")),
            panel: button(&format!("g-bar-{key}-panel"), "Toggle right panel"),
            panel_open,
        },
        theme,
    )
}

fn top_bars(theme: &Theme) -> El {
    let effort = "Checkout redesign";
    group(
        "Chat top bar",
        "Effort, block name, terminal, panel toggle (lit when the panel is open). The machine shows only when the block is not on this Mac.",
        vec![
            top_bar("open", effort, "cart-summary", "", true, true, theme),
            top_bar("away", effort, "cart-summary", "studio", true, false, theme),
        ],
        theme,
    )
}

/// The top bars of two 360-wide chats on "Chat · states": the Team lead's, and one on another
/// machine, where the effort's name gives way.
fn narrow_top_bars(theme: &Theme) -> Vec<El> {
    vec![
        extra(
            "bar-lead",
            "Chat top bar with no effort and no terminal (States, \"Chat · states\", \"Team lead, new conversation\")",
            358.0,
            top_bar("lead", "", "Team lead", "", false, false, theme),
            theme,
        ),
        extra(
            "bar-narrow",
            "Chat top bar too narrow for the effort's name (States, \"Chat · states\", \"Host unreachable\")",
            358.0,
            top_bar(
                "narrow",
                "Checkout redesign",
                "cart-summary",
                "studio",
                true,
                false,
                theme,
            ),
            theme,
        ),
    ]
}

/// A sample menu's pane and its rows, `(label, note)`, the first lit.
fn menu_parts(key: &str, name: &str, rows: &[(&str, &str)], theme: &Theme) -> (El, Vec<El>) {
    let items = rows.iter().enumerate().map(|(at, (label, note))| {
        menus::menu_item(
            button(&format!("g-menu-{key}-{at}"), label).role("menuitem"),
            Item {
                label,
                note,
                code: true,
                lit: at == 0,
                ..Item::default()
            },
            theme,
        )
    });
    let pane = col()
        .key(format!("g-menu-{key}"))
        .role("menu")
        .label(name.to_owned());
    (pane, items.collect())
}

/// A menu above the composer on sample rows.
pub(crate) fn typed_menu(key: &str, name: &str, rows: &[(&str, &str)], theme: &Theme) -> El {
    let (pane, items) = menu_parts(key, name, rows, theme);
    chat::composer_menu(pane, items, theme)
}

pub(crate) const COMMANDS: [(&str, &str); 3] = [
    ("/compact", "Shorten the context so far"),
    ("/effort-status", "Report where this burst stands"),
    (
        "/effort-review",
        "Review the changes before the pull request",
    ),
];
pub(crate) const FILES: [(&str, &str); 3] = [
    ("totals.ts", "src/checkout"),
    ("totals.test.ts", "src/checkout"),
    ("TotalsRow.tsx", "src/checkout/components"),
];

/// The sheet's "Menu" group: the plain menu, 340 wide, with the slash menu's first two rows.
fn menu_group(theme: &Theme) -> El {
    let (pane, items) = menu_parts("sheet", "Commands", &COMMANDS[..2], theme);
    group(
        "Menu",
        "Slash commands and files, above the composer. The same menu as the sidebar.",
        vec![menus::menu(pane.self_start(), 340.0, items, theme)],
        theme,
    )
}

/// The feet the States page draws on "Chat · turns, questions and menus".
fn feet(g: &Gallery, theme: &Theme) -> Vec<El> {
    vec![
        foot(
            "foot-queue",
            "Composer with two queued messages (example 1)",
            vec![message_box(
                g,
                "queue",
                MessageBox {
                    placeholder: "Message cart-summary…",
                    sending: Sending::Working,
                    queue: &[
                        "Also check the gift card path",
                        "Run the checkout tests again",
                    ],
                    ..MessageBox::default()
                },
                theme,
            )],
            theme,
        ),
        foot(
            "foot-question",
            "Pinned question, one of several, joined to the composer (example 4)",
            vec![
                stepped_question(theme),
                message_box(
                    g,
                    "joined",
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
        foot(
            "foot-stopped",
            "Notice above a composer that says why sending is off (example 5)",
            vec![
                col().pb(tokens::GAP).child(chat::notice(
                    None,
                    "The engine on this Mac stopped",
                    "This is the chat as of 3:10 PM. Nothing new will show until it starts.",
                    Some((
                        button("g-foot-stopped-start", "Start the engine"),
                        "Start the engine",
                    )),
                    None,
                    theme,
                )),
                message_box(
                    g,
                    "stopped",
                    MessageBox {
                        placeholder: "Message cart-summary…",
                        reason: "You can send again once the engine is running.",
                        ..MessageBox::default()
                    },
                    theme,
                ),
            ],
            theme,
        ),
        foot(
            "foot-slash",
            "Slash menu above the composer (example 7)",
            vec![
                typed_menu("slash", "Commands", &COMMANDS, theme),
                message_box(
                    g,
                    "slash",
                    MessageBox {
                        draft: Draft::Slash,
                        sending: Sending::Ready,
                        ..MessageBox::default()
                    },
                    theme,
                ),
            ],
            theme,
        ),
        foot(
            "foot-files",
            "@ menu above the composer (example 8)",
            vec![
                typed_menu("files", "Files", &FILES, theme),
                message_box(
                    g,
                    "files",
                    MessageBox {
                        draft: Draft::Mention,
                        sending: Sending::Ready,
                        ..MessageBox::default()
                    },
                    theme,
                ),
            ],
            theme,
        ),
        foot(
            "foot-context",
            "Composer when context is low, in a narrow chat (example 6)",
            vec![message_box(
                g,
                "low",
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
    ]
}

pub fn page(g: &Gallery, theme: &Theme) -> Vec<El> {
    let column = |groups: Vec<El>| {
        col()
            .grow(1.0)
            .min_w(0.0)
            .px(tokens::INDENT)
            .pt(tokens::GAP)
            .pb(tokens::INDENT)
            .children(groups)
    };
    let title = col()
        .px(tokens::INDENT)
        .pt(tokens::INDENT)
        .gap(tokens::TIGHT)
        .child(
            text("Chat components")
                .font(tokens::TITLE)
                .color(theme.text),
        )
        .child(
            text("Everything in the chat column is built from these.")
                .font(tokens::MENU)
                .color(theme.quiet),
        );
    vec![
        surface::glass(col(), theme)
            .w(SHEET_W)
            .self_start()
            .padding(surface::EDGE)
            .child(title)
            .child(
                row()
                    .items_start()
                    .child(column(vec![
                        messages(theme),
                        activity_rows(theme),
                        event_rows(theme),
                        code_blocks(theme),
                        activity_steps(theme),
                        chat_images(theme),
                        narrow_images(theme),
                        long_code(theme),
                    ]))
                    .child(column(
                        vec![
                            state_lines(theme),
                            pinned_question(theme),
                            composers(g, theme),
                            top_bars(theme),
                            notices(theme),
                            menu_group(theme),
                        ]
                        .into_iter()
                        .chain(narrow_top_bars(theme))
                        .chain(notices_in_chat(theme))
                        .chain(feet(g, theme))
                        .chain([focused_composer(g, theme)])
                        .collect(),
                    )),
            ),
    ]
}
