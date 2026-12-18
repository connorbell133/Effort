//! Native composer command menu and the owner-projected model/effort popover.
use super::{Model, Models, Pick, effort_label, favorites};
use crate::{
    Shell,
    model::{Target, item_key},
    theme::{self, Palette, SM, SM_MEDIUM, XS, XS_MEDIUM},
    view::{harness_mark, harness_name},
};
use rune::{
    Align, BackdropBlur, El, Icon, Key, KeyEvent, LiveRegion, Mods, Shadow, Side, Tx, col, icon,
    row, text, text_input,
};

// The actual HarnessIcon.tsx paths, scoped to the composer. Existing Claude and generic
// marks use the common native helpers. Keep the SVG view boxes proportional to the renderer.
static CODEX: Icon = Icon {
    name: "composer-codex",
    view: 411.0,
    body: concat!(
        r#"<path transform="translate(-100 -100)" fill="currentColor" fill-rule="evenodd" d=""#,
        include_str!("../../assets/composer-codex-mark.d"),
        r#""/>"#
    ),
};
static OPENCODE: Icon = Icon {
    name: "composer-opencode",
    view: 30.0,
    body: r#"<g transform="translate(3 0)" fill="currentColor"><path fill-rule="evenodd" d="M0 0h24v30H0V0Zm6 6v18h12V6H6Z"/><path d="M6 15h12v9H6z" opacity="0.4"/></g>"#,
};

static STAR: Icon = Icon {
    name: "model-favorite-star",
    view: 24.0,
    body: r#"<polygon fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>"#,
};
static STAR_FILLED: Icon = Icon {
    name: "model-favorite-star-filled",
    view: 24.0,
    body: r#"<polygon fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>"#,
};

fn model_mark(harness: &str, p: &Palette) -> El {
    match harness {
        "codex" => icon(&CODEX, 14.0).color(p.fg.alpha(0.8)),
        "opencode" => icon(&OPENCODE, 14.0).color(p.fg.alpha(0.8)),
        _ => harness_mark(harness, 14.0, p),
    }
}

fn popup(key: String, anchor: String, align: Align, p: &Palette) -> El {
    col()
        .key(key)
        .anchored(anchor, Side::Top, align, 4.0)
        .anchored_round()
        .radius(8.0)
        .backdrop_blur(BackdropBlur::new(12.0).saturate(1.14))
        .fill(p.popover)
        .border(1.0, p.popover_border)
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
    let width = s.composer.card_width(target)?;
    let active = s.composer.active(draft, &items);
    let key = target.key("composer-commands");
    let mut list = col().key(target.key("composer-command-list")).role("listbox")
        .label(format!("Commands for {to}"))
        .description("Arrow keys navigate; Return or Tab inserts the active command into the draft. Escape closes the menu.")
        .max_h(288.0).scroll(rune::ScrollSpec::default()).padding(8.0);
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
            .min_h(28.0)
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
            .child(text(id.clone()).font(XS_MEDIUM).color(p.fg).a11y_hidden())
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
        popup(key, target.key("composer-row"), Align::Center, p)
            // ComposerSurface's 1.375rem inset on each side; the list meets the card's top edge.
            .anchored(target.key("composer-row"), Side::Top, Align::Center, 0.0)
            .radius(16.0)
            .fill(p.composer)
            .border(1.0, p.composer_outline)
            .w((width - 44.0).max(1.0))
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
    let fast = models.is_some_and(|m| m.fast && m.current_fast == Some(true));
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
            "Model: {}{}{}{}",
            harness
                .map(|h| format!("{} · ", harness_name(h)))
                .unwrap_or_default(),
            label,
            effort
                .as_ref()
                .map(|e| format!(" · {e}"))
                .unwrap_or_default(),
            if fast { " · Fast" } else { "" }
        ))
        .description(help)
        .expanded(s.composer.picker)
        .controls(target.key("composer-model-picker"))
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .hover_fill(p.accent)
        .h(28.0)
        .px(9.0)
        .mr(if s.mic.shown().is_some() { 8.0 } else { 0.0 })
        .gap(6.0)
        .radius(8.0)
        .center_y()
        .min_w(0.0)
        .shrink();
    if let Some(harness) = harness {
        trigger = trigger.child(model_mark(harness, p).a11y_hidden());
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
    if fast {
        trigger = trigger.child(icon(&theme::ZAP, 12.0).color(p.muted).a11y_hidden());
    }
    let show = target.clone();
    trigger = trigger.on_press(move |s: &mut Shell, tx: &mut Tx| {
        if s.nav.open_target() != Some(&show) {
            return;
        }
        if s.composer.picker {
            s.composer.picker = false;
            s.composer.favorites.closed();
        } else {
            s.open_model_favorites();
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
        s.composer.favorites.closed();
        tx.focus(close.key("model"), false);
    })
    .w(498.0)
    .border_layout()
    .max_h(420.0)
    .on_key_preview({
        let target = target.clone();
        move |s: &mut Shell, event: &KeyEvent, _: &mut Tx| s.model_shortcut(&target, event)
    });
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
                    s.composer.favorites.closed();
                    tx.focus(close.key("model"), false);
                }),
        );
    };
    let blocked = s.choice_blocked(target);
    popup = popup.child(picker_body(s, target, to, models, blocked.as_deref(), p));
    if models.fast {
        popup = popup.child(speed_footer(target, to, models, blocked.as_deref(), p));
    }
    if let Some(reason) = blocked {
        popup = popup.child(status(reason, target, p));
    } else if s.waiting_for_model(target) {
        popup = popup.child(status(
            "Waiting for the owner to report the chosen model.".into(),
            target,
            p,
        ));
    }
    // A refused write is a window notice, as ModelList's error toast is on desktop.
    // Other read/save states remain visible and announced within the picker.
    if let Some(message) = s.composer.favorites.status()
        && s.composer.favorites.unconfirmed_write().is_none()
    {
        popup = popup.child(
            row()
                .key(target.key("composer-favorite-status"))
                .role("status")
                .label(message)
                .live_region(LiveRegion::Polite)
                .padding(8.0)
                .child(text(message).font(XS).color(p.muted).wrap().a11y_hidden()),
        );
    }
    popup
}

// ModelPicker.tsx PickerBody: compose ModelList and the effort column at the original dimensions.
fn picker_body(
    s: &Shell,
    target: &Target,
    to: &str,
    models: &Models,
    blocked: Option<&str>,
    p: &Palette,
) -> El {
    row()
        .h(346.0)
        .min_h(0.0)
        .fill(p.muted_surface.alpha(p.muted_surface.a * 0.4))
        .child(model_list(s, target, to, models, blocked, p))
        .child(effort_column(s, target, to, models, blocked, p))
}

// ModelList.tsx: search, filtered/folded rows and keyboard navigation share one owner projection.
fn model_list(
    s: &Shell,
    target: &Target,
    to: &str,
    models: &Models,
    blocked: Option<&str>,
    p: &Palette,
) -> El {
    let search = target.key("composer-model-search");
    let models_key = target.key("composer-model-options");
    let effort_key = target.key("composer-effort-options");
    let (rows, fold) = s.composer.model_rows(models);
    let focus_models: Vec<_> = rows
        .iter()
        .filter(|model| blocked.is_none() && models.line(&Pick::Model(model.id.clone())).is_some())
        .map(|model| {
            (
                item_key("composer-model-option", target, &model.id),
                favorites::key(&models.harness, &model.id)
                    .map(|key| item_key("composer-model-favorite", target, &key)),
            )
        })
        .collect();
    let first_model = focus_models.first().map(|(key, _)| key.clone());
    let model_search_effort = effort_key.clone();
    let filter = text_input(&s.composer.filter, SM).key(search.clone()).label("Search models")
        .description(format!("Filter the models offered for {to}. Down moves to model options; Right moves to effort options."))
        .placeholder("Search models...", p.muted).single_line().on_edit(|s: &mut Shell| &mut s.composer.filter).autofocus().w_full().h(26.0).pl(20.0).pr(4.0).color(p.fg)
        .on_key_preview(move |_: &mut Shell, ev: &KeyEvent, tx: &mut Tx| {
            if ev.mods != Mods::default() { return false; }
            match ev.key { Key::Down => { let Some(key)=&first_model else {return false;}; tx.focus(key.clone(),true); }, Key::Right => tx.focus_next_in(&model_search_effort, true), _ => return false }
            true
        });
    let filter = row()
        .w_full()
        .h(33.0)
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border.alpha(0.7))
        .child(filter)
        .child(
            icon(&theme::SEARCH, 16.0)
                .color(p.muted.alpha(0.55))
                .absolute(0.0, 6.0)
                .a11y_hidden(),
        );
    let current = models.current().map(|m| m.id.as_str());
    let mut list = col()
        .key(models_key.clone())
        .role("listbox")
        .label(format!("Models for {to}"))
        .grow(1.0)
        .min_h(0.0)
        .scroll(rune::ScrollSpec::default())
        .px(4.0)
        .pt(5.0)
        .pb(4.0);
    let visible = rows.len();
    let favorites = s.composer.favorites.visible();
    for (index, model) in rows.into_iter().enumerate() {
        let pick = Pick::Model(model.id.clone());
        let reason = blocked.or_else(|| {
            models
                .line(&pick)
                .is_none()
                .then_some("This model cannot be set with the supported command.")
        });
        let selected = current == Some(&model.id);
        let shortcut = (index < 9 && reason.is_none()).then(|| format!("⌘{}", index + 1));
        let help = format!(
            "Model {} ({}) for {to}. {} The change sends a scoped model command; its selected state follows the owner.{}",
            model.label,
            model.id,
            model.description,
            shortcut
                .as_ref()
                .map(|key| format!(" Shortcut {key}."))
                .unwrap_or_default()
        );
        let mut title = row().gap(8.0).center_y().min_w(0.0).child(
            text(model.label.clone())
                .font(SM.lh(19.25))
                .color(p.fg)
                .truncate()
                .a11y_hidden(),
        );
        if selected {
            title = title.child(icon(&theme::CHECK, 14.0).color(p.fg).a11y_hidden());
        }
        let content =
            col()
                .grow(1.0)
                .min_w(0.0)
                .child(title)
                .children((!model.description.is_empty()).then(|| {
                    text(model.description.clone())
                        .font(XS.lh(16.5))
                        .color(p.muted)
                        .truncate()
                        .a11y_hidden()
                }));
        let option = option_base(
            target,
            "composer-model-option",
            &model.id,
            &format!("{} · {}", harness_name(&models.harness), model.label),
            &help,
            selected,
            reason,
            pick,
            &models.harness,
            p,
        )
        .child(
            model_mark(&models.harness, p)
                .self_start()
                .mt(3.0)
                .a11y_hidden(),
        )
        .child(content);
        let shortcut = shortcut.map(|key| {
            row()
                .h(20.0)
                .min_w(20.0)
                .px(4.0)
                .center()
                .radius(3.0)
                .fill(p.fg.alpha(0.07))
                .child(text(key).font(XS_MEDIUM).color(p.muted))
                .a11y_hidden()
        });
        if let Some(star) = favorite_star(
            s,
            target,
            to,
            &models.harness,
            model,
            favorites.as_deref(),
            p,
        ) {
            list = list.child(
                row()
                    .key(item_key("composer-model-row", target, &model.id))
                    .w_full()
                    .center_y()
                    .gap(8.0)
                    .pr(8.0)
                    .radius(4.0)
                    .hover_fill(p.fg.alpha(0.09))
                    .child(option.pr(0.0).grow(1.0).min_w(0.0))
                    .child(star)
                    .children(shortcut),
            );
        } else {
            list = list.child(option.children(shortcut));
        }
        if let Some((main, hidden)) = fold
            && index + 1 == main
        {
            list = list.child(all_models_disclosure(s, target, to, hidden, p));
        }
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
    let right = effort_key.clone();
    list = list.on_key_preview(move |_: &mut Shell, event: &KeyEvent, tx: &mut Tx| {
        if event.mods != Mods::default() {
            return false;
        }
        match event.key {
            Key::Up | Key::Down if !focus_models.is_empty() => {
                // Arrow navigation only visits selectable model options. Stars and the fold
                // are separate Tab stops and cannot intercept model navigation/activation.
                let current = tx.focused().and_then(|focused| {
                    focus_models.iter().position(|(model, star)| {
                        model == focused || star.as_deref() == Some(focused)
                    })
                });
                let len = focus_models.len();
                let next = match (event.key == Key::Down, current) {
                    (true, Some(index)) => (index + 1) % len,
                    (false, Some(index)) => (index + len - 1) % len,
                    (true, None) => 0,
                    (false, None) => len - 1,
                };
                tx.focus(focus_models[next].0.clone(), true);
            }
            Key::Right => tx.focus_next_in(&right, true),
            _ => return false,
        }
        true
    });
    col()
        .w(320.0)
        .min_h(0.0)
        .child(row().px(12.0).pt(9.0).child(filter))
        .child(list)
}

// ModelList.tsx's star button is a sibling of the option, with its own action and help.
fn favorite_star(
    s: &Shell,
    target: &Target,
    to: &str,
    harness: &str,
    model: &Model,
    values: Option<&[String]>,
    p: &Palette,
) -> Option<El> {
    let favorite_key = favorites::key(harness, &model.id)?;
    let on = values?.contains(&favorite_key);
    // A sibling button is intentional: keyboard preview on the model option must
    // never interpret Return on a favorite control as a model-selection command.
    let verb = if on { "Remove" } else { "Add" };
    let label = format!(
        "{verb} {} · {} {} favorites",
        harness_name(harness),
        model.label,
        if on { "from" } else { "to" }
    );
    let help = format!(
        "{} the global favorite for {} · {} ({}) in This Mac's settings. Does not select a model or send the draft to {to}.",
        if on { "Remove" } else { "Save" },
        harness_name(harness),
        model.label,
        model.id
    );
    // The actual packaged picker paints both star shapes in muted foreground.
    // Preserve membership through the filled/outlined glyph and the checked state.
    let mut star = row()
        .key(item_key("composer-model-favorite", target, &favorite_key))
        .role("button")
        .label(label)
        .description(help)
        .checked(on)
        .size(24.0, 24.0)
        .center()
        .radius(4.0)
        .child(
            icon(if on { &STAR_FILLED } else { &STAR }, 14.0)
                .color(p.muted)
                .a11y_hidden(),
        );
    if s.favorite_writable() {
        let target = target.clone();
        let harness = harness.to_owned();
        let model = model.id.clone();
        let keyboard_target = target.clone();
        let keyboard_harness = harness.clone();
        let keyboard_model = model.clone();
        star = star
            .focusable(true)
            .hover_fill(p.fg.alpha(p.fg.a * 0.09))
            .focus_fill(p.accent)
            .on_key_preview(move |s: &mut Shell, event: &KeyEvent, _: &mut Tx| {
                if event.mods == Mods::default() && event.key == Key::Enter {
                    s.toggle_model_favorite(
                        &keyboard_target,
                        &keyboard_harness,
                        &keyboard_model,
                        !on,
                    );
                    true
                } else {
                    false
                }
            })
            .on_press(move |s: &mut Shell, _: &mut Tx| {
                s.toggle_model_favorite(&target, &harness, &model, !on)
            });
    } else {
        star = star.aria_disabled(true);
    }
    Some(star)
}

// ModelList.tsx's All models fold, using the unchanged scoped button action.
fn all_models_disclosure(s: &Shell, target: &Target, to: &str, hidden: usize, p: &Palette) -> El {
    let target = target.clone();
    row()
                    .key(target.key("composer-model-all"))
                    .role("button")
                    .label("All models")
                    .description(format!("Shows or hides other models offered for {to}. Favorites and the current model remain visible."))
                    .expanded(s.composer.favorites_unfolded)
                    .focusable(true)
                    .press_on_return()
                    .h(28.0).mt(4.0).px(8.0).gap(6.0).radius(4.0).center_y()
                    .hover_fill(p.accent).focus_fill(p.accent)
                    .child(icon(if s.composer.favorites_unfolded {&theme::CHEVRON_DOWN}else{&theme::CHEVRON_RIGHT},14.0).color(p.muted).a11y_hidden())
                    .child(text("All models").font(XS_MEDIUM).color(p.muted).grow(1.0).a11y_hidden())
                    .child(text(hidden.to_string()).font(XS).color(p.muted).a11y_hidden())
                    .on_press(move |s: &mut Shell, _: &mut Tx| {
                        if s.composer.picker && s.composer_target(&target) {
                            s.composer.favorites_unfolded = !s.composer.favorites_unfolded;
                        }
                    })
}

// ModelPicker.tsx PickerBody: the effort column owns its own radio focus navigation.
fn effort_column(
    s: &Shell,
    target: &Target,
    to: &str,
    models: &Models,
    blocked: Option<&str>,
    p: &Palette,
) -> El {
    let effort_key = target.key("composer-effort-options");
    let group = effort_key.clone();
    let left = target.key("composer-model-search");
    let efforts = col()
        .key(effort_key.clone())
        .role("radiogroup")
        .label(format!("Effort for {to}"))
        .w(176.0)
        .min_h(0.0)
        .border_sides([0.0, 0.0, 0.0, 1.0], p.border.alpha(0.7))
        .border_layout()
        .child(
            col().px(12.0).pt(10.0).child(
                row()
                    .h(33.0)
                    .center_y()
                    .gap(8.0)
                    .border_sides([0.0, 0.0, 1.0, 0.0], p.border.alpha(0.7))
                    .child(text("Effort").font(SM).color(p.muted).grow(1.0))
                    .child(
                        text(models.label().to_owned())
                            .font(XS)
                            .color(p.muted)
                            .truncate()
                            .min_w(0.0)
                            .shrink(),
                    ),
            ),
        )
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
    let mut levels = col()
        .grow(1.0)
        .min_h(0.0)
        .scroll(rune::ScrollSpec::default())
        .px(8.0)
        .pt(10.0)
        .pb(6.0)
        .gap(2.0);
    let waiting = s.effort_blocked(target);
    for level in &models.efforts {
        let pick = Pick::Effort(level.clone());
        let reason = blocked.or_else(|| waiting.then_some("Waiting for the owner to report the newly chosen model.")).or_else(|| models.line(&pick).is_none().then_some("This effort level cannot be set until the owner reports a supported current model and command."));
        levels = levels.child(option(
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
            &models.harness,
            p,
        ));
    }
    if models.efforts.is_empty() {
        levels = levels.child(
            text("No effort levels offered")
                .font(XS)
                .color(p.muted)
                .wrap(),
        );
    }
    efforts.child(levels)
}

// PickerBody's optional response-speed footer, independent of model and effort rows.
fn speed_footer(
    target: &Target,
    to: &str,
    models: &Models,
    blocked: Option<&str>,
    p: &Palette,
) -> El {
    let mut speed = row()
        .key(target.key("composer-speed-options"))
        .role("radiogroup")
        .label(format!("Speed for {to}"))
        .radius(8.0)
        .padding(2.0)
        .fill(p.input.alpha(p.input.a * 0.4));
    for (mode, fast) in [("Standard", false), ("Fast", true)] {
        let selected = (models.current_fast == Some(true)) == fast;
        let mut segment = option_base(
            target,
            "composer-fast-option",
            mode,
            mode,
            &format!("Set {mode} mode for {to}. The draft remains unchanged."),
            selected,
            blocked,
            Pick::Fast(fast),
            &models.harness,
            p,
        )
        .h(24.0)
        .min_h(24.0)
        .py(0.0)
        .px(8.0)
        .gap(4.0)
        .fill(if selected {
            p.input.alpha(p.input.a * 0.72)
        } else {
            rune::Color::TRANSPARENT
        });
        if fast {
            segment = segment.child(icon(&theme::ZAP, 12.0).color(p.muted).a11y_hidden());
        }
        speed = speed.child(
            segment.child(
                text(mode)
                    .font(XS)
                    .color(if selected { p.fg } else { p.muted })
                    .a11y_hidden(),
            ),
        );
    }
    row()
        .px(12.0)
        .py(8.0)
        .border_sides([1.0, 0.0, 0.0, 0.0], p.border.alpha(0.7))
        .border_layout()
        .child(speed)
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
    harness: &str,
    p: &Palette,
) -> El {
    let mut row = option_base(
        target, purpose, id, title, help, selected, blocked, pick, harness, p,
    )
    .child(
        text(title.to_owned())
            .font(SM)
            .color(p.fg)
            .truncate()
            .grow(1.0)
            .a11y_hidden(),
    );
    if selected {
        row = row.child(icon(&theme::CHECK, 14.0).color(p.fg).a11y_hidden());
    }
    row
}

#[allow(clippy::too_many_arguments)]
fn option_base(
    target: &Target,
    purpose: &str,
    id: &str,
    title: &str,
    help: &str,
    selected: bool,
    blocked: Option<&str>,
    pick: Pick,
    harness: &str,
    p: &Palette,
) -> El {
    let row = row()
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
        .gap(8.0)
        .fill(rune::Color::TRANSPARENT);
    if blocked.is_some() {
        row.aria_disabled(true)
    } else {
        let target = target.clone();
        let keyboard_target = target.clone();
        let keyboard_pick = pick.clone();
        let harness = harness.to_owned();
        let keyboard_harness = harness.clone();
        row.focusable(true)
            .hover_fill(p.fg.alpha(0.09))
            .focus_fill(p.fg.alpha(0.09))
            // Native radio buttons accept Space. Electron also activates its option on Return.
            .on_key_preview(move |s: &mut Shell, event: &KeyEvent, _: &mut Tx| {
                if event.mods == Mods::default() && event.key == Key::Enter {
                    s.choose_offered(&keyboard_target, &keyboard_harness, keyboard_pick.clone());
                    true
                } else {
                    false
                }
            })
            .on_press(move |s: &mut Shell, _: &mut Tx| {
                s.choose_offered(&target, &harness, pick.clone())
            })
    }
}
