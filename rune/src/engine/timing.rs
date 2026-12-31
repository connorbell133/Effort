//! What the passing of time asks of [`Reads`]: a conversation that keeps changing is read at a
//! steady rate, a read nobody answers ends, and a first list or an open conversation that failed is asked for again.
//! The caller owns the clock. Writes are never timed: one without an answer stays unconfirmed.

use serde_json::json;

use super::{Read, Reads, Update};

/// The least time between two reads of the open conversation, as the desktop's `emitLive`.
const TAIL_SECS: f64 = 0.25;
/// Waits between the tries for a first list: doubled each time, up to the last.
const RETRY_SECS: [f64; 6] = [1.0, 2.0, 4.0, 8.0, 16.0, 30.0];

/// The open conversation's changes since it was last asked for.
#[derive(Default)]
pub(super) struct Tail {
    changed: bool,
    /// When a change was last read. `None` right after the selection's own first read.
    asked: Option<f64>,
    retry: Retry,
}

impl Tail {
    pub(super) fn changed(&mut self) {
        self.changed = true;
        if self.retry.exhausted() {
            self.retry = Retry::default();
        }
    }

    pub(super) fn unread(&self) -> bool {
        self.changed
    }

    /// The conversation's read ended without an answer, so what it was to show is still unread.
    pub(super) fn failed(&mut self) {
        self.retry.failed(true);
        self.changed = true;
    }

    pub(super) fn answered(&mut self) {
        self.retry = Retry::default();
    }

    /// Whether to read the changes at `now`, which takes them as read; `Err` says when to ask again.
    pub(super) fn due(&mut self, now: f64) -> Result<bool, f64> {
        // After the last retry, the next change starts over.
        if !self.changed || self.retry.exhausted() {
            return Ok(false);
        }
        let at = match self.retry.due(now) {
            Some(at) => Some(at),
            None => self.asked.map(|at| at + TAIL_SECS),
        };
        if let Some(at) = at.filter(|at| now < *at) {
            return Err(at);
        }
        self.changed = false;
        self.asked = Some(now);
        Ok(true)
    }
}

/// Failed tries for a first list or the open conversation, and when the next one is due.
#[derive(Default)]
pub(super) struct Retry {
    failures: usize,
    at: Option<f64>,
}

impl Retry {
    /// Counts a failure while nothing is listed. A list that is already shown waits for Retry
    /// or for the owner to say something changed.
    pub(super) fn failed(&mut self, nothing_listed: bool) {
        self.at = None;
        self.failures = if nothing_listed { self.failures + 1 } else { 0 };
    }

    fn exhausted(&self) -> bool {
        self.failures > RETRY_SECS.len()
    }

    fn due(&mut self, now: f64) -> Option<f64> {
        let wait = RETRY_SECS.get(self.failures.checked_sub(1)?)?;
        Some(*self.at.get_or_insert(now + wait))
    }
}

impl Read {
    /// How long its answer may take: the desktop's 30 s, and its longer limit for dry runs.
    /// A whole list can take the owner longer than that with many efforts.
    fn patience(&self) -> f64 {
        match self {
            Self::Preview { .. } | Self::BurstCheck { .. } => 152.0,
            Self::Portfolio => 90.0,
            Self::Screen { .. } => 10.0,
            _ => 30.0,
        }
    }
}

impl Reads {
    /// Does what is due at `now` (seconds, never going back) and says when to call again.
    pub fn tick(&mut self, now: f64) -> (Vec<Update>, Option<f64>) {
        let mut updates = self.expire(now);
        let mut next: Option<f64> = None;
        let mut hosts = vec![];
        for (host, link) in &mut self.links {
            let asking = link.pending.values().any(|(r, _)| *r == Read::Portfolio);
            if !asking && let Some(at) = link.list.retry.due(now) {
                if now >= at {
                    hosts.push(host.clone());
                } else {
                    next = earliest(next, at);
                }
            }
        }
        for host in hosts {
            updates.extend(self.read_portfolio(&host));
        }
        for followed in [self.follow_tail(now), self.follow_live(now)] {
            match followed {
                Ok(read) => updates.extend(read),
                Err(at) => next = earliest(next, at),
            }
        }
        // Whatever is in flight by now, with what was just asked.
        for link in self.links.values_mut() {
            for (id, (read, _)) in &link.pending {
                let since = *link.since.entry(*id).or_insert(now);
                next = earliest(next, since + read.patience());
            }
        }
        (updates, next)
    }

    /// Whether this selection's `read` is in flight on `host`.
    pub(super) fn asking(&self, host: &str, read: &Read) -> bool {
        self.links.get(host).is_some_and(|link| {
            link.pending
                .values()
                .any(|(asked, generation)| asked == read && *generation == self.generation)
        })
    }

    /// Ends the reads that waited too long, as if the owner had refused them. An answer that
    /// still comes finds nothing waiting for it.
    fn expire(&mut self, now: f64) -> Vec<Update> {
        let mut late = vec![];
        for (host, link) in &mut self.links {
            link.since.retain(|id, _| link.pending.contains_key(id));
            for (id, since) in &link.since {
                if now >= since + link.pending[id].0.patience() {
                    late.push((host.clone(), *id));
                }
            }
        }
        late.sort();
        late.into_iter()
            .flat_map(|(host, id)| {
                let refusal = json!({"version": 1, "id": id, "code": "timed_out"});
                self.line(&host, &refusal.to_string())
            })
            .collect()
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
        // A read in flight brings the next call with its answer, or its end.
        if self.asking(&target.host, &read) || !self.tail.due(now)? {
            return Ok(vec![]);
        }
        self.followed = true;
        let mut updates: Vec<_> = self.request(&target.host, read).into_iter().collect();
        if self.inspected.as_ref().is_some_and(|(t, _)| *t == target) {
            updates.extend(self.read_inspected());
        }
        Ok(updates)
    }
}

fn earliest(next: Option<f64>, at: f64) -> Option<f64> {
    Some(next.map_or(at, |next| next.min(at)))
}
