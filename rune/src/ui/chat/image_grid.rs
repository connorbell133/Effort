use rune::{El, col, el, row};

use crate::ui::tokens;

/// How far a grid sits in from its row's edge, which lines its pictures up under the label of
/// the activity row above: that row's inset, its icon and the gap after it.
const IMAGE_INDENT: f32 = tokens::TIGHT + tokens::MARK + tokens::GAP;

/// How many pictures share a row: one alone is full width, two are halves, and more sit three
/// to a row, or two in a chat too narrow for three.
pub fn images_per_row(count: usize, narrow: bool) -> usize {
    count.clamp(1, if narrow { 2 } else { 3 })
}

/// The pictures of one activity row, `per_row` to a row in the order they were viewed. A short
/// last row keeps its pictures the size of the others. `images` are grid-size ChatImages, or
/// one at fit size.
pub fn image_grid(images: Vec<El>, per_row: usize) -> El {
    let per_row = per_row.max(1);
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
    use super::images_per_row;

    #[test]
    fn one_is_alone_two_are_halves_and_more_sit_three_to_a_row() {
        let wide: Vec<usize> = (0..=5).map(|count| images_per_row(count, false)).collect();
        assert_eq!(wide, [1, 1, 2, 3, 3, 3]);
        let narrow: Vec<usize> = (0..=5).map(|count| images_per_row(count, true)).collect();
        assert_eq!(narrow, [1, 1, 2, 2, 2, 2]);
    }
}
