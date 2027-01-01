use rune::{Current, El, col, el, row, text};

use crate::ui::controls;
use crate::ui::marks::{self, PixelKind, PixelStatus, PullRequest};
use crate::ui::tokens::{self, Theme};

/// What a sidebar row names. An effort and the Team lead use the larger name; a shell is a terminal
/// block, with a terminal mark and its port in place of the other marks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RowKind {
    Burst,
    Effort,
    Lead,
    Shell,
    /// A quiet line such as "3 finished", with no symbol and no marks.
    Summary,
}

/// What a sidebar row shows. Plain values: the caller decides them from the app's state.
#[derive(Clone, Debug)]
pub struct SidebarRow<'a> {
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
    /// Drawn as under the pointer: the hover fill, and the menu button in place of the model
    /// mark or port. For the row the arrow keys are on, and to show the hover state.
    pub lit: bool,
}

/// The parts of a sidebar row that can be pressed, each already carrying its key, accessible name
/// and handler.
pub struct SidebarRowParts {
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
pub(super) const TEXT_INSET: f32 = tokens::PAD + tokens::INDENT + tokens::SYMBOL + tokens::GAP;

fn symbol(row_: &SidebarRow, theme: &Theme) -> El {
    let slot = el().size(tokens::SYMBOL, tokens::LINE_H).center();
    let mark = match row_.kind {
        RowKind::Summary => return slot,
        RowKind::Shell => marks::glyph(&marks::TERMINAL, theme).color(match row_.status {
            PixelStatus::Failed => theme.failed,
            PixelStatus::Idle => theme.idle,
            _ => theme.mark,
        }),
        RowKind::Burst => marks::pixel_symbol(PixelKind::Burst, row_.status, theme),
        RowKind::Effort => marks::pixel_symbol(PixelKind::Effort, row_.status, theme),
        RowKind::Lead => marks::pixel_symbol(PixelKind::Lead, row_.status, theme),
    };
    slot.child(mark)
}

/// The sidebar's one row: the Team lead, an effort, a burst or a shell.
pub fn sidebar_row(row_: &SidebarRow, parts: SidebarRowParts, theme: &Theme) -> El {
    let big = matches!(row_.kind, RowKind::Effort | RowKind::Lead);
    let shell = row_.kind == RowKind::Shell;
    let summary = row_.kind == RowKind::Summary;
    let quiet = summary || row_.status == PixelStatus::Idle;
    let swaps = parts.menu.is_some();
    let lit = row_.lit;
    // What rests in the last slot gives way to the menu button while the row is hovered.
    let rest = |mark: El| {
        if swaps {
            mark.group_opacity(if lit { 0.0 } else { 1.0 }, 0.0)
        } else {
            mark
        }
    };

    let mut title = row().gap(tokens::GAP).min_w(0.0).items_baseline().child(
        text(row_.name.to_owned())
            .font(if big { tokens::EFFORT } else { tokens::ROW })
            .color(if quiet { theme.quiet } else { theme.text })
            .shrink()
            .truncate()
            .a11y_hidden(),
    );
    if let (Some(owner), RowKind::Burst | RowKind::Shell) = (row_.owner, row_.kind) {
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
    } else if !summary {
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
    } else if lit {
        line.fill(theme.hover)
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
            controls::icon_button(menu, &marks::MORE, true, theme)
                .group_opacity(if lit { 1.0 } else { 0.0 }, 1.0),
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
