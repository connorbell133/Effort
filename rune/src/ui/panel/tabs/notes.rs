use rune::{El, col};

use crate::ui::controls;
use crate::ui::panel::{handoff_text, note_row, section_head};
use crate::ui::tokens::{self, Theme};

/// An effort's handoff, under its notes.
pub struct Handoff<'a> {
    /// When it was written, such as "Written 3:10 PM".
    pub written: &'a str,
    pub paragraphs: Vec<&'a str>,
    /// The buttons of the head's "Copy" and "Rewrite".
    pub copy: El,
    pub rewrite: El,
}

/// What an effort's Notes tab shows.
pub struct Notes<'a> {
    /// The text input that adds a note, keyed and bound to its text.
    pub field: El,
    /// Each note's time and words, newest first.
    pub notes: Vec<(&'a str, &'a str)>,
    pub handoff: Option<Handoff<'a>>,
}

/// An effort's Notes tab: the field that adds a note, the notes, then the handoff under its
/// head.
pub fn notes(parts: Notes, theme: &Theme) -> Vec<El> {
    let mut lines = vec![
        col()
            .px(tokens::PAD)
            .py(tokens::GAP)
            .child(controls::note_field(parts.field, theme)),
    ];
    let notes = parts.notes.into_iter();
    lines.extend(notes.map(|(time, words)| note_row(time, words, theme)));
    if let Some(handoff) = parts.handoff {
        lines.push(section_head(
            "Handoff",
            handoff.written,
            vec![(handoff.copy, "Copy"), (handoff.rewrite, "Rewrite")],
            theme,
        ));
        lines.push(handoff_text(&handoff.paragraphs, theme));
    }
    lines
}
