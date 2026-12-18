//! Native composer command menu and the owner-projected model/effort popover.
use super::{Pick, effort_label};
use crate::{
    Shell,
    model::{Target, item_key},
    theme::{Palette, SM, SM_MEDIUM, XS},
    view::{harness_mark, harness_name},
};
use rune::{
    Align, BackdropBlur, El, Key, KeyEvent, LiveRegion, Mods, Shadow, Side, Tx, col, row, text,
    text_input,
};

fn popup(key: String, anchor: String, align: Align, p: &Palette) -> El {
    col()
        .key(key)
        .anchored(anchor, Side::Top, align, 4.0)
        .anchored_round()
        .radius(8.0)
        .backdrop_blur(BackdropBlur::new(12.0).saturate(1.14))
        .fill(p.popover)
        .border(1.0, p.popover_border)
        .border_layout()
        .box_shadow(Shadow {
            x: 0.0,
            y: 16.0,
            blur: 36.0,
            spread: -18.0,
            color: rune::Color::BLACK.alpha(if p.dark { 0.8 } else { 0.55 }),
            inset: false,
        })
}

pub fn command_menu(s: &Shell, target: &Target, to: &str, p: &Palette) -> Option<El> {
    let draft = s.drafts.get(target)?;
    let items = s.composer.matches(target, draft);
    if items.is_empty() {
        return None;
    }
    let active = s.composer.active(draft, &items);
    let key = target.key("composer-commands");
    let mut list = col().key(target.key("composer-command-list")).role("listbox")
        .label(format!("Commands for {to}"))
        .description("Arrow keys navigate; Return or Tab inserts the active command into the draft. Escape closes the menu.")
        .max_h(256.0).scroll(rune::ScrollSpec::default()).padding(4.0).gap(1.0);
    for (i, cmd) in items.into_iter().enumerate() {
        let id = cmd.typed();
        let target = target.clone();
        let option = row()
            .key(item_key("composer-command", &target, &id))
            .role("option")
            .label(id.clone())
            .description(format!(
                "{} command for {to}. {} Inserts the command into this draft.",
                cmd.source, cmd.description
            ))
            .checked(i == active)
            .focusable(true)
            .min_h(32.0)
            .px(8.0)
            .py(4.0)
            .gap(8.0)
            .radius(4.0)
            .center_y()
            .fill(if i == active {
                p.accent
            } else {
                rune::Color::TRANSPARENT
            })
            .hover_fill(p.accent)
            .focus_fill(p.accent)
            .child(text(id.clone()).font(SM_MEDIUM).color(p.fg).a11y_hidden())
            .child(
                text(cmd.description.clone())
                    .font(XS)
                    .color(p.muted)
                    .grow(1.0)
                    .min_w(0.0)
                    .truncate()
                    .a11y_hidden(),
            )
            .on_press(move |s: &mut Shell, tx: &mut Tx| s.pick_command(&target, &id, tx));
        list = list.child(option);
    }
    Some(
        popup(key, target.key("composer"), Align::Start, p)
            .w(360.0)
            .child(list),
    )
}

pub fn model_control(s: &Shell, target: &Target, to: &str, p: &Palette) -> El {
    let models = s.composer.available_models(target);
    let key = target.key("model");
    let label = models.map_or("Model", |m| m.label());
    let effort = models
        .and_then(|m| m.current_effort.as_deref())
        .map(effort_label);
    let harness = models.map(|m| m.harness.as_str());
    let available = models.is_some_and(|m| !m.models.is_empty() || !m.efforts.is_empty() || m.fast);
    let help = if available {
        format!("Choose the model or effort for {to}. The existing draft and files stay unchanged.")
    } else {
        format!(
            "Model and effort options for {to}. The owner has not provided available choices; open for status."
        )
    };
    let mut trigger = row()
        .key(key.clone())
        .role("button")
        .label(format!(
            "Model: {}{}{}",
            harness
                .map(|h| format!("{} · ", harness_name(h)))
                .unwrap_or_default(),
            label,
            effort
                .as_ref()
                .map(|e| format!(" · {e}"))
                .unwrap_or_default()
        ))
        .description(help)
        .expanded(s.composer.picker)
        .controls(target.key("composer-model-picker"))
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .hover_fill(p.accent)
        .h(28.0)
        .px(9.0)
        .mr(8.0)
        .gap(6.0)
        .radius(8.0)
        .center_y()
        .min_w(0.0)
        .shrink();
    if let Some(harness) = harness {
        trigger = trigger.child(harness_mark(harness, 14.0, p).a11y_hidden());
    }
    trigger = trigger.child(
        text(label.to_owned())
            .font(SM_MEDIUM)
            .color(p.fg.alpha(0.8))
            .truncate()
            .a11y_hidden(),
    );
    if let Some(effort) = effort {
        trigger = trigger.child(
            text(format!("· {effort}"))
                .font(SM)
                .color(p.muted)
                .a11y_hidden(),
        );
    }
    let show = target.clone();
    trigger = trigger.on_press(move |s: &mut Shell, tx: &mut Tx| {
        if s.nav.open_target() != Some(&show) {
            return;
        }
        s.composer.picker = !s.composer.picker;
        s.composer.filter.clear();
        if s.composer.picker {
            tx.focus_when_shown(show.key("composer-model-search"), false);
        }
    });
    row()
        .min_w(0.0)
        .shrink()
        .child(trigger)
        .children(s.composer.picker.then(|| picker(s, target, to, p)))
}

fn status(label: String, target: &Target, p: &Palette) -> El {
    row()
        .key(target.key("composer-model-status"))
        .role("status")
        .label(label.clone())
        .live_region(LiveRegion::Polite)
        .padding(8.0)
        .child(text(label).font(XS).color(p.muted).wrap().a11y_hidden())
}

fn picker(s: &Shell, target: &Target, to: &str, p: &Palette) -> El {
    let close = target.clone();
    let mut popup = popup(
        target.key("composer-model-picker"),
        target.key("model"),
        Align::End,
        p,
    )
    .role("dialog")
    .label(format!("Model and effort for {to}"))
    .description(
        "Choose from the selected worker's owner-reported options. Escape closes this picker.",
    )
    .modal_tx(true, move |s: &mut Shell, tx: &mut Tx| {
        s.composer.picker = false;
        tx.focus(close.key("model"), false);
    })
    .w(496.0)
    .max_h(370.0);
    let models = s.composer.available_models(target);
    let Some(models) = models else {
        let message = match &s.composer.models {
            Some(Ok(None)) => "This worker has no model or effort picker.",
            Some(Err(_)) => "The owner could not provide model and effort options.",
            None if s.composer.is_for(target) => "Reading this worker's models…",
            _ => "Model and effort discovery is unavailable on this host.",
        };
        let close = target.clone();
        return popup.child(status(message.into(), target, p)).child(
            row()
                .key(target.key("composer-model-close"))
                .role("button")
                .label("Close model picker")
                .description(format!(
                    "Closes model and effort choices for {to}. The draft is kept."
                ))
                .focusable(true)
                .autofocus()
                .padding(8.0)
                .child(text("Close").font(SM).color(p.fg))
                .on_press(move |s: &mut Shell, tx: &mut Tx| {
                    s.composer.picker = false;
                    tx.focus(close.key("model"), false);
                }),
        );
    };
    let blocked = s.choice_blocked(target);
    let search = target.key("composer-model-search");
    let models_key = target.key("composer-model-options");
    let effort_key = target.key("composer-effort-options");
    let model_focus = models_key.clone();
    let model_search_effort = effort_key.clone();
    let filter = text_input(&s.composer.filter, SM).key(search.clone()).label("Search models")
        .description(format!("Filter the models offered for {to}. Down moves to model options; Right moves to effort options."))
        .placeholder("Search models…", p.muted).single_line().on_edit(|s: &mut Shell| &mut s.composer.filter).autofocus().h(32.0).padding(6.0).color(p.fg)
        .on_key_preview(move |_: &mut Shell, ev: &KeyEvent, tx: &mut Tx| {
            if ev.mods != Mods::default() { return false; }
            match ev.key { Key::Down => tx.focus_next_in(&model_focus, true), Key::Right => tx.focus_next_in(&model_search_effort, true), _ => return false }
            true
        });
    let query = s.composer.filter.text.trim().to_lowercase();
    let current = models.current().map(|m| m.id.as_str());
    let mut list = col()
        .key(models_key.clone())
        .role("listbox")
        .label(format!("Models for {to}"))
        .grow(1.0)
        .min_h(0.0)
        .scroll(rune::ScrollSpec::default())
        .padding(4.0);
    let mut visible = 0;
    for model in &models.models {
        if !query.is_empty()
            && !format!("{} {} {}", model.label, model.id, model.description)
                .to_lowercase()
                .contains(&query)
        {
            continue;
        }
        visible += 1;
        let pick = Pick::Model(model.id.clone());
        let reason = blocked.as_deref().or_else(|| {
            models
                .line(&pick)
                .is_none()
                .then_some("This model cannot be set with the supported command.")
        });
        list = list.child(option(target, "composer-model-option", &model.id, &model.label, &format!("Model {} ({}) for {to}. {} The change sends a scoped model command; its selected state follows the owner.", model.label, model.id, model.description), current == Some(&model.id), reason, pick, p));
    }
    if visible == 0 {
        list = list.child(
            text(if models.models.is_empty() {
                "No models offered"
            } else {
                "No matching models"
            })
            .font(XS)
            .color(p.muted)
            .padding(8.0)
            .wrap(),
        );
    }
    let group = effort_key.clone();
    let left = search.clone();
    let mut efforts = col()
        .key(effort_key.clone())
        .role("radiogroup")
        .label(format!("Effort for {to}"))
        .w(176.0)
        .min_h(0.0)
        .scroll(rune::ScrollSpec::default())
        .padding(8.0)
        .fill(p.muted.alpha(0.05))
        .child(text("Effort").font(SM).color(p.muted).padding(4.0))
        .on_key_preview(move |_: &mut Shell, event: &KeyEvent, tx: &mut Tx| {
            if event.mods != Mods::default() {
                return false;
            }
            match event.key {
                Key::Up => tx.focus_previous_in(&group, true),
                Key::Down => tx.focus_next_in(&group, true),
                Key::Left => tx.focus(&left, false),
                _ => return false,
            }
            true
        });
    let waiting = s.effort_blocked(target);
    for level in &models.efforts {
        let pick = Pick::Effort(level.clone());
        let reason = blocked.as_deref().or_else(|| waiting.then_some("Waiting for the owner to report the newly chosen model.")).or_else(|| models.line(&pick).is_none().then_some("This effort level cannot be set until the owner reports a supported current model and command."));
        efforts = efforts.child(option(
            target,
            "composer-effort-option",
            level,
            &effort_label(level),
            &format!(
                "Set reasoning effort to {} for {to}. The draft remains unchanged.",
                effort_label(level)
            ),
            models.current_effort.as_ref() == Some(level),
            reason,
            pick,
            p,
        ));
    }
    if models.efforts.is_empty() {
        efforts = efforts.child(
            text("No effort levels offered")
                .font(XS)
                .color(p.muted)
                .wrap(),
        );
    }
    if models.fast {
        for (mode, fast) in [("Standard", false), ("Fast", true)] {
            efforts = efforts.child(option(
                target,
                "composer-fast-option",
                mode,
                mode,
                &format!("Set {mode} mode for {to}."),
                models.current_fast == Some(fast),
                blocked.as_deref(),
                Pick::Fast(fast),
                p,
            ));
        }
    }
    let group = models_key.clone();
    let right = effort_key.clone();
    list = list.on_key_preview(move |_: &mut Shell, event: &KeyEvent, tx: &mut Tx| {
        if event.mods != Mods::default() {
            return false;
        }
        match event.key {
            Key::Up => tx.focus_previous_in(&group, true),
            Key::Down => tx.focus_next_in(&group, true),
            Key::Right => tx.focus_next_in(&right, true),
            _ => return false,
        }
        true
    });
    popup = popup.child(
        row()
            .h(346.0)
            .min_h(0.0)
            .child(
                col()
                    .w(320.0)
                    .min_h(0.0)
                    .child(row().padding(8.0).child(filter))
                    .child(list),
            )
            .child(efforts),
    );
    if let Some(reason) = blocked {
        popup = popup.child(status(reason, target, p));
    } else if s.waiting_for_model(target) {
        popup = popup.child(status(
            "Waiting for the owner to report the chosen model.".into(),
            target,
            p,
        ));
    }
    popup
}

#[allow(clippy::too_many_arguments)]
fn option(
    target: &Target,
    purpose: &str,
    id: &str,
    title: &str,
    help: &str,
    selected: bool,
    blocked: Option<&str>,
    pick: Pick,
    p: &Palette,
) -> El {
    let mut row = row()
        .key(item_key(purpose, target, id))
        .role(if purpose == "composer-model-option" {
            "option"
        } else {
            "radio"
        })
        .label(title.to_owned())
        .description(match blocked {
            Some(reason) => format!("{help} {reason}"),
            None => help.to_owned(),
        })
        .checked(selected)
        .min_h(32.0)
        .px(8.0)
        .py(4.0)
        .radius(4.0)
        .center_y()
        .gap(6.0)
        .fill(if selected {
            p.fg.alpha(0.08)
        } else {
            rune::Color::TRANSPARENT
        })
        .child(
            text(title.to_owned())
                .font(SM)
                .color(p.fg)
                .truncate()
                .grow(1.0)
                .a11y_hidden(),
        );
    if selected {
        row = row.child(text("✓").font(SM).color(p.fg).a11y_hidden());
    }
    if blocked.is_some() {
        row.aria_disabled(true)
    } else {
        let target = target.clone();
        let keyboard_target = target.clone();
        let keyboard_pick = pick.clone();
        row.focusable(true)
            .hover_fill(p.accent)
            .focus_fill(p.accent)
            // Native radio buttons accept Space. Electron also activates its option on Return.
            .on_key_preview(move |s: &mut Shell, event: &KeyEvent, _: &mut Tx| {
                if event.mods == Mods::default() && event.key == Key::Enter {
                    s.choose(&keyboard_target, keyboard_pick.clone());
                    true
                } else {
                    false
                }
            })
            .on_press(move |s: &mut Shell, _: &mut Tx| s.choose(&target, pick.clone()))
    }
}
