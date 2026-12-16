#![forbid(unsafe_code)]

mod fixture;
mod model;
mod view;

use std::collections::HashMap;

use rune::{AppSpec, TextEdit, Tx};

use model::{Navigator, Target};

/// The window's state: the navigator plus what the view keeps per host-qualified worker.
pub struct Shell {
    nav: Navigator,
    drafts: HashMap<Target, TextEdit>,
    /// Where each transcript was left above its end, restored when it mounts again.
    scroll: HashMap<Target, f32>,
}

impl Shell {
    fn from_fixture() -> Self {
        Self {
            nav: fixture::navigator(&fixture::trace()),
            drafts: HashMap::new(),
            scroll: HashMap::new(),
        }
    }

    /// Opens a target, first saving where the open transcript is scrolled to.
    fn open(&mut self, target: Target, tx: &mut Tx) {
        if let Some(left) = self
            .nav
            .open_target()
            .filter(|t| t.worker.is_some() && **t != target)
            .cloned()
        {
            tx.read_scroll_offset(left.key("transcript"), move |s: &mut Shell, at, _| {
                // A transcript left at its end reopens there and keeps following new output.
                match at.filter(|at| at.offset[1] < at.max[1] - 1.0) {
                    Some(at) => s.scroll.insert(left, at.offset[1]),
                    None => s.scroll.remove(&left),
                };
            });
        }
        self.nav.open(target);
        if let Some(open) = self.nav.open_target().filter(|t| t.worker.is_some()) {
            self.drafts.entry(open.clone()).or_default();
        }
    }
}

fn shell() -> AppSpec<Shell> {
    AppSpec {
        // `--scene observed` starts from the trace's board observations, for scripted checks.
        scenes: &[("observed", |s| {
            for step in fixture::array(&fixture::trace()["steps"]) {
                fixture::observe(&mut s.nav, &step["action"]);
            }
        })],
        ..AppSpec::new("Effort", (960.0, 600.0), Shell::from_fixture, view::view)
    }
}

fn main() {
    // Rune handles windowed launch and headless CLI flags from the same app specification.
    rune::run(shell());
}

#[cfg(test)]
mod tests;
