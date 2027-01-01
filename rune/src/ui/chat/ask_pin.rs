use rune::{El, col, row, text};

use crate::ui::controls;
use crate::ui::marks::{self, PixelKind, PixelStatus};
use crate::ui::tokens::{self, Theme};

/// The arrows that step through the blocks waiting at once, and which one this is ("1 of 3").
pub struct Stepper<'a> {
    pub previous: El,
    pub count: &'a str,
    pub next: El,
}

/// What a pinned question says.
pub struct AskPin<'a> {
    /// Whose question it is: a burst, an effort's orchestrator, or the Team lead.
    pub kind: PixelKind,
    /// The question, in full.
    pub title: &'a str,
    /// One line of reason. `""` for none.
    pub detail: &'a str,
    /// The command or file the question is about. `""` for none.
    pub code: &'a str,
    pub stepper: Option<Stepper<'a>>,
    /// Joined to the composer under it as one surface: square bottom corners.
    pub attached: bool,
}

/// The question a block waits on, pinned above the composer until it is answered, with its
/// answers (AnswerRows) stacked under it. Its amber edge is the one coloured thing on screen.
pub fn ask_pin(says: AskPin, answers: Vec<El>, theme: &Theme) -> El {
    const LINE_GAP: f32 = 2.0;
    let round = tokens::RADIUS_XL;
    let words = col()
        .grow(1.0)
        .min_w(0.0)
        .gap(LINE_GAP)
        .child(
            text(says.title.to_owned())
                .font(tokens::ROW_SEMIBOLD)
                .color(theme.text)
                .wrap()
                .role("heading"),
        )
        .children((!says.detail.is_empty()).then(|| {
            text(says.detail.to_owned())
                .font(tokens::MENU)
                .color(theme.quiet)
                .wrap()
        }));
    let stepper = says.stepper.map(|stepper| {
        // Each arrow's button reaches past its icon, so it gives that much back on each side.
        let arrow = |button, glyph| {
            controls::icon_button(button, glyph, false, theme).mx(-tokens::ICON_BUTTON_BLEED)
        };
        row()
            .h(tokens::LINE_H)
            .gap(tokens::TIGHT)
            .center_y()
            .child(arrow(stepper.previous, &marks::SMALL_CHEVRON_LEFT))
            .child(
                text(stepper.count.to_owned())
                    .font(tokens::FACT_MENU)
                    .color(theme.body),
            )
            .child(arrow(stepper.next, &marks::SMALL_CHEVRON_RIGHT))
    });
    let question = row()
        .gap(tokens::GAP)
        .items_start()
        .child(
            row()
                .h(tokens::LINE_H)
                .center_y()
                .child(marks::pixel_symbol(says.kind, PixelStatus::Asks, theme)),
        )
        .child(words)
        .children(stepper);
    let code = (!says.code.is_empty()).then(|| {
        row()
            .px(tokens::PAD)
            .py(tokens::GAP)
            .radius(tokens::RADIUS_ROW)
            .fill(theme.hover)
            .child(
                text(says.code.to_owned())
                    .font(tokens::FACT_MENU_MONO)
                    .color(theme.body)
                    .wrap_anywhere()
                    .grow(1.0)
                    .min_w(0.0),
            )
    });
    col()
        .padding(tokens::PAD)
        .gap(tokens::GAP)
        .corners(if says.attached {
            [round, round, 0.0, 0.0]
        } else {
            [round; 4]
        })
        .fill(theme.raised)
        .border(1.0, theme.needs_you.alpha(tokens::TINT_EDGE))
        .child(question)
        .children(code)
        .children((!answers.is_empty()).then(|| col().gap(LINE_GAP).children(answers)))
}
