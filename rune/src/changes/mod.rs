//! The open worker's Changes tab (`ChangesSurface.tsx`): the engine's `block.diff`, the Live
//! files / Recorded @ choice, and what the tab keeps open. The engine attributes and computes the
//! diff; nothing here reads a checkout.

mod patch_ink;
mod view;

#[cfg(test)]
mod presentation_tests;
#[cfg(test)]
mod tests;

pub use view::{page_hunk, surface};

use std::cell::Cell;
use std::collections::HashSet;
use std::path::PathBuf;

use rune::{TextEdit, Tx};
use serde_json::Value;

use crate::Shell;
use crate::engine::{Read, Update};
use crate::local_snapshot::SnapshotWriter;
use crate::model::{ProjectRef, Selection, Target};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Checkout,
    Jj,
    Pr,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Added,
    Deleted,
    Modified,
    Renamed,
}

#[derive(Clone, Debug, PartialEq)]
pub struct File {
    pub path: String,
    pub old_path: Option<String>,
    pub status: Status,
    pub additions: u64,
    pub deletions: u64,
    pub binary: bool,
    pub truncated: bool,
    pub patch: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Jj {
    /// Only an explicit disabled response with a project key can offer setup.
    setup_project: Option<String>,
    pub enabled: bool,
    pub colocated: bool,
}

/// `BlockDiff`.
#[derive(Clone, Debug, PartialEq)]
pub struct Diff {
    pub source: Option<Source>,
    pub base: Option<String>,
    pub branch: Option<String>,
    pub comparison: Option<String>,
    pub note: Option<String>,
    pub files: Vec<File>,
    pub jj: Option<Jj>,
}

impl Diff {
    pub fn parse(value: &Value) -> Option<Self> {
        let text = |v: &Value| v.as_str().filter(|s| !s.is_empty()).map(str::to_owned);
        let source = match value["source"].as_str() {
            Some("checkout") => Some(Source::Checkout),
            Some("jj") => Some(Source::Jj),
            Some("pr") => Some(Source::Pr),
            None => None,
            Some(_) => return None,
        };
        let files = value["files"]
            .as_array()?
            .iter()
            .map(|f| {
                Some(File {
                    path: f["path"].as_str()?.to_owned(),
                    old_path: text(&f["old_path"]),
                    status: match f["status"].as_str()? {
                        "added" => Status::Added,
                        "deleted" => Status::Deleted,
                        "modified" => Status::Modified,
                        "renamed" => Status::Renamed,
                        _ => return None,
                    },
                    additions: f["additions"].as_u64()?,
                    deletions: f["deletions"].as_u64()?,
                    binary: f["binary"].as_bool()?,
                    truncated: f["truncated"].as_bool()?,
                    patch: f["patch"].as_str()?.to_owned(),
                })
            })
            .collect::<Option<_>>()?;
        Some(Self {
            source,
            base: text(&value["base"]),
            branch: text(&value["branch"]),
            comparison: text(&value["comparison"]),
            note: text(&value["note"]),
            files,
            jj: value["jj"].as_object().map(|jj| Jj {
                setup_project: match jj.get("enabled") {
                    Some(Value::Bool(false)) => jj.get("projectKey").and_then(text),
                    _ => None,
                },
                enabled: jj.get("enabled") == Some(&Value::Bool(true)),
                colocated: jj.get("colocated") == Some(&Value::Bool(true)),
            }),
        })
    }
}

impl Shell {
    /// The diff's project must match its exact worker effort on that host. A relay's raw owner
    /// project key can match a namesake on another host; never infer that host from the key.
    fn jj_setup_project(&self, target: &Target) -> Option<ProjectRef> {
        if self.nav.open_target() != Some(target) || self.nav.worker(target).is_none() {
            return None;
        }
        // Failed refreshes keep the last diff visible for reading.
        let (Some(diff), None) = self.changes.of(target) else {
            return None;
        };
        let key = diff.jj.as_ref()?.setup_project.as_deref()?;
        let owner = self.dashboard.listing(target)?;
        if !owner.live || !owner.effort || owner.project.as_deref() != Some(key) {
            return None;
        }
        ProjectRef::from_key(&owner.host, key)
    }

    fn open_jj_setup(&mut self, target: &Target, shown: &ProjectRef, tx: &mut Tx) {
        if self.jj_setup_project(target).as_ref() == Some(shown) {
            self.open_provision_page(Selection::Project(shown.clone(), false), tx);
        }
    }
}

/// What one worker's tab shows. The renderer keys its surface by block, so all of it but the
/// file filter starts over for another worker.
#[derive(Default)]
pub struct Changes {
    target: Option<Target>,
    pub diff: Option<Diff>,
    pub error: Option<String>,
    /// Recorded @ is asked for; the last comparison stays drawn until it answers.
    pub recorded: bool,
    /// The diff must be read (again).
    pub stale: bool,
    /// The window as last drawn has the workspace panel in it, docked or as a sheet.
    pub shown: Cell<bool>,
    pub open: HashSet<String>,
    pub split: bool,
    pub wrap: bool,
    /// The line that had focus when it was scrolled out of reach; its column holds focus for it.
    parked: Option<String>,
    // Memo of paint ranges for the owner-supplied patch bytes, independent of selection.
    ink: patch_ink::Cache,
    filter_shown: bool,
    filter: FileFilter,
}

/// Like ChangesSurface's savedFilter, only the two patterns persist across blocks and launches.
#[derive(Default)]
struct FileFilter {
    include: TextEdit,
    exclude: TextEdit,
    writer: Option<SnapshotWriter>,
}

impl FileFilter {
    fn active(&self) -> bool {
        !self.include.text.is_empty() || !self.exclude.text.is_empty()
    }

    fn save(&self) {
        if let Some(writer) = &self.writer {
            writer.save(
                serde_json::json!({
                    "include": self.include.text,
                    "exclude": self.exclude.text,
                })
                .to_string(),
            );
        }
    }
}

impl Changes {
    pub fn use_filter(&mut self, path: PathBuf) {
        let saved: Value = std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        let field = |key: &str| TextEdit::new(saved[key].as_str().unwrap_or_default());
        self.filter = FileFilter {
            include: field("include"),
            exclude: field("exclude"),
            writer: Some(SnapshotWriter::new(path, "Changes filter")),
        };
        self.filter_shown = self.filter.active();
    }

    /// `target` is now open: nothing read for another worker may be shown for it.
    pub fn follow(&mut self, target: &Target) {
        if self.target.as_ref() != Some(target) {
            *self = Self {
                target: Some(target.clone()),
                filter_shown: self.filter.active(),
                filter: std::mem::take(&mut self.filter),
                shown: self.shown.take().into(),
                ..Self::default()
            };
        }
        self.stale = target.worker.is_some();
    }

    pub fn is_for(&self, target: &Target) -> bool {
        self.target.as_ref() == Some(target)
    }

    /// The tab's data for `target` only.
    pub fn of(&self, target: &Target) -> (Option<&Diff>, Option<&str>) {
        if self.target.as_ref() == Some(target) {
            (self.diff.as_ref(), self.error.as_deref())
        } else {
            (None, None)
        }
    }

    pub fn set_recorded(&mut self, recorded: bool) {
        if self.recorded != recorded {
            self.recorded = recorded;
            self.error = None;
            self.stale = true;
        }
    }

    /// The open worker's changes may be different now. Any number of calls while a read is in
    /// flight ask for one more.
    pub fn refresh(&mut self) {
        self.stale |= self.target.as_ref().is_some_and(|t| t.worker.is_some());
    }

    fn asked(&self, target: &Target, recorded: bool) -> bool {
        self.target.as_ref() == Some(target) && self.recorded == recorded
    }

    /// Whether `update` changes what the tab shows: the same diff or the same failure again, or a
    /// reply no longer asked for, does not.
    pub fn news(&self, update: &Update) -> bool {
        match update {
            Update::Diff {
                target,
                recorded,
                diff,
            } => {
                self.asked(target, *recorded)
                    && match Diff::parse(diff) {
                        Some(diff) => {
                            // Without Jujutsu the comparison goes back to Live files.
                            let reset = *recorded && diff.jj.as_ref().is_some_and(|jj| !jj.enabled);
                            reset || self.error.is_some() || self.diff.as_ref() != Some(&diff)
                        }
                        None => self.error.as_deref() != Some("invalid_result"),
                    }
            }
            Update::Failed {
                host,
                read:
                    Read::Diff {
                        session,
                        block,
                        recorded,
                    },
                code,
            } => {
                self.asked(&Target::worker(host, session, block), *recorded)
                    && self.error.as_deref() != Some(code.as_str())
            }
            _ => true,
        }
    }

    /// A reply counts only for the worker and comparison now asked for.
    pub fn received(&mut self, target: &Target, recorded: bool, diff: &Value) {
        if !self.asked(target, recorded) {
            return;
        }
        match Diff::parse(diff) {
            Some(diff) => {
                if diff.jj.as_ref().is_some_and(|jj| !jj.enabled) {
                    self.set_recorded(false);
                }
                self.diff = Some(diff);
                self.error = None;
            }
            None => self.error = Some("invalid_result".into()),
        }
    }

    pub fn failed(&mut self, target: &Target, recorded: bool, code: &str) {
        if !self.asked(target, recorded) {
            return;
        }
        // A block the effort no longer has keeps no diff of it.
        if code == "block_unavailable" {
            self.diff = None;
        }
        self.error = Some(code.into());
    }

    pub fn filter_shown(&self) -> bool {
        self.filter_shown
    }

    pub fn toggle_filter(&mut self) {
        self.filter_shown = !self.filter_shown;
    }

    /// The files the filter leaves.
    pub fn files<'a>(&self, diff: &'a Diff) -> Vec<&'a File> {
        let include = split_patterns(&self.filter.include.text);
        let exclude = split_patterns(&self.filter.exclude.text);
        let hit = |f: &File, patterns: &[String]| {
            patterns.iter().any(|p| {
                matches_pattern(&f.path, p)
                    || f.old_path
                        .as_deref()
                        .is_some_and(|old| matches_pattern(old, p))
            })
        };
        diff.files
            .iter()
            .filter(|f| (include.is_empty() || hit(f, &include)) && !hit(f, &exclude))
            .collect()
    }
}

/// `splitPatterns`: comma-separated, commas inside `{…}` kept.
pub fn split_patterns(text: &str) -> Vec<String> {
    let (mut out, mut current, mut depth) = (vec![], String::new(), 0usize);
    for c in text.chars() {
        match c {
            '{' => depth += 1,
            '}' => depth = depth.saturating_sub(1),
            ',' if depth == 0 => {
                out.push(std::mem::take(&mut current));
                continue;
            }
            _ => {}
        }
        current.push(c);
    }
    out.push(current);
    out.iter()
        .map(|p| p.trim())
        .map(|p| p.strip_prefix("./").unwrap_or(p).to_owned())
        .filter(|p| !p.is_empty())
        .collect()
}

/// `matchesPattern`: plain text is found anywhere in the path; a glob names a file or folder at
/// any depth, and a folder it names takes everything under it. Case-insensitive.
pub fn matches_pattern(path: &str, pattern: &str) -> bool {
    let pattern = pattern.to_lowercase();
    let pattern = pattern.trim_end_matches('/');
    let path = path.to_lowercase();
    if pattern.is_empty() {
        return false;
    }
    if !pattern.contains(['*', '?', '{']) {
        return path.contains(pattern);
    }
    let path: Vec<char> = path.chars().collect();
    braces(pattern).iter().any(|glob| matches_glob(&path, glob))
}

/// `a.{md,py}` as `a.md` and `a.py`.
fn braces(pattern: &str) -> Vec<String> {
    if let Some(open) = pattern.find('{')
        && let Some(close) = pattern[open..].find('}').map(|at| open + at)
    {
        let (head, tail) = (&pattern[..open], &pattern[close + 1..]);
        return pattern[open + 1..close]
            .split(',')
            .flat_map(|choice| braces(&format!("{head}{choice}{tail}")))
            .collect();
    }
    vec![pattern.to_owned()]
}

/// The set of positions reachable after each part of the glob, so no pattern backtracks.
fn matches_glob(path: &[char], glob: &str) -> bool {
    let n = path.len();
    // A match starts at the root or at any folder.
    let mut at: Vec<bool> = (0..=n).map(|i| i == 0 || path[i - 1] == '/').collect();
    let mut glob = glob.chars().peekable();
    while let Some(c) = glob.next() {
        let mut next = vec![false; n + 1];
        match c {
            '*' if glob.peek() == Some(&'*') => {
                glob.next();
                // `**/` is any folders or none; `**` is anything.
                let folders = glob.peek() == Some(&'/');
                if folders {
                    glob.next();
                }
                let mut seen = false;
                for i in 0..=n {
                    next[i] = at[i] || (seen && (!folders || path[i - 1] == '/'));
                    seen |= at[i];
                }
            }
            '*' => {
                for i in 0..=n {
                    next[i] = at[i] || (i > 0 && next[i - 1] && path[i - 1] != '/');
                }
            }
            _ => {
                for i in 0..n {
                    let ok = if c == '?' {
                        path[i] != '/'
                    } else {
                        path[i] == c
                    };
                    next[i + 1] = at[i] && ok;
                }
            }
        }
        at = next;
    }
    (0..=n).any(|i| at[i] && (i == n || path[i] == '/'))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Context,
    Addition,
    Deletion,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Line {
    pub kind: Kind,
    /// Line numbers on each side; `None` where the side has no such line.
    pub old: Option<u64>,
    pub new: Option<u64>,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Hunk {
    /// Unchanged lines left out above this hunk.
    pub skipped: u64,
    pub lines: Vec<Line>,
}

/// The hunks of one file's unified patch.
pub fn hunks(patch: &str) -> Vec<Hunk> {
    let mut out: Vec<Hunk> = vec![];
    // The next line number on each side, and how many lines each side of the hunk still has.
    let (mut old, mut new, mut old_left, mut new_left) = (1u64, 1u64, 0u64, 0u64);
    for line in patch.split('\n') {
        if old_left == 0 && new_left == 0 {
            if let Some(((from, n), (to, m))) = header(line) {
                let skipped = to.saturating_sub(new);
                (old, new, old_left, new_left) = (from, to, n, m);
                out.push(Hunk {
                    skipped,
                    lines: vec![],
                });
            }
            continue;
        }
        let Some(hunk) = out.last_mut() else { continue };
        let kind = match line.chars().next() {
            Some('+') => Kind::Addition,
            Some('-') => Kind::Deletion,
            Some(' ') => Kind::Context,
            _ => continue, // `\ No newline at end of file`
        };
        let on_old = kind != Kind::Addition;
        let on_new = kind != Kind::Deletion;
        hunk.lines.push(Line {
            kind,
            old: on_old.then_some(old),
            new: on_new.then_some(new),
            text: line[1..].trim_end_matches('\r').to_owned(),
        });
        if on_old {
            old += 1;
            old_left = old_left.saturating_sub(1);
        }
        if on_new {
            new += 1;
            new_left = new_left.saturating_sub(1);
        }
    }
    out
}

/// `@@ -a[,n] +b[,m] @@`. A side with no lines names the line before it.
fn header(line: &str) -> Option<((u64, u64), (u64, u64))> {
    let ranges = line.strip_prefix("@@ -")?.split(" @@").next()?;
    let (old, new) = ranges.split_once(" +")?;
    let range = |text: &str| {
        let (start, count) = text.split_once(',').unwrap_or((text, "1"));
        let (start, count): (u64, u64) = (start.parse().ok()?, count.parse().ok()?);
        Some((if count == 0 { start + 1 } else { start }, count))
    };
    Some((range(old)?, range(new)?))
}

/// The split view's rows: each run of deletions sits beside the additions that follow it.
pub fn split_rows(lines: &[Line]) -> Vec<(Option<&Line>, Option<&Line>)> {
    let mut rows = vec![];
    let (mut deleted, mut added): (Vec<&Line>, Vec<&Line>) = (vec![], vec![]);
    let flush = |rows: &mut Vec<_>, deleted: &mut Vec<_>, added: &mut Vec<_>| {
        for i in 0..deleted.len().max(added.len()) {
            rows.push((deleted.get(i).copied(), added.get(i).copied()));
        }
        deleted.clear();
        added.clear();
    };
    for line in lines {
        match line.kind {
            Kind::Deletion => {
                if !added.is_empty() {
                    flush(&mut rows, &mut deleted, &mut added);
                }
                deleted.push(line);
            }
            Kind::Addition => added.push(line),
            Kind::Context => {
                flush(&mut rows, &mut deleted, &mut added);
                rows.push((Some(line), Some(line)));
            }
        }
    }
    flush(&mut rows, &mut deleted, &mut added);
    rows
}
