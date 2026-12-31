//! What Effort's desktop does through macOS rather than the engine: notifications and the Dock
//! badge for the Inbox, files attached to a draft, and dictation through the installed app's
//! transcriber.

pub mod attachments;
pub mod dictation;
pub mod mic;
pub mod notes;
pub mod setup_read;
pub mod setup_read_process;

#[cfg(test)]
mod tests;

use std::path::PathBuf;

use rune::{ClipboardContent, FileDialogOptions, Tx};

use crate::Shell;
use crate::model::{InboxKind, Navigator, Target};
use attachments::{Attachment, paste_attaches};

/// `needsYouTotal`: the questions and merge decisions still waiting, across every effort on
/// every host. A completion report, and a merge decision whose readiness could not be refreshed,
/// do not count.
pub fn needs_you_total(nav: &Navigator) -> u32 {
    let waiting = nav
        .sessions
        .iter()
        .flat_map(|s| &s.inbox)
        .filter(|i| i.kind != InboxKind::Done && i.actionable)
        .count();
    u32::try_from(waiting).unwrap_or(u32::MAX)
}

impl Shell {
    /// `desktopBridge.setBadgeCount(needsYouTotal(efforts))` after each Board change: the Dock
    /// badge counts what needs you, whatever Settings → Notifications says, and none clears it.
    pub(crate) fn update_badge(&mut self) {
        let total = needs_you_total(&self.nav);
        if self.notes.badge == Some(total) {
            return;
        }
        self.notes.badge = Some(total);
        if let Err(e) = rune::taskbar::set_app_badge((total > 0).then_some(total)) {
            eprintln!("Dock badge not set: {e}");
        }
    }

    /// Brings the window forward and opens what the last notification clicked names (a test
    /// names nothing). A target no longer on its host's board opens as unresolved, as a link to
    /// it would.
    pub fn open_clicked(&mut self, tx: &mut Tx) -> bool {
        let Some(clicked) = self.notes.take_clicked().pop() else {
            return false;
        };
        // `open` also shows a window its close button hid, which AppKit alone would bring forward
        // without Rune drawing it.
        match crate::WINDOW.get() {
            Some(window) => window.open(),
            None => rune_notify::bring_to_front(),
        }
        if let Some(target) = clicked {
            self.open(target, tx);
        }
        true
    }

    /// Queues what is new in the inboxes of `efforts`, just applied.
    pub(crate) fn notify(&mut self, efforts: &[(String, String)]) {
        let open = self.nav.open_target();
        for (host, effort) in efforts {
            if let Some(session) = self.nav.session(host, effort) {
                self.notes.observe(session, open);
            }
        }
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

    /// A paste into the draft for `target`, which macOS lets Effort read because the person asked
    /// for it: copied files and a copied image attach, as the paperclip does. True when taken;
    /// text, and anything a draft without a paperclip cannot take, pastes as text.
    pub fn paste(&mut self, target: &Target, content: &ClipboardContent) -> bool {
        if !self.can_attach(target) {
            return false;
        }
        if paste_attaches(content.files(), content.text()) {
            self.attach(target, content.files().to_vec());
            return true;
        }
        let Some(image) = content
            .image()
            .filter(|_| content.files().is_empty() && content.text().is_empty())
        else {
            return false;
        };
        let list = self.attachments.entry(target.clone()).or_default();
        let id = list.last().map_or(0, |a| a.id + 1);
        let name = (1..)
            .map(|n| match n {
                1 => "image.png".to_owned(),
                n => format!("image-{n}.png"),
            })
            .find(|name| list.iter().all(|a| a.name() != *name))
            .expect("some number is free");
        match Attachment::paste(id, name, image.png().into()) {
            Ok(a) => list.push(a),
            Err(why) => {
                self.operator.refused.insert(target.clone(), why);
            }
        }
        true
    }

    /// Files dropped on the composer for `target`; the caret goes to its draft.
    pub fn drop_attachments(&mut self, target: &Target, files: &[PathBuf], tx: &mut Tx) {
        self.attach(target, files.to_vec());
        tx.focus(target.key("composer"), false);
    }

    pub fn detach(&mut self, target: &Target, id: u64) {
        if let Some(list) = self.attachments.get_mut(target) {
            list.retain(|a| a.id != id);
        }
    }
}
