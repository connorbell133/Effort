//! `AppearanceSettingsPanel`: the appearance mode tiles on `ThemeWireframe`s, Interface (chat
//! width) and Typography (`TypographySection`: the two font rows, and Font smoothing under
//! Advanced), in `SettingsSection` / `SettingsGroup` / `SettingsRow` geometry.
//!
//! Every control is keyed by purpose (`appearance-…`): the page has one of each.

use rune::{
    BackdropBlur, El, GridTrack, LiveRegion, Shadow, Tx, col, el, icon, row, text, text_input,
};

use super::{
    CODE_SIZES, ChatWidth, FONT_FAMILY_MAX, Font, INTERFACE_SIZES, Menu, Mode, Page, Prefs,
    default_label, device_probes,
};
use crate::Shell;
use crate::settings::components::{compact_viewport, setting_row_responsive};
use crate::settings::view::{group, input, setting_row, switch};
use crate::theme::{self, Palette, SM, XS, XS_MEDIUM};

/// The family field's key, which Escape looks for.
pub fn family_key(font: Font) -> &'static str {
    match font {
        Font::Sans => "appearance-interface-font-family",
        Font::Code => "appearance-code-font-family",
    }
}

/// The page in `SettingsPageContainer`'s column (`gap-8`).
pub fn page(s: &Shell, page: &Page, body: El, p: &Palette) -> El {
    let prefs = &s.appearance.prefs;
    body.child(modes(s, p))
        .child(interface(page, prefs, p))
        .child(typography(page, prefs, p))
}

/// `SettingsSection variant="plain" hideTitle` around `ThemeSettings`' tiles: a `grid-cols-3
/// gap-3` group of `aria-pressed` buttons, each a `ThemeWireframe` over its name.
fn modes(s: &Shell, p: &Palette) -> El {
    let current = s.appearance.prefs.mode;
    let tiles = col()
        .key("appearance-mode")
        .role("group")
        .label("Appearance mode")
        .w_full()
        .grid_columns(&[GridTrack::fr(1.0), GridTrack::fr(1.0), GridTrack::fr(1.0)])
        .gap(12.0)
        .children(Mode::ALL.map(|mode| tile(mode, mode == current, p)));
    let mut group = col()
        .key("appearance-theme")
        .role("group")
        .label("Colors & themes")
        .gap(4.0)
        .child(tiles);
    if s.appearance.mode_error {
        group = group.child(
            text("Could not save the appearance mode.")
                .key("appearance-mode-error")
                .role("alert")
                .live_region(LiveRegion::Assertive)
                .font(SM)
                .color(p.error_fg),
        );
    }
    group
}

fn tile(mode: Mode, active: bool, p: &Palette) -> El {
    let (label, name, effect) = match mode {
        Mode::System => (
            "Follow the system appearance",
            "System",
            "Light or dark as this Mac is set, following it when it changes.",
        ),
        Mode::Light => (
            "Use light mode",
            "Light",
            "Light, whatever this Mac is set to.",
        ),
        Mode::Dark => (
            "Use dark mode",
            "Dark",
            "Dark, whatever this Mac is set to.",
        ),
    };
    let panes: &[(bool, Option<bool>)] = match mode {
        Mode::System => &[(false, Some(true)), (true, Some(false))],
        Mode::Light => &[(false, None)],
        Mode::Dark => &[(true, None)],
    };
    let mut el = col()
        .key(format!("appearance-mode-{}", mode.id()))
        .role("button")
        .label(label)
        .description(format!(
            "{effect} Applies to this window at once and is saved on this device."
        ))
        .checked(active)
        .focusable(true)
        .no_focus_ring()
        // `focus-visible:outline-2 outline-foreground/60 -outline-offset-7`.
        .focus_ring(2.0, -7.0, p.fg.alpha(0.6))
        .gap(6.0)
        .padding(8.0)
        .radius(12.0)
        .border_layout()
        .on_press(move |s: &mut Shell, _: &mut Tx| s.set_mode(mode))
        .child(wireframe(panes, p))
        .child(
            text(name)
                .font(XS_MEDIUM)
                .color(if active { p.fg } else { p.muted })
                .self_center()
                .a11y_hidden(),
        );
    el = if active {
        // `border-transparent bg-accent/30 ring-2 ring-inset ring-primary`.
        el.border(1.0, rune::Color::TRANSPARENT)
            .fill(p.accent.alpha(p.accent.a * 0.3))
            .box_shadow(Shadow {
                x: 0.0,
                y: 0.0,
                blur: 0.0,
                spread: 2.0,
                color: p.fg,
                inset: true,
            })
    } else {
        el.border(1.0, p.border.alpha(0.7))
            .fill(p.card.alpha(p.card.a * 0.6))
            .hover_fill(p.accent.alpha(p.accent.a * 0.1))
    };
    el
}

/// `ThemeWireframe` (`h-[8.75rem] rounded-lg border border-border/60`): each pane in its own
/// theme's colours, System's split down the middle with a 2-point gap.
fn wireframe(panes: &[(bool, Option<bool>)], p: &Palette) -> El {
    let mut frame = el()
        .w_full()
        .h(140.0)
        .radius(8.0)
        .clip_rounded(8.0)
        .border(1.0, p.border.alpha(0.6))
        .a11y_hidden();
    for &(dark, left) in panes {
        let pane = wireframe_pane(&Palette::new(dark));
        frame = frame.child(match left {
            None => pane.pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)),
            // `clip-path` to `calc(50% - 1px)` from either side: a half as wide, holding the
            // whole pane stretched back to the frame's width.
            Some(true) => el()
                .pin_frac(Some(0.0), Some(0.0), Some(0.5), Some(0.0))
                .mr(1.0)
                .clip_rounded(0.0)
                .child(
                    pane.pin_frac(Some(0.0), Some(0.0), Some(-1.0), Some(0.0))
                        .mr(-2.0),
                ),
            Some(false) => el()
                .pin_frac(Some(0.5), Some(0.0), Some(0.0), Some(0.0))
                .ml(1.0)
                .clip_rounded(0.0)
                .child(
                    pane.pin_frac(Some(-1.0), Some(0.0), Some(0.0), Some(0.0))
                        .ml(-2.0),
                ),
        });
    }
    frame
}

/// The pane's height inside the frame's border: the square dots' sizes follow from it.
const PANE_H: f32 = 140.0 - 2.0;
/// `aspect-square h-[26%]` of a `h-[20%]` row of the `h-[46%]` popover.
const DOT: f32 = PANE_H * 0.46 * 0.2 * 0.26;
/// `aspect-square h-[58%]` of the `h-[15%]` composer.
const SEND: f32 = PANE_H * 0.15 * 0.58;

/// A box at fractions of the pane: `left`, `top`, width and height.
fn at(left: f32, top: f32, w: f32, h: f32) -> El {
    el().pin_frac(Some(left), Some(top), None, None)
        .w_frac(w)
        .h_frac(h)
}

/// `ThemeWireframePane`: sidebar and its rows, a sent message, two lines, the composer and a
/// popover with three rows.
fn wireframe_pane(t: &Palette) -> El {
    let line = rune::Color::srgba_u8(127, 127, 127, 255).alpha(0.25);
    let info = rune::oklch(0.623, 0.214, 259.815); // `--info`: `--color-blue-500`
    let row_active = if t.dark { t.fg.alpha(0.11) } else { t.bg };
    let ring = |e: El| e.border(1.0, line);
    let mut pop = ring(
        at(0.75, 0.08, 0.2, 0.46)
            .radius(8.0)
            .fill(t.card)
            .box_shadow(Shadow {
                x: 0.0,
                y: 2.0,
                blur: 5.0,
                spread: 0.0,
                color: rune::Color::BLACK.alpha(0.14),
                inset: false,
            }),
    );
    for (i, dot) in [
        rune::oklch(0.765, 0.177, 163.223), // `#34d399`
        info,
        rune::oklch(0.837, 0.164, 84.429), // `#fbbf24`
    ]
    .into_iter()
    .enumerate()
    {
        pop = pop.child(
            row()
                .pin_frac(Some(0.11), Some(0.1 + 0.3 * i as f32), Some(0.11), None)
                .h_frac(0.2)
                .gap(4.0)
                .center_y()
                .child(el().size(DOT, DOT).radius(DOT).fill(dot.alpha(0.55)))
                .child(el().h_frac(0.3).w_frac(0.52).radius(2.0).fill(line)),
        );
    }
    el().fill(t.bg)
        .child(
            el().pin_frac(Some(0.0), Some(0.0), None, Some(0.0))
                .w_frac(0.22)
                .fill(t.sidebar)
                .border_sides([0.0, 1.0, 0.0, 0.0], line),
        )
        .child(ring(at(0.03, 0.08, 0.16, 0.08).radius(6.0).fill(t.card)))
        .child(at(0.03, 0.22, 0.16, 0.07).radius(6.0).fill(row_active))
        .child(
            at(0.03, 0.32, 0.16, 0.07)
                .radius(6.0)
                .fill(t.message.alpha(t.message.a * 0.7)),
        )
        .child(
            at(0.03, 0.42, 0.16, 0.07)
                .radius(6.0)
                .fill(t.message.alpha(t.message.a * 0.5)),
        )
        .child(at(0.48, 0.11, 0.24, 0.09).radius(8.0).fill(t.message))
        .child(at(0.27, 0.28, 0.34, 0.05).radius(4.0).fill(line))
        .child(at(0.27, 0.38, 0.26, 0.05).radius(4.0).fill(line))
        .child(
            ring(
                row()
                    .pin_frac(Some(0.26), None, Some(0.06), Some(0.08))
                    .h_frac(0.15)
                    .px(4.0)
                    .center_y()
                    .justify_between()
                    .radius(6.0)
                    .fill(t.card),
            )
            .child(
                el().h_frac(0.26)
                    .w_frac(0.34)
                    .radius(999.0)
                    .fill(line.alpha(line.a * 0.7)),
            )
            .child(el().size(SEND, SEND).radius(SEND).fill(t.fg)),
        )
        .child(pop)
}

/// `SettingResetButton`: a `size-6 rounded-sm` ghost button with a `size-3` undo arrow.
fn reset(key: &str, label: &str, effect: &str, p: &Palette) -> El {
    row()
        .key(key.to_owned())
        .role("button")
        .label(label.to_owned())
        .description(format!("Reset to default: {effect}"))
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .size(24.0, 24.0)
        .center()
        .radius(4.0)
        .hover_fill(p.accent)
        .child(icon(&theme::UNDO_2, 12.0).color(p.muted).a11y_hidden())
}

/// A [`select_trigger`] taking its width from the SettingsRow control's own CSS rules.
fn trigger(menu: Menu, open: bool, label: &str, shown: String, help: String, p: &Palette) -> El {
    select_trigger(menu.key(), open, label, shown, help, p)
        .press_on_return()
        .on_press(move |s: &mut Shell, _: &mut Tx| s.toggle_menu_of(menu))
}

fn select_text(compact: bool) -> rune::tok::TextStyle {
    if compact {
        rune::tok::TextStyle::new(16.0, 400.0).lh(24.0)
    } else {
        SM
    }
}

/// `SelectTrigger size="sm"` (`min-h-8 sm:min-h-7 px-2.5 gap-1.5 rounded-lg border-input`); the caller
/// gives its width and press.
pub(in crate::settings) fn select_trigger(
    key: &str,
    open: bool,
    label: &str,
    shown: String,
    help: String,
    p: &Palette,
) -> El {
    let compact = compact_viewport();
    row()
        .key(key.to_owned())
        .role("button")
        .label(label.to_owned())
        .description(help)
        .expanded(open)
        .focusable(true)
        .press_on_return()
        .no_focus_ring()
        .focus_ring(3.0, 0.0, p.ring.alpha(0.24))
        .h(if compact { 32.0 } else { 28.0 })
        .px(9.0)
        .gap(6.0)
        .center_y()
        .radius(8.0)
        .border(1.0, p.input)
        .border_layout()
        .fill(if p.dark {
            p.input.alpha(p.input.a * 0.32)
        } else {
            p.bg
        })
        .child(
            text(shown)
                .font(select_text(compact))
                .color(p.fg)
                .grow(1.0)
                .min_w(0.0)
                .truncate(),
        )
        .child(
            icon(&theme::CHEVRON_DOWN, 14.0)
                .color(p.muted.alpha(0.7))
                .mr(-4.0)
                .a11y_hidden(),
        )
}

/// `SelectPopup align="end"` under its trigger (`sideOffset` 4, at least the trigger's width,
/// `p-1 rounded-lg dropdown-glass`) with `SelectItem`s (`min-h-7 px-2 py-1 rounded-sm`).
pub fn options(s: &Shell, menu: Menu, p: &Palette) -> El {
    let prefs = &s.appearance.prefs;
    let items: Vec<(String, String, bool)> = match menu {
        Menu::ChatWidth => ChatWidth::ALL
            .iter()
            .map(|w| {
                let title = if *w == ChatWidth::Comfortable {
                    "Comfortable (default)".to_owned()
                } else {
                    w.label().to_owned()
                };
                (w.id().to_owned(), title, *w == prefs.chat_width)
            })
            .collect(),
        Menu::Size(font) => {
            let (range, now) = match font {
                Font::Sans => (INTERFACE_SIZES, prefs.size_interface),
                Font::Code => (CODE_SIZES, prefs.size_code),
            };
            range
                .map(|px| (px.to_string(), format!("{px} px"), px == now))
                .collect()
        }
    };
    let label = match menu {
        Menu::ChatWidth => "Chat width",
        Menu::Size(Font::Sans) => "Interface font size",
        Menu::Size(Font::Code) => "Code font size",
    };
    let mut list = listbox(menu.key(), label, 160.0, p)
        .modal_tx(true, |s: &mut Shell, tx: &mut Tx| s.close_menu_of(tx));
    for (value, title, chosen) in items {
        let pick = value.clone();
        let effect = match menu {
            Menu::ChatWidth => "chat width",
            Menu::Size(Font::Sans) => "interface text size",
            Menu::Size(Font::Code) => "text size of code blocks and tool output",
        };
        let help = format!("Sets the {effect} to {title}. Saved on this device.");
        let option = option(&format!("{}-option:{value}", menu.key()), title, chosen, p)
            .description(help)
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                s.update_prefs(|prefs| match menu {
                    Menu::ChatWidth => {
                        if let Some(w) = ChatWidth::ALL.into_iter().find(|w| w.id() == pick) {
                            prefs.chat_width = w;
                        }
                    }
                    Menu::Size(font) => {
                        if let Ok(px) = pick.parse::<u8>() {
                            match font {
                                Font::Sans if INTERFACE_SIZES.contains(&px) => {
                                    prefs.size_interface = px
                                }
                                Font::Code if CODE_SIZES.contains(&px) => prefs.size_code = px,
                                _ => {}
                            }
                        }
                    }
                });
                s.close_menu_of(tx);
            });
        list = list.child(option);
    }
    list
}

/// `SelectPopup align="end"` under the trigger keyed `anchor` (`sideOffset` 4, at least the
/// actual anchor width, `p-1 rounded-lg dropdown-glass`). The caller gives its close.
pub(in crate::settings) fn listbox(anchor: &str, label: &str, fallback_w: f32, p: &Palette) -> El {
    let min_w = rune::memo::layout_with(anchor, |rect| rect[2]).unwrap_or(fallback_w);
    col()
        .key(format!("{anchor}-options"))
        .role("listbox")
        .label(label.to_owned())
        .anchored(anchor, rune::Side::Bottom, rune::Align::End, 4.0)
        .anchored_round()
        .min_w(min_w)
        .padding(4.0)
        .radius(8.0)
        .backdrop_blur(BackdropBlur::new(12.0).saturate(1.14))
        .fill(p.popover)
        .border(1.0, p.popover_border)
        .border_layout()
        .box_shadow(Shadow {
            x: 0.0,
            y: if p.dark { 18.0 } else { 16.0 },
            blur: if p.dark { 44.0 } else { 40.0 },
            spread: -18.0,
            color: rune::Color::BLACK.alpha(if p.dark { 0.8 } else { 0.55 }),
            inset: false,
        })
}

/// A `SelectItem` (`min-h-7 px-2 py-1 rounded-sm`) keyed `key`; the caller gives its press.
pub(in crate::settings) fn option(key: &str, title: String, chosen: bool, p: &Palette) -> El {
    let compact = compact_viewport();
    let option = row()
        .key(key.to_owned())
        .role("option")
        .label(title.clone())
        .checked(chosen)
        .focusable(true)
        .no_focus_ring()
        .focus_fill(p.accent)
        .hover_fill(p.accent)
        .min_h(if compact { 32.0 } else { 28.0 })
        .px(8.0)
        .py(4.0)
        .center_y()
        .radius(4.0)
        .child(text(title).font(select_text(compact)).color(p.fg).grow(1.0));
    if chosen {
        // `data-selected:bg-foreground/[0.08]`.
        option.fill(p.fg.alpha(0.08)).autofocus()
    } else {
        option
    }
}

/// Interface: Chat width.
fn interface(page: &Page, prefs: &Prefs, p: &Palette) -> El {
    let d = Prefs::default();
    let width = prefs.chat_width;
    let reset = (width != d.chat_width).then(|| {
        reset(
            "appearance-chat-width-reset",
            "Reset chat width to default",
            "chat width back to Comfortable.",
            p,
        )
        .on_press(|s: &mut Shell, _: &mut Tx| {
            s.update_prefs(|prefs| prefs.chat_width = ChatWidth::Comfortable)
        })
    });
    let control = trigger(
        Menu::ChatWidth,
        page.menu == Some(Menu::ChatWidth),
        "Chat width",
        width.label().to_owned(),
        format!(
            "How wide messages and the composer grow on large screens; now {}. Opens its options.",
            width.label()
        ),
        p,
    );
    group(
        "appearance-interface",
        "Interface",
        "",
        vec![setting_row_responsive(
            "appearance-chat-width-row".into(),
            "Chat width",
            "Set how wide messages and the composer can grow on large screens.",
            None,
            // The renderer's wrapper is `w-full sm:w-40`.
            |layout| {
                if layout.compact {
                    control.w_full().min_w(0.0)
                } else {
                    control.w(160.0)
                }
            },
            reset,
            p,
        )],
        p,
    )
}

/// Typography: the interface and monospace fonts, then Advanced.
fn typography(page: &Page, prefs: &Prefs, p: &Palette) -> El {
    let mut rows = vec![
        font_row(page, prefs, Font::Sans, p),
        font_row(page, prefs, Font::Code, p),
    ];
    // The rule is the `Collapsible`'s, outside the trigger's `min-h-10`.
    rows.push(col().child(advanced(page.advanced, p)));
    if page.advanced {
        rows.push(smoothing(prefs, p));
    }
    group("appearance-typography", "Typography", "", rows, p)
}

/// `AdvancedSettings`' trigger (`min-h-10 px-4 gap-1.5 text-xs font-medium`, a turning chevron).
fn advanced(open: bool, p: &Palette) -> El {
    row()
        .key("appearance-advanced")
        .role("button")
        .label("Advanced")
        .description("Shows or hides the advanced typography settings: font smoothing.")
        .expanded(open)
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .on_press(|s: &mut Shell, _: &mut Tx| {
            if let Some(crate::settings::State {
                page: crate::settings::Page::Appearance(page),
                ..
            }) = &mut s.settings
            {
                page.advanced = !page.advanced;
            }
        })
        .min_h(40.0)
        .px(16.0)
        .gap(6.0)
        .center_y()
        .child(
            icon(&theme::CHEVRON_RIGHT, 14.0)
                .color(p.muted)
                .rotate(if open {
                    std::f32::consts::FRAC_PI_2
                } else {
                    0.0
                })
                .a11y_hidden(),
        )
        .child(
            text("Advanced")
                .font(XS_MEDIUM)
                .color(p.muted)
                .a11y_hidden(),
        )
}

/// Font smoothing: `Switch` (`h-6 w-10.5 p-0.5 rounded-full`, a `size-5` thumb).
fn smoothing(prefs: &Prefs, p: &Palette) -> El {
    let on = prefs.smoothing;
    let reset = (on != Prefs::default().smoothing).then(|| {
        reset(
            "appearance-font-smoothing-reset",
            "Reset font smoothing to default",
            "thinner grayscale smoothing, on.",
            p,
        )
        .on_press(|s: &mut Shell, _: &mut Tx| s.update_prefs(|prefs| prefs.smoothing = true))
    });
    let switch = switch(
        "appearance-font-smoothing",
        "Font smoothing",
        "On: thinner grayscale text smoothing. Off: the macOS default. Applies to this window at once and is saved on this device.",
        on,
        p,
    )
    .on_press(|s: &mut Shell, _: &mut Tx| s.update_prefs(|prefs| prefs.smoothing = !prefs.smoothing));
    setting_row(
        "appearance-font-smoothing-row".into(),
        "Font smoothing",
        "Use thinner grayscale text smoothing instead of the macOS default.",
        None,
        switch,
        reset,
        p,
    )
}

/// `FontFamilySettingsRow`: the typed family (`w-44`) beside its size, the refusal under them.
fn font_row(page: &Page, prefs: &Prefs, font: Font, p: &Palette) -> El {
    let d = Prefs::default();
    let (title, description, value, size, default_size, reset_label, size_label) = match font {
        Font::Sans => (
            "Interface font",
            "Everything outside code blocks.",
            &prefs.font_sans,
            prefs.size_interface,
            d.size_interface,
            "Reset interface font to default",
            "Interface font size",
        ),
        Font::Code => (
            "Monospace font",
            "Code blocks, tool calls and transcripts.",
            &prefs.font_code,
            prefs.size_code,
            d.size_code,
            "Reset monospace font to default",
            "Code font size",
        ),
    };
    let fallback = default_label(font.monospace());
    let field = page.field(font);
    let refusal = device_probes(|probes| field.refusal(value, font.monospace(), probes));
    let id = font.id();
    let problem_key = format!("appearance-{id}-problem");
    let current = if value.trim().is_empty() {
        format!("the default font ({fallback})")
    } else {
        value.trim().to_owned()
    };
    let help = match font {
        Font::Sans => "The interface font: a family installed on this Mac, or a list of them separated by commas. Applied 400 ms after typing stops; Return or leaving the field applies it, and an empty field uses the default.".to_owned(),
        Font::Code => "The monospace font for code: a monospaced family installed on this Mac, or a list of them separated by commas. Applied 400 ms after typing stops; Return or leaving the field applies it, and an empty field uses the default.".to_owned(),
    };
    // `leading-7.5 sm:leading-6.5`: the line fills the input inside its 1pt border.
    let compact = compact_viewport();
    let family = text_input(
        &field.edit,
        select_text(compact).lh(if compact { 30.0 } else { 26.0 }),
    )
    .key(family_key(font))
    .label(format!("{title} family"))
    .description(format!("{help} Now: {current}."))
    .placeholder(fallback, p.muted)
    .max_len(FONT_FAMILY_MAX)
    .on_edit(
        move |s: &mut Shell| match s.settings.as_mut().map(|st| &mut st.page) {
            Some(crate::settings::Page::Appearance(page)) => match font {
                Font::Sans => &mut page.sans.edit,
                Font::Code => &mut page.code.edit,
            },
            _ => unreachable!("the field shows only on the Appearance page"),
        },
    )
    .on_focus_change(move |s: &mut Shell, on: bool, _: &mut Tx| {
        if !on {
            s.flush_font(font);
        }
    })
    .on_submit(move |s: &mut Shell, _: &mut Tx| s.flush_font(font));
    let menu = Menu::Size(font);
    let size_help = match font {
        Font::Sans => format!(
            "The interface's text size, {size} px now; everything scales with it. Opens its options."
        ),
        Font::Code => format!(
            "The text size of code blocks and tool output, {size} px now. Opens its options."
        ),
    };
    let size_select = trigger(
        menu,
        page.menu == Some(menu),
        size_label,
        format!("{size} px"),
        size_help,
        p,
    );
    let invalid = refusal.is_some();
    let reset = (!value.is_empty() || size != default_size).then(|| {
        reset(
            &format!("appearance-{id}-reset"),
            reset_label,
            &format!(
                "{} family and size back to {fallback} at {default_size} px.",
                title.to_lowercase()
            ),
            p,
        )
        .on_press(move |s: &mut Shell, _: &mut Tx| s.reset_font(font))
    });
    let status = refusal.map(|refusal| {
        text(format!("Not applied: {refusal} Still using {current}."))
            .key(problem_key)
            .role("status")
            .live_region(LiveRegion::Polite)
            .wrap()
            .font(XS)
            .color(p.error_fg)
    });
    setting_row_responsive(
        format!("appearance-{id}-row"),
        title,
        description,
        status,
        |layout| {
            // `min-w-36` is the select's default (144pt); the row container overrides it
            // to `min-w-40` only at the horizontal breakpoint. Below `sm`, the family
            // input grows within the entire control row and the pair may wrap.
            let select_w = if layout.stacked { 144.0 } else { 160.0 };
            let height = if layout.compact { 32.0 } else { 28.0 };
            let mut fields = row().gap(8.0).center_y();
            let mut family = input(family, 176.0, height, invalid, p);
            if layout.compact {
                fields = fields.w_full().min_w(0.0).flex_wrap();
                family = family.w(144.0).min_w(144.0).grow(1.0);
            }
            fields.child(family).child(size_select.w(select_w))
        },
        reset,
        p,
    )
}
