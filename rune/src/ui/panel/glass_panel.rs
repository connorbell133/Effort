use rune::{El, col};

use crate::ui::surface;
use crate::ui::tokens::{self, Theme};

/// The right panel's shell around its lines. `framed`: a glass card of its own, as tall as its
/// lines, for showing the panel alone; otherwise no glass, edge or corners and the full height,
/// because the window it sits in supplies them.
pub fn glass_panel(framed: bool, lines: Vec<El>, theme: &Theme) -> El {
    let panel = col().w(tokens::PANEL_W).children(lines);
    if framed {
        // Paper's border takes up room and Rune's is drawn inside the box. The lines are cut
        // off one level in, because a clip on the glass itself would cut off its shadow.
        surface::glass(col(), theme).child(
            panel
                .padding(tokens::PAD + surface::EDGE)
                .clip_rounded(tokens::RADIUS_PANEL),
        )
    } else {
        panel.h_full().padding(tokens::PAD).clip_x().clip_y()
    }
}
