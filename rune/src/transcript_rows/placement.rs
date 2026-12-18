//! Place recorded Board actions into a scoped transcript, as the Electron chat does. Both inputs
//! are already projected owner data. No transcript text is interpreted as a command or action.

use std::collections::{HashMap, HashSet};

use serde_json::{Value, json};

use crate::model::Target;

use super::projected::{Action, ActionKind};

/// The Board observation's host is the authenticated connection alias, since a peer's Board can
/// name its own host "local". The caller supplies the recorded page's actual history boundary.
pub fn place(
    viewer: &Target,
    board_target: &Target,
    board: &Value,
    messages: &[Value],
    whole: bool,
) -> Option<Vec<Value>> {
    let worker = viewer.worker.as_deref()?;
    if board_target.worker.is_some()
        || viewer.host != board_target.host
        || viewer.session != board_target.session
        || board["name"] != viewer.session
    {
        return None;
    }
    let orchestrating = board["orchestrator"] == worker;
    let mine: Vec<_> = board["actions"]
        .as_array()?
        .iter()
        .filter_map(|value| {
            let action = Action::read(value)?;
            let time = at(&value["at"])?;
            let by = value["by"].as_str();
            let signal = matches!(action.kind, ActionKind::Done | ActionKind::Ask);
            (by == Some(worker)
                || (action.kind == ActionKind::Send && value["block"] == worker)
                || (orchestrating && (!by.is_some_and(|id| id.starts_with("block:")) || signal)))
                .then_some((value, time, signal))
        })
        .collect();
    if mine.is_empty() {
        return Some(messages.to_vec());
    }
    let notices: HashSet<_> = mine
        .iter()
        .filter_map(|(value, _, signal)| {
            if !orchestrating || !signal || value["by"] == worker {
                return None;
            }
            let template = board["notices"][value["action"].as_str()?].as_str()?;
            let name = value["name"].as_str()?;
            let text = value["text"].as_str()?;
            Some(template.replace("{name}", name).replace("{what}", text))
        })
        .collect();
    let messages: Vec<_> = messages
        .iter()
        .filter(|m| {
            m["role"] != "user"
                || !m["text"]
                    .as_str()
                    .is_some_and(|s| notices.contains(super::trim(s)))
        })
        .collect();
    let from = if whole {
        None
    } else {
        messages.iter().find_map(|m| at(&m["at"]))
    };
    let mut ranges = Vec::new();
    let mut last_user = i64::MAX;
    for (i, &m) in messages.iter().enumerate().rev() {
        if m["role"] == "user"
            && let Some(at) = at(&m["at"])
        {
            last_user = at;
        }
        if !m["tool"].is_object() || m["id"].as_str().is_some_and(|id| id.starts_with("action:")) {
            continue;
        }
        let start = at(&m["at"]);
        let end = if m["tool"]["done"].as_str().is_some_and(|at| !at.is_empty()) {
            at(&m["tool"]["done"])
        } else {
            Some(last_user)
        };
        if let Some((start, end)) = start.zip(end) {
            let name = m["tool"]["name"].as_str().unwrap_or_default();
            let command = ["bash", "shell", "exec", "command"].iter().any(|prefix| {
                name.get(..prefix.len())
                    .is_some_and(|s| s.eq_ignore_ascii_case(prefix))
            });
            ranges.push((i, start, end, command));
        }
    }
    let mut attached: HashMap<usize, Vec<&Value>> = HashMap::new();
    let mut loose = Vec::new();
    for (action, time, _) in mine {
        let mut eligible = ranges
            .iter()
            .filter(|(_, start, end, _)| *start <= time && time <= *end);
        let hit = if action["by"] == worker {
            eligible
                .clone()
                .find(|(_, _, _, command)| *command)
                .or_else(|| eligible.next())
        } else {
            None
        };
        if let Some((i, ..)) = hit {
            attached.entry(*i).or_default().push(action);
        } else if from.is_none_or(|first| time >= first) {
            loose.push((time, action));
        }
    }
    loose.sort_by_key(|(time, _)| *time);
    let mut loose = loose.into_iter().peekable();
    let mut rows = Vec::new();
    for (i, &message) in messages.iter().enumerate() {
        if let Some(time) = at(&message["at"]) {
            while loose.peek().is_some_and(|(recorded, _)| *recorded < time) {
                rows.push(action_row(loose.next()?.1));
            }
        }
        let mut message = message.clone();
        if let Some(added) = attached.remove(&i) {
            let mut existing = message["tool"]["actions"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            for action in added {
                if !existing.contains(action) {
                    existing.push(action.clone());
                }
            }
            message["tool"]["actions"] = Value::Array(existing);
        }
        rows.push(message);
    }
    rows.extend(loose.map(|(_, action)| action_row(action)));
    Some(rows)
}

fn action_row(action: &Value) -> Value {
    let at = action["at"].as_str().unwrap_or_default();
    let name = action["action"].as_str().unwrap_or_default();
    let block = action["block"].as_str().unwrap_or_default();
    json!({
        "id": format!("action:{at}:{name}:{block}"),
        "role": "tool",
        "text": name,
        "at": at,
        "tool": { "name": "rex-effort", "input": "", "actions": [action] }
    })
}

/// ISO timestamps from the existing transcript and action projections. Parse offsets and
/// fractional seconds, comparing at JavaScript Date's millisecond resolution.
fn at(value: &Value) -> Option<i64> {
    epoch_ms(value.as_str()?)
}

pub fn epoch_ms(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.get(4) != Some(&b'-')
        || b.get(7) != Some(&b'-')
        || b.get(10) != Some(&b'T')
        || b.get(13) != Some(&b':')
        || b.get(16) != Some(&b':')
    {
        return None;
    }
    let n = |start, end| digits(b.get(start..end)?);
    let (year, month, day) = (n(0, 4)?, n(5, 7)?, n(8, 10)?);
    let (hour, minute, second) = (n(11, 13)?, n(14, 16)?, n(17, 19)?);
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 59
    {
        return None;
    }
    let mut tail = &b[19..];
    let mut ms = 0;
    if let Some(fraction) = tail.strip_prefix(b".") {
        let len = fraction.iter().take_while(|c| c.is_ascii_digit()).count();
        if len == 0 {
            return None;
        }
        let used = len.min(3);
        ms = digits(&fraction[..used])? * 10_i64.pow((3 - used) as u32);
        tail = &fraction[len..];
    }
    let offset = match tail {
        b"Z" => 0,
        [sign @ (b'+' | b'-'), h1, h2, b':', m1, m2] => {
            let h = digits(&[*h1, *h2])?;
            let m = digits(&[*m1, *m2])?;
            if h > 23 || m > 59 {
                return None;
            }
            (h * 60 + m) * if *sign == b'+' { 1 } else { -1 }
        }
        _ => return None,
    };
    // Gregorian days from a March-based year, shifted to the Unix epoch.
    let y = year - i64::from(month <= 2);
    let m = if month > 2 { month - 3 } else { month + 9 };
    let days =
        y * 365 + y.div_euclid(4) - y.div_euclid(100) + y.div_euclid(400) + (153 * m + 2) / 5 + day
            - 1
            - 719_468;
    Some((((days * 24 + hour) * 60 + minute - offset) * 60 + second) * 1000 + ms)
}

fn digits(bytes: &[u8]) -> Option<i64> {
    bytes.iter().try_fold(0, |n, &byte| {
        byte.is_ascii_digit()
            .then(|| n * 10 + i64::from(byte - b'0'))
    })
}
