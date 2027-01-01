use rune::{Align, El, col, row, text};

use crate::ui::controls::track;
use crate::ui::tokens::{self, Theme};

/// One limit or spend in the usage popover: its name, when it resets or what it is measured
/// against, and the figure, over a bar. A `share` of 0 leaves the bar out, for spend with no
/// budget. `low`: amber, for a limit that is nearly used up.
pub fn usage_row(label: &str, note: &str, value: &str, share: f32, low: bool, theme: &Theme) -> El {
    const VALUE_MIN_W: f32 = 64.0;
    let tone = if low { theme.needs_you } else { theme.text };
    col()
        .py(tokens::HALF_PAD)
        .gap(tokens::HALF_PAD)
        .child(
            row()
                .gap(tokens::GAP)
                .items_baseline()
                .child(
                    text(label.to_owned())
                        .font(tokens::MENU)
                        .color(theme.text)
                        .grow(1.0)
                        .min_w(0.0)
                        .truncate(),
                )
                // An empty note would still set the line's height by its smaller font.
                .children((!note.is_empty()).then(|| {
                    text(note.to_owned())
                        .font(tokens::FACT_MENU)
                        .color(theme.quiet)
                }))
                .child(
                    text(value.to_owned())
                        .font(tokens::MENU)
                        .color(tone)
                        .min_w(VALUE_MIN_W)
                        .align(Align::End),
                ),
        )
        .children((share > 0.0).then(|| track(share, 3.0, theme.idle, tone).w_full()))
}
