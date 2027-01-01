//! The redesign's gallery (`--scene glass-foundations`, `glass-marks`, ...): every building block
//! in `ui/` in every state, one page per layer, laid out like the Paper file's sheets so the two
//! can be compared. `docs/redesign-components.md` is the list it works through. This file is
//! scaffolding and goes when the redesign lands.

use rune::{Color, Cx, El, Icon, col, el, icon, row, text};

use crate::Shell;
use crate::ui::marks::{self, PixelKind, PixelStatus, PullRequest};
use crate::ui::surface;
use crate::ui::tokens::{self, Theme};

/// Which layer of the list the gallery shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Page {
    Foundations,
    Marks,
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

pub fn view(page: Page, cx: &mut Cx<Shell>) -> El {
    let theme = Theme::glass();
    let (width, height) = cx.window_size();
    let sheets = match page {
        Page::Foundations => foundations_page(&theme),
        Page::Marks => marks_page(&theme),
    };
    el().key("glass-gallery")
        .w_full()
        .h_full()
        .child(surface::backdrop(&theme, [width, height]))
        .child(
            row()
                .w_full()
                .h_full()
                .padding(tokens::INDENT)
                .gap(tokens::INDENT)
                .items_start()
                .children(sheets),
        )
}
