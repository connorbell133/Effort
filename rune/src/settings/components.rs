//! Pure Settings presentation components, shared by the independently owned Settings pages.
//! The caller supplies exact control identity, title/help, state and action-bearing children.
//! Mirrors the renderer's SettingsSection, SettingsGroup, SettingsRow and shared field/control
//! primitives without owning page state or dispatching actions.

use rune::{El, LiveRegion, Shadow, col, el, row, text};

use crate::theme::{Palette, SM, SM_MEDIUM, XS, XS_MEDIUM};

/// `text-base font-semibold` section titles.
pub(crate) const BASE_SEMIBOLD: rune::tok::TextStyle =
    rune::tok::TextStyle::new(16.0, 600.0).lh(24.0);

/// Tailwind `sm`: controls use the larger touch-friendly geometry below this viewport width.
pub(super) fn compact_viewport() -> bool {
    rune::memo::window_width().is_some_and(|width| width < 640.0)
}
/// `SettingsSection`: the title with its action, then the description.
pub(super) fn section(
    key: String,
    title: &str,
    description: &str,
    action: Option<El>,
    p: &Palette,
) -> El {
    let description = (!description.is_empty())
        .then(|| text(description.to_owned()).wrap().font(XS).color(p.muted));
    section_with(key, title, description, action, p)
}

/// [`section`] with a description of its own making.
pub(super) fn section_with(
    key: String,
    title: &str,
    description: Option<El>,
    action: Option<El>,
    p: &Palette,
) -> El {
    col()
        .key(key)
        .role("group")
        .label(title.to_owned())
        .gap(10.0)
        .child(
            col()
                .px(if compact_viewport() { 12.0 } else { 16.0 })
                .gap(4.0)
                .child(
                    row()
                        .min_h(28.0)
                        .gap(16.0)
                        .center_y()
                        .child(
                            text(title.to_owned())
                                .role("heading")
                                .font(BASE_SEMIBOLD)
                                .color(p.fg)
                                .grow(1.0),
                        )
                        .children(action),
                )
                .children(description),
        )
}

/// A row's status line under its control.
pub(super) fn line(key: String, role: &'static str, words: String, color: rune::Color) -> El {
    text(words)
        .key(key)
        .role(role)
        .live_region(LiveRegion::Polite)
        .wrap()
        .font(XS)
        .color(color)
        .px(16.0)
        .pb(8.0)
}

/// `Input`: a rounded field with the input border, red while its value is refused.
pub(super) fn input(field: El, w: f32, h: f32, invalid: bool, p: &Palette) -> El {
    // An `<input>`: one line, centred in the field.
    field
        .single_line()
        .no_focus_ring()
        .w(w)
        .h(h)
        .px(9.0)
        .radius(8.0)
        .border(
            1.0,
            if invalid {
                p.destructive.alpha(0.36)
            } else {
                p.input
            },
        )
        .border_layout()
        .focus_ring(3.0, 0.0, p.ring.alpha(0.24))
        .fill(if p.dark {
            p.input.alpha(p.input.a * 0.32)
        } else {
            p.bg
        })
        .color(p.fg)
}

/// `SettingsSection` around a [`card`].
pub(crate) fn group(key: &str, title: &str, description: &str, rows: Vec<El>, p: &Palette) -> El {
    section(key.to_owned(), title, description, None, p).child(card(key, rows, p))
}

/// `SettingsGroup` (`rounded-xl border border-border/60 bg-card/40 shadow-xs/5`), its rows ruled
/// apart (`border-border/50`) and keyed `{key}-group`.
pub(super) fn card(key: &str, rows: Vec<El>, p: &Palette) -> El {
    let mut card = col()
        .key(format!("{key}-group"))
        .radius(12.0)
        .border(1.0, p.border.alpha(0.6))
        .border_layout()
        .fill(p.card.alpha(p.card.a * 0.4))
        .box_shadow(Shadow {
            x: 0.0,
            y: 1.0,
            blur: 2.0,
            spread: 0.0,
            color: rune::Color::BLACK.alpha(0.05),
            inset: false,
        });
    for (i, r) in rows.into_iter().enumerate() {
        card = card.child(rule(i > 0, r, p));
    }
    card
}

/// `*:not-first:border-t *:not-first:border-border/50`.
fn rule(ruled: bool, el: El, p: &Palette) -> El {
    if ruled {
        el.border_sides([1.0, 0.0, 0.0, 0.0], p.border.alpha(0.5))
            .border_layout()
    } else {
        el
    }
}

/// `Switch` (`h-6 w-10.5 p-0.5 rounded-full`, a `size-5` thumb), on or off. The caller adds
/// its press, or `.disabled(true)` (`data-disabled:opacity-64`) when it cannot be changed.
pub(super) fn switch(key: &str, label: &str, description: &str, on: bool, p: &Palette) -> El {
    let thumb = el()
        .size(20.0, 20.0)
        .radius(10.0)
        .box_shadow(Shadow {
            x: 0.0,
            y: 1.0,
            blur: 3.0,
            spread: 0.0,
            color: rune::Color::BLACK.alpha(0.05),
            inset: false,
        })
        .fill(if !on && p.dark { p.muted } else { p.bg });
    row()
        .key(key.to_owned())
        .role("switch")
        .label(label.to_owned())
        .description(description.to_owned())
        .checked(on)
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .size(42.0, 24.0)
        .padding(2.0)
        .radius(12.0)
        .center_y()
        .fill(if on { p.fg } else { p.input })
        .child(thumb.ml(if on { 18.0 } else { 0.0 }))
}

/// `SettingsRow` (`px-4 py-3`, `gap-8` beside its control): the title with its reset, the
/// description (`max-w-2xl text-xs leading-normal`) and a status (`pt-0.5`) on the left.
pub(super) fn setting_row(
    key: String,
    title: &str,
    description: &str,
    status: Option<El>,
    control: El,
    reset: Option<El>,
    p: &Palette,
) -> El {
    setting_row_responsive(key, title, description, status, |_| control, reset, p)
}

/// The row's container query, independent of the viewport's compact input styles.
pub(super) struct SettingRowLayout {
    pub stacked: bool,
    pub compact: bool,
}

/// Settings controls whose own CSS responds to the same container query as the row.
pub(super) fn setting_row_responsive(
    key: String,
    title: &str,
    description: &str,
    status: Option<El>,
    control: impl FnOnce(SettingRowLayout) -> El,
    reset: Option<El>,
    p: &Palette,
) -> El {
    let description = (!description.is_empty()).then(|| {
        text(description.to_owned())
            .wrap()
            .max_w(672.0)
            .font(XS.lh(18.0))
            .color(p.muted)
    });
    setting_row_with_control(key, title, description, status, control, reset, p)
}

/// [`setting_row`] with a description of its own making.
pub(super) fn setting_row_with(
    key: String,
    title: &str,
    description: Option<El>,
    status: Option<El>,
    control: El,
    reset: Option<El>,
    p: &Palette,
) -> El {
    setting_row_with_control(key, title, description, status, |_| control, reset, p)
}

fn setting_row_with_control(
    key: String,
    title: &str,
    description: Option<El>,
    status: Option<El>,
    control: impl FnOnce(SettingRowLayout) -> El,
    reset: Option<El>,
    p: &Palette,
) -> El {
    let mut left = col().grow(1.0).min_w(0.0).gap(4.0).child(
        row()
            .min_h(20.0)
            .gap(6.0)
            .center_y()
            .child(text(title.to_owned()).font(SM_MEDIUM).color(p.fg))
            // `inline-flex h-5 w-5`, the reset button centred in it.
            .children(reset.map(|r| row().size(20.0, 20.0).center().child(r))),
    );
    left = left.children(description);
    if let Some(status) = status {
        left = left.child(row().pt(2.0).child(status));
    }
    // SettingsRow is itself a CSS size-query container. Its content is 32rem wide
    // before the horizontal layout applies, after the row's 12/16pt side padding.
    // Read the actual laid-out row rather than estimating from the window or a page.
    // The layout read settles on the first commit and reflows only at the breakpoint.
    let compact = compact_viewport();
    let padding = if compact { 12.0 } else { 16.0 };
    let stacked =
        rune::memo::layout_with(&key, move |rect| rect[2] - 2.0 * padding < 512.0).unwrap_or(false);
    let control = row()
        .gap(8.0)
        .center_y()
        .child(control(SettingRowLayout { stacked, compact }));
    let fields = if stacked {
        col()
            .gap(12.0)
            .child(left.w_full())
            .child(control.w_full().min_w(0.0))
    } else {
        row()
            .gap(32.0)
            .center_y()
            .child(left)
            .child(control.shrink())
    };
    col()
        .key(key)
        .child(fields.px(padding).py(12.0).radius(12.0))
}

/// `Button size="xs" variant="outline"`.
pub(super) fn button(key: String, label: &str, description: String, p: &Palette) -> El {
    row()
        .key(key)
        .role("button")
        .label(label.to_owned())
        .description(description)
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .h(24.0)
        .px(7.0)
        .center_y()
        .radius(8.0)
        .border(1.0, p.input)
        .border_layout()
        .hover_fill(p.accent)
        .child(text(label.to_owned()).font(XS_MEDIUM).color(p.fg))
}

pub(super) fn note(key: &str, line: &str, p: &Palette) -> El {
    text(line.to_owned())
        .key(key.to_owned())
        .role("status")
        .wrap()
        .font(SM)
        .color(p.muted)
        .px(16.0)
}

pub(super) fn alert(key: &str, line: &str, p: &Palette) -> El {
    text(line.to_owned())
        .key(key.to_owned())
        .role("alert")
        .wrap()
        .font(SM)
        .color(p.error_fg)
        .px(16.0)
}

#[cfg(test)]
mod responsive_tests {
    use super::*;
    use rune::{Cx, Env, Key, KeyEvent, Runtime, Tx, a11y::Action};

    struct Fixture {
        width: f32,
        presses: usize,
    }

    fn view(state: &Fixture, _: &mut Cx<Fixture>) -> El {
        let p = Palette::new(false);
        // The existing SettingsRow API with its static title and independently keyed control.
        col().w_full().child(
            col().w(state.width).child(setting_row_with(
                "responsive-settings-row".into(),
                "Named effort",
                Some(
                    text("Recorded worker history")
                        .font(XS.lh(18.0))
                        .color(p.muted)
                        .wrap(),
                ),
                None,
                button(
                    "responsive-control".into(),
                    "Dashboard",
                    "Open this recorded dashboard.".into(),
                    &p,
                )
                .press_on_return()
                .w(80.0)
                .on_press(|s: &mut Fixture, _: &mut Tx| s.presses += 1),
                None,
                &p,
            )),
        )
    }

    fn rect(rt: &Runtime<Fixture>, key: &str) -> [f32; 4] {
        let matches: Vec<_> = rt
            .elements()
            .into_iter()
            .filter(|e| e.key.as_deref() == Some(key))
            .collect();
        assert_eq!(matches.len(), 1, "{key}");
        matches[0].rect
    }

    fn settle(rt: &mut Runtime<Fixture>) {
        // The public inspect rect is the presented animation. Advance the simulated frames
        // after a width change to measure the final layout without changing focused control keys.
        for _ in 0..60 {
            rt.frame(1.0 / 60.0);
        }
    }

    #[test]
    fn settings_row_reflows_at_its_content_width_and_preserves_control_across_resize() {
        let mut rt = Runtime::new(
            Fixture {
                width: 544.0,
                presses: 0,
            },
            view,
            (1280.0, 800.0),
            Env::new(false, 1.0),
        );
        rt.frame(0.0);
        let row = rect(&rt, "responsive-settings-row");
        let control = rect(&rt, "responsive-control");
        assert_eq!(row[2..], [544.0, 66.0]);
        assert_eq!(
            [
                row[0] + row[2] - control[0] - control[2],
                control[1] - row[1],
                control[2],
                control[3]
            ],
            [16.0, 21.0, 80.0, 24.0]
        );
        assert!(rt.accessibility_action("responsive-control", Action::Focus, None));
        rt.frame(0.0);
        // The viewport is still wide. One point less inner row width is below @min-[32rem].
        rt.update(|s, _| s.width = 543.0);
        settle(&mut rt);
        let narrow = rect(&rt, "responsive-settings-row");
        let narrow_control = rect(&rt, "responsive-control");
        assert_eq!(narrow[2..], [543.0, 102.0]);
        assert_eq!(
            [
                narrow_control[0] - narrow[0],
                narrow_control[1] - narrow[1],
                narrow_control[2],
                narrow_control[3]
            ],
            [16.0, 66.0, 80.0, 24.0]
        );
        assert!(
            rt.elements()
                .iter()
                .any(|e| e.key.as_deref() == Some("responsive-control") && e.focused)
        );
        rt.key(KeyEvent {
            key: Key::Enter,
            mods: Default::default(),
        });
        rt.frame(0.0);
        rt.update(|s, _| {
            assert_eq!(s.presses, 1);
            s.width = 544.0;
        });
        settle(&mut rt);
        assert_eq!(rect(&rt, "responsive-settings-row"), row);
        assert_eq!(rect(&rt, "responsive-control"), control);
        // The renderer's compact viewport has 12pt side padding. Its exact same content threshold
        // moves to 536pt outer width, without conflating viewport width with row width.
        rt.set_viewport((639.0, 800.0), 1.0);
        rt.update(|s, _| s.width = 536.0);
        settle(&mut rt);
        let mobile_wide = rect(&rt, "responsive-settings-row");
        assert_eq!(mobile_wide[2..], [536.0, 66.0]);
        rt.update(|s, _| s.width = 535.0);
        settle(&mut rt);
        let mobile = rect(&rt, "responsive-settings-row");
        let mobile_control = rect(&rt, "responsive-control");
        assert_eq!(mobile[2..], [535.0, 102.0]);
        assert_eq!(
            [mobile_control[0] - mobile[0], mobile_control[1] - mobile[1]],
            [12.0, 66.0]
        );
    }
}
