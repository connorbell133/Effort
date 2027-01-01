//! The sidebar's rows: the tree row every effort, burst and shell is, the card a question
//! becomes, and the fold line under an effort's bursts.

use rune::{Current, El, col, el, row, text};

use super::controls::{self, Weight};
use super::marks::{self, PixelKind, PixelStatus, PullRequest};
use super::tokens::{self, Theme};

/// What a tree row names. An effort and the Team lead use the larger name; a shell is a terminal
/// block, with a terminal mark and its port in place of the other marks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RowKind {
    Burst,
    Effort,
    Lead,
    Shell,
}

/// What a tree row shows. Plain values: the caller decides them from the app's state.
#[derive(Clone, Debug)]
pub struct TreeRow<'a> {
    pub kind: RowKind,
    /// For a shell: running is a command running, idle is sitting at a prompt, failed is the
    /// command exited.
    pub status: PixelStatus,
    pub name: &'a str,
    /// One indent step: a burst under its effort or the Team lead.
    pub nested: bool,
    /// A second line, only for a row that asks or failed, or a closed effort with something in
    /// it that needs you.
    pub note: Option<&'a str>,
    /// The burst that started this shell or burst, in quiet text after the name.
    pub owner: Option<&'a str>,
    /// Shell only: the port its command listens on, such as ":5173".
    pub port: Option<&'a str>,
    pub pull_request: Option<PullRequest>,
    /// The harness mark. `None` keeps its slot empty: it shows only where the harnesses inside
    /// an effort differ.
    pub harness: Option<&'a str>,
    /// The row open in the main pane.
    pub selected: bool,
}

/// The parts of a tree row that can be pressed, each already carrying its key, accessible name
/// and handler.
pub struct TreeRowParts {
    /// The row itself: opens what it names.
    pub open: El,
    /// For an effort or Team lead row: whether its bursts show, and the chevron that shows or
    /// hides them. It sits where a burst has its pull request mark.
    pub fold: Option<(bool, El)>,
    /// The button that opens the row's menu. It shows on hover or focus, where the model mark
    /// or port rests, so nothing moves.
    pub menu: Option<El>,
}

/// The left padding of a row's content, by nesting.
fn lead_in(nested: bool) -> f32 {
    tokens::PAD + if nested { tokens::INDENT } else { 0.0 }
}

/// Where text starts under a nested row's name: past its padding, indent, symbol and gap.
const TEXT_INSET: f32 = tokens::PAD + tokens::INDENT + tokens::SYMBOL + tokens::GAP;

fn symbol(row_: &TreeRow, theme: &Theme) -> El {
    let mark = match row_.kind {
        RowKind::Shell => marks::glyph(&marks::TERMINAL, theme).color(match row_.status {
            PixelStatus::Failed => theme.failed,
            PixelStatus::Idle => theme.idle,
            _ => theme.mark,
        }),
        RowKind::Burst => marks::pixel_symbol(PixelKind::Burst, row_.status, theme),
        RowKind::Effort => marks::pixel_symbol(PixelKind::Effort, row_.status, theme),
        RowKind::Lead => marks::pixel_symbol(PixelKind::Lead, row_.status, theme),
    };
    el().size(tokens::SYMBOL, tokens::LINE_H)
        .center()
        .child(mark)
}

/// The sidebar's one row: the Team lead, an effort, a burst or a shell.
pub fn tree_row(row_: &TreeRow, parts: TreeRowParts, theme: &Theme) -> El {
    let big = matches!(row_.kind, RowKind::Effort | RowKind::Lead);
    let shell = row_.kind == RowKind::Shell;
    let quiet = row_.status == PixelStatus::Idle;
    let swaps = parts.menu.is_some();
    // What rests in the last slot gives way to the menu button while the row is hovered.
    let rest = |mark: El| {
        if swaps {
            mark.group_opacity(1.0, 0.0)
        } else {
            mark
        }
    };

    let mut title = row().gap(tokens::GAP).min_w(0.0).child(
        text(row_.name.to_owned())
            .font(if big { tokens::EFFORT } else { tokens::ROW })
            .color(if quiet { theme.quiet } else { theme.text })
            .shrink()
            .truncate()
            .a11y_hidden(),
    );
    if let (Some(owner), false) = (row_.owner, big) {
        title = title.child(
            text(owner.to_owned())
                .font(tokens::FACT_ROW)
                .color(theme.quiet)
                .grow(1.0)
                .min_w(0.0)
                .truncate()
                .a11y_hidden(),
        );
    }
    let mut words = col().grow(1.0).min_w(0.0).child(title);
    if let Some(note) = row_.note {
        words = words.child(
            text(note.to_owned())
                .font(tokens::MENU)
                .color(theme.quiet)
                .truncate()
                .a11y_hidden(),
        );
    }

    // The marks at the right, in fixed slots. The chevron and menu button are pressed apart
    // from the row, so they sit over these slots rather than inside the row's own press.
    let mut resting = row().h(tokens::LINE_H).gap(tokens::GAP).center_y();
    if shell {
        if let Some(port) = row_.port {
            resting = resting.child(rest(
                text(port.to_owned())
                    .font(tokens::FACT_ROW_MONO)
                    .color(theme.quiet)
                    .a11y_hidden(),
            ));
        } else if swaps {
            resting = resting.child(marks::empty_mark());
        }
    } else {
        resting = resting
            .child(match row_.pull_request.filter(|_| parts.fold.is_none()) {
                Some(state) => marks::pull_request_mark(state, theme),
                None => marks::empty_mark(),
            })
            .child(match row_.harness {
                Some(harness) => rest(marks::model_mark(harness, theme)),
                None => marks::empty_mark(),
            });
    }

    let open = controls::focus(parts.open, theme)
        .current_if(row_.selected)
        .w_full()
        .items_start()
        .gap(tokens::GAP)
        .radius(tokens::RADIUS_CARD)
        .py(tokens::ROW_INSET)
        .pl(lead_in(row_.nested))
        .pr(tokens::PAD)
        .child(symbol(row_, theme))
        .child(words)
        .child(resting);

    // Over the slots: centred on the row's first line, each button's icon exactly on its slot.
    let over = |slot: f32, button: El| {
        button.pin(
            None,
            Some(tokens::ROW_INSET + (tokens::LINE_H - tokens::ICON_BUTTON) / 2.0),
            Some(tokens::PAD + slot * (tokens::MARK + tokens::GAP) - tokens::ICON_BUTTON_BLEED),
            None,
        )
    };
    let mut line = el()
        .w_full()
        .radius(tokens::RADIUS_CARD)
        .hover_group()
        .child(open);
    line = if row_.selected {
        line.fill(theme.active)
    } else {
        line.hover_fill(theme.hover)
    };
    if let Some((open, chevron)) = parts.fold {
        let glyph = if open {
            &marks::CHEVRON_DOWN
        } else {
            &marks::CHEVRON_RIGHT
        };
        line = line.child(over(
            1.0,
            controls::icon_button(chevron.expanded(open), glyph, false, theme),
        ));
    }
    if let Some(menu) = parts.menu {
        line = line.child(over(
            0.0,
            controls::icon_button(menu, &marks::MORE, true, theme).group_opacity(0.0, 1.0),
        ));
    }
    // An effort starts a group, so it stands a little apart from what is above it.
    col()
        .pt(if row_.kind == RowKind::Effort {
            tokens::GAP
        } else {
            0.0
        })
        .child(line)
}

/// The parts of an ask card that can be pressed or typed in.
pub struct AskParts {
    /// Opens the burst's conversation.
    pub open: El,
    /// The reply: a text input, a dictation button and Send. Left out where the question has
    /// choices to pick from, which the conversation shows.
    pub reply: Option<(El, El, El)>,
}

/// A burst that asks, in place of its tree row: its question cut to three lines, and a reply.
pub fn ask_card(
    name: &str,
    harness: Option<&str>,
    question: &str,
    parts: AskParts,
    theme: &Theme,
) -> El {
    let head = row()
        .h(tokens::CONTROL_H + 2.0)
        .gap(tokens::GAP)
        .center_y()
        .child(marks::pixel_symbol(
            PixelKind::Burst,
            PixelStatus::Asks,
            theme,
        ))
        .child(
            text(name.to_owned())
                .font(tokens::ROW_SEMIBOLD)
                .color(theme.text)
                .grow(1.0)
                .min_w(0.0)
                .truncate(),
        )
        .child(match harness {
            Some(harness) => marks::model_mark(harness, theme),
            None => marks::empty_mark(),
        });
    let mut actions = row().gap(tokens::TIGHT + 2.0).center_y();
    if let Some((field, mic, send)) = parts.reply {
        actions = actions
            .child(controls::inline_field(field, "Reply", theme))
            .child(
                controls::icon_button(mic, &marks::MIC, false, theme)
                    .mx(-tokens::ICON_BUTTON_BLEED),
            )
            .child(controls::text_button(send, "Send", Weight::Quiet, theme));
    }
    actions = actions.child(controls::text_button(
        parts.open,
        "Open",
        Weight::Quiet,
        theme,
    ));
    el().py(2.0).pl(tokens::INDENT).child(
        col()
            .grow(1.0)
            .min_w(0.0)
            .radius(tokens::RADIUS_CARD)
            .fill(theme.raised)
            .px(tokens::PAD)
            .pb(tokens::PAD)
            .child(head)
            .child(
                col()
                    .pl(tokens::SYMBOL + tokens::GAP)
                    .gap(tokens::SNUG)
                    .child(
                        text(question.to_owned())
                            .font(tokens::MENU)
                            .color(theme.body)
                            .max_lines(3),
                    )
                    .child(actions),
            ),
    )
}

/// Which of an effort's two folds is open. Opening one closes the other.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Fold {
    #[default]
    None,
    Finished,
    Shells,
}

/// The line under an effort's bursts with its two toggles, such as "1 finished · 2 shells".
/// Each is `(words, button)`; the line is left out when both are.
pub fn fold_line(
    finished: Option<(String, El)>,
    shells: Option<(String, El)>,
    open: Fold,
    theme: &Theme,
) -> Option<El> {
    if finished.is_none() && shells.is_none() {
        return None;
    }
    let both = finished.is_some() && shells.is_some();
    let toggle = |part: Option<(String, El)>, which: Fold| {
        part.map(|(words, button)| {
            controls::focus(button, theme)
                .expanded(open == which)
                .radius(tokens::RADIUS_SMALL)
                .hover_group()
                .child(
                    text(words)
                        .font(tokens::ROW)
                        .color(if open == which {
                            theme.text
                        } else {
                            theme.quiet
                        })
                        .group_color(theme.text)
                        .a11y_hidden(),
                )
        })
    };
    Some(
        row()
            .gap(tokens::GAP)
            .center_y()
            .py(tokens::ROW_INSET)
            .pl(TEXT_INSET)
            .pr(tokens::PAD)
            .children(toggle(finished, Fold::Finished))
            .children(both.then(|| text("·").font(tokens::ROW).color(theme.quiet).a11y_hidden()))
            .children(toggle(shells, Fold::Shells)),
    )
}

/// A quiet line where an effort's bursts would be: "No bursts yet".
pub fn note_line(words: &str, theme: &Theme) -> El {
    el().py(tokens::ROW_INSET)
        .pl(TEXT_INSET)
        .pr(tokens::PAD)
        .child(
            text(words.to_owned())
                .font(tokens::MENU_ROW)
                .color(theme.quiet),
        )
}

/// Marks the row that is open, for assistive technology.
trait CurrentIf {
    fn current_if(self, on: bool) -> Self;
}

impl CurrentIf for El {
    fn current_if(self, on: bool) -> Self {
        if on {
            self.current(Current::Page)
        } else {
            self
        }
    }
}
