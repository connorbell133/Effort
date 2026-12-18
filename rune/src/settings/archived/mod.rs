//! Settings → Archived (`ArchivedBlocksPanel`): the blocks each effort closed (retire, sweep,
//! close effort), read with `archived` from the effort's own host and grouped by effort. The page
//! only reads: nothing here sends, archives or closes anything, and it never changes what the
//! conversation has selected.

pub mod view;

#[cfg(test)]
mod tests;

use std::collections::{HashMap, HashSet};

use crate::Shell;
use crate::dashboard::Listing;
use crate::engine::{ArchivedBlock, Read, Update};
use crate::model::HostState;

use super::Page as SettingsPage;

/// An effort, by host and name: two namesakes on different hosts are two archives.
type Effort = (String, String);

/// What each effort's archive read answered. An effort asked and not yet answered is loading.
#[derive(Debug, Default)]
pub struct Page {
    asked: HashSet<Effort>,
    read: HashMap<Effort, Vec<ArchivedBlock>>,
}

impl Page {
    /// The renderer's local portfolio precedes its connected hosts, in inventory order. Keep
    /// each host's own effort order even when its portfolio arrives after another host's.
    /// Return `None` while any archive is unread.
    pub fn groups<'a>(
        &'a self,
        efforts: &'a [Listing],
        hosts: &[(String, HostState)],
    ) -> Option<Vec<(&'a Listing, &'a [ArchivedBlock])>> {
        let mut groups = vec![];
        for e in efforts.iter().filter(|e| e.effort) {
            let blocks = self.read.get(&(e.host.clone(), e.name.clone()))?;
            if !blocks.is_empty() {
                groups.push((e, blocks.as_slice()));
            }
        }
        groups.sort_by_key(|(effort, _)| {
            if effort.host == "local" {
                0
            } else {
                hosts
                    .iter()
                    .position(|(host, _)| host == &effort.host)
                    .map_or(usize::MAX, |index| index + 1)
            }
        });
        Some(groups)
    }

    pub(crate) fn rows(&self, efforts: &[Listing]) -> Vec<crate::archived_chat::ArchiveRow> {
        let mut rows = vec![];
        for effort in efforts.iter().filter(|e| e.effort) {
            let Some(blocks) = self.read.get(&(effort.host.clone(), effort.name.clone())) else {
                continue;
            };
            for block in blocks {
                use crate::archived_chat::{ArchiveRow, ArchivedContent};
                rows.push(ArchiveRow {
                    target: crate::model::Target::worker(&effort.host, &effort.name, &block.id),
                    effort_label: effort.label.clone(),
                    block_name: block.name.clone(),
                    closed_at: block.closed_at.clone(),
                    effort_live: effort.live,
                    content: if block.transcript {
                        ArchivedContent::Transcript
                    } else if block.screen {
                        ArchivedContent::SavedScreenOnly
                    } else {
                        ArchivedContent::MissingTranscript
                    },
                });
            }
        }
        rows
    }

    pub(crate) fn report_path(&self, target: &crate::model::Target) -> Option<&str> {
        let block_id = target.worker.as_deref()?;
        let rows = self
            .read
            .get(&(target.host.clone(), target.session.clone()))?;
        let mut matches = rows.iter().filter(|block| block.id == block_id);
        let row = matches.next()?;
        if matches.next().is_some() {
            return None;
        }
        row.report.as_deref().filter(|path| !path.is_empty())
    }

    /// `host` came back: its archives are read again, as the renderer reloads on focus.
    fn forget(&mut self, host: &str) {
        self.asked.retain(|(h, _)| h != host);
        self.read.retain(|(h, _), _| h != host);
    }

    /// An answer for `(host, effort)`. A failed read shows as an empty archive, as the
    /// renderer's `.catch(() => [])` does.
    fn answered(&mut self, host: &str, effort: &str, blocks: Vec<ArchivedBlock>) {
        self.read.insert((host.into(), effort.into()), blocks);
    }
}

/// Whether `update` answers an archive read, which only Settings asks for.
pub fn is_archived(update: &Update) -> bool {
    matches!(
        update,
        Update::Archived { .. }
            | Update::Failed {
                read: Read::Archived { .. },
                ..
            }
    )
}

impl Shell {
    fn archived_page(&mut self) -> Option<&mut Page> {
        match &mut self.settings.as_mut()?.page {
            SettingsPage::Archived(page) => Some(page),
            _ => None,
        }
    }

    /// Asks every listed effort's own host for its archive, once per effort while the page is
    /// open. Efforts the portfolio lists later (another host answering) are asked as they come.
    pub fn read_archive(&mut self) {
        let efforts: Vec<Effort> = self
            .dashboard
            .portfolio
            .iter()
            .filter(|e| e.effort)
            .map(|e| (e.host.clone(), e.name.clone()))
            .collect();
        let Some(live) = &mut self.live else { return };
        let Some(SettingsPage::Archived(page)) = self.settings.as_mut().map(|s| &mut s.page) else {
            return;
        };
        let mut updates = vec![];
        for effort in efforts {
            if page.asked.insert(effort.clone()) {
                updates.extend(live.client.read_archived(&effort.0, &effort.1));
            }
        }
        for update in updates {
            self.archived_update(update);
        }
    }

    /// A host is ready again: its efforts' archives are read afresh.
    pub fn reread_archive(&mut self, host: &str) {
        if let Some(page) = self.archived_page() {
            page.forget(host);
            self.read_archive();
        }
    }

    /// Applies an archive answer to the open page; any other page ignores it.
    pub fn archived_update(&mut self, update: Update) {
        let Some(page) = self.archived_page() else {
            return;
        };
        let (host, session, blocks) = match update {
            Update::Archived {
                host,
                session,
                blocks,
            } => (host, session, blocks),
            Update::Failed {
                host,
                read: Read::Archived { session },
                ..
            } => (host, session, vec![]),
            _ => return,
        };
        page.answered(&host, &session, blocks);
        if self
            .archived_report
            .selection()
            .is_some_and(|report| report.target.host == host && report.target.session == session)
        {
            self.reconcile_archived_report();
        }
    }
}
