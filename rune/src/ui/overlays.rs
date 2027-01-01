//! What opens over the window: menus, the usage popover, the confirm dialog and the hover card.
//! These are the look only. The caller's pane carries the key and role, and the caller anchors
//! it, makes it modal and closes it.

use rune::{BackdropBlur, El, Shadow, col, el, icon, row, text};

use super::controls;
use super::marks;
use super::tokens::{self, Theme};

/// A pane lifted off the window: it blurs what is behind it under `fill`, with a hairline edge
/// and a shadow `drop` points down.
fn lifted(
    pane: El,
    radius: f32,
    fill: rune::Color,
    shadow: rune::Color,
    drop: f32,
    theme: &Theme,
) -> El {
    pane.radius(radius)
        .backdrop_blur(BackdropBlur::new(theme.glass_blur))
        .fill(fill)
        .border(1.0, theme.line)
        .box_shadow(Shadow {
            x: 0.0,
            y: drop,
            // Paper's two shadows: 12 down blurs 32, 16 down blurs 40.
            blur: drop * 2.0 + 8.0,
            spread: 0.0,
            color: shadow,
            inset: false,
        })
}

/// A menu `width` points wide: items, captions and dividers, top to bottom.
pub fn menu(pane: El, width: f32, items: Vec<El>, theme: &Theme) -> El {
    lifted(
        pane,
        tokens::RADIUS_CARD,
        theme.overlay,
        theme.shadow,
        12.0,
        theme,
    )
    .w(width)
    .padding(tokens::HALF_PAD)
    .children(items)
}

/// The menu a row's more button opens: narrower and tighter than a menu, on plain glass.
pub fn row_menu(pane: El, items: Vec<El>, theme: &Theme) -> El {
    const W: f32 = 190.0;
    lifted(
        pane,
        tokens::RADIUS_CARD,
        theme.surface,
        theme.shadow_deep,
        16.0,
        theme,
    )
    .w(W)
    .padding(tokens::TIGHT)
    .children(items)
}

/// What a menu item says beside its label.
#[derive(Clone, Copy, Debug, Default)]
pub struct Item<'a> {
    pub label: &'a str,
    /// Quiet words after the label: what a slash command does, or how many need you.
    pub note: &'a str,
    /// At the right in quiet text: a keyboard shortcut, or the setting's value.
    pub shortcut: &'a str,
    pub checked: bool,
    /// The label is a command or a path, in the monospace font.
    pub code: bool,
    /// The label is red: the item deletes or archives something.
    pub danger: bool,
    /// Amber words at the right: how many in a project need you.
    pub alert: &'a str,
    /// Filled as under the pointer: the item the arrow keys are on.
    pub lit: bool,
}

/// One thing to pick in a menu. It fills under the pointer and while it has keyboard focus.
pub fn menu_item(item: El, says: Item, theme: &Theme) -> El {
    let noted = !says.note.is_empty();
    let mut label = text(says.label.to_owned())
        .font(if says.code {
            tokens::FACT_MENU_MONO
        } else {
            tokens::MENU
        })
        .color(if says.danger {
            theme.failed
        } else {
            theme.text
        })
        .truncate()
        .a11y_hidden();
    if !noted {
        label = label.grow(1.0).min_w(0.0);
    }
    let mut line = item
        .focusable(true)
        .press_on_return()
        .no_focus_ring()
        .h(tokens::ITEM_H)
        .px(tokens::SNUG)
        .gap(if noted { tokens::GAP } else { tokens::PAD })
        .center_y()
        .radius(tokens::RADIUS_ITEM)
        .hover_fill(theme.active)
        .focus_fill(theme.active)
        .child(label);
    if noted {
        line = line.child(
            text(says.note.to_owned())
                .font(tokens::FACT_MENU)
                .color(theme.quiet)
                .grow(1.0)
                .min_w(0.0)
                .truncate()
                .a11y_hidden(),
        );
    }
    if !says.shortcut.is_empty() {
        line = line.child(
            text(says.shortcut.to_owned())
                .font(tokens::FACT)
                .color(theme.quiet)
                .a11y_hidden(),
        );
    }
    if !says.alert.is_empty() {
        line = line.child(
            text(says.alert.to_owned())
                .font(tokens::FACT_MEDIUM)
                .color(theme.needs_you)
                .a11y_hidden(),
        );
    }
    if says.lit {
        line = line.fill(theme.active);
    }
    if says.checked {
        line = line.child(
            icon(&marks::CHECK, tokens::MARK)
                .color(theme.text)
                .a11y_hidden(),
        );
    }
    line
}

/// A machine's name over its projects in the project picker, after a dot: green while the
/// machine is reachable, grey while it is not.
pub fn menu_host(label: &str, reachable: bool, theme: &Theme) -> El {
    const H: f32 = 24.0;
    const DOT: f32 = 6.0;
    row()
        .h(H)
        .px(tokens::SNUG)
        .gap(tokens::HALF_PAD)
        .center_y()
        .child(
            el().size(DOT, DOT)
                .radius(DOT / 2.0)
                .fill(if reachable { theme.done } else { theme.idle })
                .a11y_hidden(),
        )
        .child(
            text(label.to_owned())
                .font(tokens::FACT_MEDIUM)
                .color(theme.quiet),
        )
}

/// A quiet heading over a group of menu items.
pub fn menu_caption(label: &str, theme: &Theme) -> El {
    row()
        .h(tokens::ROW_H)
        .px(tokens::SNUG)
        .center_y()
        .child(text(label.to_owned()).font(tokens::FACT).color(theme.quiet))
}

/// A hairline between groups of menu items.
pub fn menu_divider(theme: &Theme) -> El {
    el().py(tokens::HALF_PAD)
        .child(el().h(1.0).grow(1.0).fill(theme.line))
        .a11y_hidden()
}

/// The usage popover the footer's ring opens: a heading, a link that chooses what it shows, then
/// one `usage_provider` per subscription or gateway.
pub fn usage_popover(pane: El, choose: El, providers: Vec<El>, theme: &Theme) -> El {
    const W: f32 = 400.0;
    const WORDS: &str = "Choose what shows here";
    lifted(
        pane,
        tokens::RADIUS_XL,
        theme.overlay,
        theme.shadow,
        12.0,
        theme,
    )
    .w(W)
    .px(tokens::SYMBOL)
    .py(tokens::MARK)
    .gap(tokens::HALF_PAD)
    .child(
        row()
            .center_y()
            .child(
                text("Usage")
                    .font(tokens::FACT_MEDIUM)
                    .color(theme.quiet)
                    .role("heading")
                    .grow(1.0),
            )
            .child(
                controls::focus(choose, theme)
                    .radius(tokens::RADIUS_SMALL)
                    .hover_group()
                    .child(
                        text(WORDS)
                            .font(tokens::FACT)
                            .color(theme.quiet)
                            .group_color(theme.text)
                            .text_decoration(rune::TextDecoration::underline(0..WORDS.len()))
                            .a11y_hidden(),
                    ),
            ),
    )
    .children(providers)
}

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

/// A question before something that cannot be taken back. `cancel` and `confirm`: each button
/// and its word; confirm is the filled one.
///
/// Paper fills this and the hover card with the raised colour alone, which is see-through on its
/// own; here they sit on the same blurred fill as a menu so what is behind does not show through.
pub fn confirm_dialog(
    pane: El,
    title: &str,
    body: &str,
    cancel: (El, &str),
    confirm: (El, &str),
    theme: &Theme,
) -> El {
    const W: f32 = 320.0;
    let button = |(button, word): (El, &str), filled: bool| {
        let button = controls::focus(button, theme)
            .h(tokens::ITEM_H)
            .px(tokens::PAD)
            .center_y()
            .radius(tokens::RADIUS_ROW)
            .child(
                text(word.to_owned())
                    .font(tokens::MENU_MEDIUM)
                    .color(if filled {
                        theme.button_text
                    } else {
                        theme.text
                    })
                    .a11y_hidden(),
            );
        if filled {
            button.fill(theme.button)
        } else {
            button.hover_fill(theme.hover)
        }
    };
    lifted(
        pane,
        tokens::RADIUS_PANEL,
        theme.overlay,
        theme.shadow,
        12.0,
        theme,
    )
    .w(W)
    .padding(tokens::INDENT)
    .gap(tokens::INDENT)
    .child(
        col()
            .gap(tokens::GAP)
            .child(
                text(title.to_owned())
                    .font(tokens::EFFORT)
                    .color(theme.text)
                    .role("heading")
                    .wrap(),
            )
            .child(
                text(body.to_owned())
                    .font(tokens::MENU)
                    .color(theme.quiet)
                    .wrap(),
            ),
    )
    .child(
        row()
            .justify_end()
            .gap(tokens::GAP)
            .child(button(cancel, false))
            .child(button(confirm, true)),
    )
}

/// What shows beside a row the pointer rests on: its name, what happened last, what is left to
/// do (empty hides it), then `hover_card_fact`s under a hairline.
pub fn hover_card(
    pane: El,
    name: &str,
    summary: &str,
    note: &str,
    facts: Vec<El>,
    theme: &Theme,
) -> El {
    const W: f32 = 300.0;
    lifted(
        pane,
        tokens::RADIUS_CARD,
        theme.overlay,
        theme.shadow,
        12.0,
        theme,
    )
    .w(W)
    .padding(tokens::SYMBOL)
    .gap(tokens::PAD)
    .child(
        col()
            .gap(2.0)
            .child(
                text(name.to_owned())
                    .font(tokens::ROW_SEMIBOLD)
                    .color(theme.text),
            )
            .child(
                text(summary.to_owned())
                    .font(tokens::FACT)
                    .color(theme.quiet),
            ),
    )
    .children((!note.is_empty()).then(|| {
        text(note.to_owned())
            .font(tokens::MENU)
            .color(theme.text)
            .wrap()
    }))
    .child(el().h(1.0).fill(theme.line).a11y_hidden())
    .child(col().mt(tokens::GAP - tokens::PAD).children(facts))
}

/// One fact on a hover card: its name, then its value.
pub fn hover_card_fact(label: &str, value: &str, theme: &Theme) -> El {
    const H: f32 = 24.0;
    const LABEL_W: f32 = 88.0;
    row()
        .h(H)
        .center_y()
        .child(
            text(label.to_owned())
                .font(tokens::FACT)
                .color(theme.quiet)
                .w(LABEL_W),
        )
        .child(
            text(value.to_owned())
                .font(tokens::FACT)
                .color(theme.text)
                .grow(1.0)
                .min_w(0.0)
                .truncate(),
        )
}
