//! The open worker's conversation as this window holds it: the transcript's tail, plus the
//! earlier pages scrolled back to (`packages/ui/src/lib/chat.logic.ts`, `applySlice`). The owner
//! numbers the messages of one log, so a page or a change joins only where the numbers meet.

use serde_json::{Value, json};

use super::{Message, Read, Reads, TranscriptPage, Update, failed, transcript_message};
use crate::model::Target;

/// The messages of a first read, and of each earlier page.
pub const TRANSCRIPT_PAGE: usize = 100;
/// What a conversation the reader paged back in may grow to unattended. Pages asked for beyond
/// this are kept too; only new messages push the oldest out.
const HELD: usize = 2000;
/// The longest log name the owner accepts back (`transcript-v1.schema.json`).
const LOG_UNITS: usize = 2048;

/// Where reading back stands for the open conversation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Earlier {
    /// The transcript has messages before the ones held.
    Offered,
    Loading,
    /// The last page asked for did not come.
    Failed,
}

pub(super) struct Held {
    target: Target,
    /// The transcript these numbers belong to; a harness switch or a rewritten file is another.
    log: Option<String>,
    rev: u64,
    continuity: Value,
    /// The number of `records[0]`, when the owner says.
    start: Option<u64>,
    records: Vec<Value>,
    keep: usize,
    /// The unanswered earlier page. Its request leaving `pending` without an answer is a failure.
    asked: Option<u64>,
}

impl Held {
    fn read(target: &Target, result: &Value) -> Option<Self> {
        Some(Self {
            target: target.clone(),
            log: result["log"]
                .as_str()
                .filter(|log| !log.is_empty() && log.encode_utf16().count() <= LOG_UNITS)
                .map(str::to_owned),
            rev: result["rev"].as_u64().unwrap_or(0),
            continuity: result["continuity"].clone(),
            start: result["start"].as_u64(),
            records: result["messages"].as_array()?.clone(),
            keep: TRANSCRIPT_PAGE,
            asked: None,
        })
    }

    fn end(&self) -> Option<u64> {
        Some(self.start? + self.records.len() as u64)
    }

    /// The query for what changed since this was read, or for the page before it.
    fn query(&self, earlier: bool) -> Option<Value> {
        let mut query = json!({
            "limit": TRANSCRIPT_PAGE, "log": self.log.as_ref()?, "rev": self.rev,
            (if earlier { "before" } else { "start" }): self.start?,
        });
        if self.continuity.is_object() {
            query["continuity"] = self.continuity.clone();
        }
        Some(query)
    }

    /// What changed since the last read. False when it leaves a gap, so the tail is read afresh.
    fn update(&mut self, slice: Self, result: &Value) -> bool {
        let (Some(start), Some(end), Some(from)) = (self.start, self.end(), slice.start) else {
            return false;
        };
        if from > end || from < start {
            return false;
        }
        for change in result["changed"].as_array().into_iter().flatten() {
            if let (Some(i), Some(message)) = (change[0].as_u64(), change.get(1))
                && (start..end).contains(&i)
            {
                self.records[(i - start) as usize] = message.clone();
            }
        }
        self.records.truncate((from - start) as usize);
        self.records.extend(slice.records);
        if result["total"]
            .as_u64()
            .is_some_and(|n| Some(n) != self.end())
        {
            return false;
        }
        (self.rev, self.continuity) = (slice.rev, slice.continuity);
        self.trim();
        true
    }

    fn trim(&mut self) -> bool {
        // A conversation paged back lets go of a page at a time: letting go of one message for each
        // new one would have a reader at its start read that message again every time.
        let slack = if self.keep > TRANSCRIPT_PAGE {
            TRANSCRIPT_PAGE
        } else {
            0
        };
        if self.records.len() <= self.keep + slack {
            return false;
        }
        let over = self.records.len() - self.keep;
        self.records.drain(..over);
        self.start = self.start.map(|start| start + over as u64);
        over > 0
    }

    fn shown(&self) -> Update {
        let (messages, records): (Vec<Message>, _) = self
            .records
            .iter()
            .filter_map(|record| Some((transcript_message(record)?, record.clone())))
            .unzip();
        Update::Transcript {
            target: self.target.clone(),
            messages,
            page: TranscriptPage {
                records,
                start: self.start.and_then(|n| n.try_into().ok()).unwrap_or(0),
                whole: self.start == Some(0),
            },
        }
    }
}

impl Reads {
    fn held_for(&self, target: &Target) -> Option<&Held> {
        self.conversation.as_ref().filter(|h| h.target == *target)
    }

    pub(super) fn transcript_query(&self, target: &Target, earlier: bool) -> Value {
        self.held_for(target)
            .and_then(|held| held.query(earlier))
            .unwrap_or_else(|| json!({"limit": TRANSCRIPT_PAGE}))
    }

    /// Leaving a conversation keeps its tail for coming back; the pages before it are read again.
    pub(super) fn leave_conversation(&mut self, to: &Target) -> Option<Update> {
        if let Some(held) = self.conversation.as_mut()
            && held.target == *to
        {
            // The selection's generation moved, so an unanswered page no longer counts.
            held.asked = None;
            return None;
        }
        let mut held = self.conversation.take()?;
        held.keep = TRANSCRIPT_PAGE;
        held.trim().then(|| held.shown())
    }

    /// Whether the open conversation has messages before the ones held, and how reading them goes.
    pub fn earlier(&self, target: &Target) -> Option<Earlier> {
        let held = self.held_for(target)?;
        held.log.as_ref()?;
        held.start.filter(|start| *start > 0)?;
        Some(match held.asked {
            None => Earlier::Offered,
            Some(id)
                if self
                    .links
                    .get(&target.host)
                    .is_some_and(|link| link.pending.contains_key(&id)) =>
            {
                Earlier::Loading
            }
            Some(_) => Earlier::Failed,
        })
    }

    /// Reads the page before the held messages, one at a time.
    pub fn read_earlier(&mut self) -> Vec<Update> {
        let Some(target) = self.selection.clone() else {
            return vec![];
        };
        if !matches!(
            self.earlier(&target),
            Some(Earlier::Offered | Earlier::Failed)
        ) {
            return vec![];
        }
        let (Some(block), Some(before)) = (
            target.worker.clone(),
            self.held_for(&target).and_then(|held| held.start),
        ) else {
            return vec![];
        };
        let read = Read::EarlierTranscript {
            session: target.session.clone(),
            block,
            before,
        };
        let refused = self.request(&target.host, read.clone());
        // A host that cannot be asked fails at once: no request has ID 0.
        let id = self
            .links
            .get(&target.host)
            .and_then(|link| link.latest.get(&read).copied())
            .filter(|_| refused.is_none())
            .unwrap_or(0);
        if let Some(held) = &mut self.conversation {
            held.asked = Some(id);
            // New messages must not push out the row the page joins.
            held.keep = held.keep.max(HELD);
        }
        refused.into_iter().collect()
    }

    /// A current reply about the open conversation.
    pub(super) fn conversation_reply(
        &mut self,
        host: &str,
        read: Read,
        result: &Value,
    ) -> Vec<Update> {
        let (session, block, page) = match &read {
            Read::Transcript { session, block } => (session, block, None),
            Read::EarlierTranscript {
                session,
                block,
                before,
            } => (session, block, Some(*before)),
            _ => unreachable!("only a conversation's reads come here"),
        };
        let target = Target::worker(host, session, block);
        let tail = Read::Transcript {
            session: session.clone(),
            block: block.clone(),
        };
        let Some(mut slice) = Held::read(&target, result) else {
            if page.is_none() {
                self.tail.failed();
            }
            return vec![failed(host, read, "invalid_result")];
        };
        if page.is_none() {
            self.tail.answered();
        }
        let restored = result["restored"] == true;
        let mut again = false;
        match self.conversation.as_mut().filter(|h| h.target == target) {
            Some(held) if slice.log.is_some() && held.log == slice.log && !restored => {
                if let Some(before) = page {
                    held.asked = None;
                    if held.start != Some(before) || slice.end() != Some(before) {
                        return vec![held.shown()]; // It joins nothing: offer it again.
                    }
                    // The page is older than an update that already landed: changes to its rows
                    // were not held then, so they are asked for again.
                    again = slice.rev < held.rev;
                    held.rev = held.rev.min(slice.rev);
                    slice.records.append(&mut held.records);
                    held.records = slice.records;
                    held.start = slice.start;
                    held.keep = held.records.len().max(HELD);
                } else if !held.update(slice, result) {
                    self.conversation = None;
                    return self.request(host, tail).into_iter().collect();
                }
            }
            // The same conversation after the owner restarted: everything from the asked start.
            Some(held) if restored && (page.is_none() || held.start > slice.start) => {
                slice.keep = if page.is_some() {
                    slice.records.len().max(HELD)
                } else {
                    held.keep
                };
                slice.trim();
                self.conversation = Some(slice);
            }
            // A page of another transcript than the one held. What is held is read again.
            held if page.is_some() => {
                if let Some(held) = held {
                    held.asked = None;
                }
                return self.request(host, tail).into_iter().collect();
            }
            _ => self.conversation = Some(slice),
        }
        let mut updates: Vec<_> = self.conversation.iter().map(Held::shown).collect();
        if again {
            updates.extend(self.request(host, tail));
        }
        updates
    }

    /// The host is another machine now, so what was read from it is not this one's.
    pub(super) fn forget_conversation(&mut self, host: &str) {
        self.conversation.take_if(|h| h.target.host == host);
    }
}
