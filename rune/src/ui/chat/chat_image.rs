use rune::{El, col, text};

use crate::ui::tokens::{self, Theme};

/// How large a picture is drawn in the chat.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ImageSize {
    /// One picture a tool returned: the full width of its row, twice as wide as tall.
    Fit,
    /// One of several viewed together: its share of a row, four wide to three tall, the
    /// picture cropped to fill it.
    Grid,
    /// A picture the user attached: a square tile.
    Tile,
}

/// A side of a tile.
const TILE: f32 = 120.0;

/// A picture in the chat with its file's name under it (`""` for none). `picture` is the
/// caller's element, which shows the image and opens it; this gives it its size and frame.
pub fn chat_image(picture: El, size: ImageSize, name: &str, theme: &Theme) -> El {
    let picture = picture
        .radius(tokens::RADIUS_LARGE)
        .fill(theme.hover)
        .border(1.0, theme.line)
        .clip_rounded(tokens::RADIUS_LARGE);
    let picture = match size {
        ImageSize::Fit => picture.w_full().aspect_ratio(2.0),
        ImageSize::Grid => picture.w_full().aspect_ratio(4.0 / 3.0),
        ImageSize::Tile => picture.size(TILE, TILE),
    };
    let frame = col()
        .gap(tokens::TIGHT)
        .child(picture)
        .children((!name.is_empty()).then(|| {
            text(name.to_owned())
                .font(tokens::FACT_MENU_MONO)
                .color(theme.quiet)
                .truncate()
        }));
    match size {
        ImageSize::Tile => frame.w(TILE),
        _ => frame.grow(1.0).flex_basis(0.0).min_w(0.0),
    }
}
