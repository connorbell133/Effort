use rune::{El, col, row, text};

use crate::ui::controls::{self, Tone};
use crate::ui::surface::EDGE;
use crate::ui::tokens::{self, Theme};

/// What shows in place of the verdict after "Reject…": who the reason goes to, the field to
/// write it in, then Cancel and the button that sends it. `field` is the caller's text input,
/// keyed and bound to its text.
pub fn reject_form(recipient: &str, field: El, cancel: El, send: El, theme: &Theme) -> El {
    const FIELD_MIN_H: f32 = 56.0;
    col()
        .px(tokens::PAD)
        .pt(tokens::PAD)
        .pb(tokens::TIGHT)
        .gap(tokens::GAP)
        .child(
            text(format!("What is missing? This is sent to {recipient}."))
                .font(tokens::MENU)
                .color(theme.body)
                .wrap(),
        )
        .child(
            // Paper's border takes up room and Rune's is drawn inside the box.
            row()
                .min_h(FIELD_MIN_H)
                .px(tokens::SNUG + EDGE)
                .py(tokens::GAP + EDGE)
                .radius(tokens::RADIUS_ROW)
                .fill(theme.raised)
                .border(EDGE, theme.idle)
                .focus_within_ring(2.0, 0.0, theme.text)
                .child(
                    field
                        .placeholder("What is missing?".to_owned(), theme.quiet)
                        .font(tokens::ROW)
                        .color(theme.text)
                        .grow(1.0)
                        .min_w(0.0)
                        .no_focus_ring(),
                ),
        )
        .child(
            row()
                .gap(tokens::TIGHT)
                .justify_end()
                .child(controls::ask_button(cancel, "Cancel", Tone::Text, theme))
                .child(controls::ask_button(
                    send,
                    "Send rejection",
                    Tone::Secondary,
                    theme,
                )),
        )
}
