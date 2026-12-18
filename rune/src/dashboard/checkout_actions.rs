//! The checkout map's owner-scoped action menu, explicit confirmation, and journal recovery.

use rune::{El, TextEdit, Tx, col, icon, row, text, text_input};

use super::{
    checkout_action::{Action, Selection},
    map::{self, Lane},
};
use crate::{
    Panel, Shell,
    engine::recovery::{State, Submission},
    model::{Target, item_key},
    theme::{self, Palette, SM, SM_MEDIUM},
    view::small_button,
};

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Menu {
    viewer: Target,
    lane: String,
}

pub(super) enum Dialog {
    Confirm {
        selection: Box<Selection>,
        name: Box<TextEdit>,
        error: Option<String>,
    },
    Result {
        id: String,
        opener: String,
        auto_close: bool,
    },
}

/// A newly dispatched operation may toast exactly once after its verified receipt lands.
/// The journal itself remains independently reviewable after the toast expires.
pub(super) struct Notice {
    id: String,
    owner: Target,
    viewer: Target,
    path: String,
    title: String,
    opener: String,
    result: Option<String>,
    since: Option<f64>,
    copied: bool,
}

fn anchor(viewer: &Target, lane: &str) -> String {
    item_key("checkout-menu", viewer, lane)
}

fn lane(s: &Shell, viewer: &Target, key: &str) -> Option<Lane> {
    map::lanes(&s.dashboard.map_efforts(viewer))
        .into_iter()
        .find(|lane| lane.key == key)
}

fn writer_target(lane: &Lane) -> Option<(Target, String)> {
    let writer = lane.agents.iter().find(|a| a.writer)?;
    Some((
        Target::worker(&writer.host, &writer.effort, &writer.id),
        writer.name.clone(),
    ))
}

fn selection(s: &Shell, viewer: &Target, lane: &str, action: Action) -> Option<Selection> {
    let homes = s.dashboard.map_efforts(viewer);
    let lanes = map::lanes(&homes);
    Selection::resolve(
        viewer,
        lanes.iter().find(|l| l.key == lane)?,
        &homes,
        action,
    )
}

fn entry<'a>(s: &'a Shell, id: &str) -> Option<&'a Submission> {
    s.live
        .as_ref()?
        .client
        .submissions()
        .iter()
        .find(|e| e.op == "checkout.action" && e.id == id)
}

fn pending<'a>(s: &'a Shell, selected: &Selection) -> Option<&'a Submission> {
    s.live.as_ref()?.client.submissions().iter().find(|e| {
        e.op == "checkout.action"
            && e.host == selected.owner.host
            && e.params["path"] == selected.path
    })
}

fn can_dismiss(s: &Shell, submitted: &Submission) -> bool {
    if submitted.state.finished() {
        return true;
    }
    let Some(effort) = submitted.params["effort"].as_str() else {
        return false;
    };
    !matches!(submitted.state, State::Sending | State::Checking)
        && s.nav.open_target() == Some(&Target::session(&submitted.host, effort))
        && s.live
            .as_ref()
            .is_some_and(|l| l.client.usable(&submitted.host, "board", true).is_ok())
}

/// An unresolved checkout mutation and an upkeep mutation must never operate concurrently
/// on the same owner effort. Completed checkout receipts stay visible without blocking upkeep.
pub(super) fn unsettled(s: &Shell, owner: &Target) -> Option<&'static str> {
    s.live
        .as_ref()?
        .client
        .submissions()
        .iter()
        .any(|e| {
            e.op == "checkout.action"
                && e.host == owner.host
                && e.params["effort"] == owner.session
                && !e.state.finished()
        })
        .then_some("A checkout action for this effort is unresolved. Review its result first.")
}

fn blocked(s: &Shell, selected: &Selection) -> Option<&'static str> {
    let Some(live) = &s.live else {
        return Some(crate::view::UNAVAILABLE);
    };
    if pending(s, selected).is_some() {
        return Some("Review the existing checkout action result before confirming another.");
    }
    if live.client.submissions().iter().any(|e| {
        e.op == "upkeep.apply"
            && e.host == selected.owner.host
            && e.params["effort"] == selected.owner.session
            && !e.state.finished()
    }) {
        return Some("An upkeep action for this effort is unresolved. Inspect its result first.");
    }
    live.client
        .writable(&selected.owner.host, "checkout.action")
        .err()
}

fn current(s: &Shell, given: &Selection) -> bool {
    s.nav.open_target() == Some(&given.viewer)
        && selection(s, &given.viewer, &given.lane, given.action).as_ref() == Some(given)
}

impl Shell {
    fn confirm_checkout_action(&mut self, given: &Selection) {
        let Some(Dialog::Confirm {
            selection: shown,
            name,
            ..
        }) = self.dashboard.checkout_dialog.as_ref()
        else {
            return;
        };
        if shown.as_ref() != given {
            return;
        }
        let name = name.clone();
        let Some(params) = given.request(given.action.needs_name().then_some(name.text.as_str()))
        else {
            return;
        };
        let failure = if !current(self, given) {
            Some(
                "The owner Board changed. Reopen the checkout menu to review the current identity.",
            )
        } else {
            blocked(self, given)
        };
        if let Some(reason) = failure {
            self.dashboard.checkout_dialog = Some(Dialog::Confirm {
                selection: Box::new(given.clone()),
                name,
                error: Some(reason.into()),
            });
            return;
        }
        match self.live.as_mut().unwrap().client.submit(
            &given.owner.host,
            "checkout.action",
            params,
        ) {
            Ok(id) => {
                let opener = anchor(&given.viewer, &given.lane);
                self.dashboard
                    .checkout_notices
                    .retain(|n| n.owner != given.owner || n.path != given.path);
                self.dashboard.checkout_notices.push(Notice {
                    id: id.clone(),
                    owner: given.owner.clone(),
                    viewer: given.viewer.clone(),
                    path: given.path.clone(),
                    title: format!("{}: {}", given.action.submit_label(), given.name),
                    opener: opener.clone(),
                    result: None,
                    since: None,
                    copied: false,
                });
                self.dashboard.checkout_dialog = Some(Dialog::Result {
                    id,
                    opener,
                    auto_close: true,
                });
            }
            Err(_) => {
                self.dashboard.checkout_dialog = Some(Dialog::Confirm {
                    selection: Box::new(given.clone()),
                    name,
                    error: Some(
                        "Nothing was sent. Inspect existing recovery records before trying again."
                            .into(),
                    ),
                })
            }
        }
    }
}

/// Every checkout's name opens the same menu as the renderer; read-only actions stay available
/// on a cached lane even when its owner does not offer mutations.
pub(super) fn trigger(s: &Shell, viewer: &Target, lane: &Lane, name: El, p: &Palette) -> El {
    let menu = Menu {
        viewer: viewer.clone(),
        lane: lane.key.clone(),
    };
    let open = s.dashboard.checkout_menu.as_ref() == Some(&menu);
    let trigger = name
        .key(anchor(viewer, &lane.key))
        .role("button")
        .label(lane.name.clone())
        .description(format!("Open checkout actions for {} on host {}. Actions are confirmed against the owning effort’s Board.", lane.checkout.path, lane.host))
        .expanded(open)
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .min_h(24.0)
        .w_full()
        .radius(4.0)
        .hover_fill(p.accent);
    trigger.on_press(move |s: &mut Shell, _: &mut Tx| {
        let open = s.dashboard.checkout_menu.as_ref() == Some(&menu);
        s.dashboard.close_operator_popups();
        if !open && s.nav.open_target() == Some(&menu.viewer) {
            s.dashboard.checkout_menu = Some(menu.clone());
        }
    })
}

pub(crate) fn menu(s: &Shell, p: &Palette) -> Option<El> {
    let menu = s.dashboard.checkout_menu.as_ref()?;
    if s.nav.open_target() != Some(&menu.viewer) {
        return None;
    }
    let lane = lane(s, &menu.viewer, &menu.lane)?;
    let opener = anchor(&menu.viewer, &menu.lane);
    let close_to = opener.clone();
    let mut popup = col()
        .key(item_key("checkout-menu-popup", &menu.viewer, &menu.lane))
        .role("menu")
        .label("Checkout actions")
        .focus_group()
        .anchored(opener, rune::Side::Bottom, rune::Align::Start, 4.0)
        .anchored_round()
        .modal_tx(true, move |s: &mut Shell, tx: &mut Tx| {
            s.dashboard.checkout_menu = None;
            tx.focus(close_to.clone(), false);
        })
        .min_w(160.0)
        .padding(4.0)
        .radius(8.0)
        .backdrop_blur(rune::BackdropBlur::new(12.0).saturate(1.14))
        .fill(p.popover)
        .border(1.0, p.popover_border)
        .border_layout()
        .box_shadow(super::view::popup_shadow(p));
    let mut first = true;
    if let Some((writer, name)) = writer_target(&lane) {
        let away = super::view::away(s, &writer.host);
        for (changes, purpose, label, glyph) in [
            (
                false,
                "checkout-open-writer",
                format!("Open {name}'s chat"),
                &theme::MESSAGE_SQUARE,
            ),
            (
                true,
                "checkout-show-changes",
                "Show changes".into(),
                &theme::FILE_DIFF,
            ),
        ] {
            let to = writer.clone();
            let viewer = menu.viewer.clone();
            let lane_key = menu.lane.clone();
            let mut item = menu_item(
                item_key(purpose, &writer, &lane.key),
                &label,
                format!(
                    "{} for {name} in {} on host {} at {}.",
                    if changes {
                        "Open the writer's Changes inspector"
                    } else {
                        "Open the writer's conversation"
                    },
                    writer.session,
                    writer.host,
                    lane.checkout.path
                ),
                Some(glyph),
                p.fg,
                p,
            );
            if first {
                item = item.autofocus();
                first = false;
            }
            popup = popup.child(if away {
                item.aria_disabled(true)
            } else {
                item.on_press(move |s: &mut Shell, tx: &mut Tx| {
                    if s.nav.open_target() != Some(&viewer)
                        || super::view::away(s, &to.host)
                        || self::lane(s, &viewer, &lane_key)
                            .and_then(|l| writer_target(&l))
                            .is_none_or(|(current, _)| current != to)
                    {
                        return;
                    }
                    s.dashboard.close_operator_popups();
                    s.open(to.clone(), tx);
                    if changes && s.nav.open_target() == Some(&to) {
                        s.panel = Panel::Changes;
                        s.dock_closed = false;
                        s.sheet_open = true;
                        s.changes.set_recorded(false);
                        s.changes.stale = true;
                    }
                })
            });
        }
    }
    let path = lane.checkout.path.clone();
    let scope = menu.viewer.clone();
    let lane_key = menu.lane.clone();
    let close_to = anchor(&scope, &lane_key);
    let mut copy = menu_item(
        item_key("checkout-copy-path", &scope, &lane_key),
        "Copy path",
        format!("Copy {} on host {} to the clipboard.", path, lane.host),
        Some(&theme::COPY),
        p.fg,
        p,
    );
    if first {
        copy = copy.autofocus();
    }
    popup = popup.child(copy.on_press(move |s: &mut Shell, tx: &mut Tx| {
        if s.nav.open_target() != Some(&scope)
            || self::lane(s, &scope, &lane_key).is_none_or(|l| l.checkout.path != path)
        {
            return;
        }
        s.dashboard.close_operator_popups();
        tx.copy(path.clone());
        tx.focus(close_to.clone(), false);
        let id = format!(
            "clipboard:{}",
            item_key("checkout-copy-path", &scope, &lane_key)
        );
        s.dashboard.checkout_notices.retain(|n| n.id != id);
        s.dashboard.checkout_notices.push(Notice {
            id,
            owner: scope.clone(),
            viewer: scope.clone(),
            path: path.clone(),
            title: "Copied the checkout's path".into(),
            opener: close_to.clone(),
            result: Some(String::new()),
            since: Some(tx.clock()),
            copied: true,
        });
        tx.wake_after(std::time::Duration::from_secs(5));
    }));
    let offered = s
        .live
        .as_ref()
        .is_some_and(|l| l.client.offers(&lane.host, "checkout.action"));
    if !offered {
        return Some(popup);
    }
    let choices: Vec<_> = Action::ALL
        .iter()
        .filter_map(|action| selection(s, &menu.viewer, &menu.lane, *action))
        .collect();
    if !choices.is_empty() {
        popup = popup.child(row().h(1.0).my(4.0).fill(p.border).a11y_hidden());
    }
    for selected in choices {
        let action = selected.action;
        let existing = pending(s, &selected);
        if let Some(existing) = existing {
            // Both mutation choices share the same in-flight checkout. One recovery item cannot
            // be mistaken for a new merge or abandonment.
            let id = existing.id.clone();
            let owner = Target::session(&existing.host, existing.params["effort"].as_str()?);
            let opener = anchor(&selected.viewer, &selected.lane);
            return Some(popup.child(row()
                .key(item_key("checkout-menu-recovery", &owner, &selected.path))
                .role("menuitem").label("Review checkout action")
                .description(format!("Review the recorded checkout action for {} in {} on host {}. Sends no mutation.",selected.path,owner.session,owner.host))
                .focusable(true).press_on_return().focus_fill(p.accent).hover_fill(p.accent).min_h(28.0).padding(6.0).radius(6.0)
                .child(text("Review checkout action").font(SM).color(p.fg))
                .on_press(move |s: &mut Shell, _: &mut Tx| {
                    s.dashboard.close_operator_popups();
                    s.dashboard.checkout_dialog=Some(Dialog::Result{id:id.clone(),opener:opener.clone(),auto_close:false});
                })));
        }
        let reason = blocked(s, &selected);
        let tone = if action == Action::Abandon {
            p.destructive
        } else {
            p.fg
        };
        let item = menu_item(
            item_key(
                &format!("checkout-action-{}", action.op()),
                &selected.owner,
                &selected.path,
            ),
            action.label(),
            format!(
                "{} Confirm {} for {} on host {}. {}",
                action.description(),
                selected.path,
                selected.owner.session,
                selected.owner.host,
                reason.unwrap_or_default()
            ),
            None,
            tone,
            p,
        );
        popup = popup.child(if reason.is_some() {
            item.aria_disabled(true).opacity(0.64)
        } else {
            item.on_press(move |s: &mut Shell, tx: &mut Tx| {
                if current(s, &selected) && blocked(s, &selected).is_none() {
                    s.dashboard.close_operator_popups();
                    s.dashboard.checkout_dialog = Some(Dialog::Confirm {
                        selection: Box::new(selected.clone()),
                        name: Box::default(),
                        error: None,
                    });
                    tx.focus(
                        item_key(
                            if selected.action.needs_name() {
                                "checkout-action-name"
                            } else {
                                "checkout-cancel"
                            },
                            &selected.owner,
                            &selected.path,
                        ),
                        false,
                    );
                }
            })
        });
    }
    Some(popup)
}

fn menu_item(
    key: String,
    label: &str,
    help: String,
    glyph: Option<&'static rune::Icon>,
    tone: rune::Color,
    p: &Palette,
) -> El {
    row()
        .key(key)
        .role("menuitem")
        .label(label.to_owned())
        .description(help)
        .focusable(true)
        .press_on_return()
        .no_focus_ring()
        .focus_fill(p.accent)
        .hover_fill(p.accent)
        .min_h(28.0)
        .px(8.0)
        .py(4.0)
        .gap(8.0)
        .radius(6.0)
        .center_y()
        .children(glyph.map(|g| icon(g, 16.0).color(tone.alpha(0.8)).mx(-2.0).a11y_hidden()))
        .child(text(label.to_owned()).font(SM).color(tone))
}

fn frame(target: &Target, path: &str, title: &str, opener: String, p: &Palette) -> El {
    col()
        .key(item_key("checkout-action-dialog", target, path))
        .role("dialog")
        .label(title.to_owned())
        .description(format!(
            "{} in {} on host {} for {}.",
            title, target.session, target.host, path
        ))
        .modal_tx(true, move |s: &mut Shell, tx: &mut Tx| {
            s.dashboard.checkout_dialog = None;
            tx.focus(opener.clone(), false);
        })
        .w(512.0)
        .max_w_frac(0.9)
        .radius(16.0)
        .clip_rounded(16.0)
        .backdrop_blur(rune::BackdropBlur::new(12.0).saturate(1.14))
        .fill(p.bg.alpha(0.8))
        .border(1.0, p.popover_border)
        .border_layout()
        .box_shadow(super::view::popup_shadow(p))
}

fn header(title: &str, target: &Target, path: &str, p: &Palette) -> El {
    col()
        .padding(24.0)
        .gap(12.0)
        .child(
            text(title.to_owned())
                .role("heading")
                .font(rune::tok::TextStyle::new(18.0, 600.0).lh(28.0))
                .color(p.fg),
        )
        .child(
            text(format!(
                "{} · {} on host {}",
                path, target.session, target.host
            ))
            .font(SM)
            .color(p.muted)
            .wrap(),
        )
}

fn overlay(panel: El, p: &Palette) -> El {
    col()
        .key("checkout-action-overlay")
        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .center()
        .fill(p.bg.alpha(0.64))
        .backdrop_blur(rune::BackdropBlur::new(4.0))
        .child(panel)
}

pub(crate) fn dialog(s: &Shell, p: &Palette) -> Option<El> {
    let dialog = s.dashboard.checkout_dialog.as_ref()?;
    match dialog {
        Dialog::Confirm {
            selection: given,
            name,
            error,
        } => {
            let owner = &given.owner;
            let path = &given.path;
            let title = format!("{} {}", given.action.submit_label(), given.name);
            let opener = anchor(&given.viewer, &given.lane);
            // A name-free action has only DialogHeader and DialogFooter in the renderer.
            let mut body = col()
                .key(item_key("checkout-action-header", owner, path))
                .px(24.0)
                .pt(24.0)
                .pb(if given.action.needs_name() {
                    12.0
                } else {
                    24.0
                })
                .gap(8.0)
                .child(
                    text(title.clone())
                        .key(item_key("checkout-action-title", owner, path))
                        .role("heading")
                        .font(rune::tok::TextStyle::new(20.0, 600.0).lh(27.5))
                        .color(p.fg)
                        .wrap(),
                )
                .child(
                    text(given.action.description())
                        .key(item_key("checkout-action-description", owner, path))
                        .font(SM)
                        .color(p.muted)
                        .wrap(),
                );
            let refusal = if !current(s, given) {
                Some(
                    "The owner Board changed. Reopen the checkout menu to review the current identity.",
                )
            } else {
                blocked(s, given)
            };
            if let Some(reason) = refusal.or(error.as_deref()) {
                body = body.child(
                    text(reason.to_owned())
                        .key(item_key("checkout-action-error", owner, path))
                        .role("alert")
                        .font(SM)
                        .color(p.error_fg)
                        .wrap(),
                );
            }
            let valid_name =
                !given.action.needs_name() || super::checkout_action::valid_name(name.text.trim());
            let name_panel=given.action.needs_name().then(|| {
                let edit=given.clone();let submit=given.clone();
                col().key(item_key("checkout-action-name-panel",owner,path)).px(24.0).pt(4.0).pb(24.0).gap(6.0)
                    .child(text("Name").font(SM_MEDIUM.lh(16.0)).color(p.fg))
                    .child(text_input(name,SM).key(item_key("checkout-action-name",owner,path)).single_line().label("Name")
                        .description(format!("Name the new fork from {path} for {} on host {}. One letter or digit followed by up to 63 letters, digits, dots, underscores or hyphens.",owner.session,owner.host))
                        .max_len(64).h(28.0).px(9.0).border(1.0,p.input).border_layout().radius(8.0)
                        .fill(if p.dark{p.input.alpha(p.input.a*0.32)}else{p.bg}).color(p.fg)
                        .on_edit_opt(move |s:&mut Shell|match &mut s.dashboard.checkout_dialog {
                            Some(Dialog::Confirm{selection,name,..}) if selection.as_ref()==edit.as_ref()=>Some(name.as_mut()),_=>None,
                        })
                        .on_submit(move |s:&mut Shell,_:&mut Tx|s.confirm_checkout_action(&submit)))
            });
            let close_to = opener.clone();
            let cancel_callback = move |s: &mut Shell, tx: &mut Tx| {
                s.dashboard.checkout_dialog = None;
                tx.focus(close_to.clone(), false);
            };
            let cancel = super::view::small_dialog_button(
                item_key("checkout-cancel", owner, path),
                "Cancel",
                &format!(
                    "Close the confirmation for {} on host {} without changing {}.",
                    owner.session, owner.host, path
                ),
                p,
            )
            .press_on_return()
            .on_press(cancel_callback.clone());
            let close = row()
                .key(item_key("checkout-action-close", owner, path))
                .role("button")
                .label("Close")
                .description(format!(
                    "Close the confirmation for {path} in {} on host {}. Sends nothing.",
                    owner.session, owner.host
                ))
                .focusable(true)
                .press_on_return()
                .focus_ring(2.0, -2.0, p.ring)
                .pin(None, Some(8.0), Some(8.0), None)
                .size(32.0, 32.0)
                .center()
                .radius(8.0)
                .hover_fill(p.accent)
                .child(icon(&theme::X, 16.0).color(p.fg).a11y_hidden())
                .on_press(cancel_callback);
            let selected = given.clone();
            let confirm = row().key(item_key(&format!("checkout-confirm-{}",given.action.op()),owner,path))
                .role("button").label(given.action.submit_label())
                .description(format!("Confirm {} of {} in {} on host {} against the checked owner identity. {} {} No automatic retry.",given.action.submit_label(),path,owner.session,owner.host,given.summary(),if !valid_name{"Enter a valid fork name first."}else{""}))
                .focusable(true).press_on_return().focus_ring(2.0,-2.0,p.ring).h(32.0).px(12.0).center_y().radius(8.0)
                .fill(if given.action == Action::Abandon {p.destructive} else {p.fg})
                .child(text(given.action.submit_label()).font(SM_MEDIUM).color(if given.action == Action::Abandon {rune::Color::WHITE} else {p.bg}));
            let confirm = if refusal.is_some() || !valid_name {
                confirm.aria_disabled(true).opacity(0.64)
            } else {
                confirm
                    .on_press(move |s: &mut Shell, _: &mut Tx| s.confirm_checkout_action(&selected))
            };
            Some(overlay(
                frame(owner, path, &title, opener, p)
                    .child(body)
                    .children(name_panel)
                    .child(
                        super::view::footer(
                            p,
                            row().gap(8.0).justify_end().child(cancel).child(confirm),
                        )
                        .key(item_key(
                            "checkout-action-footer",
                            owner,
                            path,
                        )),
                    )
                    .child(close),
                p,
            ))
        }
        Dialog::Result { id, opener, .. } => {
            let submitted = entry(s, id)?;
            let owner = Target::session(&submitted.host, submitted.params["effort"].as_str()?);
            let path = submitted.params["path"].as_str()?;
            let title = format!("Checkout action: {}", submitted.params["action"].as_str()?);
            let mut body = header(&title, &owner, path, p);
            match &submitted.state {
                State::Sending => body = body.child(text("Waiting for the owner’s result…").role("status").font(SM).color(p.muted)),
                State::Settled(result) => {
                    body = body.child(text(result["text"].as_str().unwrap_or_default().to_owned()).key(item_key("checkout-action-result",&owner,path)).role("status").font(SM).color(p.fg).wrap());
                    if let Some(conflicts) = result["conflicts"].as_array() {
                        for (i, conflict) in conflicts.iter().filter_map(|c| c.as_str()).enumerate() {
                            body = body.child(text(conflict.to_owned()).key(item_key("checkout-action-conflict",&owner,&format!("{path}:{i}"))).font(SM).color(p.warning_fg).wrap());
                        }
                    }
                }
                State::Refused(code) => body = body.child(text(format!("The owner refused the request ({code}).")).role("alert").font(SM).color(p.error_fg)),
                _ => body = body.child(text("The owner’s outcome is uncertain. Inspect the checkout and its parent in the owning effort before dismissing this record. The action is never repeated automatically.").key(item_key("checkout-action-uncertain",&owner,path)).role("alert").font(SM).color(p.warning_fg).wrap()),
            }
            let inspect_owner = owner.clone();
            let inspect = small_button(item_key("checkout-inspect-owner",&owner,path),"Inspect owner Board",format!("Open and refresh the {} Board on host {} to inspect {}. Sends no checkout action.",owner.session,owner.host,path),None,p)
                .press_on_return()
                .on_press(move |s: &mut Shell, tx: &mut Tx| {s.dashboard.checkout_dialog=None;s.open(inspect_owner.clone(),tx);});
            let mut footer = row().padding(16.0).gap(8.0).justify_end().child(inspect);
            let finished = submitted.state.finished();
            let dismissible = can_dismiss(s, submitted);
            let dismiss_id = id.clone();
            let close_to = opener.clone();
            let dismiss = small_button(
                item_key("checkout-dismiss-recovery", &owner, path),
                if finished {
                    "Close result"
                } else {
                    "Dismiss after inspection"
                },
                format!(
                    "Dismiss the recorded result for {} in {} on host {}. Sends no mutation.",
                    path, owner.session, owner.host
                ),
                None,
                p,
            )
            .press_on_return();
            footer = footer.child(if dismissible {
                dismiss.on_press(move |s: &mut Shell, tx: &mut Tx| {
                    if !matches!(&s.dashboard.checkout_dialog, Some(Dialog::Result { id, .. }) if id == &dismiss_id)
                        || !entry(s, &dismiss_id).is_some_and(|e| can_dismiss(s,e))
                    {
                        return;
                    }
                    if let Some(live) = &mut s.live && live.client.dismiss(&dismiss_id).is_ok() {
                        s.dashboard.checkout_dialog = None;
                        tx.focus(close_to.clone(), false);
                    }
                })
            } else {
                dismiss.aria_disabled(true)
            });
            Some(overlay(
                frame(&owner, path, &title, opener.clone(), p)
                    .child(body)
                    .child(footer),
                p,
            ))
        }
    }
}

/// A checkout may disappear after a lost response. The recovery record remains reachable on the
/// original effort's dashboard even when the lane no longer exists.
pub(super) fn recovery(s: &Shell, target: &Target, p: &Palette) -> Option<El> {
    let live = s.live.as_ref()?;
    let entries: Vec<_> = live
        .client
        .submissions()
        .iter()
        .filter(|e| {
            e.op == "checkout.action"
                && e.host == target.host
                && e.params["effort"] == target.session
        })
        .collect();
    if entries.is_empty() {
        return None;
    }
    let mut card = col()
        .key(target.key("checkout-recovery"))
        .gap(8.0)
        .px(16.0)
        .py(8.0)
        .child(text("Checkout actions").font(SM_MEDIUM).color(p.fg));
    for e in entries {
        let path = e.params["path"].as_str()?;
        let id = e.id.clone();
        let opener = item_key("checkout-recovery-open", target, &id);
        let open = opener.clone();
        card=card.child(small_button(opener,&format!("{} · {}",e.params["action"].as_str()?,path),format!("Review the recorded action for {path} in {} on host {}. Does not repeat the operation.",target.session,target.host),None,p)
            .press_on_return()
            .on_press(move |s: &mut Shell, _: &mut Tx| {s.dashboard.close_operator_popups();s.dashboard.checkout_dialog=Some(Dialog::Result{id:id.clone(),opener:open.clone(),auto_close:false});}));
    }
    Some(card)
}

impl Shell {
    pub(crate) fn poll_checkout_success(&mut self, now: f64, tx: &mut Tx) -> bool {
        let live = self.live.as_ref();
        let mut changed = false;
        let mut fresh = Vec::new();
        self.dashboard.checkout_notices.retain_mut(|notice| {
            if notice.result.is_none() {
                let Some(entry) =
                    live.and_then(|l| l.client.submissions().iter().find(|e| e.id == notice.id))
                else {
                    return false;
                };
                match &entry.state {
                    State::Settled(result)
                        if result["exitCode"].as_u64() == Some(0)
                            && result["conflicts"].as_array().is_some_and(Vec::is_empty) =>
                    {
                        notice.result =
                            Some(result["text"].as_str().unwrap_or_default().to_owned());
                        notice.since = Some(now);
                        fresh.push((
                            notice.id.clone(),
                            notice.viewer.clone(),
                            notice.opener.clone(),
                        ));
                        changed = true;
                    }
                    State::Settled(_) | State::Refused(_) => return false,
                    _ => return true,
                }
            }
            let due = 5.0 - (now - *notice.since.get_or_insert(now));
            if due <= 0.0 {
                changed = true;
                false
            } else {
                tx.wake_after(std::time::Duration::from_secs_f64(due));
                true
            }
        });
        for (id, viewer, opener) in fresh {
            if matches!(&self.dashboard.checkout_dialog,Some(Dialog::Result{id:shown,auto_close:true,..}) if shown==&id)
            {
                self.dashboard.checkout_dialog = None;
                if self.nav.open_target() == Some(&viewer) {
                    tx.focus(opener, false);
                }
            }
        }
        changed
    }
}

pub(super) fn success_cards(s: &Shell, p: &Palette) -> Vec<El> {
    use rune::Shadow;
    s.dashboard.checkout_notices.iter().rev().filter_map(|notice| {
        let output=notice.result.as_ref()?;
        let owner=&notice.owner;let path=&notice.path;let id=notice.id.clone();
        let prefix=if notice.copied{"checkout-copy-toast"}else{"checkout-action-toast"};
        let help=if notice.copied{format!("Copied {path} from host {} to the clipboard.",owner.host)}else{format!("{} for {path} in {} on host {}. Review the receipt on its owner dashboard.",notice.title,owner.session,owner.host)};
        let mut card=col().key(item_key(prefix,owner,path)).role("status").label(notice.title.clone()).description(help)
            .padding(14.0).gap(2.0).radius(8.0).fill(p.popover).border(1.0,p.popover_border).border_layout()
            .box_shadow(Shadow{x:0.0,y:10.0,blur:30.0,spread:0.0,color:rune::Color::BLACK.alpha(0.25),inset:false})
            .child(row().gap(8.0).center_y().child(icon(&theme::CIRCLE_CHECK,16.0).color(p.success_fg)).child(text(notice.title.clone()).font(SM_MEDIUM).color(p.fg)));
        if !notice.copied && s.nav.open_target()!=Some(owner){card=card.child(text(format!("{} on host {}",owner.session,owner.host)).font(theme::XS).color(p.muted));}
        let dismiss_help=if notice.copied{format!("Dismiss the copied-path notification for {path}. It does not change the clipboard.")}else{format!("Dismiss this notification for {path} in {} on host {}. The recorded owner result remains available.",owner.session,owner.host)};
        Some(card.children((!output.is_empty()).then(||text(output.clone()).key(item_key(&format!("{prefix}-item"),owner,path)).font(SM).color(p.muted).wrap()))
            .child(row().key(item_key(&format!("{prefix}-dismiss"),owner,path)).role("button").label("Dismiss").description(dismiss_help)
                .focusable(true).press_on_return().focus_ring(2.0,-2.0,p.ring).pin(None,Some(-6.0),Some(-6.0),None).size(22.0,22.0).center().radius(11.0).fill(p.popover).border(1.0,p.popover_border).hover_fill(p.accent)
                .child(icon(&theme::X,12.0).color(p.muted)).on_press(move |s:&mut Shell,_:&mut Tx|s.dashboard.checkout_notices.retain(|n|n.id!=id))))
    }).collect()
}
