//! What the passing of time asks of [`Reads`]: a conversation that keeps changing is read at a
//! steady rate. The caller owns the clock.

use super::{Read, Reads, Update};

/// The least time between two reads of the open conversation, as the desktop's `emitLive`.
const TAIL_SECS: f64 = 0.25;
/// The open conversation's changes since it was last asked for.
#[derive(Default)]
pub(super) struct Tail {
    changed: bool,
    /// When a change was last read. `None` right after the selection's own first read.
    asked: Option<f64>,
}

impl Tail {
    pub(super) fn changed(&mut self) {
        self.changed = true;
    }
}

impl Reads {
    /// Does what is due at `now` (seconds, never going back) and says when to call again.
    pub fn tick(&mut self, now: f64) -> (Vec<Update>, Option<f64>) {
        match self.follow_tail(now) {
            Ok(updates) => (updates, None),
            Err(at) => (vec![], Some(at)),
        }
    }

    /// Whether this selection's `read` is in flight on `host`.
    pub(super) fn asking(&self, host: &str, read: &Read) -> bool {
        self.links.get(host).is_some_and(|link| {
            link.pending
                .values()
                .any(|(asked, generation)| asked == read && *generation == self.generation)
        })
    }

    /// Reads the open conversation if it changed, one read at a time and [`TAIL_SECS`] apart.
    /// Changes that arrive meanwhile are read together afterwards; `Err` says when.
    fn follow_tail(&mut self, now: f64) -> Result<Vec<Update>, f64> {
        let Some(target) = self.selection.clone().filter(|_| self.tail.changed) else {
            return Ok(vec![]);
        };
        let read = Read::Transcript {
            session: target.session.clone(),
            block: target.worker.clone().unwrap_or_default(),
        };
        if self.asking(&target.host, &read) {
            return Ok(vec![]); // Its answer, or its end, brings the next call.
        }
        if let Some(at) = self
            .tail
            .asked
            .map(|at| at + TAIL_SECS)
            .filter(|at| now < *at)
        {
            return Err(at);
        }
        self.tail = Tail {
            changed: false,
            asked: Some(now),
        };
        let mut updates: Vec<_> = self.request(&target.host, read).into_iter().collect();
        if self.inspected.as_ref().is_some_and(|(t, _)| *t == target) {
            updates.extend(self.read_inspected());
        }
        Ok(updates)
    }
}
