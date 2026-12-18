//! Live transcript File links. The selected peer owner validates candidates and reads the
//! selected canonical path. Discovered paths are scoped to one target and connection epoch.
use std::collections::{HashMap, HashSet};
use std::ops::Range;

use rune::{El, Tx, col, text};

use crate::Shell;
use crate::engine::{HostStatus, Read, Update};
use crate::file_inspector::{Action, Content, Failure, File, Inspector, Origin, Owner, Selection};
use crate::model::{Target, item_key};
use crate::theme::{self, Palette};

const MAX_CANDIDATES: usize = 200;

#[derive(Default)]
pub struct LiveFiles {
    target: Option<Target>,
    owner: Option<u64>,
    candidates: Vec<String>,
    known: HashMap<String, String>,
    generation: u64,
    dirty: bool,
    file: Inspector,
    raw: Option<String>,
    selected: bool,
}

fn path_tokens(text: &str) -> impl Iterator<Item = (Range<usize>, &str)> {
    let token_byte = |b: u8| b.is_ascii_alphanumeric() || b"_.~@%+=/-".contains(&b);
    let bytes = text.as_bytes();
    let mut at = 0;
    std::iter::from_fn(move || {
        while at < bytes.len() {
            if !token_byte(bytes[at]) {
                at += 1;
                continue;
            }
            let start = at;
            at += 1;
            while at < bytes.len() && token_byte(bytes[at]) {
                at += 1;
            }
            let token = text[start..at].trim_end_matches(['.', '-', ',']);
            let name = token.rsplit('/').next().unwrap_or("");
            let has_extension = name.rsplit_once('.').is_some_and(|(stem, extension)| {
                stem.bytes().any(|b| b.is_ascii_alphanumeric() || b == b'_')
                    && extension.len() <= 10
                    && extension
                        .as_bytes()
                        .first()
                        .is_some_and(u8::is_ascii_alphabetic)
                    && extension
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
            });
            let rooted = token.starts_with('/')
                || token.starts_with("./")
                || token.starts_with("../")
                || token.starts_with("~/");
            if (3..=1024).contains(&token.len())
                && (start == 0 || bytes[start - 1] != b':')
                && !token.starts_with("//")
                && (rooted || (has_extension && !token.starts_with('~')))
            {
                return Some((start..start + token.len(), token));
            }
        }
        None
    })
}

impl LiveFiles {
    fn next_generation(&mut self) -> u64 {
        self.generation = self
            .generation
            .checked_add(1)
            .expect("File lookup generation exhausted");
        self.generation
    }

    pub fn leave(&mut self) {
        self.target = None;
        self.owner = None;
        self.candidates.clear();
        self.known.clear();
        self.close();
    }

    fn close(&mut self) {
        self.file.close();
        self.raw = None;
        self.selected = false;
    }

    pub fn filename(&self, target: &Target) -> Option<&str> {
        self.file
            .selection()
            .filter(|file| &file.target == target)
            .and_then(|file| file.path.rsplit('/').next())
    }

    pub fn active(&self, target: &Target) -> bool {
        self.selected && self.filename(target).is_some()
    }
}

impl Shell {
    fn file_target(&self) -> Option<&Target> {
        self.nav.open_target().filter(|target| {
            self.settings.is_none()
                && self.archived_chat.current().is_none()
                && self
                    .nav
                    .worker(target)
                    .is_some_and(|worker| !worker.shows_screen())
                && !self.terminal_shown(target)
        })
    }

    /// Invalidate on navigation, owner change, or refreshed transcript, before any render can
    /// turn a remembered token into a link for a different worker.
    pub(super) fn sync_live_files(&mut self) -> bool {
        let target = self.file_target().cloned();
        let files = &mut self.live_files;
        let mut changed = false;
        if files.target != target {
            files.leave();
            files.target = target.clone();
            files.dirty = true;
            changed = true;
        }
        let (Some(target), Some(live)) = (target, self.live.as_mut()) else {
            return changed;
        };
        let (status, owner) = live.client.live_file_owner(&target);
        if files.owner != owner {
            files.owner = owner;
            files.candidates.clear();
            files.known.clear();
            files.next_generation();
            files.dirty = true;
            let unavailable = if status == HostStatus::Disconnected {
                Owner::Disconnected
            } else {
                Owner::Unsupported
            };
            files.file.owner_changed(&target, unavailable);
            changed = true;
        }
        let Some(epoch) = owner else {
            return changed;
        };
        if !std::mem::take(&mut files.dirty) {
            return changed;
        }
        let mut seen = HashSet::new();
        let candidates: Vec<String> = self
            .nav
            .worker(&target)
            .into_iter()
            .flat_map(|worker| worker.output.iter().rev())
            .filter(|line| line.id.is_some() && line.tool.is_none())
            .flat_map(|line| path_tokens(&line.text).map(|(_, path)| path))
            .filter(|path| seen.insert(*path))
            .take(MAX_CANDIDATES)
            .map(str::to_owned)
            .collect();
        if candidates == files.candidates {
            return changed;
        }
        files.known.retain(|path, _| seen.contains(path.as_str()));
        files.candidates = candidates;
        if files
            .raw
            .as_ref()
            .is_some_and(|raw| !files.candidates.contains(raw))
        {
            files.close();
        }
        if !files.candidates.is_empty() {
            let read = Read::FileLookup {
                target,
                paths: files.candidates.clone(),
                generation: files.next_generation(),
            };
            // The only immediate outcomes are a lost/unavailable owner. No path is made
            // actionable by an error.
            live.client.live_file(read, epoch);
        }
        true
    }

    pub(super) fn live_file_update(&mut self, update: &Update) {
        let actual_epoch = match update {
            Update::FileLookup { target, .. } | Update::LiveFile { target, .. } => self
                .live
                .as_ref()
                .and_then(|live| live.client.live_file_owner(target).1),
            _ => None,
        };
        let files = &mut self.live_files;
        match update {
            Update::Transcript { target, .. } if files.target.as_ref() == Some(target) => {
                files.dirty = true
            }
            Update::FileLookup {
                target,
                generation,
                paths,
            } if files.target.as_ref() == Some(target)
                && files.generation == *generation
                && actual_epoch.is_some()
                && actual_epoch == files.owner =>
            {
                files.known = files
                    .candidates
                    .iter()
                    .cloned()
                    .zip(paths.iter())
                    .filter_map(|(raw, canonical)| Some((raw, canonical.clone()?)))
                    .collect();
                if let Some(raw) = files.raw.as_ref()
                    && let Some(selected) = files.file.selection()
                {
                    if files.known.get(raw) != Some(&selected.path) {
                        files.close();
                    } else if let Some(epoch) = files.owner {
                        let request = files.file.owner_changed(
                            target,
                            Owner::ReadFile {
                                host: target.host.clone(),
                                epoch,
                            },
                        );
                        self.dispatch_live_file(request);
                    }
                }
            }
            Update::LiveFile {
                target,
                generation,
                path,
                content,
            } => {
                let Some(read) = files
                    .file
                    .pending()
                    .filter(|read| {
                        &read.target == target
                            && read.generation() == *generation
                            && &read.path == path
                            && Some(read.owner_epoch) == actual_epoch
                    })
                    .cloned()
                else {
                    return;
                };
                let file = content
                    .as_ref()
                    .map(|(text, truncated)| File {
                        path: path.clone(),
                        content: Content::Text {
                            text: text.clone(),
                            truncated: *truncated,
                        },
                    })
                    .ok_or(Failure::UnsupportedType);
                files.file.complete(&read, file);
            }
            Update::Failed {
                read:
                    Read::LiveFile {
                        target,
                        path,
                        generation,
                    },
                ..
            } => {
                if let Some(read) = files
                    .file
                    .pending()
                    .filter(|read| {
                        read.target == *target
                            && read.path == *path
                            && read.generation() == *generation
                    })
                    .cloned()
                {
                    files.file.complete(&read, Err(Failure::Unavailable));
                }
            }
            _ => {}
        }
    }

    fn dispatch_live_file(&mut self, read: Option<crate::file_inspector::Read>) {
        if let Some(read) = read
            && let Some(live) = self.live.as_mut()
        {
            let updates = live.client.live_file(
                Read::LiveFile {
                    target: read.target.clone(),
                    path: read.path.clone(),
                    generation: read.generation(),
                },
                read.owner_epoch,
            );
            for update in &updates {
                self.live_file_update(update);
            }
        }
    }

    fn open_live_file(&mut self, target: &Target, raw: &str, canonical: &str, tx: &mut Tx) {
        if self.file_target() != Some(target)
            || self.live_files.target.as_ref() != Some(target)
            || self.live_files.known.get(raw).map(String::as_str) != Some(canonical)
        {
            return;
        }
        let Some(worker) = self.nav.worker(target) else {
            return;
        };
        let Some(epoch) = self
            .live
            .as_ref()
            .and_then(|live| live.client.live_file_owner(target).1)
            .filter(|epoch| Some(*epoch) == self.live_files.owner)
        else {
            return;
        };
        let request = self.live_files.file.open(
            Selection {
                target: target.clone(),
                effort: target.session.clone(),
                worker: worker.name.clone(),
                origin: Origin::Live,
                path: canonical.to_owned(),
            },
            Owner::ReadFile {
                host: target.host.clone(),
                epoch,
            },
        );
        self.live_files.raw = Some(raw.to_owned());
        self.live_files.selected = true;
        self.operator.filter_menu = None;
        self.inspect_session(None);
        self.dock_closed = false;
        self.sheet_open = true;
        self.dispatch_live_file(request);
        tx.instant();
        tx.focus_when_shown(target.key("live-file-tab"), true);
    }

    pub(crate) fn close_live_file(&mut self, target: &Target, tx: &mut Tx) {
        if self.live_files.filename(target).is_some() {
            self.live_files.close();
            tx.instant();
            tx.focus_when_shown(format!("inspector-tab:{}", self.panel.key()), true);
        }
    }

    pub(crate) fn select_live_file(&mut self, target: &Target, tx: &mut Tx) {
        if self.live_files.filename(target).is_some() {
            self.live_files.selected = true;
            self.inspect_session(None);
            tx.instant();
        }
    }

    pub(crate) fn leave_live_file_tab(&mut self) {
        self.live_files.selected = false;
    }

    fn live_file_action(&mut self, view: u64, action: Action, tx: &mut Tx) {
        if self.sync_live_files() {
            tx.instant();
        }
        let (read, copy) = self.live_files.file.act(view, action);
        self.dispatch_live_file(read);
        if let Some(path) = copy {
            tx.copy(path);
        }
        tx.instant();
    }
}

/// File chips appear only beside recorded prose and only after the current peer has resolved
/// the token. The original Markdown stays selectable and existing external links are unchanged.
pub(crate) fn links(s: &Shell, target: &Target, message: &str, body: &str, p: &Palette) -> Vec<El> {
    if s.live_files.target.as_ref() != Some(target) || s.file_target() != Some(target) {
        return vec![];
    }
    let Some(worker) = s.nav.worker(target) else {
        return vec![];
    };
    let context = format!(
        "{} in effort {} on host {}",
        worker.name, target.session, target.host
    );
    let mut seen = HashSet::new();
    path_tokens(body)
        .filter(|(_, raw)| seen.insert(*raw))
        .filter_map(|(range, raw)| {
            let path = s.live_files.known.get(raw)?.clone();
            let name = path
                .rsplit('/')
                .next()
                .filter(|name| !name.is_empty())?
                .to_owned();
            let target = target.clone();
            let raw = raw.to_owned();
            Some(
                crate::view::small_button(
                    format!(
                        "{}:{}",
                        item_key("live-file-link", &target, message),
                        range.start
                    ),
                    &name,
                    format!("Opens {raw} in the File preview for {context}."),
                    Some(&theme::FILE_TEXT),
                    p,
                )
                .press_on_return()
                .on_press(move |s: &mut Shell, tx: &mut Tx| {
                    s.open_live_file(&target, &raw, &path, tx)
                }),
            )
        })
        .collect()
}

pub(crate) fn region(s: &Shell, target: &Target, p: &Palette) -> Option<El> {
    let file = s
        .live_files
        .file
        .selection()
        .filter(|file| &file.target == target)?;
    let prefs = &s.appearance.prefs;
    let size = f32::from(prefs.size_code) / prefs.text_scale();
    let context = format!("{} in {} on host {}", file.worker, file.effort, target.host);
    let prose = |body: &str| {
        text(body.to_owned())
            .font(theme::MESSAGE)
            .color(p.fg)
            .wrap()
            .selectable(true)
    };
    crate::file_inspector::view::region(
        &s.live_files.file,
        p,
        |body, _view| {
            crate::transcript_markdown::view::render::<Shell>(
                body,
                target,
                Some("live-file"),
                &context,
                p,
                |_, source| {
                    let code = match crate::code_block::parts(source).into_iter().next() {
                        Some(crate::code_block::Part::Code { code, .. }) => code.into_owned(),
                        _ => source.to_owned(),
                    };
                    col().child(
                        text(code)
                            .font(
                                rune::tok::TextStyle::new(size, 400.0)
                                    .lh(size * 1.375)
                                    .family(rune::tok::Family::Mono),
                            )
                            .color(p.fg)
                            .wrap_anywhere()
                            .selectable(true),
                    )
                },
            )
            .unwrap_or_else(|| prose(body))
        },
        |language, body, view| {
            crate::code_block::view::block(
                s,
                format!("{}:{view}", target.key("live-file-source-frame")),
                crate::code_block::view::Surface::File {
                    source_key: Some(target.key("file-source-code")),
                },
                0,
                language,
                body,
                true,
                &context,
                p,
            )
        },
        Shell::live_file_action,
    )
}

#[cfg(test)]
mod tests {
    use super::path_tokens;

    #[test]
    fn only_path_tokens_are_candidates_for_the_owner() {
        let prose = "Read ./one.md:12, `two.rs`, [notes](docs/three.md); see https://example.com/four.md or file:///secret.md.";
        let found: Vec<_> = path_tokens(prose).map(|(_, token)| token).collect();
        assert_eq!(found, ["./one.md", "two.rs", "docs/three.md"]);
    }
}
