use rune::{El, col, el, row, text};

use crate::ui::marks;
use crate::ui::tokens::{self, Theme};

/// One provider in the usage popover: its mark, name and plan over its `usage_row`s. `harness`:
/// whose mark to draw, or none for a plain square. `line`: a hairline above, for every provider
/// but the first.
pub fn usage_provider(
    harness: Option<&str>,
    name: &str,
    plan: &str,
    line: bool,
    rows: Vec<El>,
    theme: &Theme,
) -> El {
    let mark = match harness {
        Some(harness) => marks::model_mark(harness, theme),
        None => el()
            .size(tokens::MARK, tokens::MARK)
            .radius(tokens::RADIUS_SMALL - 1.0)
            .border(1.5, theme.mark)
            .a11y_hidden(),
    };
    col()
        .gap(tokens::HALF_PAD)
        .children(line.then(|| el().h(1.0).fill(theme.line).a11y_hidden()))
        .child(
            row()
                .pt(tokens::TIGHT)
                .gap(tokens::GAP)
                .center_y()
                .child(mark)
                .child(
                    text(name.to_owned())
                        .font(tokens::ROW_SEMIBOLD)
                        .color(theme.text),
                )
                .child(
                    text(plan.to_owned())
                        .font(tokens::FACT_ROW)
                        .color(theme.quiet),
                ),
        )
        .child(col().children(rows))
}
