//! The redesign's whole window on sample data (`--scene glass-window-orchestrator` and its
//! siblings): each window Paper's Screens page draws, assembled only from the blocks in `ui/`
//! by `ui::window`, on the sample data every screen shares. The sidebar's menus and the chat's
//! panel button work; nothing else is connected. This file is scaffolding and goes when the
//! real window is rebuilt from `ui::window`.

use rune::{Cx, El, TextEdit, Tx, col, el, row};

use crate::Shell;
use crate::glass_chat_preview::{WindowChat, window_chat};
use crate::glass_gallery::{Gallery, Page};
use crate::glass_panel_preview as samples;
use crate::glass_preview::{Preview, overlay, sidebar_pane};
use crate::ui::chat::{self, ChatTopBar, Frame};
use crate::ui::marks::PixelStatus;
use crate::ui::panel::tabs::{self, BurstDetails};
use crate::ui::panel::{self, Tab, WorkRow, WorkTone};
use crate::ui::sidebar::{self, RowKind, SidebarRow, SidebarRowParts};
use crate::ui::tokens::{self, Theme};
use crate::ui::{surface, window};

/// Which of Paper's whole windows the preview shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scene {
    /// Screens, "Window · burst working (cart-summary)".
    BurstWorking,
    /// "Window · orchestrator, approval waiting".
    Orchestrator,
    /// "Window · burst asks, context low (gift-cards)".
    BurstAsks,
    /// "Window · panel on Checkouts, and closed", the first window.
    Checkouts,
    /// The same, the second window: the panel closed.
    PanelClosed,
}

impl Scene {
    /// The sidebar row this window's chat belongs to. Paper lights it, but has no row for
    /// gift-cards, which is drawn as an ask card.
    pub fn open(self) -> &'static str {
        match self {
            Scene::BurstWorking => "cart-summary",
            Scene::BurstAsks => "gift-cards",
            _ => "Checkout redesign",
        }
    }

    fn chat(self) -> WindowChat {
        match self {
            Scene::BurstWorking => WindowChat::BurstWorking,
            Scene::BurstAsks => WindowChat::BurstAsks,
            _ => WindowChat::Orchestrator,
        }
    }

    /// The room Paper's artboard leaves above, beside and below the window.
    fn margins(self) -> [f32; 3] {
        match self {
            Scene::Checkouts | Scene::PanelClosed => [24.0; 3],
            _ => [64.0, 80.0, 72.0],
        }
    }

    /// How tall the backdrop is behind a window shown in a room `height` tall, and where its
    /// top is. Paper draws the two windows of "panel on Checkouts, and closed" on one
    /// backdrop, one above the other with a 32-point gap, so each of those scenes shows its
    /// half of it: the glass tints what is behind it, and would not match otherwise.
    fn backdrop(self, height: f32) -> (f32, f32) {
        let both = 2.0 * height - 16.0;
        match self {
            Scene::Checkouts => (both, 0.0),
            Scene::PanelClosed => (both, height - both),
            _ => (height, 0.0),
        }
    }
}

/// An orchestrator's tabs.
const EFFORT_TABS: [&str; 4] = ["Details", "Checkouts", "Work", "Notes"];

/// What the person has done in the window.
pub struct State {
    scene: Scene,
    panel_open: bool,
    /// The orchestrator's open tab.
    tab: &'static str,
    /// What is typed into the chat's composer.
    pub(crate) chat: Gallery,
}

impl State {
    pub fn new(scene: Scene) -> Self {
        let mut chat = Gallery::new(Page::Chat);
        // The reply Paper's gift-cards window has typed.
        chat.draft = TextEdit::new(
            "Store credit, but show the customer which one they are getting before they confirm",
        );
        Self {
            scene,
            panel_open: scene != Scene::PanelClosed,
            tab: if scene == Scene::Checkouts {
                "Checkouts"
            } else {
                "Details"
            },
            chat,
        }
    }
}

const PANEL_TOGGLE: &str = "glass-window-panel-toggle";

/// A button that changes the window's state, then puts focus on `focus` if it names a key.
fn does(key: String, name: &str, what: &str, focus: &'static str, change: fn(&mut State)) -> El {
    row()
        .key(key)
        .role("button")
        .label(name.to_owned())
        .description(what.to_owned())
        .on_press(move |s: &mut Shell, tx: &mut Tx| {
            if let Some(state) = s.glass.as_mut().and_then(|p| p.window.as_mut()) {
                change(state);
            }
            if !focus.is_empty() {
                tx.focus_when_shown(focus, false);
            }
        })
}

/// A burst's tab strip. Its tabs are samples; the button at its end closes the panel.
fn burst_tabs(changes: &'static str, theme: &Theme) -> El {
    let tab = |label: &'static str, count: &'static str| Tab {
        button: samples::button(&format!("tab-{label}"), label),
        label,
        count,
        open: label == "Details",
    };
    panel::panel_tabs(
        vec![tab("Details", ""), tab("Changes", changes)],
        Some(does(
            "glass-panel-collapse".into(),
            "Close the panel",
            "Hides the right panel.",
            PANEL_TOGGLE,
            |state| state.panel_open = false,
        )),
        theme,
    )
}

/// The orchestrator's tab strip, whose tabs open.
fn effort_tabs(open: &str, theme: &Theme) -> El {
    const OPENS: [fn(&mut State); 4] = [
        |state| state.tab = EFFORT_TABS[0],
        |state| state.tab = EFFORT_TABS[1],
        |state| state.tab = EFFORT_TABS[2],
        |state| state.tab = EFFORT_TABS[3],
    ];
    let tabs = EFFORT_TABS.iter().zip(OPENS).map(|(&label, opens)| Tab {
        button: does(
            format!("glass-panel-tab-{label}"),
            label,
            "Shows this tab of the right panel.",
            "",
            opens,
        ),
        label,
        count: "",
        open: label == open,
    });
    panel::panel_tabs(tabs.collect(), None, theme)
}

/// A subagent's row in a burst's Details. `summary`: the line that stands for the finished
/// ones, which the window draws as a row, not as the fold "Panel · Details" has.
fn subagent(key: &str, name: &str, owner: Option<&str>, summary: bool, theme: &Theme) -> El {
    sidebar::sidebar_row(
        &SidebarRow {
            kind: if summary {
                RowKind::Summary
            } else {
                RowKind::Burst
            },
            status: PixelStatus::Running,
            name,
            nested: false,
            note: None,
            owner,
            port: None,
            pull_request: None,
            harness: None,
            selected: false,
            lit: false,
        },
        SidebarRowParts {
            open: samples::button(key, name),
            fold: None,
            menu: None,
        },
        theme,
    )
}

const DONE_WHEN: &str = "Done when a pull request is open and tests and typecheck pass";

/// The Details of cart-summary, the working burst.
fn cart_summary(theme: &Theme) -> Vec<El> {
    tabs::burst_details(
        BurstDetails {
            task: "Show tax and shipping in the cart summary, with a totals reducer the payment \
                   form can reuse. Keep the old summary behind checkout_v2.",
            finish: DONE_WHEN,
            work: vec![(
                WorkRow {
                    pull_request: true,
                    title: "Show tax and shipping in the cart summary",
                    ticket: Some("EFT-214"),
                    reference: "#131",
                    status: "Checks running",
                    tone: WorkTone::Plain,
                },
                None,
            )],
            context: Some(("62%", 0.62, false)),
            subagents: vec![
                subagent(
                    "subagent",
                    "Explore checkout routes",
                    Some("Haiku 4.5"),
                    false,
                    theme,
                ),
                subagent("finished", "3 finished", None, true, theme),
            ],
            finished: None,
            setup: (samples::button("setup", "Show the setup"), false),
            started_by: "",
            folder: "",
        },
        theme,
    )
}

/// The Details of gift-cards, which asks and is low on context.
fn gift_cards(theme: &Theme) -> Vec<El> {
    tabs::burst_details(
        BurstDetails {
            task: "Let customers pay with a gift card at checkout, and refund a gift card \
                   purchase.",
            finish: DONE_WHEN,
            // As Paper draws it: the ticket's key, its state, and no status after them.
            work: vec![(
                WorkRow {
                    pull_request: false,
                    title: "Add gift card redemption",
                    ticket: Some("EFT-217"),
                    reference: "In progress",
                    status: "",
                    tone: WorkTone::Plain,
                },
                None,
            )],
            context: Some(("88%", 0.88, true)),
            subagents: vec![],
            finished: None,
            setup: (samples::button("setup", "Show the setup"), false),
            started_by: "",
            folder: "",
        },
        theme,
    )
}

/// The right panel's lines for this window: its tab strip, then the open tab.
fn panel_lines(p: &Preview, state: &State, theme: &Theme) -> Vec<El> {
    let (strip, lines) = match state.scene.chat() {
        WindowChat::BurstWorking => (burst_tabs("4", theme), cart_summary(theme)),
        WindowChat::BurstAsks => (burst_tabs("7", theme), gift_cards(theme)),
        WindowChat::Orchestrator => (
            effort_tabs(state.tab, theme),
            match state.tab {
                "Checkouts" => samples::effort_checkouts(false, theme),
                "Work" => samples::effort_work(theme),
                "Notes" => samples::effort_notes(&p.fields, theme),
                _ => samples::effort_details(theme),
            },
        ),
    };
    std::iter::once(strip).chain(lines).collect()
}

pub fn view(p: &Preview, state: &State, cx: &mut Cx<Shell>) -> El {
    let theme = Theme::glass();
    let (width, height) = cx.window_size();
    let [top, side, bottom] = state.scene.margins();
    // What the window's edge, the sidebar and the panel leave the chat, each region's hairline
    // taken off.
    let beside = if state.panel_open {
        tokens::PANEL_W + surface::EDGE
    } else {
        0.0
    };
    let chat_width =
        width - 2.0 * (side + surface::EDGE) - tokens::SIDEBAR_W - surface::EDGE - beside;
    let (timeline, foot) = window_chat(state.scene.chat(), &state.chat, chat_width, &theme);
    let name = match state.scene.chat() {
        WindowChat::BurstWorking => "cart-summary",
        WindowChat::BurstAsks => "gift-cards",
        WindowChat::Orchestrator => "Orchestrator",
    };
    let bar = chat::chat_top_bar(
        ChatTopBar {
            effort: "Checkout redesign",
            name,
            machine: "",
            terminal: Some(crate::glass_gallery::button(
                "glass-window-terminal",
                "Open terminal",
            )),
            panel: does(
                PANEL_TOGGLE.into(),
                if state.panel_open {
                    "Hide the right panel"
                } else {
                    "Show the right panel"
                },
                "Shows or hides the right panel.",
                "",
                |state| state.panel_open = !state.panel_open,
            )
            .expanded(state.panel_open),
            panel_open: state.panel_open,
        },
        &theme,
    );
    let chat = chat::chat_column(Frame::Window, bar, col().children(timeline), foot, &theme)
        .key("glass-chat-column");
    let panel = state.panel_open.then(|| {
        panel::glass_panel(false, panel_lines(p, state, &theme), &theme).key("glass-panel")
    });
    let (board, board_top) = state.scene.backdrop(height);
    el().key("glass-window-preview")
        .w_full()
        .h_full()
        .clip_y()
        .child(
            el().pin(Some(0.0), Some(board_top), Some(0.0), None)
                .h(board)
                .child(surface::backdrop(&theme, [width, board])),
        )
        .child(
            row().w_full().h_full().pt(top).px(side).pb(bottom).child(
                window::window(sidebar_pane(p, false, &theme), chat, panel, &theme)
                    .key("glass-window")
                    .grow(1.0)
                    .min_w(0.0)
                    .h_full(),
            ),
        )
        // At the root, so nothing clips it.
        .children(overlay(p, cx, &theme))
}

#[cfg(test)]
mod tests {
    use rune::Runtime;

    use super::*;
    use crate::tests::{rect, window_sized};

    fn shown(scene: Scene, size: (f32, f32)) -> Runtime<Shell> {
        let mut rt = window_sized(size);
        rt.update(|s, _| s.glass = Some(Preview::window(scene)));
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

    /// Each window, and the sidebar, chat and panel in it, is where Paper draws it and the
    /// size Paper draws it, on an artboard of Paper's size.
    #[test]
    fn each_window_is_the_size_paper_draws_it() {
        for (scene, board, at, height) in [
            (Scene::BurstWorking, (1752.0, 1336.0), [80.0, 64.0], 1200.0),
            (Scene::Orchestrator, (1752.0, 1125.0), [80.0, 64.0], 989.0),
            (Scene::BurstAsks, (1752.0, 1125.0), [80.0, 64.0], 989.0),
            (Scene::Checkouts, (1640.0, 1037.0), [24.0, 24.0], 989.0),
            (Scene::PanelClosed, (1640.0, 1037.0), [24.0, 24.0], 989.0),
        ] {
            let rt = shown(scene, board);
            let [x, y] = at;
            // Inside the window's hairline, which takes a point on every side.
            let (left, top, inner) = (x + 1.0, y + 1.0, height - 2.0);
            assert_eq!(
                rect(&rt, "glass-window"),
                [x, y, 1592.0, height],
                "{scene:?}"
            );
            assert_eq!(rect(&rt, "sidebar"), [left, top, 332.0, inner], "{scene:?}");
            // The chat starts after its region's hairline, and so does the panel.
            let chat = rect(&rt, "glass-chat-column");
            if scene == Scene::PanelClosed {
                assert_eq!(chat, [left + 333.0, top, 1257.0, inner], "{scene:?}");
                assert!(!drawn(&rt, "glass-panel"), "{scene:?}");
            } else {
                assert_eq!(chat, [left + 333.0, top, 876.0, inner], "{scene:?}");
                let panel = rect(&rt, "glass-panel");
                assert_eq!(panel, [left + 1210.0, top, 380.0, inner], "{scene:?}");
            }
        }
    }

    /// The button at the right of the chat's top bar closes the right panel and opens it
    /// again, and the chat takes the room the panel leaves.
    #[test]
    fn the_top_bars_panel_button_closes_and_opens_the_right_panel() {
        let mut rt = shown(Scene::Orchestrator, (1752.0, 1125.0));
        assert_eq!(rect(&rt, "glass-chat-column")[2], 876.0);
        click(&mut rt, PANEL_TOGGLE);
        assert!(!drawn(&rt, "glass-panel"), "the button closes the panel");
        assert_eq!(rect(&rt, "glass-chat-column")[2], 1257.0);
        click(&mut rt, PANEL_TOGGLE);
        assert_eq!(rect(&rt, "glass-panel")[2], 380.0);
        assert_eq!(rect(&rt, "glass-chat-column")[2], 876.0);
        // A burst's panel has a button of its own that closes it.
        let mut rt = shown(Scene::BurstWorking, (1752.0, 1336.0));
        click(&mut rt, "glass-panel-collapse");
        assert!(!drawn(&rt, "glass-panel"));
    }

    /// The sidebar's menus open over the window as they do over the sidebar alone, and the
    /// orchestrator's tabs open.
    #[test]
    fn the_sidebars_menus_and_the_orchestrators_tabs_open_in_the_window() {
        let mut rt = shown(Scene::Orchestrator, (1752.0, 1125.0));
        for (button, popup) in [
            ("glass-row-menu:cart-summary", "glass-row-menu-popup"),
            ("glass-filter", "glass-filter-popup"),
            ("glass-project", "glass-project-popup"),
            ("glass-usage", "glass-usage-popup"),
        ] {
            click(&mut rt, button);
            assert!(drawn(&rt, popup), "{button} opens {popup}");
            click(&mut rt, button);
            assert!(!drawn(&rt, popup), "{button} closes {popup}");
        }
        const LANE: &str = "glass-panel-lane-cart-summary-0";
        assert!(!drawn(&rt, LANE), "Details is open first");
        click(&mut rt, "glass-panel-tab-Checkouts");
        assert!(drawn(&rt, LANE), "the Checkouts tab shows the checkouts");
    }
}
