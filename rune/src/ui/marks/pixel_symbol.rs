use std::sync::LazyLock;

use rune::{Cycle, DotCycle, DotCycleDot, El, el};

use crate::ui::tokens::{self, Theme};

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
