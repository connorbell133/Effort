//! `WorkReviewActions`: Accept work and Reject work on a completion report. A verdict binds to the
//! exact report it judges, is journaled before it leaves, and is never sent twice by itself. What
//! happened to a delivered rejection comes from the owner's Board, not from this window.

use std::collections::HashMap;

use rune::{El, LiveRegion, TextEdit, Tx, col, row, text, text_input};
use serde_json::{Value, json};

use crate::Shell;
use crate::engine::recovery::{Rejected, State, Submission};
use crate::engine::valid_block_id;
use crate::model::{InboxItem, InboxKind, Session, Target};
use crate::theme::{Palette, SM, XS};
use crate::view::small_button;

const ACCEPT: &str = "verdict.accept";
const REJECT: &str = "verdict.reject";

/// Where a report is judged. One report can show in both at once, so each keys its own controls.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Place {
    /// The workspace panel's Inbox.
    Inbox,
    /// The effort dashboard's Unread reports.
    Dashboard,
}

impl Place {
    pub fn purpose(self, purpose: &str) -> String {
        match self {
            Self::Inbox => purpose.to_owned(),
            Self::Dashboard => format!("dashboard-{purpose}"),
        }
    }
}

/// One block's work as its Board states it: what a verdict must still match on the owner.
#[derive(Clone, Debug, PartialEq)]
pub struct Work {
    round: u64,
    checkout: Option<String>,
    rejection: Option<Rejection>,
}

/// The Board's rejection of a block's work and how far its message got.
#[derive(Clone, Debug, PartialEq)]
struct Rejection {
    text: String,
    done: Option<String>,
    round: Option<u64>,
    delivery: Option<String>,
}

impl Work {
    /// `None` without `work_round`: an owner from before exact verdicts, which Electron offers
    /// none either.
    pub fn parse(block: &Value) -> Option<Self> {
        let string = |v: &Value| v.as_str().filter(|s| !s.is_empty()).map(str::to_owned);
        let verdict = &block["verdict"];
        Some(Self {
            round: block["work_round"].as_u64()?,
            checkout: string(&block["checkout"]).or_else(|| string(&block["cwd"])),
            rejection: (verdict["verdict"] == "rejected").then(|| Rejection {
                text: string(&verdict["text"]).unwrap_or_default(),
                done: string(&verdict["done"]),
                round: verdict["round"].as_u64(),
                delivery: string(&verdict["delivery"]),
            }),
        })
    }
}

/// The exact report one verdict judges. A new round, checkout or report is another review, so
/// nothing typed or pressed for this one can reach it.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct Report {
    worker: Target,
    round: u64,
    checkout: Option<String>,
    done: String,
}

#[derive(Default)]
struct Form {
    text: TextEdit,
    /// Whether the rejection field shows; unset follows whether a rejection waits for its retry.
    open: Option<bool>,
    refused: Option<String>,
}

/// The rejections being written, in memory only.
#[derive(Default)]
pub struct Reviews(HashMap<Report, Form>);

/// Where the review of one report stands.
#[derive(Debug, PartialEq)]
enum Stage<'a> {
    Recording,
    /// The owner recorded the rejection and Rex did not confirm it reached the block.
    RexUnconfirmed(Option<&'a Submission>),
    /// This window's verdict got no usable answer.
    Unconfirmed(&'a Submission),
    /// With this window's verdict when its own answer was lost.
    Recorded {
        accepted: bool,
        open: Option<&'a Submission>,
    },
    /// The owner recorded this rejection and knows it was never sent.
    Retry(&'a str),
    Open,
}

fn is_verdict(entry: &Submission) -> bool {
    matches!(entry.op.as_str(), ACCEPT | REJECT)
}

fn submissions(s: &Shell) -> impl DoubleEndedIterator<Item = &Submission> {
    s.live
        .iter()
        .flat_map(|live| live.client.submissions())
        .filter(|entry| is_verdict(entry))
}

fn about(entry: &Submission, worker: &Target, done: &str) -> bool {
    entry.host == worker.host
        && entry.params["effort"] == worker.session
        && entry.params["block"].as_str() == worker.worker.as_deref()
        && entry.params["expectedDone"] == done
}

/// The report `item` states, when its Board gives every identity a verdict binds to.
fn report<'a>(s: &'a Shell, session: &Session, item: &InboxItem) -> Option<(Report, &'a Work)> {
    if item.kind != InboxKind::Done {
        return None;
    }
    let block = item.block.as_deref().filter(|id| valid_block_id(id))?;
    let mut rows = session.workers.iter().filter(|w| w.id == block);
    if rows.next()?.role.as_deref() != Some("agent") || rows.next().is_some() {
        return None;
    }
    let home = s
        .dashboard
        .home(&Target::session(&session.host, &session.id))?;
    let work = home.work.get(block)?;
    Some((
        Report {
            worker: Target::worker(&session.host, &session.id, block),
            round: work.round,
            checkout: work.checkout.clone(),
            done: home.reported_at.get(&item.id)?.clone(),
        },
        work,
    ))
}

fn stage<'a>(s: &'a Shell, report: &Report, work: &'a Work) -> Stage<'a> {
    let rejection = work
        .rejection
        .as_ref()
        .filter(|r| r.done.as_deref() == Some(&report.done));
    let delivery = rejection.and_then(|r| r.delivery.as_deref());
    // The Board answers for the round it judged; only a later attempt is still open.
    let superseded = |entry: &Submission| {
        delivery == Some("not_sent")
            && rejection.is_some_and(|r| entry.params["expectedRound"].as_u64() == r.round)
    };
    let entry = submissions(s)
        .rev()
        .find(|e| about(e, &report.worker, &report.done) && !superseded(e));
    let open = entry.filter(|e| !e.state.finished());
    match open {
        Some(e) if matches!(e.state, State::Sending) => return Stage::Recording,
        _ if matches!(delivery, Some("unknown" | "sending")) => return Stage::RexUnconfirmed(open),
        _ if delivery == Some("sent") => {
            return Stage::Recorded {
                accepted: false,
                open,
            };
        }
        Some(e) => return Stage::Unconfirmed(e),
        None => {}
    }
    match entry {
        Some(e) if matches!(e.state, State::Settled(_)) => Stage::Recorded {
            accepted: e.op == ACCEPT,
            open: None,
        },
        _ => match rejection {
            Some(r) if delivery == Some("not_sent") => Stage::Retry(&r.text),
            _ => Stage::Open,
        },
    }
}

/// Why `op` cannot be sent to `host` now: `None` when it can, `Some(None)` where it is not offered.
fn blocked(s: &Shell, host: &str, op: &str) -> Option<Option<String>> {
    let Some(live) = &s.live else {
        return Some(None);
    };
    match live.client.writable(host, op) {
        Ok(()) => None,
        Err("unsupported_operation") => Some(None),
        Err("unavailable") => Some(Some(if op == REJECT {
            format!("Host {host} is not connected to Rex.")
        } else {
            format!("Host {host} is not connected.")
        })),
        Err(code) => Some(Some(format!("Verdicts are unavailable ({code})."))),
    }
}

impl Shell {
    fn review_form(&mut self, report: &Report) -> &mut Form {
        self.reviews.0.entry(report.clone()).or_default()
    }

    /// Records one verdict on exactly the report that was shown, if it is still the current one.
    /// True when it is on its way.
    fn submit_review(&mut self, shown: &Report, accept: bool) -> bool {
        let worker = &shown.worker;
        let current = self
            .nav
            .session(&worker.host, &worker.session)
            .and_then(|session| {
                session
                    .inbox
                    .iter()
                    .filter_map(|item| report(self, session, item))
                    .find(|(now, _)| now == shown)
            });
        let Some((_, work)) = current else {
            self.review_form(shown).refused =
                Some("This report changed. Review the current one first.".into());
            return false;
        };
        let retry = match stage(self, shown, work) {
            Stage::Open => None,
            Stage::Retry(text) => Some(text.to_owned()),
            _ => return false,
        };
        // The recorded rejection this retry replaces: the owner says it was never sent.
        let replaced: Vec<String> = submissions(self)
            .filter(|e| retry.is_some() && !e.state.finished())
            .filter(|e| about(e, worker, &shown.done))
            .map(|e| e.id.clone())
            .collect();
        let text = match (accept, retry) {
            (true, _) => String::new(),
            (false, Some(text)) => text,
            (false, None) => self
                .reviews
                .0
                .get(shown)
                .map_or(String::new(), |form| form.text.text.trim().to_owned()),
        };
        if !accept && text.is_empty() {
            return false;
        }
        let op = if accept { ACCEPT } else { REJECT };
        let params = json!({
            "effort": worker.session,
            "block": worker.worker,
            "text": text,
            "by": "app",
            "expectedRound": shown.round,
            "expectedCheckout": shown.checkout,
            "expectedDone": shown.done,
        });
        let Some(live) = &mut self.live else {
            return false;
        };
        let refused = match live.client.submit(&worker.host, op, params) {
            Ok(_) => {
                for id in replaced {
                    let _ = live.client.dismiss(&id);
                }
                None
            }
            Err(Rejected::NotSent(code)) => {
                Some(format!("Not sent ({code}). Nothing was recorded."))
            }
            Err(Rejected::Unconfirmed(_)) => {
                Some("An earlier verdict on this work is not confirmed. Review it first.".into())
            }
        };
        let sent = refused.is_none();
        self.review_form(shown).refused = refused;
        sent
    }
}

fn lane() -> El {
    // `flex flex-wrap items-center gap-1.5 ps-9 pe-2.5 pt-1.5`
    row()
        .flex_wrap()
        .pl(36.0)
        .pr(10.0)
        .pt(6.0)
        .gap(6.0)
        .center_y()
}

/// Its own column, not a `lane`: a wrapping row lets a long line run past the panel's edge.
fn notice(key: String, line: String, warn: bool, p: &Palette) -> El {
    col()
        .pl(36.0)
        .pr(10.0)
        .pt(6.0)
        .key(key)
        .role("status")
        .label(line.clone())
        .live_region(LiveRegion::Polite)
        .child(
            text(line)
                .font(XS)
                .color(if warn { p.warning_fg } else { p.muted })
                .wrap()
                .max_w_frac(1.0)
                .min_w(0.0),
        )
}

fn ghost(button: El) -> El {
    button
        .border(1.0, rune::Color::TRANSPARENT)
        .fill(rune::Color::TRANSPARENT)
}

fn dismiss(entry: &Submission, name: &str, place: Place, p: &Palette) -> El {
    let id = entry.id.clone();
    let worker = entry_worker(entry);
    small_button(
        crate::model::item_key(&place.purpose("work-verdict-dismiss"), &worker, &entry.id),
        "Dismiss",
        format!(
            "Forget this unconfirmed verdict on {name}'s work after you checked the worker on host {}. Sends nothing.",
            entry.host
        ),
        None,
        p,
    )
    .on_press(move |s: &mut Shell, _: &mut Tx| {
        if let Some(live) = &mut s.live {
            let _ = live.client.dismiss(&id);
        }
    })
}

fn entry_worker(entry: &Submission) -> Target {
    let id = |field: &str| entry.params[field].as_str().unwrap_or_default();
    Target::worker(&entry.host, id("effort"), id("block"))
}

fn unconfirmed(entry: &Submission, name: &str, place: Place, p: &Palette) -> El {
    let worker = entry_worker(entry);
    let what = if entry.op == ACCEPT {
        "acceptance"
    } else {
        "rejection"
    };
    let mut line = format!("The {what} of {name}'s work was not confirmed.");
    if let Some(why) = entry.reason() {
        line.push(' ');
        line.push_str(&why);
    }
    line.push_str(" Check the worker before recording another verdict.");
    let key = crate::model::item_key(&place.purpose("work-verdict"), &worker, &entry.id);
    col()
        .child(notice(key, line, true, p))
        .child(lane().child(dismiss(entry, name, place, p)))
}

/// The verdict controls under a completion report, or `None` where the owner offers none.
pub fn actions(
    s: &Shell,
    session: &Session,
    item: &InboxItem,
    place: Place,
    p: &Palette,
) -> Option<El> {
    let (report, work) = report(s, session, item)?;
    let worker = &report.worker;
    let name = &s.nav.worker(worker)?.name;
    let key = |purpose: &str| worker.key(&place.purpose(purpose));
    let on = format!(
        "{name}'s reported work in {} on host {}",
        session.name, worker.host
    );
    let status = key("work-review-status");
    let retry = match stage(s, &report, work) {
        Stage::Recording => {
            return Some(notice(status, "Recording the verdict…".into(), false, p));
        }
        Stage::RexUnconfirmed(entry) => {
            let line = "Rex did not confirm the rejection. Check the block.";
            return Some(
                col()
                    .child(notice(status, line.into(), false, p))
                    .children(entry.map(|e| lane().child(dismiss(e, name, place, p)))),
            );
        }
        Stage::Unconfirmed(entry) => return Some(unconfirmed(entry, name, place, p)),
        Stage::Recorded { accepted, open } => {
            let line = if accepted {
                "Work accepted"
            } else {
                "Rejection sent"
            };
            return Some(
                col()
                    .child(notice(status, line.into(), false, p))
                    .children(open.map(|e| lane().child(dismiss(e, name, place, p)))),
            );
        }
        Stage::Retry(text) => Some(text),
        Stage::Open => None,
    };
    let (accept, reject) = (
        blocked(s, &worker.host, ACCEPT),
        blocked(s, &worker.host, REJECT),
    );
    if accept == Some(None) && reject == Some(None) {
        return None;
    }
    let form = s.reviews.0.get(&report);
    let rejecting = form.and_then(|f| f.open).unwrap_or(retry.is_some()) && reject != Some(None);
    let explain = |what: String, why: &Option<Option<String>>| match why {
        Some(Some(why)) => format!("{what} {why}"),
        _ => what,
    };
    let mut controls = lane().key(key("work-review"));
    // The controls leave with the press; the report keeps the keyboard's place.
    let title = crate::model::item_key(
        &place.purpose("inbox-item"),
        &Target::session(&session.host, &session.id),
        &item.id,
    );
    if rejecting {
        let field_key = key("work-reject-text");
        let what = format!(
            "What is missing from {on}. It is recorded with the rejection and sent to {name}."
        );
        let submit = {
            let (report, title) = (report.clone(), title.clone());
            move |s: &mut Shell, tx: &mut Tx| {
                if s.submit_review(&report, false) {
                    tx.focus(title.clone(), false);
                }
            }
        };
        let typed = form.is_some_and(|f| !f.text.text.trim().is_empty());
        controls = match retry {
            // The owner retries only the text it recorded.
            Some(recorded) => controls.child(
                text(recorded.to_owned())
                    .key(field_key)
                    .role("textbox")
                    .label("What is missing?")
                    .description(format!(
                        "{what} The owner recorded this rejection but never sent it, so its text cannot change."
                    ))
                    .a11y_value(recorded.to_owned())
                    .aria_disabled(true)
                    .font(XS)
                    .color(p.muted)
                    .wrap()
                    .w_full(),
            ),
            None => {
                let edits = report.clone();
                let empty = TextEdit::default();
                controls.child(crate::settings::components::input(
                    text_input(form.map_or(&empty, |f| &f.text), SM)
                        .key(field_key)
                        .label("What is missing?")
                        .description(what)
                        .placeholder("What is missing?", p.muted)
                        .on_edit(move |s: &mut Shell| &mut s.review_form(&edits).text)
                        .on_submit(submit.clone()),
                    224.0, // w-56
                    28.0,  // sm:h-6.5 inside its border
                    false,
                    p,
                ))
            }
        };
        let send = small_button(
            key("work-reject-send"),
            "Send rejection",
            explain(
                format!(
                    "Records the rejection of {on} and sends what is missing to {name}. A lost reply is never sent again by itself."
                ),
                &reject,
            ),
            None,
            p,
        );
        controls = controls.child(if reject.is_none() && (retry.is_some() || typed) {
            send.on_press(submit)
        } else {
            send.aria_disabled(true).opacity(0.64)
        });
        let closed = report.clone();
        let back = key("work-reject");
        controls = controls.child(
            ghost(small_button(
                key("work-reject-cancel"),
                "Cancel",
                "Closes the rejection. Sends nothing.".into(),
                None,
                p,
            ))
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                s.review_form(&closed).open = Some(false);
                tx.focus_when_shown(back.clone(), false);
            }),
        );
    } else {
        if accept != Some(None) {
            let button = small_button(
                key("work-accept"),
                "Accept work",
                explain(
                    format!(
                        "Records that {on} is accepted. A burst queued after {name} may start."
                    ),
                    &accept,
                ),
                None,
                p,
            );
            let report = report.clone();
            controls = controls.child(if accept.is_none() {
                button.on_press(move |s: &mut Shell, tx: &mut Tx| {
                    if s.submit_review(&report, true) {
                        tx.focus(title.clone(), false);
                    }
                })
            } else {
                button.aria_disabled(true).opacity(0.64)
            });
        }
        if reject != Some(None) {
            let button = ghost(small_button(
                key("work-reject"),
                "Reject work",
                explain(
                    format!("Opens a field to say what is missing from {on}. Sends nothing yet."),
                    &reject,
                ),
                None,
                p,
            ));
            let opened = report.clone();
            let first = key(if retry.is_some() {
                "work-reject-send"
            } else {
                "work-reject-text"
            });
            controls = controls.child(if reject.is_none() {
                button.on_press(move |s: &mut Shell, tx: &mut Tx| {
                    s.review_form(&opened).open = Some(true);
                    tx.focus_when_shown(first.clone(), false);
                })
            } else {
                button.aria_disabled(true).opacity(0.64)
            });
        }
    }
    let refused = form.and_then(|f| f.refused.clone()).or_else(|| {
        submissions(s)
            .rev()
            .find(|e| about(e, worker, &report.done) && e.params["expectedRound"] == report.round)
            .and_then(|e| match &e.state {
                // The owner's words are kept in memory only, so a restart leaves the code.
                State::Refused(code) => Some(match e.reason() {
                    Some(why) => format!("Could not record verdict. {why}"),
                    None => format!("Not sent ({code}). Nothing was recorded."),
                }),
                _ => None,
            })
    });
    let refused = refused.or_else(|| {
        (retry.is_some() && rejecting).then(|| {
            "The rejection was recorded but never sent. Send it again when Rex is available.".into()
        })
    });
    Some(
        col()
            .children(refused.map(|line| notice(status, line, true, p)))
            .child(controls),
    )
}

/// Verdicts that got no confirmation and whose report the Inbox does not show: a verdict that
/// did land takes its report away, and its record still has to be checked and dismissed.
pub fn orphans(
    s: &Shell,
    session: &Session,
    shown: &[&InboxItem],
    place: Place,
    p: &Palette,
) -> Vec<El> {
    let reports: Vec<_> = shown
        .iter()
        .filter_map(|item| report(s, session, item))
        .collect();
    submissions(s)
        .filter(|e| {
            !e.state.finished()
                && e.state != State::Sending
                && e.host == session.host
                && e.params["effort"] == session.id
                && !reports
                    .iter()
                    .any(|(report, _)| about(e, &report.worker, &report.done))
        })
        .map(|entry| {
            let worker = entry_worker(entry);
            let name = s
                .nav
                .worker(&worker)
                .map_or(worker.worker.as_deref().unwrap_or("the worker"), |w| {
                    w.name.as_str()
                });
            unconfirmed(entry, name, place, p)
        })
        .collect()
}
