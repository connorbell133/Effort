//! The redesign's sidebar on sample data (`--scene glass-sidebar`): the storefront story from the
//! Paper file, so the building blocks in `ui/` can be seen and pressed before the real sidebar
//! is rebuilt from them. This file is scaffolding and goes when that lands.

use rune::{Align, Cx, El, Side, TextEdit, Tx, col, el, row, text_input};

use crate::Shell;
use crate::ui::controls::Tone;
use crate::ui::marks::{PixelKind, PixelStatus, PullRequest};
use crate::ui::menus::{self, Item};
use crate::ui::sidebar::{self, Fold, RowKind, Sidebar, SidebarRow, SidebarRowParts};
use crate::ui::tokens::{self, Theme};
use crate::ui::{controls, popovers, surface};

/// What is open over the sidebar.
#[derive(Clone, Copy, PartialEq)]
pub enum Overlay {
    /// The menu of the row with this name.
    RowMenu(&'static str),
    /// The filter menu, from the Efforts label's filter button.
    Filter,
    /// The project picker, from the project's name.
    Project,
    /// The usage popover, from the footer's ring.
    Usage,
}

/// What the person has done in the preview.
pub struct Preview {
    /// The one menu or popover that is open.
    overlay: Option<Overlay>,
    /// The one effort that is open.
    open: Option<&'static str>,
    lead_open: bool,
    selected: &'static str,
    fold: Fold,
    top_level: bool,
    stopped: bool,
    search: TextEdit,
    reply: TextEdit,
    /// The ask card shows its reply field in place of "Reply…".
    replying: bool,
    /// The right panel's drawing to show in place of the sidebar.
    panel: Option<crate::glass_panel_preview::Scene>,
    /// What is typed into that drawing's fields.
    pub(crate) fields: crate::glass_panel_preview::Fields,
    /// The whole window to show around the sidebar, on the sample data every screen shares.
    pub(crate) window: Option<crate::glass_window_preview::State>,
}

impl Default for Preview {
    fn default() -> Self {
        Self {
            overlay: None,
            open: Some("Checkout redesign"),
            lead_open: true,
            selected: "cart-summary",
            fold: Fold::None,
            top_level: false,
            stopped: false,
            search: TextEdit::default(),
            reply: TextEdit::default(),
            replying: false,
            panel: None,
            fields: Default::default(),
            window: None,
        }
    }
}

impl Preview {
    /// The preview with `overlay` already open, for a scene that shows it.
    pub fn showing(overlay: Overlay) -> Self {
        Self {
            overlay: Some(overlay),
            ..Self::default()
        }
    }

    /// The preview of one of the right panel's drawings, for a scene that shows it.
    pub fn panel(scene: crate::glass_panel_preview::Scene) -> Self {
        let mut preview = Self {
            panel: Some(scene),
            ..Self::default()
        };
        preview.fields.rejecting = scene == crate::glass_panel_preview::Scene::BurstReportRejecting;
        preview
    }

    /// The preview of one of Paper's whole windows, with the row its chat belongs to lit.
    pub fn window(scene: crate::glass_window_preview::Scene) -> Self {
        Self {
            selected: scene.open(),
            window: Some(crate::glass_window_preview::State::new(scene)),
            ..Self::default()
        }
    }
}

/// One row of the story.
#[derive(Clone, Copy)]
struct Sample {
    kind: RowKind,
    status: PixelStatus,
    name: &'static str,
    note: Option<&'static str>,
    owner: Option<&'static str>,
    port: Option<&'static str>,
    pull_request: Option<PullRequest>,
    harness: Option<&'static str>,
    /// The question a burst asks: it is drawn as an ask card.
    ask: Option<&'static str>,
}

const fn burst(name: &'static str) -> Sample {
    Sample {
        kind: RowKind::Burst,
        status: PixelStatus::Running,
        name,
        note: None,
        owner: None,
        port: None,
        pull_request: None,
        harness: None,
        ask: None,
    }
}

struct Effort {
    row: Sample,
    /// What a closed effort says needs you inside it.
    closed_note: Option<&'static str>,
    bursts: &'static [Sample],
    finished: &'static [Sample],
    shells: &'static [Sample],
}

const LEAD: Effort = Effort {
    row: Sample {
        kind: RowKind::Lead,
        harness: Some("claude"),
        ..burst("Team lead")
    },
    closed_note: None,
    bursts: &[
        Sample {
            pull_request: Some(PullRequest::Open),
            harness: Some("codex"),
            ..burst("dependency-bump")
        },
        Sample {
            harness: Some("claude"),
            ..burst("flaky-tests")
        },
    ],
    finished: &[],
    shells: &[],
};

const EFFORTS: &[Effort] = &[
    Effort {
        row: Sample {
            kind: RowKind::Effort,
            status: PixelStatus::Asks,
            harness: Some("claude"),
            ..burst("Checkout redesign")
        },
        closed_note: Some("cart-summary is asking"),
        bursts: &[
            Sample {
                status: PixelStatus::Asks,
                harness: Some("claude"),
                ask: Some("Keep the old tax rounding, or switch to per-line?"),
                ..burst("cart-summary")
            },
            Sample {
                status: PixelStatus::Asks,
                note: Some("Ready to merge"),
                pull_request: Some(PullRequest::Ready),
                harness: Some("claude"),
                ..burst("gift-cards")
            },
            Sample {
                status: PixelStatus::Failed,
                note: Some("3 tests failing"),
                pull_request: Some(PullRequest::Failed),
                harness: Some("codex"),
                ..burst("promo-codes")
            },
            Sample {
                pull_request: Some(PullRequest::Open),
                harness: Some("claude"),
                ..burst("payment-form")
            },
            Sample {
                harness: Some("codex"),
                ..burst("cart-summary-tests")
            },
        ],
        finished: &[
            Sample {
                status: PixelStatus::Idle,
                pull_request: Some(PullRequest::Merged),
                harness: Some("claude"),
                ..burst("address-lookup")
            },
            Sample {
                status: PixelStatus::Idle,
                pull_request: Some(PullRequest::Merged),
                harness: Some("claude"),
                ..burst("order-emails")
            },
            Sample {
                status: PixelStatus::Idle,
                harness: Some("codex"),
                ..burst("tax-table")
            },
            Sample {
                status: PixelStatus::Idle,
                harness: Some("claude"),
                ..burst("shipping-rates")
            },
        ],
        shells: &[
            Sample {
                kind: RowKind::Shell,
                port: Some(":5173"),
                ..burst("dev-server")
            },
            Sample {
                kind: RowKind::Shell,
                status: PixelStatus::Idle,
                ..burst("zsh")
            },
            Sample {
                kind: RowKind::Shell,
                status: PixelStatus::Failed,
                note: Some("Exited with code 1"),
                ..burst("storybook")
            },
        ],
    },
    Effort {
        row: Sample {
            kind: RowKind::Effort,
            status: PixelStatus::Asks,
            harness: Some("claude"),
            ..burst("Onboarding emails")
        },
        closed_note: Some("Ship behind a flag, or wait?"),
        bursts: &[burst("welcome-series")],
        finished: &[],
        shells: &[],
    },
    Effort {
        row: Sample {
            kind: RowKind::Effort,
            status: PixelStatus::Asks,
            harness: Some("claude"),
            ..burst("Pricing page")
        },
        closed_note: Some("hero-copy is ready to merge"),
        bursts: &[burst("hero-copy")],
        finished: &[],
        shells: &[],
    },
    Effort {
        row: Sample {
            kind: RowKind::Effort,
            harness: Some("codex"),
            ..burst("Mobile nav")
        },
        closed_note: None,
        bursts: &[Sample {
            pull_request: Some(PullRequest::Open),
            ..burst("drawer")
        }],
        finished: &[],
        shells: &[],
    },
    Effort {
        row: Sample {
            kind: RowKind::Effort,
            status: PixelStatus::Idle,
            harness: Some("claude"),
            ..burst("Search filters")
        },
        closed_note: None,
        bursts: &[],
        finished: &[],
        shells: &[],
    },
];

/// The efforts of Paper's SampleSidebar, "the one set of sample data every screen shares",
/// which every whole window is drawn on. It is not the story "Sidebar alone" tells: there
/// cart-summary asks and gift-cards is ready to merge, and a fifth effort is listed. What is
/// behind its fold line is not drawn, so the finished bursts and shells are that story's.
const WINDOW_EFFORTS: &[Effort] = &[
    Effort {
        row: Sample {
            kind: RowKind::Effort,
            status: PixelStatus::Asks,
            // Paper's open effort says what its orchestrator asks.
            note: Some("Asks to run a command"),
            harness: Some("claude"),
            ..burst("Checkout redesign")
        },
        closed_note: None,
        bursts: &[
            Sample {
                status: PixelStatus::Asks,
                harness: Some("claude"),
                ask: Some("Refund to store credit now, or wait for the payments API?"),
                ..burst("gift-cards")
            },
            Sample {
                status: PixelStatus::Asks,
                note: Some("Ready to merge"),
                pull_request: Some(PullRequest::Ready),
                harness: Some("claude"),
                ..burst("payment-form")
            },
            Sample {
                status: PixelStatus::Failed,
                note: Some("3 tests failing"),
                pull_request: Some(PullRequest::Failed),
                harness: Some("codex"),
                ..burst("promo-codes")
            },
            Sample {
                pull_request: Some(PullRequest::Open),
                harness: Some("claude"),
                ..burst("cart-summary")
            },
            Sample {
                owner: Some("gift-cards"),
                harness: Some("codex"),
                ..burst("gift-cards-tests")
            },
        ],
        finished: EFFORTS[0].finished,
        shells: EFFORTS[0].shells,
    },
    Effort {
        row: EFFORTS[1].row,
        closed_note: EFFORTS[1].closed_note,
        bursts: EFFORTS[1].bursts,
        finished: &[],
        shells: &[],
    },
    Effort {
        row: EFFORTS[3].row,
        closed_note: None,
        bursts: EFFORTS[3].bursts,
        finished: &[],
        shells: &[],
    },
    Effort {
        row: EFFORTS[4].row,
        closed_note: None,
        bursts: &[],
        finished: &[],
        shells: &[],
    },
];

/// The efforts the preview lists: the window's sample data, or the sidebar's own story.
fn efforts(p: &Preview) -> &'static [Effort] {
    if p.window.is_some() {
        WINDOW_EFFORTS
    } else {
        EFFORTS
    }
}

/// Changes the preview's state from a press.
pub(crate) fn on(
    change: impl Fn(&mut Preview) + 'static,
) -> impl Fn(&mut Shell, &mut Tx) + 'static {
    move |s: &mut Shell, _tx: &mut Tx| {
        if let Some(preview) = &mut s.glass {
            change(preview);
        }
    }
}

/// A pressable element with what every control needs: a key, a role, a name and what it does.
fn button(key: String, name: String, does: String) -> El {
    row().key(key).role("button").label(name).description(does)
}

/// A button that opens `overlay`, or closes it while it is open.
fn opener(p: &Preview, overlay: Overlay, button: El) -> El {
    button
        .expanded(p.overlay == Some(overlay))
        .on_press(on(move |p| {
            p.overlay = (p.overlay != Some(overlay)).then_some(overlay);
        }))
}

/// Closes what is open after `change`, and puts focus back on the button that opened it.
fn close(
    opener: &str,
    change: impl Fn(&mut Preview) + 'static,
) -> impl Fn(&mut Shell, &mut Tx) + 'static {
    let opener = opener.to_owned();
    move |s: &mut Shell, tx: &mut Tx| {
        if let Some(preview) = &mut s.glass {
            change(preview);
            preview.overlay = None;
        }
        tx.focus(opener.clone(), false);
    }
}

/// The pane of a menu or popover that `opener` opened. Paper does not draw how one closes, so
/// this is Rune's: Escape or a press outside it, and the arrow keys move between its items.
fn pane(key: &str, role: &'static str, name: &str, opener: &str) -> El {
    col()
        .key(key.to_owned())
        .role(role)
        .label(name.to_owned())
        .focus_group()
        .modal_tx(true, close(opener, |_| {}))
}

/// A menu item that closes the menu it is in after `change`.
fn item(
    opener: &str,
    says: Item,
    does: &str,
    change: impl Fn(&mut Preview) + 'static,
    theme: &Theme,
) -> El {
    menus::menu_item(
        button(
            format!("glass-menu:{}", says.label),
            says.label.to_owned(),
            does.to_owned(),
        )
        .role("menuitem")
        .on_press(close(opener, change)),
        says,
        theme,
    )
}

/// The filter menu, where Paper's "Sidebar · in use" draws it: beside the sidebar, half a pad
/// from its edge, its top a gap above the Efforts label's line. None until both are laid out.
fn filter_menu(p: &Preview, cx: &Cx<Shell>, theme: &Theme) -> Option<El> {
    const OPENER: &str = "glass-filter";
    const NOT_CONNECTED: &str = "Not connected in this preview.";
    let (button, sidebar) = (cx.window_layout(OPENER)?, cx.window_layout("sidebar")?);
    // The button is taller than the label's line and centred on it.
    let top = button[1] + (tokens::ICON_BUTTON - tokens::SYMBOL) / 2.0 - tokens::GAP;
    let beside = [
        button[0],
        top,
        sidebar[0] + sidebar[2] - button[0],
        button[3],
    ];
    let submenu = |label: &'static str, shortcut: &'static str| {
        let says = Item {
            label,
            shortcut,
            ..Item::default()
        };
        item(OPENER, says, NOT_CONNECTED, |_| {}, theme)
    };
    Some(menus::menu(
        pane("glass-filter-popup", "menu", "Filter bursts", OPENER)
            .anchored_rect(beside, Side::Right, Align::Start, tokens::HALF_PAD)
            .anchored_scope(OPENER)
            .anchored_round(),
        MENU_W,
        vec![
            submenu("Show", "All  ›"),
            submenu("Sort by", "Status  ›"),
            menus::menu_divider(theme),
            item(
                OPENER,
                Item {
                    label: "Top-level bursts only",
                    checked: p.top_level,
                    ..Item::default()
                },
                "Shows only top-level bursts, or all of them.",
                |p| p.top_level = !p.top_level,
                theme,
            ),
            menus::menu_divider(theme),
            item(
                OPENER,
                Item {
                    label: "Reset to defaults",
                    ..Item::default()
                },
                "Shows every burst again.",
                |p| p.top_level = false,
                theme,
            ),
        ],
        theme,
    ))
}

const PROJECT: &str = "glass-project";

/// The project picker. Paper draws what is in it but not where it opens, so it opens where
/// Rune's does: under the project's name, their left edges in line.
fn project_menu(theme: &Theme) -> El {
    let project = |says: Item<'static>| {
        let does = format!("Opens {}. Not connected in this preview.", says.label);
        item(PROJECT, says, &does, |_| {}, theme)
    };
    menus::menu(
        pane("glass-project-popup", "menu", "Projects", PROJECT)
            .anchored(PROJECT, Side::Bottom, Align::Start, tokens::TIGHT)
            .anchored_round(),
        MENU_W,
        vec![
            menus::menu_host("studio", true, theme),
            project(Item {
                label: "storefront",
                checked: true,
                ..Item::default()
            }),
            project(Item {
                label: "marketing-site",
                alert: "2 need you",
                ..Item::default()
            }),
            menus::menu_host("laptop · not reachable", false, theme),
            project(Item {
                label: "mobile-app",
                ..Item::default()
            }),
            menus::menu_divider(theme),
            item(
                PROJECT,
                Item {
                    label: "Add project…",
                    ..Item::default()
                },
                "Opens the add project form. Not connected in this preview.",
                |_| {},
                theme,
            ),
        ],
        theme,
    )
}

const USAGE: &str = "glass-usage";

/// The usage popover, where Paper's "Sidebar · usage popover" draws it: beside the sidebar, a
/// gap from its edge, their bottoms in line. None until the sidebar is laid out.
fn usage_popover(cx: &Cx<Shell>, theme: &Theme) -> Option<El> {
    let row = |label: &str, note: &str, value: &str, share: f32, low: bool| {
        popovers::usage_row(label, note, value, share, low, theme)
    };
    Some(popovers::usage_popover(
        pane("glass-usage-popup", "dialog", "Usage", USAGE)
            .anchored_rect(
                cx.window_layout("sidebar")?,
                Side::Right,
                Align::End,
                tokens::GAP,
            )
            // Not rounded to whole points: it is a half point taller than whole, and Paper keeps
            // its bottom on the sidebar's.
            .anchored_scope(USAGE),
        button(
            "glass-usage-choose".into(),
            "Choose what shows here".into(),
            "Chooses the plans and gateways shown. Not connected in this preview.".into(),
        )
        .on_press(on(|_| {})),
        vec![
            popovers::usage_provider(
                Some("claude"),
                "Claude",
                "Max plan",
                false,
                vec![
                    row("5-hour", "Resets 5:10 PM", "29% used", 0.29, false),
                    row("Weekly", "Resets Sat 5:00 AM", "82% used", 0.82, true),
                ],
                theme,
            ),
            popovers::usage_provider(
                Some("codex"),
                "Codex",
                "Plus plan",
                true,
                vec![
                    row("5-hour", "Resets 6:40 PM", "12% used", 0.12, false),
                    row("Weekly", "Resets Mon 9:00 AM", "46% used", 0.46, false),
                ],
                theme,
            ),
            popovers::usage_provider(
                None,
                "Vercel AI Gateway",
                "Pay as you go",
                true,
                vec![
                    row("This month", "of $50 budget", "$14.20", 0.28, false),
                    row("deepseek-chat", "", "$9.80", 0.0, false),
                    row("deepseek-reasoner", "", "$4.40", 0.0, false),
                ],
                theme,
            ),
        ],
        theme,
    ))
}

/// Paper's menu width, on the sidebar sheet and every screen.
const MENU_W: f32 = 190.0;

fn row_menu_key(name: &str) -> String {
    format!("glass-row-menu:{name}")
}

/// A row's menu. Paper draws what is in it but not where it opens, so it opens where Rune's
/// row menu does: under its button, their right edges in line.
fn row_menu(name: &'static str, theme: &Theme) -> El {
    const NOT_CONNECTED: &str = "Not connected in this preview.";
    let opener = row_menu_key(name);
    let plain = |label: &'static str| {
        let says = Item {
            label,
            ..Item::default()
        };
        item(&opener, says, NOT_CONNECTED, |_| {}, theme)
    };
    let effort = sample_is_effort(name);
    let items = if effort {
        vec![
            plain("New burst…"),
            plain("Effort settings…"),
            plain("Doctor"),
            menus::menu_divider(theme),
            plain("Sweep finished work…"),
            item(
                &opener,
                Item {
                    label: "Archive effort…",
                    danger: true,
                    ..Item::default()
                },
                NOT_CONNECTED,
                |_| {},
                theme,
            ),
        ]
    } else {
        vec![plain("Open in Rex"), plain("Copy block id")]
    };
    menus::menu(
        pane(
            "glass-row-menu-popup",
            "menu",
            &format!("{name}: actions"),
            &opener,
        )
        .anchored(opener.clone(), Side::Bottom, Align::End, tokens::TIGHT)
        .anchored_round(),
        // Paper's newer drawing of the effort menu, with the longer list, is wider.
        if effort { 220.0 } else { MENU_W },
        items,
        theme,
    )
}

fn status_words(status: PixelStatus) -> &'static str {
    match status {
        PixelStatus::Running => "working",
        PixelStatus::Asks => "needs you",
        PixelStatus::Failed => "failed",
        PixelStatus::Unseen => "finished, not opened yet",
        PixelStatus::Waiting => "stopped without finishing",
        PixelStatus::Idle => "idle",
    }
}

fn sidebar_row(
    p: &Preview,
    sample: &Sample,
    nested: bool,
    note: Option<&str>,
    fold: Option<(bool, El)>,
    theme: &Theme,
) -> El {
    let name = sample.name;
    let open = button(
        format!("glass-row:{name}"),
        name.to_owned(),
        format!(
            "Opens {name}. Status: {}.{}",
            status_words(sample.status),
            sample
                .pull_request
                .map_or(String::new(), |pr| format!(" {}.", pr.label()))
        ),
    )
    .on_press(on(move |p| {
        p.selected = name;
        if sample_is_effort(name) {
            p.open = Some(name);
            p.fold = Fold::None;
        }
    }));
    sidebar::sidebar_row(
        &SidebarRow {
            kind: sample.kind,
            status: sample.status,
            name,
            nested,
            note,
            owner: sample.owner,
            port: sample.port,
            pull_request: sample.pull_request,
            harness: sample.harness,
            selected: p.selected == name,
            // The row stays lit under its open menu, so the button that opened it still shows.
            lit: p.overlay == Some(Overlay::RowMenu(name)),
        },
        SidebarRowParts {
            open,
            fold,
            menu: Some(opener(
                p,
                Overlay::RowMenu(name),
                button(
                    row_menu_key(name),
                    format!("{name}: actions"),
                    format!("Opens the menu of actions for {name}."),
                ),
            )),
        },
        theme,
    )
}

fn sample_is_effort(name: &str) -> bool {
    EFFORTS.iter().any(|effort| effort.row.name == name)
}

fn ask_card(p: &Preview, sample: &Sample, question: &str, theme: &Theme) -> El {
    let name = sample.name;
    let field = text_input(&p.reply, tokens::MENU)
        .key(format!("glass-reply:{name}"))
        .role("textbox")
        .label(format!("Reply to {name}"))
        .description("Your answer to the question. Return sends it.")
        .on_edit_opt(|s: &mut Shell| s.glass.as_mut().map(|p| &mut p.reply))
        .on_submit(on(|p| {
            p.reply = TextEdit::default();
            p.replying = false;
        }));
    let reply = if p.replying {
        controls::reply_field(field, "Type a reply, then press Enter", theme)
    } else {
        controls::ask_button(
            button(
                format!("glass-ask-reply:{name}"),
                "Reply".into(),
                format!("Opens a field here to answer {name}."),
            )
            .on_press(on(|p| p.replying = true)),
            "Reply…",
            Tone::Text,
            theme,
        )
    };
    let mic = controls::voice_button(
        button(
            format!("glass-ask-dictate:{name}"),
            "Dictate".into(),
            "Dictates a reply. Not connected in this preview.".into(),
        )
        .on_press(on(|_| {})),
        false,
        theme,
    );
    sidebar::ask_card(
        button(
            format!("glass-ask-open:{name}"),
            format!("Open {name}"),
            format!("Opens the conversation with {name} to read the whole question."),
        )
        .on_press(on(move |p| p.selected = name)),
        PixelKind::Burst,
        name,
        sample.harness,
        question,
        vec![reply, mic],
        theme,
    )
}

/// An effort or the Team lead, with what shows under it while it is open.
fn group(
    p: &Preview,
    effort: &Effort,
    open: bool,
    toggle: El,
    query: &str,
    theme: &Theme,
) -> Vec<El> {
    let shown = |rows: &'static [Sample]| {
        rows.iter().filter(move |row| {
            row.name.to_lowercase().contains(query) && !(p.top_level && row.owner.is_some())
        })
    };
    let (bursts, finished, shells) = (
        shown(effort.bursts).collect::<Vec<_>>(),
        shown(effort.finished).collect::<Vec<_>>(),
        shown(effort.shells).collect::<Vec<_>>(),
    );
    let note = effort.closed_note.filter(|_| !open).or(effort.row.note);
    let mut out = vec![sidebar_row(
        p,
        &effort.row,
        false,
        note,
        Some((open, toggle)),
        theme,
    )];
    if !open {
        return out;
    }
    let child = |sample: &&Sample| match sample.ask {
        Some(question) => ask_card(p, sample, question, theme),
        None => sidebar_row(p, sample, true, sample.note, None, theme),
    };
    out.extend(bursts.iter().map(child));
    if bursts.is_empty() && finished.is_empty() && shells.is_empty() {
        out.push(sidebar::note_line("No bursts yet", theme));
    }
    // A search shows everything it matches, so there is nothing left to fold.
    if !query.is_empty() {
        out.extend(finished.iter().chain(&shells).map(child));
        return out;
    }
    let name = effort.row.name;
    let toggle = |count: usize, one: &str, many: &str, which: Fold| {
        (count > 0).then(|| {
            let words = format!("{count} {}", if count == 1 { one } else { many });
            let does = format!("Shows or hides the {many} of {name}.");
            let key = format!("glass-fold:{name}:{many}");
            (
                words.clone(),
                button(key, words, does).on_press(on(move |p| {
                    p.fold = if p.fold == which { Fold::None } else { which };
                })),
            )
        })
    };
    out.extend(sidebar::fold_line(
        toggle(finished.len(), "finished", "finished", Fold::Finished),
        toggle(shells.len(), "shell", "shells", Fold::Shells),
        p.fold,
        theme,
    ));
    match p.fold {
        Fold::Finished => out.extend(finished.iter().map(child)),
        Fold::Shells => out.extend(shells.iter().map(child)),
        Fold::None => {}
    }
    out
}

fn tree(p: &Preview, theme: &Theme) -> Vec<El> {
    let query = p.search.text.trim().to_lowercase();
    let matches = |effort: &Effort| {
        query.is_empty()
            || [effort.bursts, effort.finished, effort.shells]
                .into_iter()
                .flatten()
                .chain([&effort.row])
                .any(|row| row.name.to_lowercase().contains(&query))
    };
    let fold_button = |name: &'static str, open: bool| {
        button(
            format!("glass-fold:{name}"),
            format!(
                "{} the bursts of {name}",
                if open { "Hide" } else { "Show" }
            ),
            format!("Shows or hides what is inside {name}."),
        )
    };
    let mut out = Vec::new();
    if matches(&LEAD) {
        let open = p.lead_open || !query.is_empty();
        let toggle = fold_button(LEAD.row.name, open).on_press(on(|p| p.lead_open = !p.lead_open));
        out.extend(group(p, &LEAD, open, toggle, &query, theme));
    }
    out.push(controls::zone_label(
        "Efforts",
        vec![
            controls::icon_button(
                opener(
                    p,
                    Overlay::Filter,
                    button(
                        "glass-filter".into(),
                        if p.top_level {
                            "Filter bursts, set"
                        } else {
                            "Filter bursts"
                        }
                        .into(),
                        "Opens the menu that chooses which bursts show and in what order.".into(),
                    ),
                ),
                &crate::ui::marks::FILTER,
                p.top_level,
                theme,
            ),
            controls::icon_button(
                button(
                    "glass-new-effort".into(),
                    "New effort".into(),
                    "Opens the new effort form. Not connected in this preview.".into(),
                )
                .on_press(on(|_| {})),
                &crate::ui::marks::ADD,
                false,
                theme,
            ),
        ],
        false,
        theme,
    ));
    for effort in efforts(p).iter().filter(|effort| matches(effort)) {
        let name = effort.row.name;
        let open = p.open == Some(name) || !query.is_empty();
        let toggle = fold_button(name, open).on_press(on(move |p| {
            p.open = if p.open == Some(name) {
                None
            } else {
                Some(name)
            };
            p.fold = Fold::None;
        }));
        out.extend(group(p, effort, open, toggle, &query, theme));
    }
    out
}

pub fn view(p: &Preview, cx: &mut Cx<Shell>) -> El {
    if let Some(scene) = p.panel {
        return crate::glass_panel_preview::view(scene, &p.fields, cx);
    }
    if let Some(window) = &p.window {
        return crate::glass_window_preview::view(p, window, cx);
    }
    let theme = Theme::glass();
    let (width, height) = cx.window_size();
    el().key("glass-preview")
        .w_full()
        .h_full()
        .child(surface::backdrop(&theme, [width, height]))
        .child(
            row()
                .w_full()
                .h_full()
                .padding(tokens::PAD)
                .child(sidebar_pane(p, true, &theme)),
        )
        // At the root, so nothing clips it.
        .children(overlay(p, cx, &theme))
}

/// The menu or popover that is open over the sidebar.
pub(crate) fn overlay(p: &Preview, cx: &Cx<Shell>, theme: &Theme) -> Option<El> {
    match p.overlay? {
        Overlay::RowMenu(name) => Some(row_menu(name, theme)),
        Overlay::Filter => filter_menu(p, cx, theme),
        Overlay::Project => Some(project_menu(theme)),
        Overlay::Usage => usage_popover(cx, theme),
    }
}

/// The sidebar on the preview's sample data. `framed`: a glass card of its own; otherwise it
/// fills the window it sits in.
pub(crate) fn sidebar_pane(p: &Preview, framed: bool, theme: &Theme) -> El {
    let search = text_input(&p.search, tokens::MENU)
        .key("glass-search")
        .role("searchbox")
        .label("Search efforts and bursts")
        .description("Filters this project's efforts and bursts by name.")
        .on_edit_opt(|s: &mut Shell| s.glass.as_mut().map(|p| &mut p.search));
    let mut footer = Vec::new();
    if p.stopped {
        footer.push(sidebar::health_line(
            "Engine stopped",
            Some((
                button(
                    "glass-engine-start".into(),
                    "Start it".into(),
                    "Starts the engine. The preview only hides this line.".into(),
                )
                .on_press(on(|p| p.stopped = false)),
                "Start it",
            )),
            theme,
        ));
    }
    footer.push(sidebar::setup_guide(
        rune::col()
            .key("glass-setup-guide")
            .role("button")
            .label("Setup guide, 2 of 3 done")
            .description("Opens the setup guide. Not connected in this preview.")
            .on_press(on(|_| {})),
        2,
        3,
        theme,
    ));
    footer.push(sidebar::footer_bar(
        Some(
            button(
                "glass-project-page".into(),
                "Project".into(),
                "Opens the project's page. Not connected in this preview.".into(),
            )
            .on_press(on(|_| {})),
        ),
        Some(sidebar::Usage {
            button: opener(
                p,
                Overlay::Usage,
                button(
                    USAGE.into(),
                    "Usage".into(),
                    "Shows how much of each plan's limit is used.".into(),
                ),
            ),
            low: true,
            open: p.overlay == Some(Overlay::Usage),
        }),
        button(
            "glass-settings".into(),
            "Settings".into(),
            "Opens settings. Not connected in this preview.".into(),
        )
        .on_press(on(|_| {})),
        theme,
    ));
    sidebar::sidebar(
        Sidebar {
            project: "storefront",
            project_button: opener(
                p,
                Overlay::Project,
                button(
                    PROJECT.into(),
                    "Project: storefront".into(),
                    "Opens the list of projects, to choose another.".into(),
                ),
            ),
            collapse: button(
                "glass-collapse".into(),
                "Hide the sidebar".into(),
                "Hides the sidebar. Not connected in this preview.".into(),
            )
            .on_press(on(|_| {})),
            framed,
            elsewhere: false,
            summary: Some("4 need you · 1 failed"),
            search,
            tree: tree(p, theme),
            footer,
        },
        theme,
    )
}

#[cfg(test)]
mod tests {
    use rune::{Key, Runtime};

    use super::*;
    use crate::tests::{press, rect, window_sized};

    fn preview() -> Runtime<Shell> {
        let mut rt = window_sized((760.0, 1040.0));
        rt.update(|s, _| s.glass = Some(Preview::default()));
        rt.frame(0.0);
        rt
    }

    fn drawn(rt: &Runtime<Shell>, key: &str) -> bool {
        rt.elements().iter().any(|e| e.key.as_deref() == Some(key))
    }

    fn click(rt: &mut Runtime<Shell>, key: &str) {
        rt.click(key);
        rt.settle_all();
        rt.frame(0.0);
    }

    /// Each button opens its own overlay, and Escape, the button again or a press outside
    /// closes it.
    fn opens_and_closes(button: &str, popup: &str) {
        let mut rt = preview();
        assert!(!drawn(&rt, popup), "{popup} starts closed");
        click(&mut rt, button);
        assert!(drawn(&rt, popup), "{button} opens {popup}");
        press(&mut rt, Key::Escape);
        rt.settle_all();
        rt.frame(0.0);
        assert!(!drawn(&rt, popup), "Escape closes {popup}");
        click(&mut rt, button);
        click(&mut rt, button);
        assert!(!drawn(&rt, popup), "{button} closes {popup}");
        click(&mut rt, button);
        click(&mut rt, "glass-search");
        assert!(!drawn(&rt, popup), "a press outside closes {popup}");
    }

    #[test]
    fn a_rows_more_button_opens_its_menu() {
        opens_and_closes("glass-row-menu:dependency-bump", "glass-row-menu-popup");
        let mut rt = preview();
        click(&mut rt, "glass-row-menu:Mobile nav");
        assert!(drawn(&rt, "glass-menu:Archive effort…"), "an effort's menu");
        click(&mut rt, "glass-menu:Doctor");
        assert!(!drawn(&rt, "glass-row-menu-popup"), "picking closes it");
    }

    /// Paper's "Sidebar · usage popover": 8 right of the sidebar, their bottoms in line.
    #[test]
    fn the_usage_ring_opens_the_usage_popover_beside_the_sidebar() {
        opens_and_closes("glass-usage", "glass-usage-popup");
        let mut rt = preview();
        click(&mut rt, "glass-usage");
        let (popover, sidebar) = (rect(&rt, "glass-usage-popup"), rect(&rt, "sidebar"));
        assert_eq!(popover[0], sidebar[0] + sidebar[2] + 8.0);
        assert_eq!(popover[1] + popover[3], sidebar[1] + sidebar[3]);
        // One at a time: the project picker takes the popover's place.
        press(&mut rt, Key::Escape);
        click(&mut rt, "glass-project");
        assert!(drawn(&rt, "glass-project-popup") && !drawn(&rt, "glass-usage-popup"));
    }

    #[test]
    fn the_projects_name_opens_the_project_picker() {
        opens_and_closes("glass-project", "glass-project-popup");
    }

    /// Paper's "Sidebar · in use": 6 right of the sidebar, its top 5 above the filter button's.
    #[test]
    fn the_filter_button_opens_the_filter_menu_beside_the_sidebar() {
        opens_and_closes("glass-filter", "glass-filter-popup");
        let mut rt = preview();
        click(&mut rt, "glass-filter");
        let (menu, button, sidebar) = (
            rect(&rt, "glass-filter-popup"),
            rect(&rt, "glass-filter"),
            rect(&rt, "sidebar"),
        );
        assert_eq!(menu[0], sidebar[0] + sidebar[2] + 6.0);
        assert_eq!(menu[1], button[1] - 5.0);
        let top_level = |rt: &mut Runtime<Shell>| {
            let mut set = false;
            rt.update(|s, _| set = s.glass.as_ref().unwrap().top_level);
            set
        };
        click(&mut rt, "glass-menu:Top-level bursts only");
        assert!(top_level(&mut rt));
        click(&mut rt, "glass-filter");
        click(&mut rt, "glass-menu:Reset to defaults");
        assert!(!top_level(&mut rt));
    }
}
