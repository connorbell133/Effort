//! `LiveCards`: above the composer, the approval requests the open worker's harness asks now and the
//! reply it is writing. An answer binds to the exact request that was shown, is journaled before it
//! leaves, and is never sent twice by itself.

use std::collections::HashSet;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::time::Duration;

use rune::tok::Family;
use rune::{El, LiveRegion, ScrollSpec, Tx, col, icon, row, text};
use serde_json::{Value, json};

use crate::Shell;
use crate::components::small_button;
use crate::engine::block_live::{APPROVE, BlockLive, LIVE};
use crate::engine::recovery::{Rejected, State, Submission};
use crate::engine::{HostStatus, Read, Update};
use crate::model::{Target, Worker, item_key};
use crate::theme::{self, Palette, SM, XS, XS_MEDIUM};
use crate::wake::Wake;

/// The engine's decisions with the words Electron gives them, and how far the second one goes.
const CHOICES: [(&str, &str); 3] = [
    ("accept", "Yes"),
    (
        "acceptForSession",
        "Yes, don't ask again for the rest of this Codex session",
    ),
    ("decline", "No"),
];

/// How long the cards must have stood still before one takes a press: a second click, or a key
/// already on its way, was meant for what was there before.
const STILL_SECS: f64 = 0.5;
/// How long a reported change may go unread before the cards say they could not be checked.
const CHECK_SECS: f64 = 1.0;
/// `max-h-24`, for each part of a request that can be long.
const BOX_H: f32 = 96.0;
/// One whole request at its tallest; more of them scroll.
const STACK_H: f32 = 380.0;

/// What was made of one shown request: its submission, or why nothing was sent.
struct Answer {
    target: Target,
    approval: Value,
    sent: Result<String, String>,
}

#[derive(Default)]
pub struct Asking {
    /// Only ever the open worker's.
    now: Option<(Target, BlockLive)>,
    /// Kept while the request is still listed.
    answers: Vec<Answer>,
    /// When a card last appeared, moved or changed its words, on the window's clock.
    moved_at: f64,
    /// The last read of the open worker failed, so what is listed may be over.
    failed: bool,
    /// Since when a reported change is unread, and whether that is too long.
    unread_at: Option<f64>,
    late: bool,
    /// The open worker has listed something, so its owner is known to show requests.
    shows: bool,
    /// The scrollers that hold more than they show.
    clipped: HashSet<String>,
}

impl Asking {
    /// Forgets the open worker's requests; what was answered is kept.
    pub fn leave(&mut self) {
        *self = Self {
            answers: std::mem::take(&mut self.answers),
            moved_at: self.moved_at,
            ..Self::default()
        };
    }

    fn of(&self, target: &Target) -> Option<&BlockLive> {
        self.now
            .as_ref()
            .filter(|(open, _)| open == target)
            .map(|(_, live)| live)
    }

    /// Whether `update` leaves something else to draw: a live read may say the same again.
    pub fn news(&self, update: &Update) -> bool {
        self.failed
            || !matches!(update, Update::Live { target, live } if self.of(target) == Some(live))
    }

    pub fn receive(&mut self, update: &Update) {
        match update {
            Update::Live { target, live } => {
                self.answers
                    .retain(|a| a.target != *target || live.approvals.contains(&a.approval));
                self.failed = false;
                self.shows |= !live.approvals.is_empty() || live.text.is_some();
                self.now = Some((target.clone(), live.clone()));
            }
            // Only the open worker is read, and a failure from before it was opened is dropped.
            Update::Failed {
                read: Read::Live { .. },
                ..
            } => self.failed = true,
            // What was asked is gone with the connection; the next one reads it again.
            Update::Host {
                host,
                status: HostStatus::Disconnected | HostStatus::Unsupported,
            }
            | Update::PeerTopology { host, .. }
                if self.now.as_ref().is_some_and(|(t, _)| t.host == *host) =>
            {
                self.leave();
            }
            _ => {}
        }
    }
}

/// The answers to this worker's requests that have no confirmed outcome, from an earlier launch too.
fn unsettled<'a>(s: &'a Shell, target: &'a Target) -> impl Iterator<Item = &'a Submission> {
    s.live
        .iter()
        .flat_map(|live| live.client.submissions())
        .filter(move |e| {
            e.op == APPROVE
                && !e.state.finished()
                && e.host == target.host
                && e.params["effort"] == target.session
                && e.params["block"].as_str() == target.worker.as_deref()
        })
}

/// Where one listed request stands in this window.
enum Stage<'a> {
    Open(Option<String>),
    Sending,
    Unconfirmed(&'a Submission),
    Answered { applied: bool },
}

fn stage<'a>(s: &'a Shell, target: &'a Target, approval: &Value) -> Stage<'a> {
    if let Some(entry) = unsettled(s, target).find(|e| e.params["approvalId"] == approval["id"]) {
        return match entry.state {
            State::Sending => Stage::Sending,
            _ => Stage::Unconfirmed(entry),
        };
    }
    let answer = s
        .asking
        .answers
        .iter()
        .find(|a| a.target == *target && a.approval == *approval);
    match answer.map(|a| &a.sent) {
        None => Stage::Open(None),
        Some(Err(why)) => Stage::Open(Some(why.clone())),
        Some(Ok(id)) => {
            let mut entries = s.live.iter().flat_map(|live| live.client.submissions());
            match entries.find(|e| e.id == *id).map(|e| &e.state) {
                Some(State::Settled(result)) => Stage::Answered {
                    applied: result["value"]["applied"] == true,
                },
                Some(State::Refused(code)) => {
                    Stage::Open(Some(format!("Not sent ({code}). You can answer again.")))
                }
                // Dismissed after it was not confirmed, and still asked.
                _ => Stage::Open(None),
            }
        }
    }
}

/// Why this window cannot answer on `target`'s host now.
fn blocked(s: &Shell, target: &Target, name: &str) -> Option<String> {
    let host = &target.host;
    match s.live.as_ref()?.client.writable(host, APPROVE) {
        Ok(()) => None,
        Err("unsupported_operation") => Some(format!(
            "Host {host} does not take answers from this app. Answer in {name}'s terminal."
        )),
        Err(code) => Some(format!(
            "Answering is unavailable ({code}). Answer in {name}'s terminal."
        )),
    }
}

/// Whether the request says what a Yes would allow. A command is what runs; a file change may
/// give its reason in place of the files.
fn detailed(approval: &Value) -> bool {
    let said = |value: &Value| value.as_str().is_some_and(|text| !text.trim().is_empty());
    match approval["kind"].as_str() {
        Some("command") => said(&approval["command"]),
        _ => {
            said(&approval["reason"])
                || approval["files"]
                    .as_array()
                    .is_some_and(|files| files.iter().any(said))
        }
    }
}

/// `text` with every character that cannot be seen, or that reorders the others, written as its
/// escape: what is read here is what runs.
fn visible(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        // Controls, format characters and Unicode's other default-ignorable ones.
        let hidden = (c.is_control() && !matches!(c, '\n' | '\t'))
            || matches!(u32::from(c),
                0xAD | 0x34F | 0x600..=0x605 | 0x61C | 0x6DD | 0x70F | 0x890..=0x891 | 0x8E2
                | 0x115F..=0x1160 | 0x17B4..=0x17B5 | 0x180B..=0x180F | 0x200B..=0x200F
                | 0x2028..=0x202E | 0x2060..=0x206F | 0x3164 | 0xFE00..=0xFE0F | 0xFEFF
                | 0xFFA0 | 0xFFF0..=0xFFFB | 0x110BD | 0x110CD | 0x13430..=0x1343F
                | 0x1BCA0..=0x1BCA3 | 0x1D173..=0x1D17A | 0xE0000..=0xE0FFF);
        if hidden {
            out.extend(c.escape_default());
        } else {
            out.push(c);
        }
    }
    out
}

impl Shell {
    /// Follows whether the listed requests are still checked. True when what is drawn changes.
    pub(crate) fn poll_approvals(&mut self, now: f64, tx: &mut Tx) -> bool {
        let unread = self
            .live
            .as_ref()
            .is_some_and(|live| live.client.live_unread());
        self.asking.unread_at = unread.then(|| self.asking.unread_at.unwrap_or(now));
        let waited = self.asking.unread_at.map(|at| now - at);
        let late = waited.is_some_and(|waited| self.asking.late || waited >= CHECK_SECS);
        if let Some(waited) = waited.filter(|_| !late) {
            let wait = Duration::from_secs_f64((CHECK_SECS - waited).min(CHECK_SECS));
            tx.wake_after_key(Wake::Approvals.into(), wait);
        }
        std::mem::replace(&mut self.asking.late, late) != late
    }

    /// Answers exactly the request that was shown, if it is still asked, has no answer yet and
    /// has stood still long enough to be the one that was meant. False when the press did nothing.
    pub(crate) fn answer_approval(
        &mut self,
        target: &Target,
        approval: &Value,
        decision: &str,
        tx: &mut Tx,
    ) -> bool {
        let asked = self
            .asking
            .of(target)
            .is_some_and(|live| live.approvals.contains(approval));
        if !asked
            || self.asking.failed
            || tx.clock() - self.asking.moved_at < STILL_SECS
            || (decision != "decline" && !detailed(approval))
            || !matches!(stage(self, target, approval), Stage::Open(_))
        {
            return false;
        }
        let Some(live) = &mut self.live else {
            return false;
        };
        // A change is reported and not read yet: the request may be over.
        if live.client.live_unread() {
            return false;
        }
        let params = json!({
            "effort": target.session,
            "block": target.worker,
            "approvalId": approval["id"],
            "decision": decision,
        });
        let sent = match live.client.submit(&target.host, APPROVE, params) {
            Ok(id) => Ok(id),
            Err(Rejected::NotSent(code)) => Err(format!("Not sent ({code}).")),
            Err(Rejected::Unconfirmed(_)) => return false, // Its own notice shows.
        };
        self.asking
            .answers
            .retain(|a| a.target != *target || a.approval != *approval);
        self.asking.answers.push(Answer {
            target: target.clone(),
            approval: approval.clone(),
            sent,
        });
        true
    }
}

/// `el` as a scroller under `key`, no taller than `max_h`, with `note` below it while it holds
/// more than it shows.
fn scroller(s: &Shell, key: String, max_h: f32, el: El, note: String, p: &Palette) -> El {
    let watched = key.clone();
    let clipped = s.asking.clipped.contains(&key);
    let body = el.on_layout_tx(move |_: &mut Shell, _, tx| {
        let key = watched.clone();
        tx.read_scroll_offset(watched.clone(), move |s: &mut Shell, pos, tx| {
            let clipped = pos.is_some_and(|at| at.max[1] > 0.5);
            if clipped == s.asking.clipped.contains(&key) {
                tx.live_only();
            } else if clipped {
                s.asking.clipped.insert(key);
            } else {
                s.asking.clipped.remove(&key);
            }
        });
    });
    col()
        .gap(2.0)
        .shrink()
        .min_h(0.0)
        .child(
            col()
                .key(key)
                .shrink()
                .min_h(0.0)
                .max_h(max_h)
                .scroll(ScrollSpec {
                    stick_bottom: false,
                })
                .child(body),
        )
        .children(clipped.then(|| text(note).font(XS_MEDIUM).color(p.warning_fg).wrap()))
}

/// The note under a box that hides some of its `lines`.
fn hides(lines: usize, what: &str) -> String {
    if lines > 1 {
        format!("{lines} {what}, not all shown here. Scroll to read the rest.")
    } else {
        "Not all shown here. Scroll to read the rest.".into()
    }
}

fn card(p: &Palette) -> El {
    // `rounded-xl border border-border/65 bg-card px-3 py-2`
    col()
        .w_full()
        .radius(12.0)
        .border(1.0, p.composer_outline)
        .fill(p.card)
        .px(12.0)
        .py(8.0)
        .gap(4.0)
}

fn notice(key: String, line: String, warn: bool, p: &Palette) -> El {
    text(line.clone())
        .key(key)
        .role("status")
        .label(line)
        .live_region(LiveRegion::Polite)
        .font(XS)
        .color(if warn { p.warning_fg } else { p.muted })
        .wrap()
}

fn unconfirmed(target: &Target, entry: &Submission, name: &str, p: &Palette) -> El {
    let why = entry.reason().map_or(String::new(), |why| why + " ");
    let id = entry.id.clone();
    let composer = target.key("composer");
    col()
        .gap(6.0)
        .child(notice(
            item_key("approval-status", target, &entry.id),
            format!(
                "Your answer to {name} was not confirmed. {why}Check its terminal before you answer again."
            ),
            true,
            p,
        ))
        .child(
            row().child(
                small_button(
                    item_key("approval-dismiss", target, &entry.id),
                    "Dismiss",
                    format!(
                        "Forget this unconfirmed answer to {name} after you checked it on host {}. Sends nothing.",
                        target.host
                    ),
                    None,
                    p,
                )
                .on_press(move |s: &mut Shell, tx: &mut Tx| {
                    if let Some(live) = &mut s.live {
                        let _ = live.client.dismiss(&id);
                    }
                    tx.focus(composer.clone(), false);
                }),
            ),
        )
}

fn request(s: &Shell, target: &Target, approval: &Value, name: &str, p: &Palette) -> El {
    // The ID as JSON: `5` and `"5"` are two requests.
    let id = approval["id"].to_string();
    let title = if approval["kind"] == "command" {
        "Run this command?"
    } else {
        "Allow this file change?"
    };
    let said = |field: &str| {
        let text = approval[field].as_str().unwrap_or_default();
        Some(visible(text)).filter(|text| !text.trim().is_empty())
    };
    let (reason, command, folder) = (said("reason"), said("command"), said("cwd"));
    // One to a line, so a name that holds a line break cannot pass for two.
    let files: Vec<_> = approval["files"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|file| visible(file).replace('\n', r"\n"))
        .collect();
    let missing = if approval["kind"] == "command" {
        command.is_none().then_some("command")
    } else {
        files.is_empty().then_some("files")
    };
    // What tells this request from another one when only a button is read out.
    let what: String = command
        .as_ref()
        .or(files.first())
        .or(reason.as_ref())
        .map_or("a request without details", String::as_str)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(120)
        .collect();
    let code = |said: String| {
        text(said)
            .font(XS.family(Family::Mono))
            .text_byte_order(true)
            .wrap()
            .wrap_anywhere()
            .selectable(true)
    };
    let mut request = card(p)
        .key(item_key("approval", target, &id))
        .role("group")
        .label(title)
        .description(format!("{name} asks on host {}: {what}", target.host))
        .child(
            row()
                .gap(6.0)
                .center_y()
                .live_region(LiveRegion::Polite)
                .child(
                    icon(&theme::SHIELD_QUESTION, 12.0)
                        .color(p.muted)
                        .a11y_hidden(),
                )
                .child(text(title).font(XS_MEDIUM).color(p.muted)),
        )
        .children(folder.map(|folder| code(format!("In {folder}")).color(p.muted)))
        .children(reason.map(|reason| {
            let note = hides(reason.lines().count(), "lines");
            let reason = text(reason)
                .font(SM)
                .color(p.fg)
                .wrap()
                .wrap_anywhere()
                .selectable(true);
            let key = item_key("approval-reason", target, &id);
            scroller(s, key, BOX_H, reason, note, p)
        }))
        .children(command.map(|command| {
            // `max-h-24 overflow-auto rounded-md bg-muted px-2 py-1 font-mono text-xs`
            let note = hides(command.lines().count(), "lines");
            let command = code(command)
                .color(p.fg)
                .radius(6.0)
                .fill(p.muted_surface)
                .px(8.0)
                .py(4.0);
            let key = item_key("approval-command", target, &id);
            scroller(s, key, BOX_H, command, note, p)
        }))
        .children((!files.is_empty()).then(|| {
            let note = hides(files.len(), "files");
            let files = code(files.join("\n")).color(p.muted);
            let key = item_key("approval-files", target, &id);
            scroller(s, key, BOX_H, files, note, p)
        }))
        .children(missing.map(|missing| {
            text(format!(
                "Codex did not say which {missing}. Check {name}'s terminal before you answer."
            ))
            .font(XS)
            .color(p.warning_fg)
            .wrap()
        }));
    let status = item_key("approval-status", target, &id);
    let why = match stage(s, target, approval) {
        Stage::Sending => {
            return request.child(notice(status, "Sending your answer…".into(), false, p));
        }
        Stage::Unconfirmed(entry) => return request.child(unconfirmed(target, entry, name, p)),
        Stage::Answered { applied } => {
            let line = if applied {
                "Answered."
            } else {
                "This request is no longer open. Nothing was sent."
            };
            return request.child(notice(status, line.into(), !applied, p));
        }
        Stage::Open(why) => why,
    };
    if let Some(why) = blocked(s, target, name) {
        return request.child(notice(status, why, true, p));
    }
    if s.asking.failed || s.asking.late {
        let why = format!(
            "Could not check this request, so it cannot be answered here now. Look in {name}'s terminal."
        );
        return request.child(notice(status, why, true, p));
    }
    request = request.children(why.map(|why| notice(status, why, true, p)));
    // Keyed by the whole request, so one that changed under the same ID is laid out anew.
    let mut content = DefaultHasher::new();
    approval.to_string().hash(&mut content);
    let mut choices = row()
        .key(item_key(
            "approval-choices",
            target,
            &content.finish().to_string(),
        ))
        .flex_wrap()
        .gap(6.0)
        .pt(4.0)
        .on_layout_tx(|s: &mut Shell, _, tx| {
            s.asking.moved_at = tx.clock();
            tx.live_only();
        });
    for (decision, label) in CHOICES {
        if decision != "decline" && !detailed(approval) {
            continue;
        }
        let (worker, shown) = (target.clone(), approval.clone());
        choices = choices.child(
            small_button(
                item_key(&format!("approval-{decision}"), target, &id),
                label,
                format!(
                    "Answers {name} on host {}, which asks: {what}. A lost reply is never sent again by itself.",
                    target.host
                ),
                None,
                p,
            )
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                if s.answer_approval(&worker, &shown, decision, tx) {
                    tx.focus(worker.key("composer"), false);
                }
            }),
        );
    }
    request.child(choices)
}

/// The cards above the open worker's composer.
pub fn cards(s: &Shell, target: &Target, worker: &Worker, p: &Palette) -> Vec<El> {
    let Some(live) = &s.live else { return vec![] };
    let name = &worker.name;
    let none = BlockLive::default();
    let now = s.asking.of(target).unwrap_or(&none);
    let mut shown = vec![];
    if let Some(written) = now.text.as_ref().filter(|text| !text.is_empty()) {
        // `max-h-32 overflow-y-auto … text-sm text-muted-foreground`, kept at its newest line.
        shown.push(
            card(p)
                .key(target.key("live-text"))
                .role("region")
                .label(format!("{name} is writing"))
                .shrink()
                .min_h(0.0)
                .max_h(128.0)
                .scroll(ScrollSpec { stick_bottom: true })
                .child(
                    text(written.clone())
                        .key(target.key("live-text-body"))
                        .font(SM)
                        .color(p.muted)
                        .wrap()
                        .wrap_anywhere(),
                ),
        );
    }
    let mut cards: Vec<_> = now
        .approvals
        .iter()
        .map(|approval| request(s, target, approval, name, p))
        .collect();
    // The request may be gone while its answer was never confirmed.
    cards.extend(
        unsettled(s, target)
            .filter(|e| {
                e.state != State::Sending
                    && !now
                        .approvals
                        .iter()
                        .any(|a| a["id"] == e.params["approvalId"])
            })
            .map(|entry| card(p).child(unconfirmed(target, entry, name, p))),
    );
    // An owner over an engine without `terminal.live` answers as one where nothing is asked, so a
    // worker that waits while nothing was ever listed is what tells them apart.
    let silent = match live.client.usable(&target.host, LIVE, false) {
        Ok(()) => s.asking.of(target).is_some() || s.asking.failed,
        Err(code) => code == "unsupported_operation",
    };
    if worker.state == "blocked"
        && worker.harness.as_deref() == Some("codex")
        && silent
        && !s.asking.shows
        && cards.is_empty()
    {
        cards.push(card(p).child(notice(
            target.key("approval-unsupported"),
            format!(
                "{name} is waiting for an answer, but host {} shows no request from it in this app. Answer in its terminal.",
                target.host
            ),
            true,
            p,
        )));
    }
    if !cards.is_empty() {
        let note = match cards.len() {
            1 => "Scroll to see all of this request.".into(),
            n => format!("{n} requests. Scroll to see them all."),
        };
        let cards = col().w_full().gap(8.0).children(cards);
        shown.push(scroller(
            s,
            target.key("approvals"),
            STACK_H,
            cards,
            note,
            p,
        ));
    }
    shown
}
