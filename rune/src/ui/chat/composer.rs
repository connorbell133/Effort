use rune::{El, col, el, icon, row, text};

use crate::ui::controls::{self, focus};
use crate::ui::marks;
use crate::ui::tokens::{self, Theme};

/// What the round button at the composer's end does now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sending {
    /// Nothing to send: the arrow is dim.
    Idle,
    /// A draft is ready: the arrow is bright.
    Ready,
    /// The agent is working: the button stops it.
    Working,
}

/// A message waiting for the agent to finish: its words and the button that drops it.
pub struct Queued<'a> {
    pub words: &'a str,
    pub remove: El,
}

/// What the composer says, and the caller's field and buttons it dresses.
pub struct Composer<'a> {
    /// The message field, bound and keyed by the caller.
    pub field: El,
    pub placeholder: &'a str,
    pub sending: Sending,
    /// Messages waiting, in the order they will go.
    pub queue: Vec<Queued<'a>>,
    /// Sends the first waiting message now. Shown only with a queue.
    pub send_now: El,
    /// Why sending is off. `""` for none.
    pub reason: &'a str,
    /// How much context is left, when it is low. `""` for none.
    pub context: &'a str,
    /// The way out of low context, `(button, label)`.
    pub context_action: Option<(El, &'a str)>,
    pub attach: El,
    /// Opens the model picker.
    pub model: El,
    pub harness: &'a str,
    pub model_name: &'a str,
    /// The effort level. `""` for a model with none.
    pub effort: &'a str,
    pub voice: El,
    pub listening: bool,
    /// Sends the draft, or stops the agent while it works.
    pub send: El,
    /// Joined to a pinned question above it as one surface: square top corners.
    pub joined: bool,
}

/// A line across the composer above the field: it takes its border's point of room.
fn strip(theme: &Theme) -> El {
    row()
        .px(tokens::PAD)
        .py(tokens::GAP)
        .gap(tokens::GAP)
        .center_y()
        .border_sides([0.0, 0.0, 1.0, 0.0], theme.line)
        .border_layout()
}

/// The message box: what waits to be sent, why sending is off, the field, and its controls.
pub fn composer(says: Composer, theme: &Theme) -> El {
    /// The field is never shorter than two lines' room.
    const FIELD_MIN_H: f32 = 44.0;
    /// The widest queue label ("Queued") sets where every queued message starts.
    const QUEUE_LABEL_W: f32 = 48.0;
    const STOP: f32 = 10.0;
    const STOP_RADIUS: f32 = 2.0;
    let round = tokens::RADIUS_XL;
    let word_button = |button: El, word: &str| {
        focus(button, theme)
            .radius(tokens::RADIUS_SMALL)
            .hover_group()
            .child(
                text(word.to_owned())
                    .font(tokens::FACT_MENU_MEDIUM)
                    .color(theme.text)
                    .a11y_hidden(),
            )
    };
    let box_button = |button: El| {
        focus(button, theme)
            .size(tokens::CONTROL, tokens::CONTROL)
            .center()
            .radius(tokens::RADIUS_ROW)
            .hover_fill(theme.hover)
    };

    let alone = says.queue.len() == 1;
    let mut send_now = Some(says.send_now);
    let queue = says.queue.into_iter().enumerate().map(|(at, queued)| {
        let label = match (alone, at) {
            (true, _) => "Queued",
            (false, 0) => "Next",
            (false, _) => "Then",
        };
        strip(theme)
            .child(
                text(label)
                    .font(tokens::FACT_MENU_MEDIUM)
                    .color(theme.quiet)
                    .min_w(QUEUE_LABEL_W),
            )
            .child(
                text(queued.words.to_owned())
                    .font(tokens::MENU)
                    .color(theme.body)
                    .truncate()
                    .grow(1.0)
                    .min_w(0.0),
            )
            .children(
                send_now
                    .take()
                    .map(|button| word_button(button, "Send now")),
            )
            .child(
                // The button reaches past its icon, so it gives that much back on each side.
                focus(queued.remove, theme)
                    .size(tokens::ICON_BUTTON, tokens::ICON_BUTTON)
                    .mx(-tokens::ICON_BUTTON_BLEED)
                    .my(-tokens::ICON_BUTTON_BLEED)
                    .center()
                    .radius(tokens::RADIUS_SMALL)
                    .hover_group()
                    .child(
                        icon(&marks::REMOVE, tokens::MARK)
                            .color(theme.quiet)
                            .group_color(theme.text)
                            .a11y_hidden(),
                    ),
            )
    });
    let reason = (!says.reason.is_empty()).then(|| {
        strip(theme).child(
            text(says.reason.to_owned())
                .font(tokens::FACT_MENU)
                .color(theme.body)
                .wrap()
                .grow(1.0)
                .min_w(0.0),
        )
    });

    let bright = says.sending != Sending::Idle;
    let send = focus(says.send, theme)
        .size(tokens::CONTROL, tokens::CONTROL)
        .center()
        .radius(tokens::CONTROL / 2.0)
        .fill(if bright { theme.button } else { theme.active })
        .child(if says.sending == Sending::Working {
            el().size(STOP, STOP)
                .radius(STOP_RADIUS)
                .fill(theme.button_text)
                .a11y_hidden()
        } else {
            icon(&marks::SEND, tokens::ICON_LARGE)
                .color(if bright {
                    theme.button_text
                } else {
                    theme.quiet
                })
                .a11y_hidden()
        });
    let model = focus(says.model, theme)
        .h(tokens::CONTROL)
        .px(tokens::GAP)
        .gap(tokens::GAP)
        .center_y()
        .radius(tokens::RADIUS_ROW)
        .hover_fill(theme.hover)
        .child(marks::model_mark(says.harness, theme))
        .child(
            text(says.model_name.to_owned())
                .font(tokens::MENU_MEDIUM)
                .color(theme.body)
                .a11y_hidden(),
        )
        // Paper keeps the effort's place, and the gap before it, for a model with none.
        .child(
            text(says.effort.to_owned())
                .font(tokens::MENU)
                .color(theme.quiet)
                .a11y_hidden(),
        );
    let controls = row()
        .px(tokens::GAP)
        .pb(tokens::GAP)
        .gap(tokens::GAP)
        .center_y()
        .child(
            box_button(says.attach).child(
                icon(&marks::ATTACH, tokens::ICON_LARGE)
                    .color(theme.mark)
                    .a11y_hidden(),
            ),
        )
        .child(el().grow(1.0))
        .children((!says.context.is_empty()).then(|| {
            text(says.context.to_owned())
                .font(tokens::FACT_MENU)
                .color(theme.needs_you)
        }))
        .children(
            says.context_action
                .map(|(button, label)| word_button(button, label)),
        )
        .child(model)
        .child(controls::voice_button(says.voice, says.listening, theme))
        .child(send);

    col()
        .corners(if says.joined {
            [0.0, 0.0, round, round]
        } else {
            [round; 4]
        })
        .fill(theme.raised)
        .border(1.0, theme.field_line)
        // With focus the border is the text colour, and there is no ring around it.
        .focus_within_ring(1.0, -1.0, theme.field_focus)
        .children(queue)
        .children(reason)
        .child(
            row()
                .min_h(FIELD_MIN_H)
                .px(tokens::PAD)
                .pt(tokens::PAD)
                .pb(tokens::GAP)
                .child(
                    says.field
                        .placeholder(says.placeholder.to_owned(), theme.quiet)
                        .font(tokens::ROW_TITLE)
                        .color(theme.text)
                        .grow(1.0)
                        .min_w(0.0)
                        .no_focus_ring(),
                ),
        )
        .child(controls)
}
