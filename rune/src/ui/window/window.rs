use rune::{El, row};

use crate::ui::surface;
use crate::ui::tokens::{self, Theme};

/// The whole window, as large as the room it is given: one glass pane holding the sidebar, the
/// chat, and the right panel while it is open. `sidebar` and `panel` are the unframed
/// GlassSidebar and GlassPanel and `chat` is a ChatColumn in `Frame::Window`: none brings glass
/// of its own. The chat takes the room the other two leave, under the chat's tint, and it and
/// the panel each start at a hairline.
pub fn window(sidebar: El, chat: El, panel: Option<El>, theme: &Theme) -> El {
    let edged = |region: El| {
        region
            .h_full()
            .border_sides([0.0, 0.0, 0.0, surface::EDGE], theme.line)
            .border_layout()
    };
    // Paper's border takes up room and Rune's is drawn inside the box. The regions are cut to
    // the corners one level in, because a clip on the glass itself would cut off its shadow.
    surface::glass(row(), theme).padding(surface::EDGE).child(
        row()
            .grow(1.0)
            .min_w(0.0)
            .h_full()
            .clip_rounded(tokens::RADIUS_PANEL - surface::EDGE)
            .child(row().h_full().shrink_by(0.0).child(sidebar))
            .child(
                edged(row())
                    .grow(1.0)
                    .flex_basis(0.0)
                    .min_w(0.0)
                    .fill(theme.chat_tint)
                    .child(chat),
            )
            .children(panel.map(|panel| edged(row()).shrink_by(0.0).child(panel))),
    )
}
