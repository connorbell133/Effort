//! The redesign's gallery (`--scene glass-foundations`, `glass-marks`, ...): every building block
//! in `ui/` in every state, one page per layer, laid out like the Paper file's sheets so the two
//! can be compared. `docs/redesign-components.md` is the list it works through. This file is
//! scaffolding and goes when the redesign lands.

use rune::{Color, Cx, El, Icon, TextEdit, Tx, col, el, icon, row, text, text_input};

use crate::Shell;
use crate::ui::controls::{self, Tone};
use crate::ui::marks::{self, PixelKind, PixelStatus, PullRequest};
use crate::ui::menus::{self, Item};
use crate::ui::panel::tabs;
use crate::ui::sidebar::{self, Fold, RowKind, SidebarRow, SidebarRowParts};
use crate::ui::tokens::{self, Theme};
use crate::ui::{chat, panel, popovers, surface};

/// Which layer of the list the gallery shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Page {
    Foundations,
    Marks,
    Controls,
    Overlays,
    Rows,
    Panel,
    Chat,
    /// One chat on sample data, as Paper's Screens or States page draws it.
    ChatScene(crate::glass_chat_preview::Scene),
}

/// The gallery's page and what has been typed into its sample fields.
pub struct Gallery {
    page: Page,
    search: TextEdit,
    reply: TextEdit,
    dictated: TextEdit,
    note: TextEdit,
    reason: TextEdit,
    filter: TextEdit,
    /// A filter that matches no file.
    no_match: TextEdit,
    /// The chat page's composers: one empty, and one for each draft Paper draws.
    pub(crate) message: TextEdit,
    pub(crate) draft: TextEdit,
    pub(crate) slash: TextEdit,
    pub(crate) mention: TextEdit,
    pub(crate) kept: TextEdit,
}

impl Gallery {
    pub fn new(page: Page) -> Self {
        Self {
            page,
            search: TextEdit::default(),
            reply: TextEdit::default(),
            dictated: TextEdit::new("Use the per-line rule"),
            note: TextEdit::default(),
            reason: TextEdit::new("Refunds to a gift card are not covered by tests"),
            filter: TextEdit::new("totals"),
            no_match: TextEdit::new("README"),
            message: TextEdit::default(),
            draft: TextEdit::new("Keep the old summary behind checkout_v2"),
            slash: TextEdit::new("/"),
            mention: TextEdit::new("Look at @tot"),
            kept: TextEdit::new("Also check the tax rounding"),
        }
    }
}

/// A sample button: everything a control needs, and a press that does nothing.
pub(crate) fn button(key: &str, name: &str) -> El {
    row()
        .key(key.to_owned())
        .role("button")
        .label(name.to_owned())
        .description("A sample in the gallery. Pressing it does nothing.")
        .on_press(|_: &mut Shell, _: &mut Tx| {})
}

/// A sample text field bound to one of the gallery's texts.
pub(crate) fn field(
    edit: &TextEdit,
    key: &str,
    name: &str,
    pick: fn(&mut Gallery) -> &mut TextEdit,
) -> El {
    text_input(edit, tokens::MENU)
        .key(key.to_owned())
        .role("textbox")
        .label(name.to_owned())
        .description("A sample field in the gallery.")
        // The window's preview keeps a gallery's texts of its own for its chat.
        .on_edit_opt(move |s: &mut Shell| {
            let window = s.glass.as_mut().and_then(|p| p.window.as_mut());
            s.gallery.as_mut().or(window.map(|w| &mut w.chat)).map(pick)
        })
}

/// A sheet's small grey heading.
fn caption(words: &str, theme: &Theme) -> El {
    text(words.to_owned()).font(tokens::MENU).color(theme.quiet)
}

/// A mark or swatch with its name beside it.
fn named(sample: El, name: &str, theme: &Theme) -> El {
    row()
        .h(tokens::ROW_H + 2.0)
        .gap(tokens::PAD)
        .center_y()
        .child(sample)
        .child(text(name.to_owned()).font(tokens::ROW).color(theme.text))
}

/// A group of samples under its caption.
fn group(words: &str, samples: Vec<El>, theme: &Theme) -> El {
    col()
        .gap(tokens::GAP)
        .child(caption(words, theme))
        .children(samples)
}

/// A glass pane holding one sheet's groups.
fn sheet(width: f32, groups: Vec<El>, theme: &Theme) -> El {
    surface::glass(col(), theme)
        .w(width)
        .self_start()
        .padding(tokens::INDENT)
        .gap(tokens::INDENT + tokens::TIGHT)
        .children(groups)
}

fn pixel_symbols(theme: &Theme) -> El {
    const STATUSES: [(PixelStatus, &str); 6] = [
        (PixelStatus::Running, "Running"),
        (PixelStatus::Asks, "Asking"),
        (PixelStatus::Failed, "Failed"),
        (PixelStatus::Unseen, "Unseen"),
        (PixelStatus::Waiting, "Waiting"),
        (PixelStatus::Idle, "Idle"),
    ];
    const KINDS: [(PixelKind, &str); 3] = [
        (PixelKind::Burst, "Burst"),
        (PixelKind::Effort, "Effort"),
        (PixelKind::Lead, "Team lead"),
    ];
    // A fixed first column for the kind, then one column a status.
    let (first, column) = (72.0, 54.0);
    let head = row()
        .child(el().w(first))
        .children(STATUSES.map(|(_, name)| caption(name, theme).w(column)));
    let lines = KINDS.map(|(kind, name)| {
        row()
            .h(tokens::BAR_H)
            .center_y()
            .child(text(name).font(tokens::ROW).color(theme.text).w(first))
            .children(STATUSES.map(|(status, _)| {
                el().w(column)
                    .child(marks::pixel_symbol(kind, status, theme))
            }))
    });
    group(
        "Pixel symbol · 8 by 8 cells, 16px",
        std::iter::once(head).chain(lines).collect(),
        theme,
    )
}

fn icons(theme: &Theme) -> El {
    // Each at the size its component draws it.
    let at = |size: f32, list: &[(&'static Icon, &str)]| -> Vec<El> {
        list.iter()
            .map(|&(glyph, name)| {
                named(
                    el().size(tokens::ICON_LARGE, tokens::ICON_LARGE)
                        .center()
                        .child(icon(glyph, size).color(theme.mark)),
                    name,
                    theme,
                )
            })
            .collect()
    };
    let column = |words: &str, size: f32, list: &[(&'static Icon, &str)]| {
        group(words, at(size, list), theme).w(tokens::SIDEBAR_W / 2.0)
    };
    row()
        .gap(tokens::INDENT)
        .items_start()
        .child(column(
            "14px, row and panel",
            tokens::MARK,
            &[
                (&marks::SEARCH, "Search"),
                (&marks::FILTER, "Filter"),
                (&marks::ADD, "Add"),
                (&marks::CHEVRON_DOWN, "Fold, open"),
                (&marks::CHEVRON_RIGHT, "Fold, closed"),
                (&marks::MORE, "More"),
                (&marks::TERMINAL, "Shell"),
                (&marks::MIC, "Voice"),
                (&marks::PROJECT, "Project"),
                (&marks::TICKET, "Ticket"),
                (&marks::REMOVE, "Remove"),
                (&marks::CHECK, "Checked"),
                (&marks::COPY, "Copy"),
            ],
        ))
        .child(column(
            "14px, activity",
            tokens::MARK,
            &[
                (&marks::PROMPT, "Command"),
                (&marks::READ, "Read"),
                (&marks::IMAGE, "Image"),
                (&marks::EDIT, "Edit"),
                (&marks::FIND, "Search"),
                (&marks::DONE, "Summary"),
                (&marks::BRIEF, "Brief"),
                (&marks::THINKING, "Thinking"),
            ],
        ))
        .child(column(
            "16px, bars",
            tokens::ICON_LARGE,
            &[
                (&marks::SETTINGS, "Settings"),
                (&marks::COLLAPSE_SIDEBAR, "Collapse sidebar"),
                (&marks::COLLAPSE_PANEL, "Collapse panel"),
                (&marks::PANEL_RIGHT, "Right panel"),
                (&marks::PROMPT, "Terminal"),
                (&marks::ATTACH, "Attach"),
                (&marks::SEND, "Send"),
            ],
        ))
        .child(
            column(
                "12px, beside small text",
                tokens::ICON_SMALL,
                &[
                    (&marks::SMALL_CHEVRON_DOWN, "Open"),
                    (&marks::SMALL_CHEVRON_RIGHT, "Closed, next"),
                    (&marks::SMALL_CHEVRON_LEFT, "Previous"),
                    (&marks::ARROW_DOWN, "Latest"),
                ],
            )
            .child(caption("Usage ring, 16px", theme).mt(tokens::PAD))
            .child(named(marks::usage_ring(false, theme), "Room left", theme))
            .child(named(marks::usage_ring(true, theme), "Low", theme))
            .child(caption("Wordmark", theme).mt(tokens::PAD))
            .child(marks::wordmark(theme)),
        )
}

fn marks_page(theme: &Theme) -> Vec<El> {
    let pull_request =
        |state, name: &str| named(marks::pull_request_mark(state, theme), name, theme);
    vec![
        sheet(
            440.0,
            vec![
                pixel_symbols(theme),
                group(
                    "Model mark · 14px, from the app's harness icons",
                    vec![
                        named(marks::model_mark("claude", theme), "Claude", theme),
                        named(marks::model_mark("codex", theme), "Codex", theme),
                        named(
                            marks::model_mark("opencode", theme),
                            "OpenCode (not in Paper)",
                            theme,
                        ),
                        named(
                            marks::model_mark("gemini", theme),
                            "Any other: its first letter (not in Paper)",
                            theme,
                        ),
                    ],
                    theme,
                ),
                group(
                    "Pull request mark · 14px, grey. The row symbol carries the status",
                    vec![
                        pull_request(PullRequest::Open, "Open, checks running"),
                        pull_request(PullRequest::Failed, "Checks failed"),
                        pull_request(PullRequest::Ready, "Ready to merge"),
                        pull_request(PullRequest::Merged, "Merged · quiet purple"),
                        named(marks::empty_mark(), "No pull request: empty slot", theme),
                    ],
                    theme,
                ),
            ],
            theme,
        ),
        sheet(760.0, vec![icons(theme)], theme),
    ]
}

fn foundations_page(theme: &Theme) -> Vec<El> {
    let swatch = |color: Color, name: &str| {
        named(
            el().size(tokens::ROW_H, tokens::ROW_H)
                .radius(tokens::RADIUS_SMALL)
                .fill(color)
                .border(1.0, theme.line),
            name,
            theme,
        )
    };
    let words = |style, color: Color, name: &str| text(name.to_owned()).font(style).color(color);
    let round = |radius: f32, name: &str| {
        named(
            el().size(tokens::BAR_H * 2.0, tokens::BAR_H)
                .radius(radius)
                .fill(theme.raised)
                .border(1.0, theme.line),
            name,
            theme,
        )
    };
    let bar =
        |width: f32, name: &str| named(el().size(width, tokens::GAP).fill(theme.mark), name, theme);
    vec![
        sheet(
            300.0,
            vec![
                group(
                    "Backdrop and glass",
                    vec![
                        swatch(theme.page, "page"),
                        swatch(theme.backdrop_warm, "backdrop warm"),
                        swatch(theme.backdrop_cool, "backdrop cool"),
                        swatch(theme.backdrop_deep, "backdrop deep"),
                        swatch(theme.surface, "surface · glass"),
                        swatch(theme.chat_tint, "chat tint"),
                    ],
                    theme,
                ),
                group(
                    "Fills and lines",
                    vec![
                        swatch(theme.raised, "raised · active"),
                        swatch(theme.hover, "hover"),
                        swatch(theme.line, "line"),
                        swatch(theme.field_line, "field line"),
                        swatch(theme.field, "field"),
                    ],
                    theme,
                ),
            ],
            theme,
        ),
        sheet(
            300.0,
            vec![
                group(
                    "Text and marks",
                    vec![
                        swatch(theme.text, "text"),
                        swatch(theme.body, "body"),
                        swatch(theme.quiet, "quiet"),
                        swatch(theme.mark, "mark"),
                        swatch(theme.idle, "idle"),
                        swatch(
                            theme.text.alpha(theme.text.a * tokens::UNLIT_SHARE),
                            "unlit",
                        ),
                    ],
                    theme,
                ),
                group(
                    "State",
                    vec![
                        swatch(theme.needs_you, "needs you"),
                        swatch(theme.failed, "failed"),
                        swatch(theme.done, "finished"),
                        swatch(theme.merged, "merged"),
                        swatch(theme.button, "button"),
                        swatch(theme.button_text, "button text"),
                    ],
                    theme,
                ),
            ],
            theme,
        ),
        sheet(
            300.0,
            vec![
                group(
                    "Type",
                    vec![
                        words(tokens::TITLE, theme.text, "Title 16 semibold"),
                        words(tokens::EFFORT, theme.text, "Effort 15 semibold"),
                        words(tokens::ROW_SEMIBOLD, theme.text, "Row 14 semibold"),
                        words(tokens::ROW, theme.text, "Row 14"),
                        words(tokens::MENU_MEDIUM, theme.text, "Menu 13 medium"),
                        words(tokens::MENU, theme.body, "Menu 13"),
                        words(tokens::FACT_MEDIUM, theme.quiet, "Fact 12 medium"),
                        words(tokens::FACT, theme.quiet, "Fact 12"),
                        words(tokens::FACT_ROW_MONO, theme.quiet, "Fact 12 mono :5173"),
                    ],
                    theme,
                ),
                group(
                    "Space and size",
                    vec![
                        bar(tokens::GAP, "gap 8"),
                        bar(tokens::PAD, "pad 12"),
                        bar(tokens::INDENT, "indent 20"),
                        bar(tokens::ROW_H, "row 26"),
                        bar(tokens::CONTROL, "control 28"),
                    ],
                    theme,
                ),
                group(
                    "Radius",
                    vec![
                        round(tokens::RADIUS_SMALL, "small 4"),
                        round(tokens::RADIUS_ROW, "row 6"),
                        round(tokens::RADIUS_LARGE, "large 8"),
                        round(tokens::RADIUS_CARD, "card 10"),
                        round(tokens::RADIUS_XL, "xl 12"),
                        round(tokens::RADIUS_PANEL, "panel 22"),
                    ],
                    theme,
                ),
            ],
            theme,
        ),
    ]
}

fn controls_page(g: &Gallery, theme: &Theme) -> Vec<El> {
    let ask =
        |key: &str, label: &str, tone| controls::ask_button(button(key, label), label, tone, theme);
    let line = || row().gap(tokens::HALF_PAD).center_y();
    let buttons = sheet(
        372.0,
        vec![
            group(
                "AskButton · primary, secondary, text",
                vec![
                    line()
                        .child(ask("g-ask-primary", "Keep old", Tone::Primary))
                        .child(ask(
                            "g-ask-secondary",
                            "Switch to per-line",
                            Tone::Secondary,
                        ))
                        .child(ask("g-ask-text", "Reply…", Tone::Text)),
                ],
                theme,
            ),
            group(
                "AskButton · needs you, finished, failed",
                vec![
                    line()
                        .child(ask("g-ask-needs", "Approve", Tone::Needs))
                        .child(ask("g-ask-finished", "Accept", Tone::Finished))
                        .child(ask("g-ask-failed", "Retry", Tone::Failed)),
                ],
                theme,
            ),
            group(
                "VoiceButton · rest, listening",
                vec![
                    line()
                        .child(controls::voice_button(
                            button("g-voice", "Dictate a reply"),
                            false,
                            theme,
                        ))
                        .child(controls::voice_button(
                            button("g-voice-on", "Stop dictating"),
                            true,
                            theme,
                        )),
                ],
                theme,
            ),
            group(
                "Icon button · rest, lit (hover not in Paper)",
                vec![
                    line()
                        .child(controls::icon_button(
                            button("g-filter", "Filter"),
                            &marks::FILTER,
                            false,
                            theme,
                        ))
                        .child(controls::icon_button(
                            button("g-filter-on", "Filter, on"),
                            &marks::FILTER,
                            true,
                            theme,
                        ))
                        .child(controls::icon_button(
                            button("g-add", "New effort"),
                            &marks::ADD,
                            false,
                            theme,
                        )),
                ],
                theme,
            ),
            group(
                "JumpToLatest",
                vec![controls::jump_to_latest(
                    button("g-jump", "Latest, 3 new"),
                    "Latest, 3 new",
                    theme,
                )],
                theme,
            ),
            group(
                "ZoneLabel",
                vec![controls::zone_label(
                    "Efforts",
                    vec![
                        controls::icon_button(
                            button("g-zone-filter", "Filter efforts"),
                            &marks::FILTER,
                            false,
                            theme,
                        ),
                        controls::icon_button(
                            button("g-zone-add", "New effort"),
                            &marks::ADD,
                            false,
                            theme,
                        ),
                    ],
                    false,
                    theme,
                )],
                theme,
            ),
        ],
        theme,
    );
    let fields = sheet(
        372.0,
        vec![
            group(
                "SearchField",
                vec![controls::search_field(
                    field(&g.search, "g-search", "Search", |g| &mut g.search),
                    "Search",
                    theme,
                )],
                theme,
            ),
            group(
                "Reply field · empty, dictating",
                vec![
                    line()
                        .child(controls::reply_field(
                            field(&g.reply, "g-reply", "Reply", |g| &mut g.reply),
                            "Type a reply, then press Enter",
                            theme,
                        ))
                        .child(controls::voice_button(
                            button("g-reply-voice", "Dictate a reply"),
                            false,
                            theme,
                        )),
                    line()
                        .child(controls::reply_field(
                            field(&g.dictated, "g-dictated", "Reply, dictating", |g| {
                                &mut g.dictated
                            }),
                            "Type a reply, then press Enter",
                            theme,
                        ))
                        .child(controls::voice_button(
                            button("g-reply-voice-on", "Stop dictating"),
                            true,
                            theme,
                        )),
                ],
                theme,
            ),
            group(
                "NoteRow · field",
                vec![controls::note_field(
                    field(&g.note, "g-note", "Add a note", |g| &mut g.note),
                    theme,
                )],
                theme,
            ),
            group(
                "Meter · room left, low",
                vec![
                    controls::meter("5-hour", "71% left", 0.71, false, theme),
                    controls::meter("Weekly", "18% left", 0.18, true, theme),
                ],
                theme,
            ),
            group(
                "UsageRow · limit, low, spend with no budget",
                vec![
                    popovers::usage_row("5-hour", "Resets 5:10 PM", "29% used", 0.29, false, theme),
                    popovers::usage_row(
                        "Weekly",
                        "Resets Sat 5:00 AM",
                        "82% used",
                        0.82,
                        true,
                        theme,
                    ),
                    popovers::usage_row("deepseek-chat", "", "$9.80", 0.0, false, theme),
                ],
                theme,
            ),
        ],
        theme,
    );
    let lines = sheet(
        372.0,
        vec![
            group(
                "SetupGuide",
                vec![sidebar::setup_guide(
                    rune::col()
                        .key("g-setup")
                        .role("button")
                        .label("Setup guide, 2 of 3 done")
                        .description("A sample in the gallery. Pressing it does nothing.")
                        .on_press(|_: &mut Shell, _: &mut Tx| {}),
                    2,
                    3,
                    theme,
                )],
                theme,
            ),
            group(
                "HealthLine · with its action, without",
                vec![
                    sidebar::health_line(
                        "Engine stopped",
                        Some((button("g-health", "Start it"), "Start it")),
                        theme,
                    ),
                    sidebar::health_line("studio is not reachable", None, theme),
                ],
                theme,
            ),
            group(
                "SectionHead · title, with a note, with an action",
                vec![
                    panel::section_head("Checkouts", "", vec![], theme),
                    panel::section_head("Work", "3 open", vec![], theme),
                    panel::section_head(
                        "Handoff",
                        "Written 3:10 PM",
                        vec![
                            (button("g-section-copy", "Copy the handoff"), "Copy"),
                            (
                                button("g-section-rewrite", "Rewrite the handoff"),
                                "Rewrite",
                            ),
                        ],
                        theme,
                    ),
                ],
                theme,
            ),
            group(
                "DetailRow · code, plain",
                vec![
                    panel::detail_row("Branch", "cart-summary", true, theme),
                    panel::detail_row("Model", "Claude Opus", false, theme),
                ],
                theme,
            ),
            group(
                "NoteRow",
                vec![panel::note_row(
                    "2:40 PM",
                    "Keep the old summary behind checkout_v2 until Friday.",
                    theme,
                )],
                theme,
            ),
            group(
                "DayDivider",
                vec![chat::day_divider("Today 2:14 PM", theme)],
                theme,
            ),
        ],
        theme,
    );
    vec![buttons, fields, lines]
}

/// Overlays sit straight on the backdrop, as they do over the window, so their blur shows.
fn overlays_page(theme: &Theme) -> Vec<El> {
    const MENU_W: f32 = 190.0;
    let pane = |key: &str, name: &str| {
        col()
            .key(key.to_owned())
            .role("menu")
            .label(name.to_owned())
    };
    let item = |key: &str, says: Item| {
        menus::menu_item(button(key, says.label).role("menuitem"), says, theme)
    };
    let plain = |key: &str, label: &'static str| {
        item(
            key,
            Item {
                label,
                ..Item::default()
            },
        )
    };
    let stack = |name: &str, samples: Vec<El>| {
        col()
            .gap(tokens::GAP)
            .child(caption(name, theme))
            .children(samples)
    };
    let menus = col()
        .gap(tokens::INDENT)
        .child(stack(
            "Filter menu",
            vec![menus::menu(
                pane("g-menu-filter", "Filter"),
                MENU_W,
                vec![
                    item(
                        "g-filter-show",
                        Item {
                            label: "Show",
                            shortcut: "All  ›",
                            ..Item::default()
                        },
                    ),
                    item(
                        "g-filter-sort",
                        Item {
                            label: "Sort by",
                            shortcut: "Status  ›",
                            ..Item::default()
                        },
                    ),
                    menus::menu_divider(theme),
                    item(
                        "g-filter-top",
                        Item {
                            label: "Top-level bursts only",
                            checked: true,
                            ..Item::default()
                        },
                    ),
                    menus::menu_divider(theme),
                    plain("g-filter-reset", "Reset to defaults"),
                ],
                theme,
            )],
        ))
        .child(stack(
            "Burst and Team lead menu · first item lit",
            vec![menus::menu(
                pane("g-menu-burst", "Burst"),
                MENU_W,
                vec![
                    item(
                        "g-burst-open",
                        Item {
                            label: "Open in Rex",
                            lit: true,
                            ..Item::default()
                        },
                    ),
                    plain("g-burst-copy", "Copy block id"),
                ],
                theme,
            )],
        ))
        .child(stack(
            "Changes more menu",
            vec![menus::menu(
                pane("g-menu-changes", "Changes"),
                MENU_W,
                vec![
                    plain("g-changes-expand", "Expand all files"),
                    item(
                        "g-changes-wrap",
                        Item {
                            label: "Wrap long lines",
                            checked: true,
                            ..Item::default()
                        },
                    ),
                    menus::menu_divider(theme),
                    plain("g-changes-split", "Split view"),
                ],
                theme,
            )],
        ));
    let more_menus = col()
        .gap(tokens::INDENT)
        .child(stack(
            "Effort menu · a red item",
            vec![menus::menu(
                pane("g-menu-effort", "Effort"),
                // Paper's newer drawing of this menu, with the longer list, is wider.
                220.0,
                vec![
                    plain("g-effort-burst", "New burst…"),
                    plain("g-effort-settings", "Effort settings…"),
                    plain("g-effort-doctor", "Doctor"),
                    menus::menu_divider(theme),
                    plain("g-effort-sweep", "Sweep finished work…"),
                    item(
                        "g-effort-archive",
                        Item {
                            label: "Archive effort…",
                            danger: true,
                            ..Item::default()
                        },
                    ),
                ],
                theme,
            )],
        ))
        .child(stack(
            "Project picker",
            vec![menus::menu(
                pane("g-menu-project", "Projects"),
                MENU_W,
                vec![
                    menus::menu_host("studio", true, theme),
                    item(
                        "g-project-storefront",
                        Item {
                            label: "storefront",
                            checked: true,
                            ..Item::default()
                        },
                    ),
                    item(
                        "g-project-marketing",
                        Item {
                            label: "marketing-site",
                            alert: "2 need you",
                            ..Item::default()
                        },
                    ),
                    menus::menu_host("laptop · not reachable", false, theme),
                    plain("g-project-mobile", "mobile-app"),
                    menus::menu_divider(theme),
                    plain("g-project-add", "Add project…"),
                ],
                theme,
            )],
        ))
        .child(stack(
            "MenuCaption, and an item with a command and a note",
            vec![menus::menu(
                pane("g-menu-slash", "Commands"),
                MENU_W + 90.0,
                vec![
                    menus::menu_caption("Show", theme),
                    item(
                        "g-slash-compact",
                        Item {
                            label: "/compact",
                            note: "Shorten the conversation",
                            code: true,
                            ..Item::default()
                        },
                    ),
                    item(
                        "g-slash-open",
                        Item {
                            label: "Open in Rex",
                            shortcut: "⌘O",
                            ..Item::default()
                        },
                    ),
                ],
                theme,
            )],
        ));
    let usage = stack(
        "UsagePopover · two plans and a gateway",
        vec![popovers::usage_popover(
            col().key("g-usage").role("dialog").label("Usage"),
            button("g-usage-choose", "Choose what shows here"),
            vec![
                popovers::usage_provider(
                    Some("claude"),
                    "Claude",
                    "Max plan",
                    false,
                    vec![
                        popovers::usage_row(
                            "5-hour",
                            "Resets 5:10 PM",
                            "29% used",
                            0.29,
                            false,
                            theme,
                        ),
                        popovers::usage_row(
                            "Weekly",
                            "Resets Sat 5:00 AM",
                            "82% used",
                            0.82,
                            true,
                            theme,
                        ),
                    ],
                    theme,
                ),
                popovers::usage_provider(
                    Some("codex"),
                    "Codex",
                    "Plus plan",
                    true,
                    vec![
                        popovers::usage_row(
                            "5-hour",
                            "Resets 6:40 PM",
                            "12% used",
                            0.12,
                            false,
                            theme,
                        ),
                        popovers::usage_row(
                            "Weekly",
                            "Resets Mon 9:00 AM",
                            "46% used",
                            0.46,
                            false,
                            theme,
                        ),
                    ],
                    theme,
                ),
                popovers::usage_provider(
                    None,
                    "Vercel AI Gateway",
                    "Pay as you go",
                    true,
                    vec![
                        popovers::usage_row(
                            "This month",
                            "of $50 budget",
                            "$14.20",
                            0.284,
                            false,
                            theme,
                        ),
                        popovers::usage_row("deepseek-chat", "", "$9.80", 0.0, false, theme),
                        popovers::usage_row("deepseek-reasoner", "", "$4.40", 0.0, false, theme),
                    ],
                    theme,
                ),
            ],
            theme,
        )],
    );
    let fact = |label: &str, value: &str| popovers::hover_card_fact(label, value, theme);
    let cards = col()
        .gap(tokens::INDENT)
        .child(stack(
            "ConfirmDialog",
            vec![popovers::confirm_dialog(
                col()
                    .key("g-confirm")
                    .role("dialog")
                    .label("Retire 2 bursts?"),
                "Retire 2 bursts?",
                "promo-codes and docs-refresh will stop and leave the sidebar. Their branches \
                 and pull requests stay.",
                (button("g-confirm-cancel", "Cancel"), "Cancel"),
                (button("g-confirm-retire", "Retire"), "Retire"),
                theme,
            )],
        ))
        .child(stack(
            "HoverCard · with a note, without",
            vec![
                popovers::hover_card(
                    col().key("g-hover").role("tooltip").label("promo-codes"),
                    "promo-codes",
                    "CI failed 20 minutes ago",
                    "Left to do: the expired-code test still fails.",
                    vec![
                        fact("Pull request", "#129, checks failing"),
                        fact("Branch", "promo-codes"),
                        fact("Checkout", "storefront, writer"),
                        fact("Agent", "Codex, builder profile"),
                        fact("Started by", "Checkout"),
                    ],
                    theme,
                ),
                popovers::hover_card(
                    col()
                        .key("g-hover-plain")
                        .role("tooltip")
                        .label("cart-summary"),
                    "cart-summary",
                    "Working for 4 minutes",
                    "",
                    vec![fact("Branch", "cart-summary")],
                    theme,
                ),
            ],
        ));
    vec![menus, more_menus, usage, cards]
}

/// Paper's "Row panel", row for row: the same pane, labels and samples, so the two pictures
/// line up.
fn rows_page(g: &Gallery, theme: &Theme) -> Vec<El> {
    let label = |words: &str, below: f32| {
        el().px(tokens::PAD).pt(tokens::MARK).pb(below).child(
            text(words.to_owned())
                .font(tokens::FACT_MEDIUM)
                .color(theme.quiet),
        )
    };
    let base = SidebarRow {
        kind: RowKind::Burst,
        status: PixelStatus::Running,
        name: "",
        nested: true,
        note: None,
        owner: None,
        port: None,
        pull_request: None,
        harness: Some("claude"),
        selected: false,
        lit: false,
    };
    let tree = |says: SidebarRow| {
        let key = format!("g-row-{}{}", says.name, says.port.unwrap_or(""));
        let folds = matches!(says.kind, RowKind::Effort | RowKind::Lead);
        let open = says.note.is_none() && says.status != PixelStatus::Idle;
        sidebar::sidebar_row(
            &says,
            SidebarRowParts {
                open: button(&key, says.name),
                fold: folds.then(|| (open, button(&format!("{key}-fold"), "Show or hide bursts"))),
                menu: (says.kind != RowKind::Summary)
                    .then(|| button(&format!("{key}-menu"), "More actions")),
            },
            theme,
        )
    };
    let top = SidebarRow {
        nested: false,
        ..base.clone()
    };
    let fold = |open: Fold| {
        let toggle = |words: &str| {
            let key = format!("g-fold-{open:?}-{words}");
            Some((words.to_owned(), button(&key, words)))
        };
        sidebar::fold_line(toggle("4 finished"), toggle("3 shells"), open, theme)
            .expect("a fold line with both toggles")
    };
    let shell = SidebarRow {
        kind: RowKind::Shell,
        harness: None,
        ..base.clone()
    };
    let rows = vec![
        label("Sidebar row · Team lead", 2.0),
        tree(SidebarRow {
            kind: RowKind::Lead,
            name: "Team lead",
            ..top.clone()
        }),
        label("Sidebar row · effort: running, needs you, idle", 2.0),
        tree(SidebarRow {
            kind: RowKind::Effort,
            name: "Mobile nav",
            harness: Some("codex"),
            ..top.clone()
        }),
        tree(SidebarRow {
            kind: RowKind::Effort,
            status: PixelStatus::Asks,
            name: "Pricing page",
            note: Some("hero-copy is asking"),
            ..top.clone()
        }),
        tree(SidebarRow {
            kind: RowKind::Effort,
            status: PixelStatus::Idle,
            name: "Search filters",
            ..top.clone()
        }),
        label(
            "Sidebar row  ·  burst: running, needs you, failed, merged",
            2.0,
        ),
        tree(SidebarRow {
            name: "payment-form",
            pull_request: Some(PullRequest::Open),
            ..base.clone()
        }),
        tree(SidebarRow {
            status: PixelStatus::Asks,
            name: "gift-cards",
            note: Some("Ready to merge"),
            pull_request: Some(PullRequest::Ready),
            ..base.clone()
        }),
        tree(SidebarRow {
            status: PixelStatus::Failed,
            name: "promo-codes",
            note: Some("3 tests failing"),
            pull_request: Some(PullRequest::Failed),
            harness: Some("codex"),
            ..base.clone()
        }),
        tree(SidebarRow {
            status: PixelStatus::Idle,
            name: "address-lookup",
            pull_request: Some(PullRequest::Merged),
            ..base.clone()
        }),
        label(
            "Sidebar row · finished and unseen, waiting, started by a burst",
            tokens::HALF_PAD,
        ),
        tree(SidebarRow {
            status: PixelStatus::Unseen,
            name: "unsubscribe-link",
            pull_request: Some(PullRequest::Open),
            ..base.clone()
        }),
        tree(SidebarRow {
            status: PixelStatus::Waiting,
            name: "email-templates",
            harness: Some("codex"),
            ..base.clone()
        }),
        tree(SidebarRow {
            name: "cart-summary-tests",
            owner: Some("cart-summary"),
            harness: Some("codex"),
            ..base.clone()
        }),
        label("Sidebar row · hover, selected", tokens::HALF_PAD),
        tree(SidebarRow {
            name: "dependency-bump",
            pull_request: Some(PullRequest::Open),
            harness: Some("codex"),
            lit: true,
            ..base.clone()
        }),
        tree(SidebarRow {
            kind: RowKind::Effort,
            status: PixelStatus::Asks,
            name: "Onboarding emails",
            selected: true,
            ..top.clone()
        }),
        label("Sidebar row  ·  shell", tokens::HALF_PAD),
        tree(SidebarRow {
            name: "dev-server",
            port: Some(":5173"),
            ..shell.clone()
        }),
        tree(SidebarRow {
            name: "dev-server",
            owner: Some("cart-summary"),
            port: Some(":5174"),
            ..shell.clone()
        }),
        tree(SidebarRow {
            status: PixelStatus::Idle,
            name: "zsh",
            ..shell.clone()
        }),
        tree(SidebarRow {
            status: PixelStatus::Failed,
            name: "storybook",
            note: Some("Exited with code 1"),
            ..shell.clone()
        }),
        label(
            "Fold line · closed, finished open, shells open",
            tokens::HALF_PAD,
        ),
        fold(Fold::None),
        fold(Fold::Finished),
        fold(Fold::Shells),
        label(
            "Sidebar row · summary (drawn in the panel's Subagents)",
            tokens::HALF_PAD,
        ),
        tree(SidebarRow {
            kind: RowKind::Summary,
            name: "3 finished",
            harness: None,
            ..top.clone()
        }),
    ];
    let pane = |key: &'static str, parts: Vec<El>| {
        surface::glass(col(), theme)
            .key(key)
            .w(372.0)
            .self_start()
            .px(tokens::PAD + surface::EDGE)
            .pt(tokens::HALF_PAD + surface::EDGE)
            .pb(tokens::SYMBOL + surface::EDGE)
            .children(parts)
    };

    // Paper's "Ask card panel", card for card.
    let card = |key: &str,
                owner: PixelKind,
                name: &str,
                harness: &str,
                question: &str,
                answers: Vec<El>| {
        sidebar::ask_card(
            button(&format!("g-ask-{key}"), name),
            owner,
            name,
            Some(harness),
            question,
            answers,
            theme,
        )
    };
    let answer = |key: &str, words: &str, tone: Tone| {
        controls::ask_button(button(&format!("g-ask-{key}"), words), words, tone, theme)
    };
    let mic = |key: &str, listening: bool| {
        controls::voice_button(
            button(&format!("g-ask-{key}"), "Dictate a reply"),
            listening,
            theme,
        )
    };
    let tax = "The tax table has two rounding rules. Which one is right?";
    let typing = "Type a reply, then press Enter";
    let asks = vec![
        label("Ask card", 2.0),
        card(
            "choices",
            PixelKind::Burst,
            "cart-summary",
            "claude",
            "Keep the old tax rounding, or switch to per-line?",
            vec![
                answer("keep", "Keep old", Tone::Primary),
                answer("switch", "Switch to per-line", Tone::Secondary),
                answer("reply", "Reply…", Tone::Text),
            ],
        ),
        label("Ask card · from an effort’s orchestrator", tokens::HALF_PAD),
        card(
            "effort",
            PixelKind::Effort,
            "Orchestrator",
            "claude",
            "Ship behind a flag, or wait?",
            vec![
                answer("ship", "Ship behind a flag", Tone::Primary),
                answer("wait", "Wait", Tone::Secondary),
                answer("effort-reply", "Reply…", Tone::Text),
            ],
        ),
        label("Ask card · no choices: reply or speak", tokens::HALF_PAD),
        card(
            "plain",
            PixelKind::Burst,
            "cart-summary",
            "claude",
            tax,
            vec![
                answer("plain-reply", "Reply…", Tone::Text),
                mic("plain-mic", false),
            ],
        ),
        label("Ask card · replying", tokens::HALF_PAD),
        card(
            "replying",
            PixelKind::Burst,
            "cart-summary",
            "claude",
            tax,
            vec![
                controls::reply_field(
                    field(&g.reply, "g-ask-field", "Reply", |g| &mut g.reply),
                    typing,
                    theme,
                ),
                mic("replying-mic", false),
            ],
        ),
        label("Ask card · listening", tokens::HALF_PAD),
        card(
            "listening",
            PixelKind::Burst,
            "cart-summary",
            "claude",
            tax,
            vec![
                controls::reply_field(
                    field(&g.dictated, "g-ask-dictated", "Reply, dictating", |g| {
                        &mut g.dictated
                    }),
                    typing,
                    theme,
                ),
                mic("listening-mic", true),
            ],
        ),
        label(
            "Ask card · long question: three lines, then Open",
            tokens::HALF_PAD,
        ),
        card(
            "long",
            PixelKind::Burst,
            "cart-summary",
            "codex",
            "The tax table has two rounding rules and the old tests assume half-up on every \
             line. Before I change the rounding I need to know which of the two the finance \
             team signed off on.",
            vec![answer("open", "Open", Tone::Text)],
        ),
        label("Ask button · primary, secondary, text", 2.0),
        row()
            .gap(tokens::HALF_PAD)
            .px(tokens::PAD)
            .pt(tokens::HALF_PAD)
            .child(answer("b-keep", "Keep old", Tone::Primary))
            .child(answer("b-switch", "Switch to per-line", Tone::Secondary))
            .child(answer("b-reply", "Reply…", Tone::Text)),
    ];
    // The sidebar's own parts of Paper's "Control panel", in its order.
    let zone = |key: &str, filtered: bool, fold: Option<bool>| {
        let icon = |part: &str, name: &str, glyph: &'static Icon, lit: bool| {
            controls::icon_button(
                button(&format!("g-zone-{key}-{part}"), name),
                glyph,
                lit,
                theme,
            )
        };
        let mut actions = vec![
            icon("filter", "Filter bursts", &marks::FILTER, filtered),
            icon("add", "New effort", &marks::ADD, false),
        ];
        if let Some(open) = fold {
            let glyph = if open {
                &marks::CHEVRON_DOWN
            } else {
                &marks::CHEVRON_RIGHT
            };
            actions = vec![icon("fold", "Show or hide", glyph, false)];
        }
        controls::zone_label(
            if fold.is_some() { "Setup" } else { "Efforts" },
            actions,
            fold == Some(false),
            theme,
        )
    };
    let footer = |key: &str, project: bool, usage: Option<(bool, bool)>| {
        sidebar::footer_bar(
            project.then(|| button(&format!("g-foot-{key}-project"), "Project")),
            usage.map(|(low, open)| sidebar::Usage {
                button: button(&format!("g-foot-{key}-usage"), "Usage"),
                low,
                open,
            }),
            button(&format!("g-foot-{key}-settings"), "Settings"),
            theme,
        )
    };
    let parts = vec![
        label("Zone label", 2.0),
        zone("plain", false, None),
        label("Zone label · a filter is set", tokens::HALF_PAD),
        zone("set", true, None),
        label("Zone label · folds: open, closed", tokens::HALF_PAD),
        zone("open", false, Some(true)),
        zone("closed", false, Some(false)),
        label("Health line · with its action, without", tokens::HALF_PAD),
        col().w(300.0).child(sidebar::health_line(
            "Engine stopped",
            Some((button("g-part-health", "Start it"), "Start it")),
            theme,
        )),
        col()
            .w(300.0)
            .pt(tokens::HALF_PAD)
            .child(sidebar::health_line("studio is not reachable", None, theme)),
        label("Footer bar", tokens::HALF_PAD),
        footer("ok", true, Some((false, false))),
        label(
            "Footer bar · a limit is low, popover open",
            tokens::HALF_PAD,
        ),
        footer("low", true, Some((true, false))),
        footer("open", true, Some((false, true))),
        label("Footer bar · no ring, no Project link", tokens::HALF_PAD),
        footer("bare", true, None),
        footer("none", false, None),
    ];
    vec![
        pane("g-rows", rows),
        pane("g-asks", asks),
        pane("g-parts", parts),
    ]
}

/// Paper's "Components · panel" sheet, group for group at the same offsets, then two columns
/// for the panel's parts that Paper draws only on its States page, in the panels it draws them
/// in.
fn panel_page(g: &Gallery, theme: &Theme) -> Vec<El> {
    let pane = |words: &str, lines: Vec<El>| {
        col()
            .gap(tokens::GAP)
            .child(text(words.to_owned()).font(tokens::MENU).color(theme.text))
            .child(panel::glass_panel(true, lines, theme).key(format!("g-pane-{words}")))
    };
    let column = |groups: Vec<El>| col().w(tokens::PANEL_W).gap(28.0).children(groups);
    let tabs = |key: &str, names: &[(&'static str, &'static str)], open: &str, burst: bool| {
        let list = names.iter().map(|&(label, count)| panel::Tab {
            button: button(&format!("g-tabs-{key}-{label}"), label),
            label,
            count,
            open: label == open,
        });
        panel::panel_tabs(
            list.collect(),
            burst.then(|| button(&format!("g-tabs-{key}-collapse"), "Close the panel")),
            theme,
        )
    };
    const EFFORT_TABS: [(&str, &str); 4] = [
        ("Details", ""),
        ("Checkouts", ""),
        ("Work", ""),
        ("Notes", ""),
    ];
    // A work row: "t" a ticket, "p" a pull request; then its title, linked ticket, reference,
    // status and tone. Only the row that needs you has a button.
    let work_item = |key: &str,
                     kind: &str,
                     title: &'static str,
                     ticket: &'static str,
                     reference: &'static str,
                     status: &'static str,
                     tone: panel::WorkTone| {
        let needs = tone == panel::WorkTone::Needs;
        let row = panel::WorkRow {
            pull_request: kind == "p",
            title,
            ticket: (!ticket.is_empty()).then_some(ticket),
            reference,
            status,
            tone,
        };
        let action = needs.then(|| (button(&format!("g-work-{key}"), title), "Open pull request"));
        (row, action)
    };
    let work = |key: &str, kind: &str, title, ticket, reference, status, tone| {
        let (row, action) = work_item(key, kind, title, ticket, reference, status, tone);
        panel::work_row(&row, action, theme)
    };
    let file = |key: &str,
                name: &str,
                folder: &str,
                added: &str,
                removed: &str,
                open: bool,
                change: panel::FileChange| {
        panel::file_row(
            &panel::FileRow {
                name,
                folder,
                added: (!added.is_empty()).then_some(added),
                removed: (!removed.is_empty()).then_some(removed),
                open,
                change,
            },
            button(&format!("g-file-{key}-{name}"), name),
            theme,
        )
    };
    // A checkout lane: its branch, the agents in it (a name where Paper shows one), then what
    // is wrong, its uncommitted work and its pull request with its number.
    type Agents<'a> = &'a [(Option<&'a str>, PixelStatus)];
    let lane = |key: &str,
                branch: &str,
                agents: Agents,
                trouble: &str,
                changes: &str,
                pull_request: Option<(PullRequest, &str)>| {
        let agents = agents.iter().enumerate().map(|(at, &(name, status))| {
            panel::lane_agent(
                row()
                    .key(format!("g-lane-{key}-{branch}-{at}"))
                    .role("img")
                    .label(format!("{}, {status:?}", name.unwrap_or(branch))),
                name,
                status,
                theme,
            )
        });
        panel::checkout_lane(
            &panel::CheckoutLane {
                branch,
                fork: branch != "main",
                changes: (!changes.is_empty()).then_some(changes),
                pull_request: pull_request.map(|(state, _)| state),
                number: pull_request.map(|(_, number)| number),
                trouble: (!trouble.is_empty()).then_some(trouble),
                finished: key == "finished",
            },
            agents.collect(),
            theme,
        )
    };
    // A checkout of the Checkouts tab, which has no room for its agents' names.
    let tab_lane = |key: &str,
                    branch: &'static str,
                    agents: &[PixelStatus],
                    trouble: &'static str,
                    changes: &'static str,
                    pull_request: Option<(PullRequest, &'static str)>| {
        let agents = agents.iter().enumerate().map(|(at, &status)| {
            let agent = row()
                .key(format!("g-lane-{key}-{branch}-{at}"))
                .role("img")
                .label(format!("{branch}, {status:?}"));
            (agent, status)
        });
        tabs::Lane {
            lane: panel::CheckoutLane {
                branch,
                fork: branch != "main",
                changes: (!changes.is_empty()).then_some(changes),
                pull_request: pull_request.map(|(state, _)| state),
                number: pull_request.map(|(_, number)| number),
                trouble: (!trouble.is_empty()).then_some(trouble),
                finished: false,
            },
            agents: agents.collect(),
        }
    };
    // The Checkouts tab under its strip: its lanes, then the ones that wait.
    let checkouts = |key: &str, lanes: Vec<tabs::Lane>, queued: Vec<tabs::Lane>| {
        let lines = tabs::checkouts(
            tabs::Checkouts {
                count: "5 checkouts",
                note: "1 needs a look",
                finished: Some((
                    button(&format!("g-lanes-{key}-finished"), "Show finished"),
                    "Show finished (2)",
                )),
                lanes,
                queued,
            },
            theme,
        );
        let strip = tabs(key, &EFFORT_TABS, "Checkouts", false);
        std::iter::once(strip).chain(lines).collect::<Vec<El>>()
    };
    // A file of the Changes tab, open when it has diff lines to show.
    let changed = |key: &str,
                   name: &'static str,
                   folder: &'static str,
                   added: &'static str,
                   removed: &'static str,
                   change: panel::FileChange,
                   lines: Vec<(&'static str, panel::Change, &'static str)>| {
        tabs::ChangedFile {
            row: panel::FileRow {
                name,
                folder,
                added: (!added.is_empty()).then_some(added),
                removed: (!removed.is_empty()).then_some(removed),
                open: !lines.is_empty(),
                change,
            },
            button: button(&format!("g-file-{key}-{name}"), name),
            lines,
        }
    };
    // Paper's four changed files, the first with its diff when there is one to show.
    let four_files = |key: &str, diff: Vec<(&'static str, panel::Change, &'static str)>| {
        use panel::FileChange::{Deleted, Edited, New};
        vec![
            changed(
                key,
                "CartSummary.tsx",
                "src/checkout",
                "96",
                "31",
                Edited,
                diff,
            ),
            changed(key, "totals.ts", "src/checkout", "58", "", New, vec![]),
            changed(key, "totals.test.ts", "src/checkout", "28", "", New, vec![]),
            changed(
                key,
                "OldSummary.tsx",
                "src/checkout/legacy",
                "",
                "6",
                Deleted,
                vec![],
            ),
        ]
    };
    // The Changes tab under its strip. `whole`: the summary has the line counts and what they
    // are compared with. `more`: whether the more button's menu is open, `None` for no button.
    // `last`: the open filter field, or the message for a filter that matches nothing.
    let changes = |key: &str,
                   count: &'static str,
                   whole: bool,
                   more: Option<bool>,
                   files: Vec<tabs::ChangedFile>,
                   last: (Option<(El, &'static str, El)>, Option<El>)| {
        let (field, message) = last;
        let filtered = field.is_some() || message.is_some();
        let lines = tabs::changes(
            tabs::Changes {
                summary: panel::ChangesSummary {
                    files: count,
                    added: whole.then_some("+182"),
                    removed: whole.then_some("−37"),
                    compared: whole.then_some("cart-summary, since it branched from main"),
                    filtered,
                    divider: !filtered,
                },
                filter: button(&format!("g-changes-{key}-filter"), "Filter files"),
                more: more.map(|open| {
                    (
                        button(&format!("g-changes-{key}-more"), "More view options"),
                        open,
                    )
                }),
                field,
                files,
                message,
            },
            theme,
        );
        let strip = tabs(key, &[("Details", ""), ("Changes", "4")], "Changes", true);
        std::iter::once(strip).chain(lines).collect::<Vec<El>>()
    };
    let verdict = |state: panel::Verdict| {
        panel::verdict_bar(
            state,
            "refund tests are missing",
            button(&format!("g-verdict-{state:?}-accept"), "Accept"),
            button(&format!("g-verdict-{state:?}-reject"), "Reject"),
            theme,
        )
    };
    let tone =
        |key: &str, label: &str, tone| controls::ask_button(button(key, label), label, tone, theme);
    use panel::{Change, FileChange, ReportLine, Verdict, WorkTone};
    vec![
        column(vec![
            pane(
                "Panel tabs: working burst, finished burst, shell",
                vec![
                    tabs(
                        "working",
                        &[("Details", ""), ("Changes", "4")],
                        "Details",
                        true,
                    ),
                    tabs(
                        "finished",
                        &[("Details", ""), ("Changes", "4"), ("Report", "")],
                        "Report",
                        true,
                    ),
                    tabs("shell", &[("Details", "")], "Details", true),
                ],
            ),
            pane(
                "Work row: plain, needs you, failed, merged",
                vec![
                    work(
                        "ticket",
                        "t",
                        "Gift card redemption",
                        "",
                        "EFT-217",
                        "In Review",
                        WorkTone::Plain,
                    ),
                    work(
                        "needs",
                        "p",
                        "Add gift card redemption",
                        "",
                        "#126",
                        "Ready to merge",
                        WorkTone::Needs,
                    ),
                    work(
                        "failed",
                        "p",
                        "Add promo codes",
                        "",
                        "#129",
                        "Checks failed",
                        WorkTone::Failed,
                    ),
                    work(
                        "merged",
                        "p",
                        "Rework the payment form",
                        "",
                        "#118",
                        "Merged",
                        WorkTone::Merged,
                    ),
                    work(
                        "linked",
                        "p",
                        "Add gift card redemption",
                        "EFT-217",
                        "#126",
                        "Checks running",
                        WorkTone::Plain,
                    ),
                ],
            ),
            pane(
                "Meter: normal and low",
                vec![
                    controls::meter("5-hour", "71% left", 0.71, false, theme),
                    controls::meter("Weekly", "18% left", 0.18, true, theme),
                ],
            ),
            pane(
                "Detail row: text and code",
                vec![
                    panel::detail_row("Profile", "writer", false, theme),
                    panel::detail_row(
                        "Folder",
                        "~/dev/storefront/.worktrees/gift-cards",
                        true,
                        theme,
                    ),
                ],
            ),
            pane(
                "Orchestrator task text, then the handoff's paragraphs",
                vec![
                    panel::section_head("Orchestrator", "Waiting for your answer", vec![], theme),
                    panel::task_text(
                        "Redesign the checkout: payment form, cart summary and gift cards. One \
                         writer per checkout; check each report before it reaches me.",
                        theme,
                    ),
                    panel::section_head(
                        "Handoff",
                        "Written 3:10 PM",
                        vec![
                            (button("g-handoff-copy", "Copy the handoff"), "Copy"),
                            (
                                button("g-handoff-rewrite", "Rewrite the handoff"),
                                "Rewrite",
                            ),
                        ],
                        theme,
                    ),
                    panel::handoff_text(
                        &[
                            "The payment form is rebuilt and ready to merge (#126). The cart \
                             summary is in review (#131). Promo codes has 3 failing tests.",
                            "Open question: store credit now or wait for the API.",
                        ],
                        theme,
                    ),
                ],
            ),
            pane(
                "Task block: a task with its finish line, without it, a command",
                vec![
                    panel::task_block(
                        "Task",
                        "Show tax and shipping in the cart summary, with a totals reducer the \
                         payment form can reuse. Keep the old summary behind checkout_v2.",
                        "Done when a pull request is open and tests and typecheck pass",
                        false,
                        theme,
                    ),
                    panel::task_block(
                        "Orchestrator",
                        "Add promo codes to checkout: one code per order, checked against the \
                         promotions service.",
                        "",
                        false,
                        theme,
                    ),
                    panel::task_block("Command", "pnpm dev --port 5173", "", true, theme),
                ],
            ),
        ]),
        column(vec![
            pane(
                "File row: open, new, deleted",
                vec![
                    file(
                        "sheet",
                        "CartSummary.tsx",
                        "src/checkout",
                        "96",
                        "31",
                        true,
                        FileChange::Edited,
                    ),
                    file(
                        "sheet",
                        "totals.ts",
                        "src/checkout",
                        "58",
                        "",
                        false,
                        FileChange::New,
                    ),
                    file(
                        "sheet",
                        "OldSummary.tsx",
                        "src/checkout/legacy",
                        "",
                        "6",
                        false,
                        FileChange::Deleted,
                    ),
                ],
            ),
            pane(
                "Diff line: same, removed, added",
                vec![
                    panel::diff_line(
                        Some("41"),
                        Change::Same,
                        "  const items = useCart();",
                        theme,
                    ),
                    panel::diff_line(
                        Some("42"),
                        Change::Removed,
                        "  const total = sum(items);",
                        theme,
                    ),
                    panel::diff_line(
                        Some("42"),
                        Change::Added,
                        "  const totals = useTotals(items);",
                        theme,
                    ),
                ],
            ),
            pane(
                "Verdict bar: waiting, accepted, rejected, no orchestrator",
                vec![
                    verdict(Verdict::Waiting),
                    verdict(Verdict::Accepted),
                    verdict(Verdict::Rejected),
                    verdict(Verdict::Unreviewed),
                    verdict(Verdict::YouAccepted),
                    verdict(Verdict::YouRejected),
                ],
            ),
            pane(
                "Button tones added: needs you, finished, failed",
                vec![
                    row()
                        .px(tokens::PAD)
                        .py(tokens::TIGHT)
                        .gap(tokens::GAP)
                        .child(tone("g-tone-needs", "Open pull request", Tone::Needs))
                        .child(tone("g-tone-finished", "Accept", Tone::Finished))
                        .child(tone("g-tone-failed", "Stop", Tone::Failed)),
                ],
            ),
            // Unframed, the panel fills the height it is given and brings no glass of its own.
            col()
                .gap(tokens::GAP)
                .child(
                    text("Glass panel · unframed, inside a window's glass")
                        .font(tokens::MENU)
                        .color(theme.text),
                )
                .child(surface::glass(row(), theme).h(120.0).self_start().child(
                    panel::glass_panel(
                        false,
                        vec![tabs("unframed", &[("Details", "")], "Details", true)],
                        theme,
                    ),
                )),
            pane(
                "Subagents, then Setup closed",
                vec![
                    controls::zone_label("Subagents", vec![], false, theme),
                    panel::subagent_list(vec![
                        sidebar::sidebar_row(
                            &SidebarRow {
                                kind: RowKind::Burst,
                                status: PixelStatus::Running,
                                name: "Explore checkout routes",
                                nested: false,
                                note: None,
                                owner: Some("Haiku 4.5"),
                                port: None,
                                pull_request: None,
                                harness: None,
                                selected: false,
                                lit: false,
                            },
                            SidebarRowParts {
                                open: button("g-subagent", "Explore checkout routes"),
                                fold: None,
                                menu: None,
                            },
                            theme,
                        ),
                        crate::glass_panel_preview::finished_subagents(
                            "g-subagents-finished",
                            theme,
                        ),
                    ]),
                    panel::setup(
                        Some((button("g-setup-closed", "Show the setup"), false)),
                        "",
                        "",
                        theme,
                    ),
                ],
            ),
            pane(
                "Setup: a shell's, without a fold",
                vec![panel::setup(
                    None,
                    "payment-form",
                    "~/dev/storefront/.worktrees/payment-form",
                    theme,
                )],
            ),
            pane(
                "Setup: open (not in Paper)",
                vec![panel::setup(
                    Some((button("g-setup-open", "Hide the setup"), true)),
                    "payment-form",
                    "~/dev/storefront/.worktrees/payment-form",
                    theme,
                )],
            ),
        ]),
        column(vec![
            pane(
                "Panel · Changes",
                changes(
                    "changes",
                    "4 files",
                    true,
                    Some(false),
                    four_files(
                        "changes",
                        vec![
                            ("41", Change::Same, "  const items = useCart();"),
                            ("42", Change::Removed, "  const total = sum(items);"),
                            ("42", Change::Added, "  const totals = useTotals(items);"),
                            ("43", Change::Added, "  const { tax, shipping } = totals;"),
                            ("44", Change::Same, " "),
                            ("45", Change::Same, "  return ("),
                            ("46", Change::Removed, "    <Total value={total} />"),
                            ("46", Change::Added, "    <Totals {...totals} />"),
                        ],
                    ),
                    (None, None),
                ),
            ),
            pane(
                "More menu open",
                changes(
                    "more",
                    "4 files",
                    true,
                    Some(true),
                    four_files("more", vec![]),
                    (None, None),
                ),
            ),
            pane(
                "Changes with a filter that matches nothing",
                changes(
                    "none",
                    "0 of 4 files",
                    false,
                    None,
                    vec![],
                    (
                        // Not in Paper's drawing: the maintainer decided the field stays.
                        Some((
                            field(&g.no_match, "g-changes-none-field", "Filter files", |g| {
                                &mut g.no_match
                            }),
                            "Filter files",
                            button("g-changes-none-clear", "Clear filter"),
                        )),
                        Some(panel::panel_message(
                            "No changed file matches “README”",
                            "The filter looks at file names and folders.",
                            Some((button("g-message-clear", "Clear filter"), "Clear filter")),
                            theme,
                        )),
                    ),
                ),
            ),
            pane(
                "Details did not load",
                vec![
                    tabs("failed", &[("Details", "")], "Details", true),
                    panel::panel_message(
                        "Details for cart-summary did not load",
                        "Check that the Effort engine is running, then try again.",
                        Some((button("g-message-retry", "Try again"), "Try again")),
                        theme,
                    ),
                ],
            ),
            pane(
                "Panel message · title alone, no button (not in Paper)",
                vec![
                    panel::panel_message("Nothing has changed yet", "", None, theme),
                    panel::panel_message("GitHub did not answer", "Data is 40m old", None, theme),
                ],
            ),
        ]),
        column(vec![
            pane(
                "Right panel · Checkouts",
                checkouts(
                    "checkouts",
                    vec![
                        tab_lane("all", "main", &[], "", "", None),
                        tab_lane(
                            "all",
                            "checkout-redesign",
                            &[PixelStatus::Asks],
                            "",
                            "",
                            None,
                        ),
                        tab_lane(
                            "all",
                            "cart-summary",
                            &[PixelStatus::Running],
                            "",
                            "3 uncommitted",
                            Some((PullRequest::Open, "#131")),
                        ),
                        tab_lane(
                            "all",
                            "gift-cards",
                            &[PixelStatus::Asks, PixelStatus::Running],
                            "Two writers",
                            "7 uncommitted",
                            None,
                        ),
                        tab_lane(
                            "all",
                            "payment-form",
                            &[PixelStatus::Unseen],
                            "",
                            "",
                            Some((PullRequest::Ready, "#126")),
                        ),
                    ],
                    vec![],
                ),
            ),
            pane("Right panel · Work", {
                let rows = tabs::work(
                    vec![
                        work_item(
                            "effort",
                            "t",
                            "Checkout redesign",
                            "",
                            "EFT-210",
                            "1 done · 2 in review · 1 in progress",
                            WorkTone::Plain,
                        ),
                        work_item(
                            "effort-needs",
                            "p",
                            "Rebuild the payment form",
                            "EFT-212",
                            "#126",
                            "Ready to merge",
                            WorkTone::Needs,
                        ),
                        work_item(
                            "effort-plain",
                            "p",
                            "Show tax and shipping in the cart summary",
                            "EFT-214",
                            "#131",
                            "Checks running",
                            WorkTone::Plain,
                        ),
                        work_item(
                            "effort-merged",
                            "p",
                            "Order summary totals",
                            "EFT-211",
                            "#119",
                            "Merged",
                            WorkTone::Merged,
                        ),
                    ],
                    theme,
                );
                let strip = tabs("work", &EFFORT_TABS, "Work", false);
                std::iter::once(strip).chain(rows).collect()
            }),
            pane(
                "Right panel · Checkouts, with queued bursts",
                checkouts(
                    "queued",
                    vec![
                        tab_lane("queued", "main", &[], "", "", None),
                        tab_lane(
                            "queued",
                            "cart-summary",
                            &[PixelStatus::Running],
                            "",
                            "3 uncommitted",
                            Some((PullRequest::Open, "#131")),
                        ),
                        tab_lane(
                            "queued",
                            "payment-form",
                            &[PixelStatus::Unseen],
                            "",
                            "",
                            Some((PullRequest::Ready, "#126")),
                        ),
                    ],
                    vec![
                        tab_lane(
                            "queued",
                            "totals-rounding",
                            &[PixelStatus::Idle],
                            "",
                            "After cart-summary",
                            None,
                        ),
                        tab_lane(
                            "queued",
                            "confirmation-page",
                            &[PixelStatus::Idle],
                            "",
                            "After totals-rounding",
                            None,
                        ),
                    ],
                ),
            ),
            // As wide as Paper's archived dashboard draws them, the only place agents are named.
            col()
                .w(702.0)
                .child(
                    text("Checkout lane · agents named; finished, failed, merged (not in Paper)")
                        .font(tokens::MENU)
                        .color(theme.text)
                        .pb(tokens::GAP),
                )
                .child(lane(
                    "named",
                    "gift-cards",
                    &[
                        (Some("gift-cards"), PixelStatus::Asks),
                        (Some("gift-cards-tests"), PixelStatus::Running),
                    ],
                    "Two writers",
                    "7 uncommitted",
                    None,
                ))
                .child(lane(
                    "named",
                    "payment-form",
                    &[(Some("payment-form"), PixelStatus::Running)],
                    "",
                    "3 uncommitted",
                    Some((PullRequest::Open, "#131")),
                ))
                .child(lane(
                    "finished",
                    "promo-codes",
                    &[(Some("promo-codes"), PixelStatus::Failed)],
                    "",
                    "",
                    Some((PullRequest::Failed, "#129")),
                ))
                .child(lane(
                    "finished",
                    "order-totals",
                    &[],
                    "",
                    "",
                    Some((PullRequest::Merged, "#119")),
                )),
            // As wide as Paper draws it on the chat sheet, under an opened Edit row.
            col()
                .gap(tokens::GAP)
                .child(
                    text("Diff block · the chat's plain lines")
                        .font(tokens::MENU)
                        .color(theme.text),
                )
                .child(
                    panel::diff_block(
                        vec![
                            panel::diff_line(
                                None,
                                Change::Removed,
                                "return subtotal + tax;",
                                theme,
                            ),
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
                    .w(619.0),
                ),
        ]),
        column(vec![pane(
            "Report body",
            vec![panel::report_body(
                "Gift card redemption",
                &[
                    ReportLine::Paragraph(
                        "Gift cards can be redeemed at checkout and stack with one promo code. \
                         A card that does not cover the total leaves the rest to the payment \
                         form.",
                    ),
                    ReportLine::Heading("What changed"),
                    ReportLine::Point(
                        "A gift card field in the payment step, with the remaining balance \
                         shown once a code is applied.",
                    ),
                    ReportLine::Point("Balance checks go through the new /gift-cards endpoint."),
                    ReportLine::Point(
                        "The order total is worked out in the totals reducer, so the cart \
                         summary and receipt agree.",
                    ),
                    ReportLine::Heading("Checked"),
                    ReportLine::Point("22 tests added, all passing. Typecheck passes."),
                    ReportLine::Point(
                        "Paid one order with a gift card alone and one split with a card, in \
                         the local shop.",
                    ),
                    ReportLine::Heading("Not done"),
                    ReportLine::Point(
                        "Refunds to a gift card. They still go to the original card.",
                    ),
                    ReportLine::Point("Expired cards show the general error message."),
                ],
                theme,
            )],
        )]),
        column(vec![
            pane(
                "Shell details",
                vec![panel::shell_details(
                    "pnpm dev --port 5173",
                    Some((
                        button("g-shell-open", "Open localhost:5173"),
                        "Open localhost:5173",
                    )),
                    Some((button("g-shell-stop", "Stop the shell"), "Stop")),
                    theme,
                )],
            ),
            pane(
                "Shell details · no buttons (not in Paper)",
                vec![panel::shell_details("pnpm test --watch", None, None, theme)],
            ),
            pane(
                "Reject reason form, after Reject… is pressed",
                vec![panel::reject_form(
                    "gift-cards",
                    field(&g.reason, "g-reject-reason", "What is missing?", |g| {
                        &mut g.reason
                    }),
                    button("g-reject-cancel", "Cancel"),
                    button("g-reject-send", "Send rejection"),
                    theme,
                )],
            ),
            pane(
                "Changes filter field, under the summary",
                changes(
                    "filter",
                    "4 files",
                    true,
                    Some(false),
                    vec![
                        changed(
                            "filter",
                            "totals.ts",
                            "src/checkout",
                            "58",
                            "",
                            FileChange::New,
                            vec![],
                        ),
                        changed(
                            "filter",
                            "totals.test.ts",
                            "src/checkout",
                            "28",
                            "",
                            FileChange::New,
                            vec![],
                        ),
                    ],
                    (
                        Some((
                            field(&g.filter, "g-changes-filter", "Filter files", |g| {
                                &mut g.filter
                            }),
                            "Filter files",
                            button("g-changes-filter-clear", "Clear filter"),
                        )),
                        None,
                    ),
                ),
            ),
            pane(
                "Loading placeholder",
                vec![
                    panel::loading_placeholder(theme)
                        .key("g-loading")
                        .role("status")
                        .label("Loading the details"),
                ],
            ),
        ]),
    ]
}

pub fn view(g: &Gallery, cx: &mut Cx<Shell>) -> El {
    let theme = Theme::glass();
    let (width, height) = cx.window_size();
    let sheets = match g.page {
        Page::Foundations => foundations_page(&theme),
        Page::Marks => marks_page(&theme),
        Page::Controls => controls_page(g, &theme),
        Page::Overlays => overlays_page(&theme),
        Page::Rows => rows_page(g, &theme),
        Page::Panel => panel_page(g, &theme),
        Page::Chat => crate::glass_chat_gallery::page(g, &theme),
        Page::ChatScene(scene) => {
            return crate::glass_chat_preview::view(scene, g, [width, height], &theme);
        }
    };
    // The panel and chat pages keep the margins of Paper's sheets, so the two pictures line up.
    let inset = match g.page {
        Page::Panel | Page::Chat => [80.0, 64.0, 60.0],
        _ => [tokens::INDENT; 3],
    };
    el().key("glass-gallery")
        .w_full()
        .h_full()
        .child(surface::backdrop(&theme, [width, height]))
        .child(
            row()
                .w_full()
                .h_full()
                .px(inset[0])
                .py(inset[1])
                .gap(inset[2])
                .items_start()
                .children(sheets),
        )
}
