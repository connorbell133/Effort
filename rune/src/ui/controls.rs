//! What a person presses or types in, and the small labelled lines around them. The caller hands
//! each control an element that already has its key, accessible name, description and handler;
//! the control adds the look and the keyboard focus.
//!
//! Paper draws each of these at rest. Hover and keyboard focus are not in Paper: a quiet control
//! brightens to the text colour under the pointer, and focus draws the field line around it.

use rune::{Align, Color, El, Icon, col, el, icon, row, text};

use super::marks;
use super::tokens::{self, Theme};

/// Makes `control` reachable by keyboard: Tab focuses it, Return presses it, and the focus ring
/// is the field line, as everywhere in the design.
pub fn focus(control: El, theme: &Theme) -> El {
    control
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, 0.0, theme.field_line)
}

/// A button that is only an icon. `lit`: drawn in the text colour at rest, for one whose setting
/// is on. It is wider than its icon by `ICON_BUTTON_BLEED` on each side, which its neighbours
/// allow for.
pub fn icon_button(button: El, glyph: &'static Icon, lit: bool, theme: &Theme) -> El {
    focus(button, theme)
        .size(tokens::ICON_BUTTON, tokens::ICON_BUTTON)
        .center()
        .radius(tokens::RADIUS_SMALL)
        .hover_group()
        .child(
            icon(glyph, tokens::MARK)
                .color(if lit { theme.text } else { theme.mark })
                .group_color(theme.text)
                .a11y_hidden(),
        )
}

/// What an answer or action button is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tone {
    /// The suggested answer: the one filled button.
    Primary,
    /// Any other answer.
    Secondary,
    /// Only a word: Reply…, Open.
    Text,
    /// The one coloured action in a panel, in the colour of the row's state.
    Needs,
    Finished,
    Failed,
}

/// A small button that answers a question or acts on a row.
pub fn ask_button(button: El, label: &str, tone: Tone, theme: &Theme) -> El {
    let tint = match tone {
        Tone::Needs => Some(theme.needs_you),
        Tone::Finished => Some(theme.done),
        Tone::Failed => Some(theme.failed),
        Tone::Primary | Tone::Secondary | Tone::Text => None,
    };
    let (font, color) = match tone {
        Tone::Primary => (tokens::FACT_SEMIBOLD, theme.button_text),
        Tone::Text => (tokens::FACT, theme.quiet),
        _ => (tokens::FACT_MEDIUM, theme.text),
    };
    let mut word = text(label.to_owned()).font(font).color(color).a11y_hidden();
    if tone == Tone::Text {
        word = word.group_color(theme.text);
    }
    let button = focus(button, theme)
        .h(tokens::ROW_H)
        .px(if tone == Tone::Text {
            tokens::TIGHT
        } else {
            tokens::GAP
        })
        .center_y()
        .radius(tokens::RADIUS_ROW)
        .hover_group()
        .child(word);
    match (tint, tone) {
        (Some(tint), _) => button
            .fill(tint.alpha(tokens::TINT_FILL))
            .border(1.0, tint.alpha(tokens::TINT_EDGE)),
        (None, Tone::Primary) => button.fill(theme.button),
        (None, Tone::Secondary) => button.fill(theme.active),
        (None, _) => button,
    }
}

/// The microphone that dictates a reply: a bare icon, bright with its capsule filled while it
/// records.
pub fn voice_button(button: El, listening: bool, theme: &Theme) -> El {
    let (glyph, color) = if listening {
        (&marks::MIC_ON, theme.text)
    } else {
        (&marks::MIC, theme.quiet)
    };
    focus(button, theme)
        .size(tokens::ICON_BUTTON, tokens::ROW_H)
        .center()
        .radius(tokens::RADIUS_SMALL)
        .hover_group()
        .child(
            icon(glyph, tokens::MARK)
                .color(color)
                .group_color(theme.text)
                .a11y_hidden(),
        )
}

/// The sidebar's search field, with the space it keeps around itself. `field` is the caller's
/// text input, keyed and bound to its text. The border is the stronger field line, and thickens
/// in the text colour while typing.
pub fn search_field(field: El, placeholder: &str, theme: &Theme) -> El {
    el().px(tokens::TIGHT).pb(tokens::GAP).child(
        row()
            .grow(1.0)
            .min_w(0.0)
            .h(tokens::BAR_H)
            .px(tokens::SNUG)
            .gap(tokens::GAP)
            .center_y()
            .radius(tokens::RADIUS_CARD)
            .fill(theme.raised)
            .border(1.0, theme.field_line)
            .focus_within_ring(2.0, 0.0, theme.text)
            .child(marks::glyph(&marks::SEARCH, theme))
            .child(
                field
                    .single_line()
                    .placeholder(placeholder.to_owned(), theme.quiet)
                    .font(tokens::MENU)
                    .color(theme.text)
                    .grow(1.0)
                    .min_w(0.0)
                    .no_focus_ring(),
            ),
    )
}

/// The field under a question, for typing or dictating a reply. Return sends it.
pub fn reply_field(field: El, placeholder: &str, theme: &Theme) -> El {
    row()
        .h(tokens::ROW_H)
        .px(tokens::GAP)
        .center_y()
        .radius(tokens::RADIUS_ROW)
        .fill(theme.field)
        .focus_within_ring(1.0, 0.0, theme.field_line)
        .grow(1.0)
        .min_w(0.0)
        .child(
            field
                .single_line()
                .placeholder(placeholder.to_owned(), theme.quiet)
                .font(tokens::FACT)
                .color(theme.text)
                .grow(1.0)
                .min_w(0.0)
                .no_focus_ring(),
        )
}

/// The field that adds a note to an effort.
pub fn note_field(field: El, theme: &Theme) -> El {
    row()
        .h(tokens::BAR_H)
        .px(tokens::PAD)
        .center_y()
        .radius(tokens::RADIUS_LARGE)
        .fill(theme.raised)
        .border(1.0, theme.line)
        .focus_within_ring(1.0, 0.0, theme.field_line)
        .child(
            field
                .single_line()
                .placeholder("Add a note…".to_owned(), theme.quiet)
                .font(tokens::MENU)
                .color(theme.text)
                .grow(1.0)
                .min_w(0.0)
                .no_focus_ring(),
        )
}

/// A hairline, then a quiet label with its icon buttons at the right: the start of a zone.
pub fn zone_label(label: &str, actions: Vec<El>, theme: &Theme) -> El {
    col()
        .px(tokens::PAD)
        .pt(tokens::SNUG)
        .gap(tokens::SNUG)
        .child(el().h(1.0).w_full().fill(theme.line).a11y_hidden())
        .child(
            row()
                .h(tokens::SYMBOL)
                .center_y()
                .child(
                    text(label.to_owned())
                        .font(tokens::FACT_MEDIUM)
                        .color(theme.quiet)
                        .role("heading")
                        .grow(1.0)
                        .min_w(0.0)
                        .truncate(),
                )
                // Icon buttons bleed past their icons, so their icons end up a gap apart and the
                // last one lines up with the hairline's end.
                .child(
                    row()
                        .gap(tokens::GAP - 2.0 * tokens::ICON_BUTTON_BLEED)
                        .mr(-tokens::ICON_BUTTON_BLEED)
                        .center_y()
                        .children(actions),
                ),
        )
}

/// A thin bar `height` points tall, filled to `share` (0 to 1) of its width. The caller gives it
/// its width.
pub fn track(share: f32, height: f32, rail: Color, fill: Color) -> El {
    el().h(height)
        .radius(height / 2.0)
        .fill(rail)
        .child(
            el().h(height)
                .w_frac(share.clamp(0.0, 1.0))
                .radius(height / 2.0)
                .fill(fill),
        )
        .a11y_hidden()
}

/// One limit on one line of a panel: its name, a bar, and how much is left. `low`: amber, for a
/// limit that is running out.
pub fn meter(label: &str, value: &str, share: f32, low: bool, theme: &Theme) -> El {
    const LABEL_W: f32 = 56.0;
    const VALUE_W: f32 = 76.0;
    let tone = if low { theme.needs_you } else { theme.text };
    row()
        .h(tokens::CONTROL)
        .px(tokens::PAD)
        .gap(tokens::PAD)
        .center_y()
        .child(
            text(label.to_owned())
                .font(tokens::ROW)
                .color(theme.body)
                .w(LABEL_W),
        )
        .child(track(share, 4.0, theme.idle, tone).grow(1.0).min_w(0.0))
        .child(
            text(value.to_owned())
                .font(tokens::MENU_ROW)
                .color(tone)
                .w(VALUE_W)
                .align(Align::End),
        )
}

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

/// A fact in a panel: its name, then its value. `code`: the value is a path, a branch or a
/// command, and is set in the monospace font.
pub fn detail_row(label: &str, value: &str, code: bool, theme: &Theme) -> El {
    const LABEL_W: f32 = 72.0;
    row()
        .px(tokens::PAD)
        .py(tokens::TIGHT)
        .gap(tokens::PAD)
        .child(
            text(label.to_owned())
                .font(tokens::MENU)
                .color(theme.quiet)
                .w(LABEL_W),
        )
        .child(
            text(value.to_owned())
                .font(if code {
                    tokens::FACT_MENU_MONO
                } else {
                    tokens::MENU
                })
                .color(theme.body)
                .wrap()
                .grow(1.0)
                .min_w(0.0),
        )
}

/// A day and time between two rules, where a conversation crosses into another day.
pub fn day_divider(label: &str, theme: &Theme) -> El {
    let rule = || {
        el().h(1.0)
            .grow(1.0)
            .min_w(0.0)
            .fill(theme.line)
            .a11y_hidden()
    };
    row()
        .px(tokens::TIGHT)
        .py(tokens::PAD)
        .gap(tokens::PAD)
        .center_y()
        .child(rule())
        .child(text(label.to_owned()).font(tokens::FACT).color(theme.quiet))
        .child(rule())
}

/// The title over a section of a panel, a quiet fact beside it, and at the right the words that
/// act on the section, a dot between them: each one's button and its word.
pub fn section_head(title: &str, note: &str, actions: Vec<(El, &str)>, theme: &Theme) -> El {
    let mut words = row().gap(tokens::TIGHT).items_baseline();
    for (at, (button, word)) in actions.into_iter().enumerate() {
        if at > 0 {
            words = words.child(
                text("·")
                    .font(tokens::FACT_MENU_MEDIUM)
                    .color(theme.body)
                    .a11y_hidden(),
            );
        }
        words = words.child(
            focus(button, theme)
                .radius(tokens::RADIUS_SMALL)
                .hover_group()
                .child(
                    text(word.to_owned())
                        .font(tokens::FACT_MENU_MEDIUM)
                        .color(theme.body)
                        .group_color(theme.text)
                        .a11y_hidden(),
                ),
        );
    }
    row()
        .px(tokens::PAD)
        .pt(tokens::PAD)
        .pb(tokens::TIGHT)
        .gap(tokens::GAP)
        .items_baseline()
        .child(
            text(title.to_owned())
                .font(tokens::MENU_SEMIBOLD)
                .color(theme.text)
                .role("heading"),
        )
        .child(
            text(note.to_owned())
                .font(tokens::FACT_MENU)
                .color(theme.quiet)
                .grow(1.0)
                .min_w(0.0)
                .truncate(),
        )
        .child(words)
}

/// The pill over a conversation the reader has scrolled up in: it names what arrived since and
/// jumps to it.
pub fn jump_to_latest(button: El, label: &str, theme: &Theme) -> El {
    row().justify_center().child(
        focus(button, theme)
            .h(tokens::CONTROL)
            .px(tokens::PAD)
            .center_y()
            .radius(tokens::CONTROL / 2.0)
            .fill(theme.active)
            .border(1.0, theme.line)
            .child(
                row()
                    .gap(tokens::GAP)
                    .center_y()
                    .child(
                        icon(&marks::ARROW_DOWN, tokens::ICON_SMALL)
                            .color(theme.text)
                            .a11y_hidden(),
                    )
                    .child(
                        text(label.to_owned())
                            .font(tokens::FACT_MEDIUM)
                            .color(theme.text)
                            .a11y_hidden(),
                    ),
            ),
    )
}

/// A note on an effort: when it was written, then what it says.
pub fn note_row(time: &str, words: &str, theme: &Theme) -> El {
    const TIME_MIN_W: f32 = 56.0;
    row()
        .px(tokens::PAD)
        .py(tokens::TIGHT)
        .gap(tokens::GAP)
        .items_start()
        .child(
            text(time.to_owned())
                .font(tokens::FACT_ROW)
                .color(theme.quiet)
                .min_w(TIME_MIN_W),
        )
        .child(
            text(words.to_owned())
                .font(tokens::MENU_ROW)
                .color(theme.body)
                .wrap()
                .grow(1.0)
                .min_w(0.0),
        )
}
