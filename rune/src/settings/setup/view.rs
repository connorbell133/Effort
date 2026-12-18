use std::fmt::Write;

use rune::tok::Family;
use rune::{Color, El, Icon, Tx, col, el, icon, row, text};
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
use crate::theme::{self, Palette, SM, SM_MEDIUM, XS};

const CHECK: &str = "setup-check-again";
const INCIDENTS: &str = "setup-view-incidents";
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
    let button = row()
        .key(control.id)
        .role("button")
        .label(control.label)
        .description(control.help)
        .h(32.0)
        .px(11.0)
        .radius(8.0)
        .border(1.0, p.input)
        .border_layout()
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .center_y()
        .child(
            text(control.label)
                .font(SM_MEDIUM)
                .color(p.fg)
                .a11y_hidden(),
        );
    if enabled {
        button.hover_fill(p.accent).on_press(press)
    } else {
        button.disabled(true).opacity(0.64)
    }
}

fn linear_key(state: &State, p: &Palette) -> El {
    let actions = &state.actions;
    let can_manage = actions.client.ready();
    let editor = actions.client.editor();
    let mut body = col().key("setup-linear-key-row").px(16.0).pt(12.0).pb(20.0).gap(4.0)
        .child(text("API key").font(SM_MEDIUM).color(p.fg))
        .child(text(if can_manage {
            "Enter a key from Linear → Settings → Security & access. A read-only identity check must pass before replacing the saved key."
        } else {
            "Enter or replace the key in the native Effort desktop app on this Mac. Other platforms can use LINEAR_API_KEY."
        }).wrap().max_w(672.0).font(XS.lh(18.0)).color(p.muted));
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
                    |s, _| {
                        s.global_setup.actions.client.keys().request_remove();
                    },
                )),
        );
        if editor.is_removing() {
            body = body.child(col().gap(8.0).child(text("Remove the saved key from this Mac? This does not revoke it in Linear.").font(SM).color(p.fg).wrap())
                .child(row().gap(8.0)
                    .child(action_button(CONFIRM_REMOVE, enabled, p, |s, tx| s.global_setup.actions.remove(tx)))
                    .child(action_button(CANCEL_REMOVE, enabled, p, |s, _| { s.global_setup.actions.client.keys().cancel(); }))));
        }
    }
    if actions.client.refresh_pending() {
        body = body.child(text("Engine refresh pending; reconnect to apply saved credentials to active work.").font(XS).color(p.muted).wrap())
            .child(action_button(Control { id: "setup-linear-refresh", label: "Retry engine refresh", help: "Retry applying the verified local credential change without writing the key again." }, actions.client.can_start(), p, |s, tx| s.global_setup.actions.retry_refresh(tx)));
    }
    if let Some(message) = actions.message.filter(|_| !actions.terminal_notice) {
        body = body.child(
            text(message)
                .key("setup-action-status")
                .role("status")
                .font(SM)
                .wrap()
                .color(p.fg),
        );
    }
    body
}

fn terminal_title(id: &str) -> &'static str {
    match id {
        "rex" => "Set up Rex",
        "rex-link" => "Connect Rex",
        "github" => "Set up GitHub CLI",
        "github-auth" => "Sign in to GitHub",
        "harness" => "Set up default harness",
        "linear" => "Set up Linear",
        _ => "Review setup command",
    }
}

fn terminal_trigger(id: &'static str, enabled: bool, p: &Palette) -> El {
    let action = TerminalAction::for_row(id, Harness::Other).expect("fixed Setup row");
    let button = row()
        .key(action.trigger_id())
        .role("button")
        .label(format!("Open Terminal: {}", terminal_title(id)))
        .description(TERMINAL_PREVIEW_HELP)
        .focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .size(28.0, 28.0)
        .center()
        .radius(8.0)
        .child(icon(&theme::TERMINAL, 14.0).color(p.fg).a11y_hidden());
    if enabled {
        button
            .hover_fill(p.accent)
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                s.global_setup.actions.request_terminal(id, tx)
            })
    } else {
        button.disabled(true).opacity(0.64)
    }
}

fn terminal_confirmation(state: &State, id: &str, p: &Palette) -> El {
    let actions = &state.actions;
    let ready = actions
        .preview
        .pending()
        .is_some_and(|action| actions.client.preview_ready(action));
    col().key("setup-terminal-confirmation").px(16.0).py(8.0).gap(8.0)
        .child(text(terminal_title(id)).font(SM_MEDIUM).color(p.fg))
        .child(text("Terminal will display the fixed setup commands. Press Enter there to run, or Ctrl-C to cancel.").font(XS).color(p.muted).wrap())
        .child(row().gap(8.0)
            .child(action_button(CONFIRM_TERMINAL, ready && actions.client.can_start(), p, |s, tx| s.global_setup.actions.open_terminal(tx)))
            .child(action_button(CANCEL_TERMINAL, true, p, |s, tx| s.global_setup.actions.cancel_terminal(tx))))
}

fn readiness(state: &State, p: &Palette) -> El {
    let can_check = state.probe.is_some() && !state.checking();
    let mut action = row()
        .key(CHECK)
        .role("button")
        .label("Check again")
        .description(
            "Check Rex, the local Effort link, GitHub CLI version and the active account on this Mac. Checks never install or sign in.",
        )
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
            .hover_fill(p.accent)
            .on_press(|s: &mut Shell, tx: &mut Tx| s.check_global_setup(tx));
    } else {
        action = action.disabled(true).opacity(0.64);
    }
    let mut results = Vec::new();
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
        let current = !state.failed && !state.stale;
        let link_detail = match state.link {
            HostStatus::Ready if snapshot.link != HostStatus::Ready => {
                "Effort link reconnected. Check again to verify."
            }
            HostStatus::Ready => "Effort link connected.",
            HostStatus::RexDown => "Effort link disconnected. Check again after reconnecting.",
            _ => "The local Effort engine is unavailable, so its Rex link cannot be checked.",
        };
        let mut rows = col()
            .key("setup-status-list")
            .role("list")
            .label("Local setup checks")
            .px(16.0);
        let github = github_rows(state, snapshot.tools.github);
        let items = [
            tool("rex", "Rex installed", snapshot.tools.rex),
            (
                "rex-link",
                "Rex server / Effort link",
                true,
                (state.link == HostStatus::Ready && state.link == snapshot.link)
                    .then_some("Live Effort link verified"),
                link_detail,
            ),
            (
                "github",
                "GitHub CLI",
                true,
                github.cli_evidence,
                github.cli_detail.as_str(),
            ),
            (
                "github-auth",
                "GitHub authentication",
                true,
                github.auth_evidence,
                github.auth_detail.as_str(),
            ),
            (
                "harness",
                "Default harness",
                false,
                None,
                "Check the default harness and its Effort skills in the Effort desktop app.",
            ),
            (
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
        for (index, (id, label, required, evidence, detail)) in items.into_iter().enumerate() {
            let evidence = evidence.filter(|_| current || matches!(id, "github" | "github-auth"));
            let mut entry = status_row(id, label, required, evidence, detail, p);
            if state.actions.client.ready() {
                entry = entry.child(terminal_trigger(id, state.actions.client.can_start(), p));
            }
            rows = rows.child(if index + 1 == items.len() {
                entry
            } else {
                entry
                    .border_sides([0.0, 0.0, 1.0, 0.0], p.border)
                    .border_layout()
            });
        }
        results.push(rows);
        if let Some(action) = state.actions.preview.pending() {
            results.push(terminal_confirmation(state, action.id(), p));
        }
        if let Some(message) = state
            .actions
            .message
            .filter(|_| state.actions.terminal_notice)
        {
            results.push(
                text(message)
                    .key("setup-action-status")
                    .role("status")
                    .font(SM)
                    .wrap()
                    .color(p.fg)
                    .px(16.0)
                    .py(8.0),
            );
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

fn tool(
    id: &'static str,
    label: &'static str,
    found: bool,
) -> (
    &'static str,
    &'static str,
    bool,
    Option<&'static str>,
    &'static str,
) {
    (
        id,
        label,
        true,
        found.then_some("Executable found"),
        if found {
            "Executable found in this app’s search paths. Version has not been checked."
        } else {
            "Executable could not be found in this app’s search paths."
        },
    )
}

fn status_row(
    id: &str,
    label: &str,
    required: bool,
    evidence: Option<&str>,
    detail: &str,
    p: &Palette,
) -> El {
    let (status, color) = match (evidence, required) {
        (Some(value), _) => (value, p.success_fg),
        (None, true) => ("Needs setup", p.error_fg),
        (None, false) => ("Optional", p.warning_fg),
    };
    let marker = match evidence {
        Some(_) => icon(&theme::CIRCLE_CHECK, 16.0).color(color),
        None => el().size(13.0, 13.0).radius(7.0).border(1.4, color),
    };
    row()
        .key(format!("setup-status-{id}"))
        .role("listitem")
        .label(label.to_owned())
        .description(format!("{status}. {detail}"))
        .gap(8.0)
        .py(6.0)
        .center_y()
        .child(row().size(16.0, 16.0).center().child(marker).a11y_hidden())
        .child(
            col()
                .min_w(0.0)
                .grow(1.0)
                .child(
                    row()
                        .gap(8.0)
                        .center_y()
                        .child(text(label.to_owned()).font(SM_MEDIUM).color(p.fg))
                        .child(text(status.to_owned()).font(XS).color(color)),
                )
                .children(
                    evidence
                        .is_none()
                        .then(|| text(detail.to_owned()).font(XS).color(p.muted).wrap()),
                ),
        )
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
