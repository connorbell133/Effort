//! What Effort's desktop does through macOS rather than the engine: notifications for the
//! Inbox and files attached to a draft. Dictation is not here: its speech-to-text runs in
//! Effort's Electron main process, which Rune cannot reach, so the composer hides the mic as
//! the renderer does where `dictation` is not offered.

pub mod attachments;
// shortcut: not wired into the composer yet (the shared edits wait for the lead), so unused.
#[cfg_attr(not(test), allow(dead_code))]
pub mod dictation;
pub mod notes;

#[cfg(test)]
mod tests;

use std::path::PathBuf;

use rune::{FileDialogOptions, Tx};

use crate::Shell;
use crate::model::Target;
use attachments::Attachment;

impl Shell {
    /// Brings the window forward and opens what the last notification clicked names. A target
    /// no longer on its host's board opens as unresolved, as a link to it would.
    pub fn open_clicked(&mut self, tx: &mut Tx) -> bool {
        let Some(target) = self.notes.take_clicked().pop() else {
            return false;
        };
        rune_notify::bring_to_front();
        self.open(target, tx);
        true
    }

    /// Posts what is new in the inboxes of `boards`, just applied.
    pub(crate) fn notify(&mut self, boards: &[(String, String)]) {
        let open = self.nav.open_target();
        let mut show = vec![];
        for (host, effort) in boards {
            if let Some(session) = self.nav.session(host, effort) {
                show.extend(self.notes.observe(session, open));
            }
        }
        notes::post(show);
    }

    /// Whether the draft for `target` can take files: only a live window, and only for this
    /// Mac, where the copies are written and the worker reads them.
    pub fn can_attach(&self, target: &Target) -> bool {
        self.live.is_some() && target.host == "local" && target.worker.is_some()
    }

    /// The system's Open panel for the draft for `target`. Cancel changes nothing; either way
    /// the caret goes back to the draft.
    pub fn pick_attachments(target: &Target, tx: &mut Tx) {
        let target = target.clone();
        let options = FileDialogOptions {
            title: "Attach files".into(),
            ..FileDialogOptions::default()
        };
        tx.open_files(options, move |s: &mut Shell, picked, tx: &mut Tx| {
            match picked {
                Ok(Some(paths)) => s.attach(&target, paths),
                Ok(None) => {}
                Err(e) => {
                    let why = format!("Files cannot be chosen here ({e}).");
                    s.operator.refused.insert(target.clone(), why);
                }
            }
            tx.focus(target.key("composer"), false);
        });
    }

    /// Adds picked files to the draft for `target`; each that cannot be attached says why.
    pub fn attach(&mut self, target: &Target, paths: Vec<PathBuf>) {
        let list = self.attachments.entry(target.clone()).or_default();
        let mut refused = vec![];
        for source in paths {
            let id = list.last().map_or(0, |a| a.id + 1);
            match Attachment::pick(id, source) {
                Ok(a) => list.push(a),
                Err(why) => refused.push(why),
            }
        }
        if !refused.is_empty() {
            self.operator
                .refused
                .insert(target.clone(), refused.join(" "));
        }
    }

    pub fn detach(&mut self, target: &Target, id: u64) {
        if let Some(list) = self.attachments.get_mut(target) {
            list.retain(|a| a.id != id);
        }
    }
}
