//! Explicit controls for a live code fence. Dispatch and recovery share the existing write journal.

use rune::{El, LiveRegion, Tx, row, text};
use std::collections::HashSet;

use super::run::{Fence, normalize, worker_help};
use super::{Part, parts, view::icon_button};
use crate::Shell;
use crate::engine::recovery::{Rejected, State, Submission};
use crate::engine::run_window::{self, LOOKUP, RUN, output_block};
use crate::model::Target;
use crate::theme::{self, Palette};
use crate::view::small_button;

pub(super) struct Elements {
    pub button: El,
    pub status: Option<El>,
}

fn matches_worker(entry: &Submission, target: &Target) -> bool {
    entry.op == RUN
        && entry.host == target.host
        && entry.params["effort"] == target.session
        && target.worker.as_deref() == entry.params["block"].as_str()
}

fn visible(s: &Shell, entry: &Submission, key: &str) -> bool {
    !entry.state.finished() || s.code.run_notices.get(key) == Some(&entry.id)
}

fn scoped<'a>(s: &'a Shell, target: &Target, key: &str) -> Option<&'a Submission> {
    s.live
        .as_ref()?
        .client
        .submissions()
        .iter()
        .rev()
        .find(|entry| {
            matches_worker(entry, target) && entry.params["fence"] == key && visible(s, entry, key)
        })
}

/// An unconfirmed request remains inspectable on its exact worker even if the source fence
/// has scrolled out of the saved transcript or changed after the original dispatch.
pub(crate) fn recoveries(s: &Shell, target: &Target, p: &Palette) -> Vec<El> {
    let Some(live) = &s.live else {
        return Vec::new();
    };
    let mut entries = Vec::new();
    let mut seen = HashSet::new();
    for entry in live
        .client
        .submissions()
        .iter()
        .rev()
        .filter(|e| matches_worker(e, target))
    {
        if let Some(key) = entry.params["fence"].as_str()
            && visible(s, entry, key)
            && seen.insert(key)
        {
            entries.push((key, entry));
        }
    }
    if entries.is_empty() {
        return Vec::new();
    }
    let mut placed = HashSet::new();
    if let Some(page) = live.transcript_pages.get(target) {
        for record in &page.records {
            if !matches!(record["role"].as_str(), Some("assistant" | "user")) {
                continue;
            }
            let (Some(id), Some(body)) = (record["id"].as_str(), record["text"].as_str()) else {
                continue;
            };
            let mut ordinal = 0;
            for part in parts(body) {
                if let Part::Code {
                    language,
                    code,
                    settled,
                } = part
                {
                    if settled && super::run::eligible(&code, language) {
                        placed.insert(
                            Fence {
                                source: target.clone(),
                                message: id.into(),
                                ordinal,
                            }
                            .key(),
                        );
                    }
                    ordinal += 1;
                }
            }
        }
    }
    entries
        .into_iter()
        .filter(|(key, _)| !placed.contains(*key))
        .filter_map(|(key, entry)| status(s, target, key, Some(entry), None, p))
        .collect()
}

pub(super) fn draw(
    s: &Shell,
    fence: Fence,
    language: &str,
    code: &str,
    settled: bool,
    p: &Palette,
) -> Option<Elements> {
    let live = s.live.as_ref()?;
    let worker = s.nav.worker(&fence.source)?;
    if fence.source.host != "local" || !settled {
        return None;
    }
    let key = fence.key();
    let entry = scoped(s, &fence.source, &key);
    let capable = entry.is_some()
        || (live.client.offers("local", RUN) && live.client.offers("local", LOOKUP));
    let control = fence.control(&worker.name, capable, code, language)?;
    let pending = entry.is_some_and(|entry| !entry.state.finished());
    let require_cwd = worker.cwd.as_ref().is_some_and(|cwd| !cwd.is_empty());
    let blocked = if pending {
        Some("Check the original Run before running this fence again.")
    } else if !run_window::valid(&run_window::params(
        &fence.source.session,
        fence.source.worker.as_deref().unwrap_or_default(),
        &normalize(code),
        require_cwd,
    )) {
        Some("This fence does not contain a valid command.")
    } else if live.client.run_writable(&fence.source).is_err() {
        Some("Run is unavailable for this worker.")
    } else {
        None
    };
    let generation = s.transcript_controls.generation();
    let status = status(s, &fence.source, &key, entry, Some(language), p);
    let button = icon_button(
        control.id,
        control.name,
        blocked.map_or(control.help.clone(), |why| {
            format!("{} {why}", control.help)
        }),
        &theme::PLAY,
        false,
        p,
    );
    let button = if blocked.is_some() {
        button.aria_disabled(true).focusable(false).opacity(0.64)
    } else {
        let (code, language) = (code.to_owned(), language.to_owned());
        button
            .press_on_return()
            .on_press(move |s: &mut Shell, _: &mut Tx| {
                activate(s, &fence, generation, &code, &language, require_cwd)
            })
    };
    Some(Elements { button, status })
}

fn current(s: &Shell, target: &Target, generation: u64) -> bool {
    s.nav.open_target() == Some(target)
        && s.transcript_controls.generation() == generation
        && !s.terminal_shown(target)
        && s.settings.is_none()
}

fn activate(
    s: &mut Shell,
    fence: &Fence,
    generation: u64,
    code: &str,
    language: &str,
    require_cwd: bool,
) {
    if !current(s, &fence.source, generation)
        || !super::run::eligible(code, language)
        || s.nav.worker(&fence.source).is_none_or(|worker| {
            worker.cwd.as_ref().is_some_and(|cwd| !cwd.is_empty()) != require_cwd
        })
    {
        return;
    }
    let Some(live) = &mut s.live else { return };
    // Re-read the exact engine record. A stale press cannot run changed Markdown or a namesake.
    let Some(page) = live.transcript_pages.get(&fence.source) else {
        return;
    };
    let mut messages = page
        .records
        .iter()
        .filter(|record| record["id"] == fence.message);
    let Some(record) = messages.next() else {
        return;
    };
    if messages.next().is_some() || !matches!(record["role"].as_str(), Some("assistant" | "user")) {
        return;
    }
    let Some(body) = record["text"].as_str() else {
        return;
    };
    let part = parts(body)
        .into_iter()
        .filter(|part| matches!(part, Part::Code { .. }))
        .nth(fence.ordinal);
    if !matches!(part, Some(Part::Code { language: now, code: text, settled: true })
        if now == language && text.as_ref() == code)
    {
        return;
    }
    let key = fence.key();
    match live
        .client
        .submit_run(&fence.source, &key, &normalize(code), require_cwd)
    {
        Ok(id) => {
            s.code.run_errors.remove(&key);
            s.code.run_notices.insert(key, id);
        }
        Err(Rejected::Unconfirmed(_)) => {
            s.code.run_errors.insert(
                key,
                "Check the original Run before running this code again.",
            );
        }
        Err(Rejected::NotSent(_)) => {
            s.code
                .run_errors
                .insert(key, "Run could not be sent to this worker.");
        }
    }
}

fn status(
    s: &Shell,
    target: &Target,
    key: &str,
    entry: Option<&Submission>,
    language: Option<&str>,
    p: &Palette,
) -> Option<El> {
    let mut action = None;
    let message = match entry.map(|entry| (&entry.state, entry)) {
        Some((State::Sending, _)) => "Opening a new shell block…",
        Some((State::Checking, _)) => "Checking the Run receipt…",
        Some((State::Settled(_), entry)) => {
            action = Some(receipt_action(s, target, key, entry, true, language, p));
            "Running in a new block"
        }
        Some((State::Refused(_), _)) => "Run was refused before dispatch.",
        Some((state, entry)) => {
            action = Some(receipt_action(s, target, key, entry, false, language, p));
            match state {
                State::Pending => "The owner recorded the Run, and its outcome is still pending.",
                State::Missing => {
                    "The owner has no matching Run receipt. Check the original Board."
                }
                _ => "Run is unconfirmed. Check the original owner for its receipt.",
            }
        }
        None => s.code.run_errors.get(key).copied()?,
    };
    let mut line = row()
        .key(format!("{key}:run-status"))
        .role("status")
        .label(message)
        .live_region(LiveRegion::Polite)
        .px(12.0)
        .pb(8.0)
        .gap(8.0)
        .center_y()
        .child(text(message).font(theme::XS).color(p.muted).wrap());
    if let Some(button) = action {
        line = line.child(button);
    }
    Some(line)
}

fn receipt_action(
    s: &Shell,
    target: &Target,
    key: &str,
    entry: &Submission,
    open: bool,
    language: Option<&str>,
    p: &Palette,
) -> El {
    let suffix = if open { "open" } else { "receipt" };
    let name = s.nav.worker(target).map(|worker| worker.name.as_str());
    let source_help = Fence::from_key(target, key).map_or_else(
        || format!("the saved code block from {}", worker_help(target, name)),
        |fence| fence.source_help(name, language),
    );
    let button = small_button(
        format!("{key}:run-{suffix}"),
        if open { "Open" } else { "Check receipt" },
        if open {
            let block = match &entry.state {
                State::Settled(result) => output_block(result),
                _ => None,
            };
            let destination = block.map_or_else(
                || "the verified shell block".into(),
                |block| format!("verified shell block {block:?}"),
            );
            format!(
                "Open {destination} in the original effort. It was returned by the Run of {source_help}."
            )
        } else {
            format!(
                "Read the Run receipt from the original local owner for {source_help}. Sends no command."
            )
        },
        None,
        p,
    );
    let (target, key, id) = (target.clone(), key.to_owned(), entry.id.clone());
    let generation = s.transcript_controls.generation();
    if !open
        && !s
            .live
            .as_ref()
            .is_some_and(|live| live.client.usable("local", LOOKUP, false).is_ok())
    {
        return button.aria_disabled(true).focusable(false);
    }
    button
        .tab_always(true)
        .press_on_return()
        .on_press(move |s: &mut Shell, tx: &mut Tx| {
            if !current(s, &target, generation) {
                return;
            }
            let Some(entry) = scoped(s, &target, &key).filter(|entry| entry.id == id) else {
                return;
            };
            if open {
                if let State::Settled(result) = &entry.state
                    && let Some(block) = output_block(result)
                {
                    s.open(Target::worker(&target.host, &target.session, block), tx);
                }
            } else if let Some(live) = &mut s.live
                && live.client.check_receipt(&id).is_ok()
            {
                s.code.run_notices.insert(key.clone(), id.clone());
            }
        })
}
