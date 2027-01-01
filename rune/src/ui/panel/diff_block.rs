use rune::{El, col};

use crate::ui::tokens::{self, Theme};

/// A box of diff lines, top to bottom, cut off at its rounded edge. In the chat the lines are
/// plain; in the Changes tab they carry numbers and colour.
pub fn diff_block(lines: Vec<El>, theme: &Theme) -> El {
    col()
        .py(tokens::TIGHT)
        .min_w(0.0)
        .radius(tokens::RADIUS_ROW)
        .border(1.0, theme.line)
        .clip_rounded(tokens::RADIUS_ROW)
        .children(lines)
}
