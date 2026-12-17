//! `EffortSettingsPanel` in Rune: the plain header section with its `EffortPicker`, then one
//! `SettingsSection` per area of `SettingsRow`s, each with `SettingInheritance`'s button and
//! popover, its problem and its read-only value. Every row, value, button and layer is keyed by
//! purpose, the shown effort's host and ID ([`Target::key`]) and the config key, so a namesake
//! effort on another host never shares one.

use rune::{BackdropBlur, El, Shadow, Span, Tx, col, icon, rich, row, text};

use super::{LAYERS, PICKER, Page, areas, copy, label, missing_text, set_command, shown, source};
use crate::Shell;
use crate::engine::config::SettingRow;
use crate::model::Target;
use crate::settings::view::{alert, note, section_with, setting_row_with};
use crate::settings::{State, value_text};
use crate::theme::{self, Palette, SM, SM_MEDIUM, XS};

/// `SelectTrigger`'s `sm:w-48`.
const PICKER_W: f32 = 192.0;
/// The value chip's `max-w-72`.
const VALUE_MAX_W: f32 = 288.0;

/// A row's source button: purpose, host, effort and config key.
pub fn source_key(target: &Target, key: &str) -> String {
    target.key(&format!("source-{key}"))
}

/// The page under `SettingsPageContainer`'s `body`.
pub fn page(s: &Shell, state: &State, page: &Page, body: El, p: &Palette) -> El {
    let missing = page.missing.as_ref().map(|gone| {
        warning(
            "effort-settings-missing".into(),
            missing_text(gone, state.target.as_ref()),
            p,
        )
    });
    let Some(target) = &state.target else {
        return body.children(missing).child(note(
            "settings-empty",
            "No live effort to show settings for.",
            p,
        ));
    };
    let rows = match &state.rows {
        Some(Ok(rows)) => Some(rows),
        _ => None,
    };
    let problems = rows.map_or(0, |rows| {
        rows.iter()
            .filter(|r| shown(&r.key) && !r.problem.is_empty())
            .count()
    });
    let problems = (problems > 0).then(|| {
        let words = if problems == 1 {
            "1 setting has a problem.".to_owned()
        } else {
            format!("{problems} settings have problems.")
        };
        warning(target.key("effort-settings-problems"), words, p)
    });
    // `variant="plain"`: its group (`space-y-1`) is there, and spaced, even with nothing in it.
    let header = section_with(
        target.key("effort-settings"),
        "Effort execution settings",
        Some(description(target, p)),
        Some(picker(s, page, target, p)),
        p,
    )
    .child(col().gap(4.0).children(missing).children(problems));
    let body = body.child(header);
    match &state.rows {
        None if s.live.is_none() => body.child(note(
            "settings-offline",
            "This window shows the reference fixture, not an engine, so no settings are read.",
            p,
        )),
        None => body.child(note(&target.key("effort-settings-loading"), "Loading…", p)),
        Some(Err(message)) => body.child(alert(&target.key("effort-settings-error"), message, p)),
        Some(Ok(rows)) => body.children(areas(rows).into_iter().map(|(area, rows)| {
            crate::settings::appearance::view::group(
                &target.key(&format!("area-{area}")),
                area,
                rows.into_iter()
                    .map(|r| setting(s, target, r, page.source.as_deref() == Some(&r.key), p))
                    .collect(),
                p,
            )
        })),
    }
}

/// The section's description, the command to change a value set in `font-mono`.
fn description(target: &Target, p: &Palette) -> El {
    let lead = "Execution and lifecycle settings for the selected effort. Project profiles and context folders live on the project dashboard. These values are read-only here. To change one, run ";
    let command = set_command(&target.session);
    let at = lead.len()..lead.len() + command.len();
    rich(
        format!("{lead}{command}, using the key shown under its name."),
        vec![Span::new(at.start, at.end).mono()],
    )
    .font(XS)
    .color(p.muted)
}

/// A `text-xs text-destructive-foreground` line with its `size-3.5` triangle.
fn warning(key: String, words: String, p: &Palette) -> El {
    row()
        .px(16.0)
        .gap(6.0)
        .center_y()
        .child(
            icon(&theme::TRIANGLE_ALERT, 14.0)
                .color(p.error_fg)
                .a11y_hidden(),
        )
        .child(
            text(words)
                .key(key)
                .role("status")
                .wrap()
                .font(XS)
                .color(p.error_fg)
                .min_w(0.0),
        )
}

/// `EffortPicker`'s `SelectTrigger size="sm"` (`w-48 min-h-7 px-2.5 gap-1.5 rounded-lg`), the
/// shown effort in it.
fn picker(s: &Shell, page: &Page, shown: &Target, p: &Palette) -> El {
    let name = s.effort_name(shown);
    row()
        .key(PICKER)
        .role("button")
        .label("Effort")
        .description(format!(
            "Shows the settings of {name} ({}) on host {}. Opens the live efforts on every host; picking one reads its settings from its own host.",
            shown.session, shown.host
        ))
        .expanded(page.menu)
        .focusable(true)
        .no_focus_ring()
        .focus_ring(3.0, 0.0, p.ring.alpha(0.24))
        .on_press(|s: &mut Shell, _: &mut Tx| s.toggle_effort_picker())
        .w(PICKER_W)
        .h(28.0)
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
            text(name)
                .font(SM)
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

/// `SelectPopup align="end"` under the picker, as Appearance's selects draw theirs: one option
/// per live effort on every host, keyed by host and ID.
pub fn options(s: &Shell, state: &State, p: &Palette) -> El {
    let mut list = col()
        .key(format!("{PICKER}-options"))
        .role("listbox")
        .label("Effort")
        .anchored(PICKER, rune::Side::Bottom, rune::Align::End, 4.0)
        .anchored_round()
        .modal_tx(true, |s: &mut Shell, tx: &mut Tx| s.close_effort_picker(tx))
        .min_w(PICKER_W)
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
        });
    for target in s.efforts() {
        let chosen = state.target.as_ref() == Some(&target);
        let name = s.effort_name(&target);
        let shown = label(&name, &target.host);
        let mut option = row()
            .key(target.key("settings-effort-option"))
            .role("option")
            .label(shown.clone())
            .description(format!(
                "Show the settings of {name} ({}) on host {}.",
                target.session, target.host
            ))
            .checked(chosen)
            .focusable(true)
            .no_focus_ring()
            .focus_fill(p.accent)
            .hover_fill(p.accent)
            .min_h(28.0)
            .px(8.0)
            .py(4.0)
            .center_y()
            .radius(4.0)
            .child(text(shown).font(SM).color(p.fg).grow(1.0));
        if chosen {
            // `data-selected:bg-foreground/[0.08]`.
            option = option.fill(p.fg.alpha(0.08)).autofocus();
        }
        list = list.child(
            option.on_press(move |s: &mut Shell, tx: &mut Tx| s.pick_effort(target.clone(), tx)),
        );
    }
    list
}

/// `EffortSettingRow`: the label with its source marker, the description over the config key,
/// the problem, and the value.
fn setting(s: &Shell, target: &Target, r: &SettingRow, open: bool, p: &Palette) -> El {
    let (title, description) = copy(&r.key);
    let key = |purpose: &str| target.key(&format!("{purpose}-{}", r.key));
    let shown = value_text(&r.value);
    // `<span block>` then the `font-mono text-muted-foreground/72` key, in one `text-xs
    // leading-normal` paragraph.
    let lines = col()
        .max_w(672.0)
        .children(
            (!description.is_empty())
                .then(|| text(description).wrap().font(XS.lh(18.0)).color(p.muted)),
        )
        .child(
            text(r.key.clone())
                .key(key("key"))
                .wrap()
                .font(XS.lh(18.0).family(rune::tok::Family::Mono))
                .color(p.muted.alpha(p.muted.a * 0.72)),
        );
    // `SettingInheritance`'s `Button size="icon-micro" variant="ghost-muted"`.
    let marker = source(&r.source).map(|(layer, summary)| {
        let config_key = r.key.clone();
        let mut marker = row()
            .key(source_key(target, &r.key))
            .role("button")
            .label(format!("{summary}. Show where this value comes from"))
            .description(format!(
                "Opens where {title} ({}) of {} on host {} comes from: This project, This effort, Global (burst.json) and Built-in, with {layer} marked as the one in effect. Read-only; changes nothing.",
                r.key,
                s.effort_name(target),
                target.host
            ))
            .expanded(open)
            .focusable(true)
            .focus_ring(2.0, -2.0, p.ring)
            .hover_fill(p.accent)
            .on_press(move |s: &mut Shell, _: &mut Tx| s.toggle_source(&config_key))
            .size(24.0, 24.0)
            .center()
            .radius(4.0)
            .child(
                icon(&theme::LAYERS, 12.0)
                    .color(if r.source == "effort" { p.fg } else { p.muted })
                    .a11y_hidden(),
            );
        if open {
            marker = marker.fill(p.accent);
        } else if r.source == "built-in" {
            // `inheritanceMuted`: a default explains nothing new, so it waits for the row's hover
            // or focus (`hover_group` lights it for focus within the row too).
            marker = marker.group_opacity(0.0, 1.0);
        }
        marker
    });
    let problem = (!r.problem.is_empty()).then(|| {
        row()
            .gap(6.0)
            .child(
                icon(&theme::TRIANGLE_ALERT, 14.0)
                    .color(p.error_fg)
                    .mt(1.0)
                    .a11y_hidden(),
            )
            .child(
                text(r.problem.clone())
                    .key(key("problem"))
                    .wrap()
                    .font(XS)
                    .color(p.error_fg)
                    .min_w(0.0),
            )
    });
    setting_row_with(
        key("setting"),
        &title,
        Some(lines),
        problem,
        value(&title, &shown, &r.value, key("value"), p),
        marker,
        p,
    )
    .hover_group()
}

/// `SettingValue`: a disabled switch for a Boolean, a dash for nothing set, else the text in a
/// `bg-muted font-mono text-xs` chip that wraps at `max-w-72`.
fn value(title: &str, shown: &str, value: &serde_json::Value, key: String, p: &Palette) -> El {
    if let Some(on) = value.as_bool() {
        // `Switch` at `--thumb-size` 22 px, `data-disabled:opacity-64`, never focusable.
        let thumb = rune::el()
            .size(20.0, 20.0)
            .radius(10.0)
            .fill(if !on && p.dark { p.muted } else { p.bg })
            .ml(if on { 18.0 } else { 0.0 });
        return row()
            .key(key)
            .role("switch")
            .label(format!("{title} (read-only)"))
            .description(format!(
                "{title} is {}. Read-only here.",
                if on { "on" } else { "off" }
            ))
            .checked(on)
            .aria_disabled(true)
            .opacity(0.64)
            .size(42.0, 24.0)
            .padding(2.0)
            .radius(12.0)
            .center_y()
            .fill(if on { p.fg } else { p.input })
            .child(thumb);
    }
    if shown.is_empty() {
        return text("—")
            .key(key)
            .label(format!("{title} (read-only)"))
            .description(format!("{title} is not set."))
            .font(SM)
            .color(p.muted.alpha(p.muted.a * 0.6));
    }
    text(shown.to_owned())
        .key(key)
        .label(format!("{title} (read-only)"))
        .description(format!("{title}: {shown}"))
        // `break-words`.
        .wrap_anywhere()
        .max_w(VALUE_MAX_W)
        .font(XS.family(rune::tok::Family::Mono))
        .color(p.fg)
        .px(8.0)
        .py(4.0)
        .radius(6.0)
        .fill(p.muted_surface)
}

/// `SettingInheritance`'s `PopoverPopup align="start" width="md" padding="none"` under the open
/// row's button: every layer, nearest first, the effective one marked with the value and a check.
pub fn sources(s: &Shell, state: &State, key: &str, p: &Palette) -> Option<El> {
    let target = state.target.as_ref()?;
    let row_data = state.row(key)?;
    let (layer, _) = source(&row_data.source)?;
    let (title, _) = copy(key);
    let value = value_text(&row_data.value);
    let mut list = col()
        .role("list")
        .label(format!("Where {title} comes from"));
    for (id, name) in LAYERS {
        let effective = name == layer;
        let mut item = row()
            .key(target.key(&format!("source-layer-{key}-{id}")))
            .role("listitem")
            .label(if effective {
                format!("{name}: {value} (in effect)")
            } else {
                name.to_owned()
            })
            .px(8.0)
            .py(4.0)
            .gap(12.0)
            .center_y()
            .radius(6.0)
            .child(
                text(name)
                    .font(if effective { SM_MEDIUM } else { SM })
                    .color(if effective { p.fg } else { p.muted })
                    .grow(1.0)
                    .min_w(0.0)
                    .truncate()
                    .a11y_hidden(),
            );
        let mut end = row().gap(6.0).center_y();
        if effective {
            item = item.fill(p.fg.alpha(0.06));
            end = end
                .child(
                    text(value.clone())
                        .font(SM)
                        .color(p.fg)
                        .max_w(128.0)
                        .truncate()
                        .a11y_hidden(),
                )
                .child(icon(&theme::CHECK, 14.0).color(p.fg).a11y_hidden());
        } else {
            end = end.child(rune::el().size(14.0, 14.0));
        }
        list = list.child(item.child(end));
    }
    Some(
        col()
            .key(target.key(&format!("sources-{key}")))
            .role("dialog")
            .label(format!("Where {title} comes from"))
            .description(format!(
                "{title} of {} on host {}: {layer} is in effect. Escape or a press outside closes it.",
                s.effort_name(target),
                target.host
            ))
            .focusable(true)
            .no_focus_ring()
            .autofocus()
            .anchored(source_key(target, key), rune::Side::Bottom, rune::Align::Start, 4.0)
            .anchored_round()
            .modal_tx(true, |s: &mut Shell, tx: &mut Tx| s.close_source(tx))
            .w(320.0)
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
            // `px-3 py-2.5`.
            .child(col().px(12.0).py(10.0).child(list)),
    )
}
