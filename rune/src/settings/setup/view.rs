use std::fmt::Write;

use rune::tok::{Family, TextStyle};
use rune::{Align, Color, El, Icon, ScrollSpec, Side, Span, Tx, col, el, icon, row, text};
use serde_json::json;

use super::{History, State};
use crate::Shell;
use crate::engine::HostStatus;
use crate::engine::config::IncidentSummary;
use crate::integrations::setup_read::{Authentication, Cli, Status};
use crate::settings::setup_action_receipt::{Identity, Source};
use crate::settings::setup_actions::{
    CANCEL_REMOVE, CANCEL_TERMINAL, CONFIRM_REMOVE, CONFIRM_TERMINAL, Control, Harness, REMOVE,
    SAVE, SavedKey, TERMINAL_PREVIEW_HELP, TerminalAction,
};
use crate::settings::view::{card, group, section};
use crate::theme::{self, Palette, SM, SM_MEDIUM, XS, XS_MEDIUM};

const CHECK: &str = "setup-check-again";
const INCIDENTS: &str = "setup-view-incidents";
const REMOVAL_CONFIRMATION: &str = "setup-linear-removal-confirmation";
const TERMINAL_CONFIRMATION: &str = "setup-terminal-confirmation";
// The renderer uses the browser's filled `summary::marker` inside the label line.
static DISCLOSURE_CLOSED: Icon = Icon {
    name: "setup-disclosure-closed",
    view: 10.0,
    body: r#"<path fill="currentColor" d="M0 0.5L8 5 0 9.5Z"/>"#,
};
static DISCLOSURE_OPEN: Icon = Icon {
    name: "setup-disclosure-open",
    view: 10.0,
    body: r#"<path fill="currentColor" d="M0 1H9L4.5 9Z"/>"#,
};

const GUIDE: &str = "setup-guide";
const GUIDE_RETRY: &str = "setup-guide-check-again";
const GUIDE_OPEN: &str = "setup-guide-open-setup";
pub(super) const REMINDER_PREFIX: &str = "rex-effort:setup-reminder-dismissed:";

fn reminder_key(id: &str, label: &str, command: &str) -> String {
    format!(
        "{REMINDER_PREFIX}{}",
        serde_json::json!([id, label, command])
    )
}

fn dismissed(state: &State, item: &Check) -> bool {
    !item.required
        && item
            .reminder
            .as_ref()
            .is_some_and(|key| state.dismissed.contains(key))
}

pub(super) fn valid_reminder(state: &State, key: &str, dismiss: bool) -> bool {
    state.snapshot.as_ref().is_some_and(|snapshot| {
        checks(state, snapshot).iter().any(|item| {
            !item.required
                && item.reminder.as_deref() == Some(key)
                && if dismiss {
                    item.evidence.is_none() && !dismissed(state, item)
                } else {
                    dismissed(state, item)
                }
        })
    })
}

fn dismissed_issues(state: &State) -> bool {
    state.snapshot.as_ref().is_some_and(|snapshot| {
        checks(state, snapshot)
            .iter()
            .any(|item| item.evidence.is_none() && dismissed(state, item))
    })
}

fn guide_status(state: &State) -> &'static str {
    if state.failed || state.github_failed() {
        "Check failed · Status unknown"
    } else if state.snapshot.is_some() && (state.stale || state.github_stale) {
        "Results stale · Check again"
    } else if state.snapshot.is_none() {
        if state.probe.is_some() {
            "Checking…"
        } else {
            "Setup not checked"
        }
    } else {
        ""
    }
}

fn guide_checks(state: &State) -> Vec<Check> {
    state.snapshot.as_ref().map_or_else(Vec::new, |snapshot| {
        // Preserve the optional harness reminders. Linear contributes only when a
        // full Setup check or verified change established a configured local source.
        // The guide itself neither discovers credentials nor invents a Linear issue.
        let configured_linear = state
            .actions
            .linear
            .is_some_and(|(source, _)| matches!(source, Source::Saved | Source::Environment));
        checks(state, snapshot)
            .into_iter()
            .filter(|item| {
                (item.required
                    || matches!(item.id, "harness" | "harness-auth" | "skills")
                    || (item.id == "linear" && configured_linear))
                    && !dismissed(state, item)
            })
            .collect()
    })
}

/// The sidebar's SetupChecklist trigger and its progress, based on the same readiness state as Settings.
pub(crate) fn guide(state: &State, p: &Palette) -> El {
    let items = guide_checks(state);
    let complete = items.iter().filter(|item| item.evidence.is_some()).count();
    let missing_required = items
        .iter()
        .filter(|item| item.required && item.evidence.is_none())
        .count();
    let total = items.len();
    let status = guide_status(state);
    let reminder_status = if dismissed_issues(state) {
        "Optional reminders dismissed"
    } else {
        ""
    };
    let displayed_status = if status.is_empty() {
        reminder_status
    } else {
        status
    };
    let (count, label) = if total == 0 {
        (
            if status == "Checking…" {
                "Checking…"
            } else {
                "Status unknown"
            }
            .to_owned(),
            status.to_owned(),
        )
    } else {
        let label = if !status.is_empty() {
            status.into()
        } else if missing_required != 0 {
            format!("Setup · {missing_required} to check")
        } else if total == complete {
            if reminder_status.is_empty() {
                "Setup checked".into()
            } else {
                reminder_status.into()
            }
        } else {
            format!("Setup · {} optional", total - complete)
        };
        (format!("{complete}/{total}"), label)
    };
    let detail = if displayed_status.is_empty() || total == 0 {
        count.clone()
    } else {
        format!("{count} · {displayed_status}")
    };
    let done = total != 0 && complete == total;
    let mut progress = row()
        .key("setup-guide-progress")
        .role("progressbar")
        .label("Setup progress")
        .description(detail)
        .mt(8.0)
        .h(2.0)
        .radius(1.0)
        .fill(p.muted_surface);
    if total != 0 {
        progress = progress
            .range_value(complete as f64, 0.0, total as f64)
            .child(
                row()
                    .h_full()
                    .w_frac(complete as f32 / total as f32)
                    .radius(1.0)
                    .fill(if displayed_status.is_empty() {
                        p.success_fg
                    } else {
                        p.muted
                    }),
            );
    }
    col()
        .key(GUIDE)
        .role("button")
        .label(format!("Setup guide · {label}"))
        .description(format!("Open the local setup checklist. {label}. Known required checks cover Rex installation and link, GitHub CLI and authentication."))
        .expanded(state.guide_open)
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .press_on_return()
        .hover_fill(p.accent)
        .on_press(|s: &mut Shell, tx: &mut Tx| s.open_setup_guide(tx))
        .border(1.0, p.border)
        .border_layout()
        .radius(6.0)
        .px(10.0)
        .py(8.0)
        .child(row().gap(8.0).center_y()
            .child(icon(if done { &theme::CIRCLE_CHECK } else { &theme::CIRCLE_ALERT }, 14.0)
                .color(if total == 0 { p.muted } else if done { p.success_fg } else if missing_required != 0 { p.destructive } else { p.warning_fg }).a11y_hidden())
            .child(text("Setup guide").font(XS_MEDIUM).color(p.fg).grow(1.0))
            .child(text(count).font(XS).color(p.fg.alpha(0.7))))
        .children((total != 0 && !displayed_status.is_empty()).then(||
            text(displayed_status).key("setup-guide-status").role("status").font(XS).color(p.muted).wrap().mt(4.0)))
        .child(progress)
}

fn check_problem(state: &State) -> Option<&'static str> {
    if state.probe.is_none() {
        Some("Local setup checks are unavailable in this window.")
    } else if state.checking() {
        Some("A local setup check is already in progress.")
    } else {
        None
    }
}

pub(crate) fn guide_popup(state: &State, width: f32, p: &Palette) -> El {
    let items = guide_checks(state);
    let status = guide_status(state);
    let ready = !items.is_empty()
        && items
            .iter()
            .filter(|item| item.required)
            .all(|item| item.evidence.is_some());
    let problem = check_problem(state);
    let can_check = problem.is_none();
    let help = "Recheck Rex, the local Effort link, GitHub CLI and active account, and the default harness on this Mac.";
    let mut actions = row().gap(8.0).center_y();
    let retry = row()
        .key(GUIDE_RETRY)
        .role("button")
        .label("Check again")
        .description(problem.map_or_else(|| help.to_owned(), |reason| format!("{help} {reason}")))
        .focusable(true)
        .h(28.0)
        .px(7.0)
        .center_y()
        .radius(6.0)
        .border(1.0, p.border)
        .border_layout()
        .fill(if p.dark {
            p.input.alpha(p.input.a * 0.32)
        } else {
            p.bg
        })
        .child(text("Check again").font(SM_MEDIUM).color(p.fg));
    actions = actions.child(if can_check {
        retry
            .autofocus()
            .press_on_return()
            .hover_fill(p.accent)
            .on_press(|s: &mut Shell, tx: &mut Tx| s.check_global_setup(tx))
    } else {
        retry.disabled(true).opacity(0.64)
    });
    let open = row().key(GUIDE_OPEN).role("link").label("Open Setup")
        .description("Open Settings, Setup on this Mac, with the full local setup checks and incident history.")
        .focusable(true).press_on_return().h(28.0).px(8.0).center_y().radius(4.0).hover_fill(p.accent)
        .on_press(|s: &mut Shell, tx: &mut Tx| s.open_setup_from_guide(tx))
        .child(text("Open Setup").font(XS).color(p.fg).spans(vec![Span::new(0, "Open Setup".len()).underline(p.fg)]));
    actions = actions.child(if can_check { open } else { open.autofocus() });
    let mut body = col().key("setup-guide-content").gap(8.0).min_h(0.0);
    if state.reminder_error {
        body = body.child(message(
            "setup-reminder-save-error",
            "alert",
            "Could not save the reminder preference.",
            p.error_fg,
        ));
    }
    if !status.is_empty() {
        body = body.child(
            text(status)
                .key("setup-guide-popup-status")
                .role(if state.failed || state.github_failed() {
                    "alert"
                } else {
                    "status"
                })
                .font(XS)
                .color(p.muted)
                .wrap(),
        );
    }
    let mut issues = col()
        .key("setup-guide-issues")
        .role("list")
        .label("Setup checks needing attention");
    let issues_to_show: Vec<_> = items
        .into_iter()
        .filter(|item| item.evidence.is_none())
        .collect();
    let count = issues_to_show.len();
    for (index, item) in issues_to_show.into_iter().enumerate() {
        let detail = if item.required {
            format!("Needs setup. {}", item.detail)
        } else if item.id == "linear" {
            format!("Optional. {}", item.detail)
        } else if item.known_missing {
            format!("Optional. Not found. {}", item.detail)
        } else if item.reminder.is_some() {
            format!("Optional. Not verified. {}", item.detail)
        } else {
            format!(
                "Optional. Not checked by this native build. {}",
                item.detail
            )
        };
        let color = if item.required {
            p.error_fg
        } else {
            p.warning_fg
        };
        let mut entry =
            row()
                .key(format!("setup-guide-issue-{}", item.id))
                .role("listitem")
                .label(item.label.clone())
                .description(detail.clone())
                .help(detail)
                .gap(8.0)
                .py(6.0)
                .h(if item.required { 32.0 } else { 40.0 }
                    + if index + 1 == count { 0.0 } else { 1.0 })
                .center_y()
                .child(
                    row()
                        .size(16.0, 16.0)
                        .center()
                        .child(el().size(14.0, 14.0).radius(7.0).border(1.2, color))
                        .a11y_hidden(),
                )
                .child(
                    text(item.label.clone())
                        .font(SM_MEDIUM)
                        .color(p.fg)
                        .min_w(0.0)
                        .grow(1.0)
                        .truncate(),
                )
                .children((!item.required && item.reminder.is_none()).then(|| {
                    text(if item.id == "linear" {
                        "Not verified"
                    } else if item.known_missing {
                        "Not found"
                    } else {
                        "Not checked"
                    })
                    .font(XS)
                    .color(p.muted)
                }))
                .children(
                    item.reminder
                        .as_ref()
                        .map(|_| reminder_button(&item, true, p)),
                )
                .children(
                    state
                        .terminal_action(item.id)
                        .filter(|action| action.requires_verified_harness())
                        .map(|action| compact_terminal_trigger(action, p)),
                );
        if index + 1 != count {
            entry = entry
                .border_sides([0.0, 0.0, 1.0, 0.0], p.border)
                .border_layout();
        }
        issues = issues.child(entry);
    }
    if count != 0 {
        body = body.child(issues);
    }
    if ready {
        body = body.child(
            text("Required checks complete.")
                .font(XS)
                .color(p.fg)
                .wrap(),
        );
    }
    col()
        .key("setup-guide-popup")
        .role("dialog")
        .label("Setup guide")
        .description(
            "Local setup checks and optional reminders. Check again or open the full Setup page.",
        )
        .focus_group()
        .anchored(GUIDE, Side::Top, Align::Center, 4.0)
        .anchored_round()
        .w((width - 25.0).max(160.0))
        .max_h(380.0)
        .padding(26.0)
        .gap(8.0)
        .radius(8.0)
        .fill(p.popover)
        .border(1.0, p.popover_border)
        .border_layout()
        .modal_tx(true, |s: &mut Shell, tx: &mut Tx| s.close_setup_guide(tx))
        .child(
            text("Setup guide")
                .font(TextStyle::new(14.0, 600.0).lh(14.0))
                .color(p.fg),
        )
        .child(body.scroll(ScrollSpec::default()))
        .child(actions)
}

pub fn page(state: &State, body: El, p: &Palette) -> El {
    body.child(readiness(state, p))
        .child(group(
            "setup-linear",
            "Linear API key",
            "Stored globally for this Effort home in macOS Keychain. A saved key takes precedence over the inherited environment. Removing it does not revoke it in Linear.",
            vec![linear_key(state, p)],
            p,
        ))
        .child(group(
            "setup-incidents",
            "Local incident history",
            "Recent errors and hangs from this device. The preview contains event codes, build information and counts.",
            vec![history(state, p)],
            p,
        ))
}

fn action_button(
    control: Control,
    enabled: bool,
    p: &Palette,
    press: impl Fn(&mut Shell, &mut Tx) + 'static,
) -> El {
    let primary = control.id == SAVE.id;
    let control_fill = if p.dark {
        p.input.alpha(p.input.a * 0.32)
    } else {
        p.bg
    };
    let button = row()
        .key(control.id)
        .role("button")
        .label(control.label)
        .description(control.help)
        .h(32.0)
        .px(11.0)
        .radius(8.0)
        .border(1.0, if primary { p.fg } else { p.input })
        .border_layout()
        .fill(if primary { p.fg } else { control_fill })
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .center_y()
        .child(
            text(control.label)
                .font(SM_MEDIUM)
                .color(if primary { p.bg } else { p.fg })
                .a11y_hidden(),
        );
    if enabled {
        button
            .press_on_return()
            .hover_fill(if primary { p.fg.alpha(0.9) } else { p.accent })
            .on_press(press)
    } else {
        button.disabled(true).opacity(0.64)
    }
}

fn linear_key(state: &State, p: &Palette) -> El {
    let actions = &state.actions;
    let can_manage = actions.client.ready();
    let editor = actions.client.editor();
    let mut body = col().key("setup-linear-key-row").px(16.0).pt(12.0).pb(4.0)
        .child(col().gap(4.0)
        .child(text("API key").font(SM_MEDIUM).color(p.fg))
        .child(text(if can_manage {
            "Enter a key from Linear → Settings → Security & access. A read-only identity check must pass before replacing the saved key."
        } else {
            "Enter or replace the key in the native Effort desktop app on this Mac. Other platforms can use LINEAR_API_KEY."
        }).wrap().max_w(672.0).font(XS.lh(18.0)).color(p.muted)));
    if can_manage {
        let enabled = actions.client.can_start();
        body = body.child(
            row()
                .key("setup-linear-actions")
                .gap(8.0)
                .center_y()
                .py(8.0)
                .child(
                    editor
                        .field(SM)
                        .h(32.0)
                        .px(10.0)
                        .grow(1.0)
                        .min_w(0.0)
                        .radius(8.0)
                        .border(1.0, p.input)
                        .border_layout()
                        .fill(if p.dark {
                            p.input.alpha(p.input.a * 0.32)
                        } else {
                            p.bg
                        })
                        .focus_ring(2.0, -2.0, p.ring)
                        .disabled(!enabled || editor.is_removing())
                        .on_secret_edit(|s: &mut Shell| {
                            s.global_setup.actions.client.keys().draft()
                        }),
                )
                .child(action_button(
                    SAVE,
                    enabled && editor.can_save(),
                    p,
                    |s, tx| s.global_setup.actions.save(tx),
                ))
                .child(action_button(
                    REMOVE,
                    enabled && editor.can_remove(),
                    p,
                    |s, tx| {
                        if s.global_setup.actions.client.keys().request_remove() {
                            tx.read_scroll_offset(
                                "settings-scroll",
                                |s: &mut Shell, position, tx| {
                                    s.global_setup.actions.removal_scroll =
                                        position.map(|p| p.offset);
                                    tx.scroll_into_view_in("settings-scroll", REMOVAL_CONFIRMATION);
                                    tx.focus(CANCEL_REMOVE.id, true);
                                },
                            );
                        }
                    },
                )),
        );
        if editor.is_removing() {
            body = body.child(col().key(REMOVAL_CONFIRMATION).mt(4.0).gap(8.0).child(text("Remove the saved key from this Mac? This does not revoke it in Linear.").font(SM).color(p.fg).wrap())
                .child(row().gap(8.0)
                    .child(action_button(CONFIRM_REMOVE, enabled, p, |s, tx| s.global_setup.actions.remove(tx)))
                    .child(action_button(CANCEL_REMOVE, enabled, p, |s, tx| {
                        s.global_setup.actions.client.keys().cancel();
                        s.global_setup.actions.restore_removal_scroll(tx);
                        tx.focus(REMOVE.id, true);
                    }))));
        }
    }
    if actions.client.refresh_pending() {
        body = body.child(text("Engine refresh pending; reconnect to apply saved credentials to active work.").font(XS).color(p.muted).wrap().mt(4.0))
            .child(action_button(Control { id: "setup-linear-refresh", label: "Retry engine refresh", help: "Retry applying the verified local credential change without writing the key again." }, actions.client.can_start(), p, |s, tx| s.global_setup.actions.retry_refresh(tx)).mt(4.0));
    }
    if let Some(message) = actions.message {
        body = body.child(
            text(message)
                .key("setup-action-status")
                .role("status")
                .font(SM)
                .wrap()
                .color(p.fg)
                .py(8.0),
        );
    } else {
        // The renderer's empty live status paragraph still supplies its py-2.
        body = body.child(el().h(16.0));
    }
    body
}

fn terminal_title(action: TerminalAction) -> &'static str {
    match action.id() {
        "rex" => "Set up Rex",
        "rex-link" => "Connect Rex",
        "github" => "Set up GitHub CLI",
        "github-auth" => "Sign in to GitHub",
        "harness" => "Set up default harness",
        "harness-auth" if action.harness() == Harness::Codex => "Sign in to Codex",
        "harness-auth" if action.harness() == Harness::Claude => "Sign in to Claude",
        "skills" if action.harness() == Harness::Codex => "Set up Effort skill",
        "skills" if action.harness() == Harness::Claude => "Set up Effort plugin",
        "linear" => "Set up Linear",
        _ => "Review setup command",
    }
}

fn compact_terminal_trigger(action: TerminalAction, p: &Palette) -> El {
    row()
        .key(format!("setup-guide-terminal-preview-{}",action.id()))
        .role("button")
        .label(format!("Review setup command: {}", terminal_title(action)))
        .description("Review the fixed command in Settings, Setup. Terminal opens only after explicit confirmation.")
        .focusable(true).press_on_return().focus_ring(2.0,-2.0,p.ring)
        .size(28.0,28.0).center().radius(8.0).hover_fill(p.accent)
        .child(icon(&theme::TERMINAL,14.0).color(p.muted).a11y_hidden())
        .on_press(move |s: &mut Shell, tx: &mut Tx| {
            if s.global_setup.terminal_action(action.id()) == Some(action) {
                s.open_setup_from_guide(tx);
                tx.focus_when_shown(action.trigger_id(),true);
            }
        })
}

fn terminal_trigger(action: TerminalAction, enabled: bool, p: &Palette) -> El {
    let button = row()
        .key(action.trigger_id())
        .role("button")
        .label(format!("Open Terminal: {}", terminal_title(action)))
        .description(TERMINAL_PREVIEW_HELP)
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .size(28.0, 28.0)
        .center()
        .radius(8.0)
        .child(icon(&theme::TERMINAL, 14.0).color(p.fg).a11y_hidden());
    if enabled {
        button
            .press_on_return()
            .hover_fill(p.accent)
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                s.global_setup.request_terminal(action, tx);
                if s.global_setup.actions.preview.pending().is_some() {
                    tx.scroll_into_view_in("settings-scroll", TERMINAL_CONFIRMATION);
                    tx.focus(CANCEL_TERMINAL.id, true);
                }
            })
    } else {
        button.disabled(true).opacity(0.64)
    }
}

fn terminal_confirmation(state: &State, action: TerminalAction, p: &Palette) -> El {
    let actions = &state.actions;
    let ready = actions
        .preview
        .pending()
        .is_some_and(|action| actions.client.preview_ready(action));
    col().key(TERMINAL_CONFIRMATION).px(16.0).py(8.0).gap(8.0)
        .child(text(terminal_title(action)).font(SM_MEDIUM).color(p.fg))
        .child(text("Terminal will display the fixed setup commands. Press Enter there to run, or Ctrl-C to cancel.").font(XS).color(p.muted).wrap())
        .child(row().gap(8.0)
            .child(action_button(CONFIRM_TERMINAL, ready && actions.client.can_start(), p, |s, tx| s.global_setup.confirm_terminal(tx)))
            .child(action_button(CANCEL_TERMINAL, true, p, |s, tx| {
                let trigger = s.global_setup.actions.preview.pending().map(TerminalAction::trigger_id);
                s.global_setup.cancel_terminal(tx);
                if let Some(trigger) = trigger {
                    tx.scroll_into_view_in("settings-scroll", trigger.clone());
                    if s.global_setup.actions.client.can_start() {
                        tx.focus(trigger, true);
                    } else {
                        tx.focus("settings-section-setup", true);
                    }
                }
            })))
}

fn readiness(state: &State, p: &Palette) -> El {
    let problem = check_problem(state);
    let can_check = problem.is_none();
    let help = "Check Rex, the local Effort link, GitHub CLI and active account, and the default harness on this Mac. Checks never install or sign in.";
    let mut action = row()
        .key(CHECK)
        .role("button")
        .label("Check again")
        .description(problem.map_or_else(|| help.to_owned(), |reason| format!("{help} {reason}")))
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .h(32.0)
        .px(11.0)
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
            text("Check again")
                .font(SM_MEDIUM)
                .color(p.fg)
                .a11y_hidden(),
        );
    if can_check {
        action = action
            .press_on_return()
            .hover_fill(p.accent)
            .on_press(|s: &mut Shell, tx: &mut Tx| s.check_global_setup(tx));
    } else {
        action = action.disabled(true).opacity(0.64);
    }
    let mut results = Vec::new();
    if state.reminder_error {
        results.push(message(
            "setup-reminder-save-error",
            "alert",
            "Could not save the reminder preference.",
            p.error_fg,
        ));
    }
    if state.checking() {
        let copy = if state.snapshot.is_some() {
            "Checking setup… Showing last checked results."
        } else {
            "Checking setup…"
        };
        results.push(message("setup-checking", "status", copy, p.fg));
    } else if state.snapshot.is_none() && !state.failed {
        results.push(message(
            "setup-unknown",
            "status",
            "Setup status unknown.",
            p.fg,
        ));
    }
    if state.failed || state.github_failed() {
        results.push(message(
            "setup-check-failed",
            "alert",
            "Setup check failed. Retained results are from the last check. Check again.",
            p.fg,
        ));
    } else if state.stale || state.github_stale {
        results.push(message(
            "setup-stale",
            "status",
            "Setup results are stale. Retained results are from the last check. Check again.",
            p.fg,
        ));
    }
    if let Some(snapshot) = &state.snapshot {
        let mut rows = col()
            .key("setup-status-list")
            .role("list")
            .label("Local setup checks")
            .px(16.0);
        let items = checks(state, snapshot);
        let count = items.len();
        for (index, item) in items.into_iter().enumerate() {
            let mut controls = Vec::new();
            if dismissed(state, &item) {
                controls.push(reminder_button(&item, false, p));
            }
            // Dynamic auth and skills commands are offered only for the
            // current, verified local harness; fixed actions are unchanged.
            if state.actions.client.ready()
                && let Some(action) = state.terminal_action(item.id)
            {
                controls.push(terminal_trigger(
                    action,
                    state.actions.client.can_start(),
                    p,
                ));
            }
            let entry = local_status_row(
                &item,
                controls,
                state.actions.terminal_messages.get(item.id).copied(),
                p,
            );
            rows = rows.child(if index + 1 == count {
                entry
            } else {
                entry
                    .border_sides([0.0, 0.0, 1.0, 0.0], p.border)
                    .border_layout()
            });
        }
        results.push(rows);
        if let Some(action) = state.actions.preview.pending()
            && state.terminal_preview_valid()
        {
            results.push(terminal_confirmation(state, action, p));
        }
        results.push(
            text(if state.stale {
                "Checked over a minute ago."
            } else {
                "Checked within the last minute."
            })
            .key("setup-last-checked")
            .font(XS)
            .color(p.muted)
            .px(16.0)
            .py(8.0),
        );
    }
    section(
        "setup-readiness".into(),
        "Global setup on this Mac",
        if state.actions.client.ready() {
            "This setup applies across projects on this Mac. Rex and GitHub are required checks. Harnesses and Linear are optional. Open a setup command in Terminal when you need it; checks never install or sign in."
        } else {
            "This setup applies across projects on this Mac. Rex and GitHub are required checks. Harnesses and Linear are optional. Open setup commands in the Effort desktop app. Checks never install or sign in."
        },
        Some(action),
        p,
    ).child(card("setup-readiness", results, p))
}

struct GithubRows<'a> {
    cli_evidence: Option<&'a str>,
    cli_detail: String,
    auth_evidence: Option<&'static str>,
    auth_detail: String,
}

fn github_rows(state: &State, found: bool) -> GithubRows<'_> {
    let result = state.github.state().result.as_ref();
    if let Some(value) =
        result.filter(|_| state.github_outcome == Status::Checked && !state.github_stale)
    {
        let (cli_evidence, cli_detail) = match &value.cli {
            Cli::Ready(version) => (Some(version.as_str()), "Executable and version verified."),
            Cli::Missing => (None, "Install gh, then check again."),
            Cli::Unknown => (
                None,
                "Could not verify the version; command failed, timed out or returned an unsupported response.",
            ),
        };
        let (auth_evidence, auth_detail) = match value.authentication {
            Authentication::Ready => (
                Some("Active account · API identity verified"),
                "Active account authenticated. Repository permissions are not checked.",
            ),
            Authentication::Attention => (
                None,
                "Could not verify the active account. Run gh auth login, then check again.",
            ),
            Authentication::Unknown => (
                None,
                "Install gh, then run gh auth login. Repository permissions are not checked.",
            ),
        };
        return GithubRows {
            cli_evidence,
            cli_detail: cli_detail.into(),
            auth_evidence,
            auth_detail: auth_detail.into(),
        };
    }

    let reason = match state.github_outcome {
        Status::TimedOut => "GitHub check timed out. Check again.",
        Status::Incompatible => "Update the Effort desktop app to verify GitHub here.",
        Status::Unavailable => state
            .github_unavailable
            .unwrap_or("Could not verify GitHub. Check again."),
        _ if state.github_stale => "GitHub results are stale. Check again.",
        _ => "Check again to verify.",
    };
    let prior_version = result.and_then(|v| match &v.cli {
        Cli::Ready(version) => Some(version.as_str()),
        _ => None,
    });
    let prior_account = result.is_some_and(|v| v.authentication == Authentication::Ready);
    let local = if found {
        "Executable found; version unverified."
    } else {
        "Executable could not be found."
    };
    GithubRows {
        // The local metadata check still establishes executable presence when a
        // helper has not verified a version. Its label and help distinguish that
        // evidence from a completed GitHub version or account check.
        cli_evidence: (found && result.is_none() && !state.failed && !state.stale)
            .then_some("Executable found"),
        cli_detail: match prior_version {
            Some(version) => format!("Last verified version {version}. {reason}"),
            None => format!("{local} {reason}"),
        },
        auth_evidence: None,
        auth_detail: if prior_account {
            format!(
                "Active account verified at the last check. {reason} Repository permissions are not checked."
            )
        } else {
            format!("Active account unverified. {reason} Repository permissions are not checked.")
        },
    }
}

struct Check {
    id: &'static str,
    label: String,
    required: bool,
    evidence: Option<String>,
    detail: String,
    known_missing: bool,
    reminder: Option<String>,
}

impl Check {
    fn new(
        id: &'static str,
        label: &str,
        required: bool,
        evidence: Option<&str>,
        detail: &str,
    ) -> Self {
        Self {
            id,
            label: label.into(),
            required,
            evidence: evidence.map(str::to_owned),
            detail: detail.into(),
            known_missing: false,
            reminder: None,
        }
    }

    fn with_reminder(mut self, command: Option<&str>) -> Self {
        self.reminder = command.map(|command| reminder_key(self.id, &self.label, command));
        self
    }
}

fn reminder_button(item: &Check, dismiss: bool, p: &Palette) -> El {
    let key = item
        .reminder
        .clone()
        .expect("a reminder has an exact command identity");
    let (id, label) = if dismiss {
        ("setup-guide-dismiss", "Dismiss")
    } else {
        ("setup-show-reminder", "Show reminder")
    };
    row().key(format!("{id}-{}", item.id)).role("button")
        .label(format!("{}: {}", if dismiss { "Dismiss reminder" } else { label }, item.label))
        .description(if dismiss { "Hide this optional setup reminder from the guide and progress count. Restore it in Settings, Setup." } else { "Restore this optional setup reminder to the guide and progress count." })
        .focusable(true).press_on_return().focus_ring(2.0, -2.0, p.ring).center_y().h(28.0).px(8.0).radius(6.0)
        .hover_fill(p.accent)
        .on_press(move |s: &mut Shell, tx: &mut Tx| s.set_setup_reminder(&key, dismiss, tx))
        .child(text(label).font(SM_MEDIUM).color(p.fg))
}

fn checks(state: &State, snapshot: &super::Snapshot) -> Vec<Check> {
    let link_detail = match state.link {
        HostStatus::Ready if snapshot.link != HostStatus::Ready => {
            "Effort link reconnected. Check again to verify."
        }
        HostStatus::Ready => "Effort link connected.",
        HostStatus::RexDown => "Effort link disconnected. Check again after reconnecting.",
        _ => "The local Effort engine is unavailable, so its Rex link cannot be checked.",
    };
    let github = github_rows(state, snapshot.tools.github);
    let mut items = vec![
        Check::new(
            "rex",
            "Rex installed",
            true,
            snapshot.tools.rex.then_some("Executable found"),
            if snapshot.tools.rex {
                "Executable found in this app’s search paths. Version has not been checked."
            } else {
                "Executable could not be found in this app’s search paths."
            },
        ),
        Check::new(
            "rex-link",
            "Rex server / Effort link",
            true,
            (state.link == HostStatus::Ready && state.link == snapshot.link)
                .then_some("Live Effort link verified"),
            link_detail,
        ),
        Check::new(
            "github",
            "GitHub CLI",
            true,
            github.cli_evidence,
            &github.cli_detail,
        ),
        Check::new(
            "github-auth",
            "GitHub authentication",
            true,
            github.auth_evidence,
            &github.auth_detail,
        ),
        Check::new(
            "linear",
            "Linear",
            false,
            state
                .actions
                .linear
                .filter(|(_, identity)| {
                    state.actions.linear_verified() && *identity == Identity::Ready
                })
                .map(|_| "API identity verified"),
            match state.actions.linear {
                Some((_, Identity::Ready)) if !state.actions.linear_verified() => {
                    "Linear identity was verified at the last check. Check again to verify."
                }
                Some((Source::Saved, Identity::Ready)) => {
                    "Saved Keychain key validated. Project access is not checked."
                }
                Some((Source::Environment, Identity::Ready)) => {
                    "Inherited environment key validated. Project access is not checked."
                }
                Some((_, Identity::Attention)) => {
                    "Linear identity check failed. Check the key and connection; previous saved key is unchanged."
                }
                Some((_, Identity::Unknown)) => {
                    "Keychain access unavailable. Unlock or allow access, then check again."
                }
                Some((_, Identity::Optional)) => {
                    "Optional for local briefs and non-Linear work. No key configured."
                }
                _ if state.actions.client.editor().saved() == SavedKey::None => {
                    "Saved key removed. An inherited environment key may still be used."
                }
                _ => {
                    "Optional for local briefs and non-Linear work. Check the key in the Effort desktop app."
                }
            },
        ),
    ];
    let index = items.len() - 1;
    items.splice(index..index, harness_checks(state));
    if state.failed || state.stale {
        for item in &mut items {
            if matches!(item.id, "rex" | "rex-link") {
                item.evidence = None;
            }
        }
    }
    items
}

fn harness_checks(state: &State) -> Vec<Check> {
    use crate::engine::config::SetupHarnessKind;
    let Some(choice) = state.harness.choice.as_ref() else {
        return vec![Check::new(
            "harness",
            "Default harness",
            false,
            None,
            "Check the default harness and its Effort skills in the Effort desktop app.",
        )];
    };
    let commands = state
        .harness
        .identity
        .as_ref()
        .filter(|identity| identity.kind == choice.kind)
        .and_then(|identity| identity.commands.as_ref());
    let Some(kind) = choice.kind else {
        return vec![Check::new(
            "harness",
            "Default harness",
            false,
            None,
            "Custom command: verify installation, authentication and Effort skills in Settings → Agents.",
        ).with_reminder(commands.map(|value| value.harness.as_str()))];
    };
    let skill_name = if kind == SetupHarnessKind::Claude {
        "Effort plugin"
    } else {
        "Effort skill"
    };
    let missing = if kind == SetupHarnessKind::Claude {
        "Install and enable re@rex-effort in Claude Code (see README)."
    } else {
        "Link the rex-effort skill into ~/.agents/skills (see README)."
    };
    let readiness = state
        .harness
        .readiness
        .as_ref()
        .filter(|value| value.kind == kind);
    let mut skills = Check::new(
        "skills",
        skill_name,
        false,
        (state.harness.skills == Some(true)).then_some("Effort commands discovered"),
        match state.harness.skills {
            Some(true) => "Effort commands discovered; hook execution was not tested.",
            Some(false) => missing,
            None => "Owner skill discovery has not verified this harness. Check again.",
        },
    )
    .with_reminder(commands.and_then(|value| value.skills.as_deref()));
    skills.known_missing = state.harness.skills == Some(false);
    let tool_detail = format!(
        "Default profile {}{}: {}",
        choice.profile,
        choice
            .model
            .as_ref()
            .map_or_else(String::new, |model| format!(", model {model}")),
        match readiness.map(|v| &v.cli) {
            Some(Cli::Ready(_)) => "Executable and version verified.",
            Some(Cli::Missing) => "Executable not found.",
            Some(Cli::Unknown) => "Could not verify the version.",
            None => match state.harness.helper_outcome {
                Status::Unavailable => "Could not verify the harness. Check again.",
                Status::TimedOut => "Harness check timed out. Check again.",
                Status::Incompatible => "Update the Effort desktop app to verify the harness here.",
                _ => "version has not been checked.",
            },
        }
    );
    let tool_evidence = readiness.and_then(|v| match &v.cli {
        Cli::Ready(version) => Some(version.as_str()),
        _ => None,
    });
    let auth_ready = readiness.is_some_and(|v| v.authentication == Authentication::Ready);
    let auth_detail = if auth_ready {
        "Harness reports an authenticated account; no agent turn was run."
    } else if readiness.is_some() {
        if kind == SetupHarnessKind::Claude {
            "Run claude auth login, then check again."
        } else {
            "Run codex login, then check again."
        }
    } else {
        "Harness sign-in has not been checked by this native build."
    };
    let mut tool = Check::new(
        "harness",
        &format!("Default harness ({})", choice.agent),
        false,
        tool_evidence,
        &tool_detail,
    )
    .with_reminder(commands.map(|value| value.harness.as_str()));
    tool.known_missing = readiness.is_some_and(|value| value.cli == Cli::Missing);
    vec![
        tool,
        Check::new(
            "harness-auth",
            &format!("{} authentication", kind.as_str()),
            false,
            auth_ready.then_some("CLI sign-in verified"),
            auth_detail,
        )
        .with_reminder(commands.and_then(|value| value.authentication.as_deref())),
        skills,
    ]
}

fn status_content<'a>(
    label: &str,
    required: bool,
    evidence: Option<&'a str>,
    detail: El,
    p: &Palette,
) -> (&'a str, El) {
    let (status, color) = match (evidence, required) {
        (Some(value), _) => (value, p.success_fg),
        (None, true) => ("Needs setup", p.error_fg),
        (None, false) => ("Optional", p.warning_fg),
    };
    let marker = match evidence {
        Some(_) => icon(&theme::CIRCLE_CHECK, 16.0).color(color),
        None => el().size(13.0, 13.0).radius(7.0).border(1.4, color),
    };
    let content = row()
        .gap(8.0)
        .center_y()
        .child(row().size(16.0, 16.0).center().child(marker).a11y_hidden())
        .child(
            col()
                .min_w(0.0)
                .grow(1.0)
                .child(
                    row()
                        .flex_wrap()
                        .gaps(2.0, 8.0)
                        .items_baseline()
                        .child(
                            text(label.to_owned())
                                .font(SM_MEDIUM)
                                .color(p.fg)
                                .max_w_full()
                                .wrap(),
                        )
                        .child(
                            text(status.to_owned())
                                .font(XS)
                                .color(color)
                                .max_w_full()
                                .wrap(),
                        ),
                )
                .children(evidence.is_none().then_some(detail)),
        );
    (status, content)
}

/// A committed desktop peer supplies the status and its exact host-scoped key.
/// Local Setup actions and terminal/reminder state must not be attached to this row.
pub(crate) fn status_row(
    key: &str,
    label: &str,
    required: bool,
    evidence: Option<&str>,
    detail: &str,
    p: &Palette,
) -> El {
    let (status, content) = status_content(
        label,
        required,
        evidence,
        text(detail.to_owned()).font(XS).color(p.muted).wrap(),
        p,
    );
    content
        .key(key.to_owned())
        .role("listitem")
        .label(label.to_owned())
        .description(format!("{status}. {detail}"))
        .py(6.0)
}

fn local_status_row(item: &Check, controls: Vec<El>, notice: Option<&str>, p: &Palette) -> El {
    let (status, content) = status_content(
        &item.label,
        item.required,
        item.evidence.as_deref(),
        text(item.detail.clone()).font(XS).color(p.muted).truncate(),
        p,
    );
    col()
        .key(format!("setup-status-{}", item.id))
        .role("listitem")
        .label(item.label.clone())
        .description(format!("{status}. {}", item.detail))
        .help(item.detail.clone())
        .py(6.0)
        .child(content.children(controls))
        .children(notice.map(|message| {
            text(message.to_owned())
                .key(format!("setup-terminal-status-{}", item.id))
                .role("status")
                .font(XS)
                .color(p.muted)
                .ml(24.0)
                .wrap()
        }))
}

fn message(key: &str, role: &'static str, words: &str, color: Color) -> El {
    text(words.to_owned())
        .key(key.to_owned())
        .role(role)
        .wrap()
        .font(SM)
        .color(color)
        .padding(16.0)
}

fn history(state: &State, p: &Palette) -> El {
    let open = state.history.is_some();
    let disclosure = row()
        .key(INCIDENTS)
        .role("button")
        .label("View local incident history")
        .description(
            "Show or hide the read-only summary of event codes, builds and counts on this Mac.",
        )
        .expanded(open)
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .press_on_return()
        .center_y()
        .gap(2.0)
        .on_press(|s: &mut Shell, tx: &mut Tx| s.toggle_local_incidents(tx))
        .child(
            icon(
                if open {
                    &DISCLOSURE_OPEN
                } else {
                    &DISCLOSURE_CLOSED
                },
                10.0,
            )
            .color(p.fg)
            .a11y_hidden(),
        )
        .child(
            text("View local incident history")
                .font(SM_MEDIUM)
                .color(p.fg)
                .a11y_hidden(),
        );
    col()
        .padding(16.0)
        .child(disclosure)
        .children(state.history.as_ref().map(|history| match history {
            History::Loading { .. } => incident_message(
                "setup-incidents-loading",
                "Loading local incident history…",
                p,
            ),
            History::Unavailable => incident_message(
                "setup-incidents-unavailable",
                "Incident history is unavailable.",
                p,
            ),
            History::Ready(summary) if summary.groups.is_empty() => {
                incident_message("setup-incidents-empty", "No local incidents.", p)
            }
            History::Ready(summary) => incident_preview(summary, p),
        }))
}

/// `IncidentHistory`'s `pre`: `max-h-80 overflow-auto rounded border p-3 text-xs`.
fn incident_preview(summary: &IncidentSummary, p: &Palette) -> El {
    col()
        .key("setup-incidents-summary")
        .label("Local incident history preview")
        .w_full()
        .min_w(0.0)
        .max_h(320.0)
        .scroll_xy()
        .radius(4.0)
        .border(1.0, p.border)
        .border_layout()
        .child(
            col().padding(12.0).child(
                text(incident_json(summary))
                    .key("setup-incidents-code")
                    .font(XS.family(Family::Mono))
                    .color(p.fg)
                    .nowrap(),
            ),
        )
}

fn incident_json(summary: &IncidentSummary) -> String {
    let mut preview =
        String::from("{\n  \"version\": 1,\n  \"scope\": \"desktop\",\n  \"incidents\": [");
    for (index, group) in summary.groups.iter().enumerate() {
        if index > 0 {
            preview.push(',');
        }
        // Keep the renderer's field order while quoting strings as JSON.
        write!(
            preview,
            "\n    {{\n      \"code\": {},\n      \"build\": {},\n      \"count\": {}\n    }}",
            json!(group.code),
            json!(group.build),
            group.count,
        )
        .expect("writing to String cannot fail");
    }
    write!(
        preview,
        "\n  ],\n  \"evictedGroups\": {}\n}}",
        summary.evicted
    )
    .expect("writing to String cannot fail");
    preview
}

fn incident_message(key: &str, words: &str, p: &Palette) -> El {
    text(words.to_owned())
        .key(key.to_owned())
        .role("status")
        .font(SM)
        .color(p.muted)
}
