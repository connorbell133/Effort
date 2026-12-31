//! `LiveCards`: above the composer, the approval requests the open worker's harness asks now and the
//! reply it is writing. An answer binds to the exact request that was shown, is journaled before it
//! leaves, and is never sent twice by itself.

use rune::tok::Family;
use rune::{El, LiveRegion, ScrollSpec, Tx, col, icon, row, text};
use serde_json::{Value, json};

use crate::Shell;
use crate::components::small_button;
use crate::engine::block_live::{APPROVE, BlockLive, LIVE};
use crate::engine::recovery::{Rejected, State, Submission};
use crate::engine::{HostStatus, Update};
use crate::model::{Target, Worker, item_key};
use crate::theme::{self, Palette, SM, XS, XS_MEDIUM};

/// The engine's decisions with the words Electron gives them.
const CHOICES: [(&str, &str); 3] = [
    ("accept", "Yes"),
    ("acceptForSession", "Yes, don't ask again"),
    ("decline", "No"),
];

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
}

impl Asking {
    pub fn leave(&mut self) {
        self.now = None;
    }

    fn of(&self, target: &Target) -> Option<&BlockLive> {
        self.now
            .as_ref()
            .filter(|(open, _)| open == target)
            .map(|(_, live)| live)
    }

    /// Whether `update` leaves something else to draw: a live read may say the same again.
    pub fn news(&self, update: &Update) -> bool {
        !matches!(update, Update::Live { target, live } if self.of(target) == Some(live))
    }

    pub fn receive(&mut self, update: &Update) {
        match update {
            Update::Live { target, live } => {
                self.answers
                    .retain(|a| a.target != *target || live.approvals.contains(&a.approval));
                self.now = Some((target.clone(), live.clone()));
            }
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

impl Shell {
    /// Answers exactly the request that was shown, if it is still asked and has no answer yet.
    pub(crate) fn answer_approval(&mut self, target: &Target, approval: &Value, decision: &str) {
        let asked = self
            .asking
            .of(target)
            .is_some_and(|live| live.approvals.contains(approval));
        if !asked || !matches!(stage(self, target, approval), Stage::Open(_)) {
            return;
        }
        let Some(live) = &mut self.live else { return };
        let params = json!({
            "effort": target.session,
            "block": target.worker,
            "approvalId": approval["id"],
            "decision": decision,
        });
        let sent = match live.client.submit(&target.host, APPROVE, params) {
            Ok(id) => Ok(id),
            Err(Rejected::NotSent(code)) => Err(format!("Not sent ({code}).")),
            Err(Rejected::Unconfirmed(_)) => return, // Its own notice shows.
        };
        self.asking
            .answers
            .retain(|a| a.target != *target || a.approval != *approval);
        self.asking.answers.push(Answer {
            target: target.clone(),
            approval: approval.clone(),
            sent,
        });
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
    let files: Vec<&str> = approval["files"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let folder = approval["cwd"]
        .as_str()
        .map_or(String::new(), |cwd| format!(" in {cwd}"));
    let mut request = card(p)
        .key(item_key("approval", target, &id))
        .role("group")
        .label(title)
        .description(format!("{name} asks on host {}{folder}.", target.host))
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
        .children(
            approval["reason"]
                .as_str()
                .filter(|reason| !reason.is_empty())
                .map(|reason| text(reason.to_owned()).font(SM).color(p.fg).wrap()),
        )
        .children(
            approval["command"]
                .as_str()
                .filter(|command| !command.is_empty())
                .map(|command| {
                    // `max-h-24 overflow-auto rounded-md bg-muted px-2 py-1 font-mono text-xs`
                    col()
                        .key(item_key("approval-command", target, &id))
                        .role("region")
                        .label("Command")
                        .min_h(0.0)
                        .max_h(96.0)
                        .radius(6.0)
                        .fill(p.muted_surface)
                        .px(8.0)
                        .py(4.0)
                        .scroll(ScrollSpec {
                            stick_bottom: false,
                        })
                        .child(
                            text(command.to_owned())
                                .font(XS.family(Family::Mono))
                                .color(p.fg)
                                .wrap()
                                .wrap_anywhere()
                                .selectable(true),
                        )
                }),
        )
        .children((!files.is_empty()).then(|| {
            text(files.join(", "))
                .font(XS.family(Family::Mono))
                .color(p.muted)
                .wrap()
                .wrap_anywhere()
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
    request = request.children(why.map(|why| notice(status, why, true, p)));
    let mut choices = row().flex_wrap().gap(6.0).pt(4.0);
    for (decision, label) in CHOICES {
        let (worker, shown) = (target.clone(), approval.clone());
        choices = choices.child(
            small_button(
                item_key(&format!("approval-{decision}"), target, &id),
                label,
                format!(
                    "Answers this request from {name} on host {}. A lost reply is never sent again by itself.",
                    target.host
                ),
                None,
                p,
            )
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                s.answer_approval(&worker, &shown, decision);
                tx.focus(worker.key("composer"), false);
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
    let mut cards = vec![];
    if let Some(written) = now.text.as_ref().filter(|text| !text.is_empty()) {
        // `max-h-32 overflow-y-auto … text-sm text-muted-foreground`, kept at its newest line.
        cards.push(
            card(p)
                .key(target.key("live-text"))
                .role("region")
                .label(format!("{name} is writing"))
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
    cards.extend(
        now.approvals
            .iter()
            .map(|approval| request(s, target, approval, name, p)),
    );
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
    if worker.state == "blocked"
        && worker.harness.as_deref() == Some("codex")
        && live.client.usable(&target.host, LIVE, false) == Err("unsupported_operation")
    {
        cards.push(card(p).child(notice(
            target.key("approval-unsupported"),
            format!(
                "{name} is waiting for an answer. Host {} does not show Codex requests in this app. Answer in its terminal.",
                target.host
            ),
            true,
            p,
        )));
    }
    cards
}
