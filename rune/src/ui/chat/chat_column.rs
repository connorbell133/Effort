use rune::{El, col};

use crate::ui::surface;
use crate::ui::tokens::{self, Theme};

/// What the chat sits in.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Frame {
    /// A glass card of its own, `width` wide and `height` tall (`None`: as tall as what is in
    /// it), for showing one chat alone.
    Card { width: f32, height: Option<f32> },
    /// No glass, edge or corners: it fills the room between the sidebar and the panel, in a
    /// window that supplies them.
    Window,
}

/// How wide the timeline's rows are in a chat `chat` points wide, inside its border if it has
/// one: what an image grid is given.
pub fn timeline_width(chat: f32) -> f32 {
    chat.min(tokens::READING_W) - 2.0 * tokens::INDENT
}

/// The whole chat: the top bar, the timeline, and what is pinned under it. `timeline` is the
/// caller's pane holding the messages, oldest first; `foot` is a pinned question, notice or
/// menu, then the composer. The timeline and the foot are never wider than the reading width,
/// and stay centred in a wider chat.
pub fn chat_column(frame: Frame, top_bar: El, timeline: El, foot: Vec<El>, theme: &Theme) -> El {
    let fits = matches!(frame, Frame::Card { height: None, .. });
    let reading = |part: El| part.w_full().max_w(tokens::READING_W).self_center();
    let timeline = reading(timeline).px(tokens::INDENT).pt(tokens::GAP);
    let timeline = if fits {
        timeline.shrink_by(0.0)
    } else {
        timeline.grow(1.0).flex_basis(0.0).min_h(0.0)
    };
    let parts = col().child(top_bar).child(timeline).child(
        reading(col())
            .shrink_by(0.0)
            .px(tokens::INDENT)
            .pt(tokens::PAD)
            .pb(tokens::INDENT)
            .children(foot),
    );
    match frame {
        Frame::Card { width, height } => {
            // Paper's border takes up room and Rune's is drawn inside the box. The chat's tint
            // and the clip are one level in, because a clip on the glass would cut off its
            // shadow.
            let parts = parts
                .fill(theme.chat_tint)
                .clip_rounded(tokens::RADIUS_PANEL - surface::EDGE);
            let card = surface::glass(col(), theme).w(width).padding(surface::EDGE);
            match height {
                Some(height) => card.h(height).child(parts.grow(1.0).min_h(0.0)),
                None => card.child(parts),
            }
        }
        Frame::Window => parts
            .h_full()
            .grow(1.0)
            .flex_basis(0.0)
            .min_w(0.0)
            .clip_x()
            .clip_y(),
    }
}
