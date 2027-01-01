use rune::{El, col, el, row};

use crate::ui::tokens;

/// How far a grid sits in from its row's edge, which lines its pictures up under the label of
/// the activity row above: that row's inset, its icon and the gap after it.
const IMAGE_INDENT: f32 = tokens::TIGHT + tokens::MARK + tokens::GAP;

/// How many of `count` pictures share a row of a grid given `width` points, its indent
/// included: one alone is full width, two are halves, and more sit three to a row while each
/// is at least `IMAGE_MIN_W` wide, otherwise two.
fn images_per_row(count: usize, width: f32) -> usize {
    let of_three = (width - IMAGE_INDENT - 2.0 * tokens::GAP) / 3.0;
    count.clamp(
        1,
        if of_three >= tokens::IMAGE_MIN_W {
            3
        } else {
            2
        },
    )
}

/// The pictures of one activity row, in the order they were viewed, as many to a row as
/// `images_per_row` says for the `width` the grid is given (the timeline's, see
/// `timeline_width`). A short last row keeps its pictures the size of the others. `images` are
/// grid-size ChatImages, or one at fit size.
pub fn image_grid(images: Vec<El>, width: f32) -> El {
    let per_row = images_per_row(images.len(), width);
    let mut rows = Vec::new();
    let mut images = images.into_iter().peekable();
    while images.peek().is_some() {
        let cells: Vec<El> = images.by_ref().take(per_row).collect();
        let empty = per_row - cells.len();
        rows.push(
            row()
                .gap(tokens::GAP)
                .children(cells)
                .children((0..empty).map(|_| el().grow(1.0).flex_basis(0.0).min_w(0.0))),
        );
    }
    col()
        .pt(tokens::TIGHT)
        .pb(tokens::GAP)
        .pl(IMAGE_INDENT)
        .gap(tokens::GAP)
        .children(rows)
}

#[cfg(test)]
mod tests {
    use super::{IMAGE_INDENT, images_per_row};
    use crate::ui::chat::timeline_width;
    use crate::ui::tokens;

    #[test]
    fn one_is_alone_two_are_halves_and_more_sit_three_to_a_row() {
        let wide: Vec<usize> = (0..=5).map(|count| images_per_row(count, 780.0)).collect();
        assert_eq!(wide, [1, 1, 2, 3, 3, 3]);
        let narrow: Vec<usize> = (0..=5).map(|count| images_per_row(count, 318.0)).collect();
        assert_eq!(narrow, [1, 1, 2, 2, 2, 2]);
    }

    /// The rule is the picture's width, not the chat's: three to a row down to pictures 160
    /// wide, then two.
    #[test]
    fn a_chat_holds_three_pictures_to_a_row_while_each_is_160_wide() {
        assert_eq!(images_per_row(5, timeline_width(820.0)), 3);
        assert_eq!(images_per_row(5, timeline_width(360.0)), 2);
        let three_at_160 = IMAGE_INDENT + 3.0 * tokens::IMAGE_MIN_W + 2.0 * tokens::GAP;
        assert_eq!(images_per_row(5, three_at_160), 3);
        assert_eq!(images_per_row(5, three_at_160 - 1.0), 2);
    }
}
