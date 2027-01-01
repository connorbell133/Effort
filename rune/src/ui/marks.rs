//! The small pictures: a row's pixel symbol, the pull request and model marks, and the icons.
//! Each is one element the size its token says, coloured from the theme.

use std::sync::LazyLock;

use rune::{Cycle, DotCycle, DotCycleDot, El, Icon, el, icon, text};

use super::tokens::{self, Theme};

/// What a row is: a circle for a burst, a lane for an effort, a rhombus for the Team lead.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PixelKind {
    Burst,
    Effort,
    Lead,
}

/// What a row is doing. Running is dithered and moves. Failed has a cross cut out of it, so it
/// does not rest on red alone.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PixelStatus {
    Running,
    Asks,
    Failed,
    /// Finished and not opened yet.
    Unseen,
    /// Stopped without finishing, and asked nothing.
    Waiting,
    Idle,
}

/// A pixel symbol is 8 by 8 cells in a 16-unit box; a cell is 1.72 units on a 2-unit pitch.
const GRID: u8 = 8;
const VIEW: f32 = 16.0;
const CELL: f32 = 1.72;
/// The running dither cycles through this many pictures, each shown for `FRAME_SECONDS`.
const FRAMES: u8 = 8;
const FRAME_SECONDS: f32 = 0.12;
const BAYER: [u8; 16] = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

fn inside(kind: PixelKind, x: u8, y: u8) -> bool {
    let (nx, ny) = (
        (f32::from(x) + 0.5 - 4.0) / 4.0,
        (f32::from(y) + 0.5 - 4.0) / 4.0,
    );
    match kind {
        PixelKind::Effort => (1..=6).contains(&y),
        PixelKind::Lead => nx.abs() + ny.abs() < 1.2,
        PixelKind::Burst => nx * nx + ny * ny < 1.0,
    }
}

/// Whether a running cell is lit in a frame: a diagonal gradient through a 4 by 4 Bayer matrix,
/// moved one step a frame.
fn lit(x: u8, y: u8, frame: u8) -> bool {
    let t = (f32::from(x + y) / 14.0 - f32::from(frame) / f32::from(FRAMES)).rem_euclid(1.0);
    0.35 + 0.65 * t > (f32::from(BAYER[usize::from((y % 4) * 4 + x % 4)]) + 0.5) / 16.0
}

/// The cells a symbol draws. A failed one leaves out both diagonals of its middle 4 by 4.
fn cells(kind: PixelKind, failed: bool) -> impl Iterator<Item = (u8, u8)> {
    (0..GRID)
        .flat_map(|y| (0..GRID).map(move |x| (x, y)))
        .filter(move |&(x, y)| inside(kind, x, y))
        .filter(move |&(x, y)| !(failed && (2..6).contains(&x) && (x == y || x + y == 7)))
}

fn dot(x: u8, y: u8, still: f32, cycle: Option<Cycle>) -> DotCycleDot {
    DotCycleDot {
        x: f32::from(x) * 2.0,
        y: f32::from(y) * 2.0,
        size: CELL,
        radius: 0.0,
        still,
        cycle,
    }
}

/// A cell's brightness through the running loop, as a stepped curve: each frame holds its value.
fn flicker(x: u8, y: u8) -> Cycle {
    let level = |frame| {
        if lit(x, y, frame) {
            1.0
        } else {
            tokens::UNLIT_SHARE
        }
    };
    let stops: Vec<(f32, f32)> = (0..FRAMES)
        .flat_map(|frame| {
            let (from, to) = (f32::from(frame), f32::from(frame + 1));
            let frames = f32::from(FRAMES);
            [
                (from / frames, level(frame)),
                (to / frames - 1e-4, level(frame)),
            ]
        })
        .collect();
    Cycle {
        period: FRAME_SECONDS * f32::from(FRAMES),
        phase: 0.0,
        // The library draws from tables that live for the program; these are built once.
        stops: Box::leak(stops.into_boxed_slice()),
        still: level(0),
        fps: 1.0 / FRAME_SECONDS,
    }
}

/// The three dot tables a kind draws from.
struct Dots {
    solid: &'static [DotCycleDot],
    failed: &'static [DotCycleDot],
    running: &'static [DotCycleDot],
}

fn dots(kind: PixelKind) -> Dots {
    let table = |failed, running: bool| -> &'static [DotCycleDot] {
        let dots: Vec<_> = cells(kind, failed)
            .map(|(x, y)| {
                let cycle = running.then(|| flicker(x, y));
                dot(x, y, cycle.map_or(1.0, |c| c.still), cycle)
            })
            .collect();
        Box::leak(dots.into_boxed_slice())
    };
    Dots {
        solid: table(false, false),
        failed: table(true, false),
        running: table(false, true),
    }
}

static BURST: LazyLock<Dots> = LazyLock::new(|| dots(PixelKind::Burst));
static EFFORT: LazyLock<Dots> = LazyLock::new(|| dots(PixelKind::Effort));
static LEAD: LazyLock<Dots> = LazyLock::new(|| dots(PixelKind::Lead));

/// A row's mark: the shape says what the row is, the fill what it is doing. It says nothing to
/// assistive technology, because the row that holds it says the state in words.
pub fn pixel_symbol(kind: PixelKind, status: PixelStatus, theme: &Theme) -> El {
    let dots = match kind {
        PixelKind::Burst => &*BURST,
        PixelKind::Effort => &*EFFORT,
        PixelKind::Lead => &*LEAD,
    };
    let (color, dots) = match status {
        PixelStatus::Running => (theme.text, dots.running),
        PixelStatus::Waiting => (theme.text, dots.solid),
        PixelStatus::Asks => (theme.needs_you, dots.solid),
        PixelStatus::Failed => (theme.failed, dots.failed),
        PixelStatus::Unseen => (theme.done, dots.solid),
        PixelStatus::Idle => (theme.idle, dots.solid),
    };
    el().size(tokens::SYMBOL, tokens::SYMBOL)
        // Cells are a fraction of a pixel apart at 1x; snapped, they close up into bars.
        .pixel_snap(false)
        .dot_cycle(DotCycle {
            view: VIEW,
            color,
            fps: 1.0 / FRAME_SECONDS,
            dots,
            // With reduced motion the running symbol holds its first picture, the still dither.
            essential: false,
        })
        .a11y_hidden()
}

/// A 24-unit outline icon with the stroke width its drawing gives it.
macro_rules! stroked {
    ($name:ident, $id:literal, $width:literal, $body:literal) => {
        pub static $name: Icon = Icon {
            name: $id,
            view: 24.0,
            body: concat!(
                r#"<g fill="none" stroke="currentColor" stroke-width=""#,
                $width,
                r#"" stroke-linecap="round" stroke-linejoin="round">"#,
                $body,
                "</g>"
            ),
        };
    };
}

/// A 24-unit outline icon at the stroke most 14-point marks use.
macro_rules! outline {
    ($name:ident, $id:literal, $body:literal) => {
        stroked!($name, $id, "2.2", $body);
    };
}

// The chat's icons. An activity row's are drawn at 14 with a thinner stroke; the chevrons and
// arrows drawn at 12 are heavier so they hold at that size.
stroked!(
    PROMPT,
    "ui-prompt",
    "2",
    r#"<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>"#
);
stroked!(
    READ,
    "ui-read",
    "2",
    r#"<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>"#
);
stroked!(
    IMAGE,
    "ui-image",
    "2",
    r#"<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>"#
);
stroked!(
    EDIT,
    "ui-edit",
    "2",
    r#"<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.4 2.6a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4Z"/>"#
);
stroked!(
    FIND,
    "ui-find",
    "2",
    r#"<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>"#
);
stroked!(DONE, "ui-done", "2", r#"<path d="M20 6 9 17l-5-5"/>"#);
stroked!(
    BRIEF,
    "ui-brief",
    "2",
    r#"<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M9 13h6"/><path d="M9 17h4"/>"#
);
stroked!(
    COPY,
    "ui-copy",
    "2",
    r#"<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>"#
);
stroked!(
    ATTACH,
    "ui-attach",
    "2",
    r#"<path d="M12 5v14"/><path d="M5 12h14"/>"#
);
stroked!(
    CHECK,
    "ui-check",
    "2",
    r#"<path d="m5 12.5 4.5 4.5L19 7.5"/>"#
);
stroked!(
    PANEL_RIGHT,
    "ui-panel-right",
    "2",
    r#"<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/>"#
);
stroked!(
    COLLAPSE_PANEL,
    "ui-collapse-panel",
    "2",
    r#"<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M15 4v16"/>"#
);
stroked!(
    COLLAPSE_SIDEBAR,
    "ui-collapse-sidebar",
    "2",
    r#"<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/>"#
);
// The usage ring: a track, and an arc over it for how much of a limit is used. Paper draws two
// arcs, one for a limit with room and one for a limit that is low.
stroked!(
    USAGE_TRACK,
    "ui-usage-track",
    "3",
    r#"<circle cx="12" cy="12" r="8.5"/>"#
);
stroked!(
    USAGE_ARC,
    "ui-usage-arc",
    "3",
    r#"<path d="M12 3.5a8.5 8.5 0 0 1 6.9 13.5"/>"#
);
stroked!(
    USAGE_ARC_LOW,
    "ui-usage-arc-low",
    "3",
    r#"<path d="M12 3.5a8.5 8.5 0 1 1-7.6 4.7"/>"#
);
stroked!(
    SMALL_CHEVRON_DOWN,
    "ui-small-chevron-down",
    "2.4",
    r#"<path d="m6 9 6 6 6-6"/>"#
);
stroked!(
    SMALL_CHEVRON_RIGHT,
    "ui-small-chevron-right",
    "2.4",
    r#"<path d="m9 18 6-6-6-6"/>"#
);
stroked!(
    SMALL_CHEVRON_LEFT,
    "ui-small-chevron-left",
    "2.4",
    r#"<path d="m15 18-6-6 6-6"/>"#
);
stroked!(
    ARROW_DOWN,
    "ui-arrow-down",
    "2.4",
    r#"<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>"#
);
stroked!(
    SEND,
    "ui-send",
    "2.4",
    r#"<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>"#
);
outline!(
    REMOVE,
    "ui-remove",
    r#"<path d="M18 6 6 18"/><path d="m6 6 12 12"/>"#
);
outline!(
    TICKET,
    "ui-ticket",
    r#"<path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M13 9v6"/>"#
);
/// An activity row's "thinking": three small dots.
pub static THINKING: Icon = Icon {
    name: "ui-thinking",
    view: 24.0,
    body: r#"<g fill="currentColor"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></g>"#,
};

outline!(
    SEARCH,
    "ui-search",
    r#"<path d="M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z"/><path d="M20 20l-3.5-3.5"/>"#
);
// Three lines that shorten toward the bottom.
outline!(
    FILTER,
    "ui-filter",
    r#"<path d="M4 7h16"/><path d="M7 12h10"/><path d="M10 17h4"/>"#
);
outline!(ADD, "ui-add", r#"<path d="M12 5v14"/><path d="M5 12h14"/>"#);
outline!(
    CHEVRON_DOWN,
    "ui-chevron-down",
    r#"<path d="M6 9l6 6 6-6"/>"#
);
outline!(
    CHEVRON_RIGHT,
    "ui-chevron-right",
    r#"<path d="M9 6l6 6-6 6"/>"#
);
outline!(
    TERMINAL,
    "ui-terminal",
    r#"<path d="M5 7l5 5-5 5"/><path d="M13 17h6"/>"#
);
outline!(
    MIC,
    "ui-mic",
    r#"<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/>"#
);
// The microphone while it records: the same mark with its capsule filled.
outline!(
    MIC_ON,
    "ui-mic-on",
    r#"<path fill="currentColor" d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/>"#
);
outline!(
    PROJECT,
    "ui-project",
    r#"<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>"#
);
stroked!(
    SETTINGS,
    "ui-settings",
    "2",
    r#"<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>"#
);
outline!(
    PULL_REQUEST,
    "ui-pull-request",
    r#"<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><path d="M6 9v12"/>"#
);
outline!(
    PULL_REQUEST_MERGED,
    "ui-pull-request-merged",
    r#"<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 9a9 9 0 0 0 9 9"/><path d="M6 9v12"/>"#
);

/// The three dots that open a row's menu.
pub static MORE: Icon = Icon {
    name: "ui-more",
    view: 24.0,
    body: r#"<g fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></g>"#,
};

static CLAUDE: Icon = Icon {
    name: "ui-claude",
    view: 257.0,
    body: concat!(
        r#"<path fill="currentColor" transform="translate(0.5 0)" d=""#,
        include_str!("../../assets/claude-mark.d"),
        r#""/>"#
    ),
};
static CODEX: Icon = Icon {
    name: "ui-codex",
    view: 411.0,
    body: concat!(
        r#"<path fill="currentColor" fill-rule="evenodd" transform="translate(-100 -100)" d=""#,
        include_str!("../../assets/codex-mark.d"),
        r#""/>"#
    ),
};
static OPENCODE: Icon = Icon {
    name: "ui-opencode",
    view: 30.0,
    body: r#"<g fill="currentColor" transform="translate(3 0)"><path fill-rule="evenodd" d="M0 0h24v30H0V0Zm6 6v18h12V6H6Z"/><path d="M6 15h12v9H6z" opacity="0.4"/></g>"#,
};
static WORDMARK: Icon = Icon::svg(
    "ui-effort-wordmark",
    include_str!("../../assets/effort-wordmark.svg"),
);

/// An icon at the size every mark has, in the resting mark colour.
pub fn glyph(icon_: &'static Icon, theme: &Theme) -> El {
    icon(icon_, tokens::MARK).color(theme.mark).a11y_hidden()
}

/// A slot the width of a mark with nothing in it, so a row's marks stay in their columns.
pub fn empty_mark() -> El {
    el().size(tokens::MARK, tokens::MARK).a11y_hidden()
}

/// Where a pull request stands. Open, failed checks and ready to merge are drawn alike: the row's
/// note and symbol say which. Merged is the quiet purple one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PullRequest {
    Open,
    Failed,
    Ready,
    Merged,
}

impl PullRequest {
    pub fn label(self) -> &'static str {
        match self {
            PullRequest::Open => "Pull request open",
            PullRequest::Failed => "Pull request checks failed",
            PullRequest::Ready => "Pull request ready to merge",
            PullRequest::Merged => "Pull request merged",
        }
    }
}

pub fn pull_request_mark(state: PullRequest, theme: &Theme) -> El {
    match state {
        PullRequest::Merged => {
            icon(&PULL_REQUEST_MERGED, tokens::MARK).color(theme.merged.alpha(0.75))
        }
        _ => icon(&PULL_REQUEST, tokens::MARK).color(theme.mark),
    }
    .a11y_hidden()
}

/// The harness a block runs on: its own mark, or its first letter for one with no mark here.
pub fn model_mark(harness: &str, theme: &Theme) -> El {
    let mark = match harness {
        "claude" => &CLAUDE,
        "codex" => &CODEX,
        "opencode" => &OPENCODE,
        other => {
            let letter: String = other.chars().take(1).flat_map(char::to_uppercase).collect();
            return el()
                .size(tokens::MARK, tokens::MARK)
                .center()
                .child(text(letter).font(tokens::FACT_MEDIUM).color(theme.mark))
                .a11y_hidden();
        }
    };
    icon(mark, tokens::MARK).color(theme.mark).a11y_hidden()
}

/// The footer's usage ring: how much of the tightest limit is used, amber when it is low.
pub fn usage_ring(low: bool, theme: &Theme) -> El {
    let (arc, color) = if low {
        (&USAGE_ARC_LOW, theme.needs_you)
    } else {
        (&USAGE_ARC, theme.text)
    };
    el().size(tokens::ICON_LARGE, tokens::ICON_LARGE)
        .child(icon(&USAGE_TRACK, tokens::ICON_LARGE).color(theme.idle))
        .child(
            icon(arc, tokens::ICON_LARGE)
                .color(color)
                .absolute(0.0, 0.0),
        )
        .a11y_hidden()
}

/// The Effort wordmark, at the sidebar header's height.
pub fn wordmark(theme: &Theme) -> El {
    const H: f32 = 17.0;
    const W: f32 = H * 5089.0 / 1495.0;
    // An icon draws in a square as wide as its size, so the wide mark is lifted into its box.
    el().size(W, H).role("img").label("Effort").child(
        icon(&WORDMARK, W)
            .color(theme.text)
            .absolute(0.0, -(W - H) / 2.0)
            .a11y_hidden(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn count(kind: PixelKind, failed: bool) -> usize {
        cells(kind, failed).count()
    }

    #[test]
    fn each_kind_has_its_own_shape() {
        // A lane is six full rows; a circle and a rhombus are smaller and differ from each other.
        assert_eq!(count(PixelKind::Effort, false), 48);
        assert_eq!(count(PixelKind::Burst, false), 52);
        assert_eq!(count(PixelKind::Lead, false), 40);
    }

    #[test]
    fn failed_cuts_a_cross_of_eight_cells() {
        for kind in [PixelKind::Burst, PixelKind::Effort, PixelKind::Lead] {
            assert_eq!(count(kind, false) - count(kind, true), 8, "{kind:?}");
        }
    }

    #[test]
    fn running_moves_and_never_goes_dark_or_full() {
        for kind in [PixelKind::Burst, PixelKind::Effort, PixelKind::Lead] {
            let frames: Vec<Vec<bool>> = (0..FRAMES)
                .map(|f| cells(kind, false).map(|(x, y)| lit(x, y, f)).collect())
                .collect();
            for pair in frames.windows(2) {
                assert_ne!(pair[0], pair[1], "{kind:?} holds still between frames");
            }
            for frame in &frames {
                let on = frame.iter().filter(|&&lit| lit).count();
                assert!(on > 0 && on < frame.len(), "{kind:?} is not a dither");
            }
        }
    }

    #[test]
    fn a_running_cell_holds_each_frame_and_rests_on_the_first() {
        let cycle = flicker(3, 2);
        for frame in 0..FRAMES {
            let want = if lit(3, 2, frame) {
                1.0
            } else {
                tokens::UNLIT_SHARE
            };
            let start = f64::from(frame) * f64::from(FRAME_SECONDS);
            for into in [0.0, 0.06, 0.11] {
                let got = cycle.sample(start + into);
                assert!((got - want).abs() < 1e-4, "frame {frame} at +{into}: {got}");
            }
        }
        assert_eq!(cycle.still, cycle.sample(0.0));
    }
}
