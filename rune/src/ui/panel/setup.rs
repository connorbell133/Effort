use rune::{El, col};

use super::detail_row;
use crate::ui::controls;
use crate::ui::marks;
use crate::ui::tokens::{self, Theme};

/// A panel's Setup section: its label, then who started the block and the folder it works in.
/// `fold`: the chevron that shows or hides the two facts, and whether they show; `None` for a
/// section that does not fold, as a shell's.
pub fn setup(fold: Option<(El, bool)>, started_by: &str, folder: &str, theme: &Theme) -> El {
    let open = fold.as_ref().is_none_or(|(_, open)| *open);
    let chevron = fold.map(|(button, open)| {
        let glyph = if open {
            &marks::CHEVRON_DOWN
        } else {
            &marks::CHEVRON_RIGHT
        };
        controls::icon_button(button.expanded(open), glyph, false, theme)
    });
    col()
        .child(controls::zone_label(
            "Setup",
            chevron.into_iter().collect(),
            !open,
            theme,
        ))
        .children(open.then(|| {
            col()
                .pt(tokens::HALF_PAD)
                .pb(tokens::GAP)
                .child(detail_row("Started by", started_by, false, theme))
                .child(detail_row("Folder", folder, true, theme))
        }))
}
