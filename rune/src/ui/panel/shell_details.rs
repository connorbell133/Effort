use rune::{El, row};

use super::task_block;
use crate::ui::controls::{self, Tone};
use crate::ui::tokens::{self, Theme};

/// What a shell runs, at the top of its Details: the command, then the button that opens what
/// it serves and the one that stops it, each `(button, label)`.
pub fn shell_details(
    command: &str,
    open: Option<(El, &str)>,
    stop: Option<(El, &str)>,
    theme: &Theme,
) -> El {
    let block = task_block("Command", command, "", true, theme);
    if open.is_none() && stop.is_none() {
        return block;
    }
    let open =
        open.map(|(button, label)| controls::ask_button(button, label, Tone::Secondary, theme));
    let stop = stop.map(|(button, label)| controls::ask_button(button, label, Tone::Text, theme));
    block.child(
        row()
            .pt(tokens::HALF_PAD)
            .gap(tokens::GAP)
            .center_y()
            .children(open)
            .children(stop),
    )
}
