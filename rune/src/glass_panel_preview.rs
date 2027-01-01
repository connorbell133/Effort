//! The redesign's right panel on sample data (`--scene glass-panel-burst-changes` and its
//! siblings): each tab as Paper's States page draws it, so a tab can be put beside its drawing.
//! Nothing here is connected: a press does nothing. This file is scaffolding and goes when the
//! real panel is rebuilt from `ui/panel/tabs`.

use rune::{Align, Cx, El, Side, TextEdit, Tx, col, el, row, text, text_input};

use crate::Shell;
use crate::ui::marks::{PixelStatus, PullRequest};
use crate::ui::menus::{self, Item};
use crate::ui::panel::tabs::{
    self, BurstDetails, ChangedFile, Changes, Checkouts, EffortDetails, Handoff, Lane, Notes,
    Rejecting, Report,
};
use crate::ui::panel::{
    self, Change, ChangesSummary, CheckoutLane, FileChange, FileRow, ReportLine, Tab, Verdict,
    WorkRow, WorkTone,
};
use crate::ui::sidebar::{self, RowKind, SidebarRow, SidebarRowParts};
use crate::ui::surface;
use crate::ui::tokens::{self, Theme};

/// Which of Paper's panel drawings the preview shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scene {
    /// "Panel · Changes".
    BurstChanges,
    /// "Panel · other states", "Changes with a filter that matches nothing".
    BurstChangesNoMatch,
    /// "Panel · Changes, filter and more menu", "Filter open".
    BurstChangesFilter,
    /// "Panel · Changes, filter and more menu", "More menu open".
    BurstChangesMore,
    /// "Panel · Report".
    BurstReport,
    /// The same after "Reject…" is pressed, which Paper does not draw: the reason form in the
    /// verdict's place.
    BurstReportRejecting,
    /// "Panel · Details, working burst".
    BurstDetails,
    /// "Panel · Details, merge waiting".
    BurstDetailsMergeWaiting,
    /// "Panel · Details, merged".
    BurstDetailsMerged,
    /// "Panel · other states", "Details for a burst that just started".
    BurstDetailsStarted,
    /// "Panel · other states", "Details while loading".
    BurstDetailsLoading,
    /// "Panel · other states", "Details for a shell".
    ShellDetails,
    /// "Panel · other states", "Details did not load".
    BurstDetailsFailed,
    /// "Panel · Report, verdict states".
    BurstVerdicts,
    /// "Panel · orchestrator tabs", "Right panel · Details, the orchestrator's own block".
    EffortDetails,
    /// "Panel · orchestrator tabs", "Right panel · Checkouts".
    EffortCheckouts,
    /// "Panel · orchestrator tabs", "Right panel · Checkouts, with a queue".
    EffortCheckoutsQueued,
    /// "Panel · orchestrator tabs", "Right panel · Work".
    EffortWork,
    /// "Panel · orchestrator tabs", "Right panel · Notes and handoff".
    EffortNotes,
}

/// What is typed into the drawings' fields.
pub struct Fields {
    note: TextEdit,
    reason: TextEdit,
    filter: TextEdit,
    /// A filter that matches no file.
    no_match: TextEdit,
    /// The Report tab shows the reject reason form in the verdict's place.
    pub(crate) rejecting: bool,
}

impl Default for Fields {
    fn default() -> Self {
        Fields {
            note: TextEdit::default(),
            reason: TextEdit::new("Refunds to a gift card are not covered by tests"),
            filter: TextEdit::new("totals"),
            no_match: TextEdit::new("README"),
            rejecting: false,
        }
    }
}

/// A sample text field bound to one of the preview's texts.
fn field(edit: &TextEdit, key: &str, name: &str, pick: fn(&mut Fields) -> &mut TextEdit) -> El {
    text_input(edit, tokens::MENU)
        .key(format!("glass-panel-{key}"))
        .role("textbox")
        .label(name.to_owned())
        .description("Not connected in this preview.")
        .on_edit_opt(move |s: &mut Shell| s.glass.as_mut().map(|p| pick(&mut p.fields)))
}

/// A sample button: everything a control needs, and a press that does nothing.
pub(crate) fn button(key: &str, name: &str) -> El {
    row()
        .key(format!("glass-panel-{key}"))
        .role("button")
        .label(name.to_owned())
        .description("Not connected in this preview.")
        .on_press(|_: &mut Shell, _: &mut Tx| {})
}

/// A sample button that opens or closes the reject reason form, and puts focus on `focus`:
/// the form's field once it shows, or the button that opened it.
fn rejects(key: &str, name: &str, open: bool, focus: &'static str) -> El {
    row()
        .key(format!("glass-panel-{key}"))
        .role("button")
        .label(name.to_owned())
        .description("Shows or hides the reject reason form. Nothing is sent in this preview.")
        .on_press(move |s: &mut Shell, tx: &mut Tx| {
            if let Some(preview) = &mut s.glass {
                preview.fields.rejecting = open;
            }
            tx.focus_when_shown(focus, false);
        })
}

/// A tab strip: each tab's name and count, with `open` lit. `burst`: a burst's strip, which
/// ends in the button that closes the panel; an effort's has none.
fn strip(names: &[(&'static str, &'static str)], open: &str, burst: bool, theme: &Theme) -> El {
    let list = names.iter().map(|&(label, count)| Tab {
        button: button(&format!("tab-{label}"), label),
        label,
        count,
        open: label == open,
    });
    panel::panel_tabs(
        list.collect(),
        burst.then(|| button("collapse", "Close the panel")),
        theme,
    )
}

fn effort_tabs(open: &str, theme: &Theme) -> El {
    const TABS: [(&str, &str); 4] = [
        ("Details", ""),
        ("Checkouts", ""),
        ("Work", ""),
        ("Notes", ""),
    ];
    strip(&TABS, open, false, theme)
}

fn file<'a>(
    name: &'a str,
    folder: &'a str,
    added: Option<&'a str>,
    removed: Option<&'a str>,
    change: FileChange,
    lines: Vec<(&'a str, Change, &'a str)>,
) -> ChangedFile<'a> {
    ChangedFile {
        row: FileRow {
            name,
            folder,
            added,
            removed,
            open: !lines.is_empty(),
            change,
        },
        button: button(&format!("file-{name}"), name),
        lines,
    }
}

/// A burst's Details: its task and finish line, its pull request with its status and tone,
/// then whether it is the working burst, which alone has context and subagents to show.
fn burst_details(
    task: &str,
    finish: &str,
    pull_request: Option<(&str, &str, &str, &str, WorkTone)>,
    working: bool,
    theme: &Theme,
) -> Vec<El> {
    let work = pull_request.map(|(title, ticket, reference, status, tone)| {
        let row = WorkRow {
            pull_request: true,
            title,
            ticket: Some(ticket),
            reference,
            status,
            tone,
        };
        let open = (tone == WorkTone::Needs).then(|| {
            (
                button("open-pull-request", "Open pull request"),
                "Open pull request",
            )
        });
        (row, open)
    });
    let subagent = sidebar::sidebar_row(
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
            open: button("subagent", "Explore checkout routes"),
            fold: None,
            menu: None,
        },
        theme,
    );
    tabs::burst_details(
        BurstDetails {
            task,
            finish,
            work: work.into_iter().collect(),
            context: working.then_some(("62%", 0.62, false)),
            subagents: if working {
                vec![subagent, finished_subagents("finished", theme)]
            } else {
                vec![]
            },
            setup: (button("setup", "Show the setup"), false),
            started_by: "",
            folder: "",
        },
        theme,
    )
}

/// The summary row under a burst's working subagents, which shows or hides the finished ones.
pub fn finished_subagents(key: &str, theme: &Theme) -> El {
    sidebar::sidebar_row(
        &SidebarRow {
            kind: RowKind::Summary,
            status: PixelStatus::Running,
            name: "3 finished",
            nested: false,
            note: None,
            owner: None,
            port: None,
            pull_request: None,
            harness: None,
            selected: false,
            lit: false,
        },
        SidebarRowParts {
            open: button(key, "3 finished"),
            fold: None,
            menu: None,
        },
        theme,
    )
}

/// A burst's Changes. `filter`: the filter field is open on "totals", and only the files it
/// matches show. `menu`: the more menu is open. With neither, the first file's diff is open.
fn burst_changes(filter: Option<&Fields>, menu: bool, theme: &Theme) -> Vec<El> {
    let diff = if filter.is_some() || menu {
        vec![]
    } else {
        vec![
            ("41", Change::Same, "  const items = useCart();"),
            ("42", Change::Removed, "  const total = sum(items);"),
            ("42", Change::Added, "  const totals = useTotals(items);"),
            ("43", Change::Added, "  const { tax, shipping } = totals;"),
            ("44", Change::Same, " "),
            ("45", Change::Same, "  return ("),
            ("46", Change::Removed, "    <Total value={total} />"),
            ("46", Change::Added, "    <Totals {...totals} />"),
        ]
    };
    let mut files = vec![
        file(
            "CartSummary.tsx",
            "src/checkout",
            Some("96"),
            Some("31"),
            FileChange::Edited,
            diff,
        ),
        file(
            "totals.ts",
            "src/checkout",
            Some("58"),
            None,
            FileChange::New,
            vec![],
        ),
        file(
            "totals.test.ts",
            "src/checkout",
            Some("28"),
            None,
            FileChange::New,
            vec![],
        ),
        file(
            "OldSummary.tsx",
            "src/checkout/legacy",
            None,
            Some("6"),
            FileChange::Deleted,
            vec![],
        ),
    ];
    if filter.is_some() {
        files.retain(|file| file.row.name.contains("totals"));
    }
    tabs::changes(
        Changes {
            summary: ChangesSummary {
                files: "4 files",
                added: Some("+182"),
                removed: Some("−37"),
                compared: Some("cart-summary, since it branched from main"),
                filtered: filter.is_some(),
                divider: filter.is_none(),
            },
            filter: button("filter", "Filter files"),
            more: Some((button("more", "More view options"), menu)),
            field: filter.map(|fields| {
                (
                    field(&fields.filter, "filter-field", "Filter files", |f| {
                        &mut f.filter
                    }),
                    "Filter files",
                    button("filter-clear", "Clear filter"),
                )
            }),
            files,
            message: None,
        },
        theme,
    )
}

/// A burst's Report. "Reject…" puts the reason form in the verdict's place, as the maintainer
/// decided; Cancel and Send rejection bring the verdict back.
fn burst_report(fields: &Fields, theme: &Theme) -> Vec<El> {
    use ReportLine::{Heading, Paragraph, Point};
    const REASON: &str = "glass-panel-reject-reason";
    const REJECT: &str = "glass-panel-reject";
    let rejecting = fields.rejecting.then(|| Rejecting {
        recipient: "gift-cards",
        field: field(&fields.reason, "reject-reason", "What is missing?", |f| {
            &mut f.reason
        }),
        cancel: rejects("reject-cancel", "Cancel", false, REJECT),
        send: rejects("reject-send", "Send rejection", false, REJECT),
    });
    tabs::report(
        Report {
            title: "Gift card redemption",
            lines: vec![
                Paragraph(
                    "Gift cards can be redeemed at checkout and stack with one promo code. A \
                     card that does not cover the total leaves the rest to the payment form.",
                ),
                Heading("What changed"),
                Point(
                    "A gift card field in the payment step, with the remaining balance shown \
                     once a code is applied.",
                ),
                Point("Balance checks go through the new /gift-cards endpoint."),
                Point(
                    "The order total is worked out in the totals reducer, so the cart summary \
                     and receipt agree.",
                ),
                Heading("Checked"),
                Point("22 tests added, all passing. Typecheck passes."),
                Point(
                    "Paid one order with a gift card alone and one split with a card, in the \
                     local shop.",
                ),
                Heading("Not done"),
                Point("Refunds to a gift card. They still go to the original card."),
                Point("Expired cards show the general error message."),
            ],
            verdict: Verdict::Waiting,
            reason: "",
            accept: button("accept", "Accept"),
            reject: rejects("reject", "Reject", true, REASON),
            rejecting,
        },
        theme,
    )
}

/// Paper's drawing has no filter field; the maintainer decided it stays above the message.
fn burst_changes_no_match(fields: &Fields, theme: &Theme) -> Vec<El> {
    tabs::changes(
        Changes {
            summary: ChangesSummary {
                files: "0 of 4 files",
                added: None,
                removed: None,
                compared: None,
                filtered: true,
                divider: false,
            },
            filter: button("filter", "Filter files"),
            more: None,
            field: Some((
                field(&fields.no_match, "no-match-field", "Filter files", |f| {
                    &mut f.no_match
                }),
                "Filter files",
                button("no-match-clear", "Clear filter"),
            )),
            files: vec![],
            message: Some(panel::panel_message(
                "No changed file matches “README”",
                "The filter looks at file names and folders.",
                Some((button("clear-filter", "Clear filter"), "Clear filter")),
                theme,
            )),
        },
        theme,
    )
}

/// One checkout: its branch, the status of each block in it, then what is wrong, its
/// uncommitted work and its pull request with its number.
fn lane<'a>(
    branch: &'a str,
    agents: &[PixelStatus],
    trouble: Option<&'a str>,
    changes: Option<&'a str>,
    pull_request: Option<(PullRequest, &'a str)>,
) -> Lane<'a> {
    let agents = agents.iter().enumerate().map(|(at, &status)| {
        let agent = row()
            .key(format!("glass-panel-lane-{branch}-{at}"))
            .role("img")
            .label(format!("A block in {branch}, {status:?}"));
        (agent, status)
    });
    Lane {
        lane: CheckoutLane {
            branch,
            fork: branch != "main",
            changes,
            pull_request: pull_request.map(|(state, _)| state),
            number: pull_request.map(|(_, number)| number),
            trouble,
            finished: false,
        },
        agents: agents.collect(),
    }
}

/// An effort's checkouts. `queue`: Paper's drawing with two more waiting under "Queued", which
/// leaves two of the five lanes out.
pub(crate) fn effort_checkouts(queue: bool, theme: &Theme) -> Vec<El> {
    use PixelStatus::{Asks, Idle, Running, Unseen};
    let mut lanes = vec![
        lane("main", &[], None, None, None),
        lane("checkout-redesign", &[Asks], None, None, None),
        lane(
            "cart-summary",
            &[Running],
            None,
            Some("3 uncommitted"),
            Some((PullRequest::Open, "#131")),
        ),
        lane(
            "gift-cards",
            &[Asks, Running],
            Some("Two writers"),
            Some("7 uncommitted"),
            None,
        ),
        lane(
            "payment-form",
            &[Unseen],
            None,
            None,
            Some((PullRequest::Ready, "#126")),
        ),
    ];
    let mut queued = vec![];
    if queue {
        lanes.retain(|lane| !["checkout-redesign", "gift-cards"].contains(&lane.lane.branch));
        queued = vec![
            lane(
                "totals-rounding",
                &[Idle],
                None,
                Some("After cart-summary"),
                None,
            ),
            lane(
                "confirmation-page",
                &[Idle],
                None,
                Some("After totals-rounding"),
                None,
            ),
        ];
    }
    tabs::checkouts(
        Checkouts {
            count: "5 checkouts",
            note: "1 needs a look",
            finished: Some((
                button("show-finished", "Show finished checkouts"),
                "Show finished (2)",
            )),
            lanes,
            queued,
        },
        theme,
    )
}

pub(crate) fn effort_details(theme: &Theme) -> Vec<El> {
    tabs::effort_details(
        EffortDetails {
            state: "Waiting for your answer",
            task: "Redesign the checkout: payment form, cart summary and gift cards. One writer \
                   per checkout; check each report before it reaches me.",
            facts: vec![
                ("Ticket", "EFT-210 Checkout redesign", false),
                ("Checkout", "checkout-redesign", true),
                ("Model", "Claude, default · medium", false),
                ("Started", "Today 1:50 PM", false),
                ("Changes", "None", false),
            ],
            context: Some(("64% left", 0.64)),
        },
        theme,
    )
}

pub(crate) fn effort_notes(fields: &Fields, theme: &Theme) -> Vec<El> {
    tabs::notes(
        Notes {
            field: field(&fields.note, "note", "Add a note", |f| &mut f.note),
            notes: vec![
                (
                    "2:40 PM",
                    "Keep the old summary behind checkout_v2 until Friday.",
                ),
                ("11:05 AM", "Gift cards wait on the store credit API."),
            ],
            handoff: Some(Handoff {
                written: "Written 3:10 PM",
                paragraphs: vec![
                    "The payment form is rebuilt and ready to merge (#126). The cart summary is \
                     in review (#131). Promo codes has 3 failing tests.",
                    "Open question: store credit now or wait for the API.",
                ],
                copy: button("handoff-copy", "Copy the handoff"),
                rewrite: button("handoff-rewrite", "Rewrite the handoff"),
            }),
        },
        theme,
    )
}

pub(crate) fn effort_work(theme: &Theme) -> Vec<El> {
    // A pull request's row: its title, linked ticket, number, status and tone. The one that
    // needs you has a button.
    let pull_request = |title: &'static str, ticket, reference, status, tone| {
        let row = WorkRow {
            pull_request: true,
            title,
            ticket: Some(ticket),
            reference,
            status,
            tone,
        };
        let action = (tone == WorkTone::Needs).then(|| {
            let open = button(&format!("open-{reference}"), "Open pull request");
            (open, "Open pull request")
        });
        (row, action)
    };
    let ticket = WorkRow {
        pull_request: false,
        title: "Checkout redesign",
        ticket: None,
        reference: "EFT-210",
        status: "1 done · 2 in review · 1 in progress",
        tone: WorkTone::Plain,
    };
    tabs::work(
        vec![
            (ticket, None),
            pull_request(
                "Rebuild the payment form",
                "EFT-212",
                "#126",
                "Ready to merge",
                WorkTone::Needs,
            ),
            pull_request(
                "Show tax and shipping in the cart summary",
                "EFT-214",
                "#131",
                "Checks running",
                WorkTone::Plain,
            ),
            pull_request(
                "Order summary totals",
                "EFT-211",
                "#119",
                "Merged",
                WorkTone::Merged,
            ),
        ],
        theme,
    )
}

/// Paper's "Panel · Report, verdict states": a captioned panel for each verdict, at the
/// artboard's own margins, with the reject reason form in its own panel where Paper has it.
fn verdicts(fields: &Fields, theme: &Theme) -> El {
    let states = [
        (Verdict::Waiting, "Orchestrator has not judged yet", ""),
        (Verdict::Accepted, "Orchestrator accepted", ""),
        (
            Verdict::Rejected,
            "Orchestrator rejected",
            "refund tests are missing",
        ),
        (
            Verdict::Unreviewed,
            "No orchestrator, a Team lead burst",
            "",
        ),
        (Verdict::YouAccepted, "You accepted", ""),
        (
            Verdict::YouRejected,
            "You rejected",
            "refunds are not covered by tests",
        ),
    ];
    let captioned = |caption: &str, key: String, line: El| {
        col()
            .gap(tokens::GAP)
            .child(
                text(caption.to_owned())
                    .font(tokens::MENU)
                    .color(theme.text),
            )
            .child(panel::glass_panel(true, vec![line], theme).key(key))
    };
    let mut panels: Vec<El> = states
        .into_iter()
        .map(|(state, caption, reason)| {
            let bar = panel::verdict_bar(
                state,
                reason,
                button(&format!("accept-{state:?}"), "Accept"),
                button(&format!("reject-{state:?}"), "Reject"),
                theme,
            );
            captioned(caption, format!("glass-panel-{state:?}"), bar)
        })
        .collect();
    let form = panel::reject_form(
        "gift-cards",
        field(&fields.reason, "reject-reason", "What is missing?", |f| {
            &mut f.reason
        }),
        button("reject-cancel", "Cancel"),
        button("reject-send", "Send rejection"),
        theme,
    );
    // Paper puts it after the fourth verdict.
    panels.insert(
        4,
        captioned(
            "After you press Reject…",
            "glass-panel-reject-form".to_owned(),
            form,
        ),
    );
    col()
        .px(80.0)
        .pt(64.0)
        .gap(28.0)
        .items_start()
        .children(panels)
}

pub fn view(scene: Scene, fields: &Fields, cx: &mut Cx<Shell>) -> El {
    let theme = Theme::glass();
    let (width, height) = cx.window_size();
    const DETAILS: [(&str, &str); 1] = [("Details", "")];
    const CHANGES: [(&str, &str); 2] = [("Details", ""), ("Changes", "4")];
    const REPORT: [(&str, &str); 3] = [("Details", ""), ("Changes", "4"), ("Report", "")];
    const GIFT_CARDS: &str =
        "Let shoppers pay with a gift card at checkout, alone or with a card for the rest.";
    const DONE_WHEN: &str = "Done when a pull request is open and tests pass";
    let (strip, lines) = match scene {
        Scene::BurstVerdicts => {
            return el()
                .key("glass-panel-preview")
                .w_full()
                .h_full()
                .child(surface::backdrop(&theme, [width, height]))
                .child(verdicts(fields, &theme));
        }
        Scene::BurstDetailsFailed => (
            strip(&DETAILS, "Details", true, &theme),
            vec![panel::panel_message(
                "Details for cart-summary did not load",
                "Check that the Effort engine is running, then try again.",
                Some((button("retry", "Try again"), "Try again")),
                &theme,
            )],
        ),
        Scene::BurstDetails => (
            strip(&CHANGES, "Details", true, &theme),
            burst_details(
                "Show tax and shipping in the cart summary, with a totals reducer the payment \
                 form can reuse. Keep the old summary behind checkout_v2.",
                "Done when a pull request is open and tests and typecheck pass",
                Some((
                    "Show tax and shipping in the cart summary",
                    "EFT-214",
                    "#131",
                    "Checks running",
                    WorkTone::Plain,
                )),
                true,
                &theme,
            ),
        ),
        Scene::BurstDetailsMergeWaiting => (
            strip(&REPORT, "Details", true, &theme),
            burst_details(
                GIFT_CARDS,
                DONE_WHEN,
                Some((
                    "Add gift card redemption",
                    "EFT-217",
                    "#126",
                    "Ready to merge",
                    WorkTone::Needs,
                )),
                false,
                &theme,
            ),
        ),
        Scene::BurstDetailsMerged => (
            strip(&REPORT, "Details", true, &theme),
            burst_details(
                GIFT_CARDS,
                DONE_WHEN,
                Some((
                    "Add gift card redemption",
                    "EFT-217",
                    "#126",
                    "Merged",
                    WorkTone::Merged,
                )),
                false,
                &theme,
            ),
        ),
        Scene::BurstDetailsStarted => (
            strip(&DETAILS, "Details", true, &theme),
            burst_details(
                "Add promo codes to checkout: one code per order, checked against the \
                 promotions service.",
                DONE_WHEN,
                None,
                false,
                &theme,
            ),
        ),
        Scene::BurstDetailsLoading => (
            strip(&DETAILS, "Details", true, &theme),
            vec![panel::loading_placeholder(&theme)],
        ),
        Scene::ShellDetails => (
            strip(&DETAILS, "Details", true, &theme),
            tabs::shell(
                tabs::Shell {
                    command: "pnpm dev --port 5173",
                    open: Some((button("open", "Open localhost:5173"), "Open localhost:5173")),
                    stop: Some((button("stop", "Stop"), "Stop")),
                    started_by: "payment-form",
                    folder: "~/dev/storefront/.worktrees/payment-form",
                },
                &theme,
            ),
        ),
        Scene::BurstChanges => (
            strip(&CHANGES, "Changes", true, &theme),
            burst_changes(None, false, &theme),
        ),
        Scene::BurstChangesFilter => (
            strip(&CHANGES, "Changes", true, &theme),
            burst_changes(Some(fields), false, &theme),
        ),
        Scene::BurstChangesMore => (
            strip(&CHANGES, "Changes", true, &theme),
            burst_changes(None, true, &theme),
        ),
        Scene::BurstReport | Scene::BurstReportRejecting => (
            strip(&REPORT, "Report", true, &theme),
            burst_report(fields, &theme),
        ),
        Scene::BurstChangesNoMatch => (
            strip(&CHANGES, "Changes", true, &theme),
            burst_changes_no_match(fields, &theme),
        ),
        Scene::EffortDetails => (effort_tabs("Details", &theme), effort_details(&theme)),
        Scene::EffortCheckouts => (
            effort_tabs("Checkouts", &theme),
            effort_checkouts(false, &theme),
        ),
        Scene::EffortCheckoutsQueued => (
            effort_tabs("Checkouts", &theme),
            effort_checkouts(true, &theme),
        ),
        Scene::EffortWork => (effort_tabs("Work", &theme), effort_work(&theme)),
        Scene::EffortNotes => (effort_tabs("Notes", &theme), effort_notes(fields, &theme)),
    };
    let lines = std::iter::once(strip).chain(lines).collect();
    el().key("glass-panel-preview")
        .w_full()
        .h_full()
        .child(surface::backdrop(&theme, [width, height]))
        .child(
            col()
                .w_full()
                .h_full()
                .padding(tokens::PAD)
                .items_start()
                .child(panel::glass_panel(true, lines, &theme).key("glass-panel")),
        )
        .children(
            (scene == Scene::BurstChangesMore)
                .then(|| more_menu(cx, &theme))
                .flatten(),
        )
}

/// The Changes tab's more menu where Paper's "More menu open" has it: a point under the more
/// button, a pad and a tight step in from the panel's right edge, the pointer on the first
/// item. None until the panel is laid out.
fn more_menu(cx: &Cx<Shell>, theme: &Theme) -> Option<El> {
    const OPENER: &str = "glass-panel-more";
    let (more, panel) = (cx.window_layout(OPENER)?, cx.window_layout("glass-panel")?);
    let inset = tokens::PAD + tokens::TIGHT;
    let under = [panel[0], more[1], panel[2] - inset, more[3]];
    let item = |key: &str, says: Item| {
        menus::menu_item(button(key, says.label).role("menuitem"), says, theme)
    };
    let pane = col()
        .key("glass-panel-more-menu")
        .role("menu")
        .label("More view options")
        .anchored_rect(under, Side::Bottom, Align::End, surface::EDGE)
        .anchored_scope(OPENER)
        .anchored_round();
    Some(menus::menu(
        pane,
        200.0,
        vec![
            item(
                "more-expand",
                Item {
                    label: "Expand all files",
                    lit: true,
                    ..Item::default()
                },
            ),
            item(
                "more-wrap",
                Item {
                    label: "Wrap long lines",
                    checked: true,
                    ..Item::default()
                },
            ),
            menus::menu_divider(theme),
            item(
                "more-split",
                Item {
                    label: "Split view",
                    ..Item::default()
                },
            ),
        ],
        theme,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::glass_preview::Preview;
    use crate::tests::{rect, window_sized};

    /// "Reject…" puts the reason form where the verdict was and Cancel brings the verdict
    /// back; the report above stays where it is.
    #[test]
    fn reject_swaps_the_verdict_for_the_reason_form_and_cancel_swaps_it_back() {
        let mut rt = window_sized((404.0, 800.0));
        rt.update(|s, _| s.glass = Some(Preview::panel(Scene::BurstReport)));
        rt.frame(0.0);
        let drawn = |rt: &rune::Runtime<Shell>, key: &str| {
            rt.elements().iter().any(|e| e.key.as_deref() == Some(key))
        };
        let press = |rt: &mut rune::Runtime<Shell>, key: &str| {
            rt.click(key);
            rt.settle_all();
            rt.frame(0.0);
        };
        let verdict = rect(&rt, "glass-panel-reject");
        assert!(!drawn(&rt, "glass-panel-reject-reason"));
        press(&mut rt, "glass-panel-reject");
        assert!(drawn(&rt, "glass-panel-reject-reason") && !drawn(&rt, "glass-panel-accept"));
        // The form starts where the verdict's line did: its field is under the first line.
        let field = rect(&rt, "glass-panel-reject-reason");
        assert!(field[1] > verdict[1] && field[1] < verdict[1] + 60.0);
        press(&mut rt, "glass-panel-reject-cancel");
        assert!(!drawn(&rt, "glass-panel-reject-reason"));
        assert_eq!(rect(&rt, "glass-panel-reject"), verdict);
    }

    /// Each drawing's panel is as wide and as tall as Paper draws it.
    #[test]
    fn each_panel_is_the_size_paper_draws_it() {
        for (scene, height) in [
            (Scene::BurstDetails, 524.5),
            (Scene::BurstDetailsMergeWaiting, 336.0),
            (Scene::BurstDetailsMerged, 302.0),
            (Scene::BurstChanges, 427.0),
            (Scene::BurstReport, 648.5),
            // Not drawn: the report's 648.5 with the form's 132 and a hairline where the
            // verdict's 43 were.
            (Scene::BurstReportRejecting, 738.5),
            // Paper's 210 and the filter field, which the maintainer decided stays.
            (Scene::BurstChangesNoMatch, 210.0 + tokens::BAR_H),
            (Scene::BurstChangesFilter, 229.0),
            (Scene::BurstChangesMore, 267.0),
            (Scene::BurstDetailsFailed, 166.0),
            (Scene::BurstDetailsStarted, 211.0),
            (Scene::BurstDetailsLoading, 326.0),
            (Scene::ShellDetails, 281.0),
            (Scene::EffortDetails, 320.5),
            (Scene::EffortCheckouts, 252.5),
            (Scene::EffortCheckoutsQueued, 287.0),
            (Scene::EffortWork, 292.0),
            (Scene::EffortNotes, 305.0),
        ] {
            let mut rt = window_sized((404.0, 700.0));
            rt.update(|s, _| s.glass = Some(Preview::panel(scene)));
            rt.frame(0.0);
            let panel = rect(&rt, "glass-panel");
            assert_eq!(panel[2], 380.0, "{scene:?}");
            // The test window draws at scale 1, where a row that lines texts up by their
            // baselines rounds to a whole point, up to half a point off its height at scale
            // 2, which the pictures are compared at. A missing or extra line is 18 or more.
            let off = panel[3] - height;
            assert!((-3.0..=3.0).contains(&off), "{scene:?} is {off} taller");
        }
    }
}
