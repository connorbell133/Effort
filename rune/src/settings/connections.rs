//! Settings → Connections uses the relay observations for this device's saved routes.

use rune::{Align, El, col, icon, row, text};

use super::view::{card, group, section};
use crate::Shell;
use crate::engine::{ConnectionState, ConnectionStatus};
use crate::theme::{self, Palette, SM, SM_MEDIUM, XS, XS_MEDIUM};

const PAGE: &str = "connections-local";
const CHECK: &str = "connections-local-check";
const ABOUT: &str = "Other machines that run Rex and Effort. Their projects join the sidebar; agents, files and settings stay on the host.";

pub(super) fn page(shell: &Shell, compact: bool, p: &Palette) -> El {
    let Some((live, peers)) = shell
        .live
        .as_ref()
        .and_then(|live| live.connections.as_ref().map(|peers| (live, peers)))
    else {
        return group(PAGE, "Connections", "", vec![
            text("Connection status is unavailable. Open the Effort desktop app on this Mac to see its connections.")
                .key("connections-local-unavailable")
                .role("status")
                .padding(16.0).font(SM).wrap().color(p.fg),
        ], p);
    };
    let add = editing::add(shell, p);
    let editing = add.is_some();
    let about = if editing {
        ABOUT.into()
    } else {
        let manage = "Manage connections in the Effort desktop app on this Mac.";
        if live.client.uses_committed_connections() {
            format!("{ABOUT} {manage}")
        } else {
            format!("{ABOUT} {manage} Reopen Rune to load changes to the list.")
        }
    };
    let check = row()
        .key(CHECK)
        .role("button")
        .label("Check again")
        .description("Read the latest reported status for the connections saved on this Mac. Hosts retry automatically.")
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .hover_fill(p.accent)
        .h(24.0)
        .px(7.0)
        .gap(4.5)
        .radius(8.0)
        .center_y()
        .child(icon(&theme::REFRESH_CW, 12.0).color(p.muted).a11y_hidden())
        .child(text("Check again").font(XS_MEDIUM).color(p.muted).a11y_hidden())
        .on_press(|s: &mut Shell| {
            if let Some(live) = &mut s.live && let Some(peers) = &live.connections {
                live.client.refresh_connections();
                for host in peers.keys() {
                    live.client.check_connection(host);
                }
            }
        });
    let rows = if peers.is_empty() {
        vec![empty(editing, p)]
    } else {
        peers
            .iter()
            .map(|(host, status)| {
                let actions = editing::row_actions(shell, host, compact, p);
                environment(
                    host,
                    status,
                    actions,
                    editing::setup_detail(shell, host, p),
                    editing,
                    compact,
                    p,
                )
            })
            .collect()
    };
    let controls = if let Some(add) = add {
        row().gap(4.0).center_y().child(check).child(add)
    } else {
        check
    };
    let content = section(PAGE.into(), "Connections", &about, Some(controls), p);
    content
        .children(editing::notice(shell, p))
        .child(card(PAGE, rows, p))
}

/// The renderer's EnvironmentRow, as used by HostRow in its read-only mode.
fn environment(
    host: &str,
    status: &ConnectionStatus,
    actions: Option<El>,
    setup: Option<El>,
    editable: bool,
    compact: bool,
    p: &Palette,
) -> El {
    use ConnectionState::*;
    let (label, color, detail) = match status.state {
        Up => ("Connected", p.muted, None),
        Outdated => ("Connected, another version", p.warning_fg, None),
        Connecting => ("Connecting…", p.muted, None),
        Down => (
            "Not reachable",
            p.destructive,
            Some("Check that Effort is running on this host and its saved address is correct."),
        ),
        Locked => (
            "Password needed",
            p.warning_fg,
            Some(if editable {
                "Edit this connection to set its current bridge password."
            } else {
                "Set the host’s current bridge password in the Effort desktop app on this Mac."
            }),
        ),
        GatewayUnavailable => (
            "Update Effort to connect",
            p.destructive,
            Some("This Mac’s Effort desktop app cannot open the saved connection."),
        ),
        Invalid => (
            "Address unavailable",
            p.destructive,
            Some(if editable {
                "Edit this connection to check its saved address."
            } else {
                "Check the saved address in the Effort desktop app on this Mac."
            }),
        ),
    };
    let dim = if matches!(status.state, Down | Locked | Invalid | GatewayUnavailable) {
        0.6
    } else {
        1.0
    };
    let key = format!("connections-local-host-{host}");
    let version = status.version.as_ref().map(|v| format!("Effort {v}"));
    let efforts = status.efforts.filter(|n| *n > 0).map(|n| {
        let count = if n == 1 {
            "1 effort or session".to_owned()
        } else {
            format!("{n} efforts and sessions")
        };
        if matches!(status.state, Up | Outdated) {
            count
        } else {
            format!("{count} when last seen")
        }
    });
    let metadata = version
        .into_iter()
        .chain(efforts)
        .collect::<Vec<_>>()
        .join(" · ");
    let identity = row()
        .gap(12.0)
        .center_y()
        .child(
            icon(&theme::SERVER, 16.0)
                .color(p.muted.alpha(dim))
                .a11y_hidden(),
        )
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .child(
                    text(host.to_owned())
                        .font(SM_MEDIUM)
                        .color(p.fg.alpha(dim))
                        .truncate()
                        .a11y_hidden(),
                )
                .child(
                    row()
                        .gap(4.0)
                        .child(
                            text(label)
                                .key(format!("{key}-status"))
                                .role("status")
                                .font(XS)
                                .color(color.alpha(dim)),
                        )
                        .children(status.url.as_ref().map(|url| {
                            let address = url
                                .trim_start_matches("https://")
                                .trim_start_matches("http://");
                            row()
                                .gap(4.0)
                                .min_w(0.0)
                                .child(text("·").font(XS).color(p.muted.alpha(dim)).a11y_hidden())
                                .child(
                                    text(address.to_owned())
                                        .key(format!("{key}-address"))
                                        .label(url.clone())
                                        .min_w(0.0)
                                        .truncate()
                                        .font(XS)
                                        .color(p.muted.alpha(dim)),
                                )
                        })),
                )
                .children((!metadata.is_empty()).then(|| {
                    text(metadata)
                        .key(format!("{key}-details"))
                        .font(XS)
                        .color(p.muted.alpha(dim))
                        .truncate()
                }))
                .children(detail.map(|detail| {
                    text(detail)
                        .key(format!("{key}-help"))
                        .pt(2.0)
                        .wrap()
                        .font(XS)
                        .color(p.muted.alpha(dim))
                })),
        )
        .children(actions);
    col()
        .key(key)
        .role("group")
        .label(host.to_owned())
        .px(if compact { 12.0 } else { 16.0 })
        .py(10.0)
        .child(identity)
        // EnvironmentRow's detail occupies a second grid row, spanning the identity and
        // action columns. The icon and action remain centered on the identity row.
        .children(setup.map(|detail| col().pl(28.0).child(detail)))
}

fn empty(editable: bool, p: &Palette) -> El {
    col()
        .key("connections-local-empty")
        .role("group")
        .label("No connections")
        .min_h(208.0)
        .px(24.0)
        .py(24.0)
        .gap(24.0)
        .center()
        .child(
            row().size(40.0, 40.0).center().radius(10.0).fill(p.muted_surface)
                .child(icon(&theme::CHEVRONS_LEFT_RIGHT_ELLIPSIS, 20.0).color(p.muted)),
        )
        .child(col().max_w(384.0).min_w(0.0).center().gap(4.0)
            .child(text("No connections").font(rune::tok::TextStyle::new(20.0, 600.0).lh(28.0)).color(p.fg).a11y_hidden())
            .child(text(if editable { "Add a connection to list its projects on this Mac." } else { "Everything shown is on this Mac. Add connections in the Effort desktop app on this Mac." })
                .wrap().align(Align::Center).font(SM).color(p.muted)))
}

mod contract;
mod editor;

pub(crate) mod editing;

#[cfg(test)]
mod tests {
    use super::*;
    use rune::{Cx, Env, Runtime};

    #[test]
    fn unreachable_connection_explains_the_recovery_and_retains_the_detail_row() {
        let mut rt = Runtime::new(
            (),
            |_: &(), _: &mut Cx<()>| {
                let palette = Palette::new(true);
                let status = |state| ConnectionStatus {
                    state,
                    url: Some("http://127.0.0.1:4100".into()),
                    ..ConnectionStatus::default()
                };
                col()
                    .child(environment(
                        "outpost",
                        &status(ConnectionState::Down),
                        None,
                        None,
                        true,
                        false,
                        &palette,
                    ))
                    .child(environment(
                        "studio",
                        &status(ConnectionState::Up),
                        None,
                        None,
                        true,
                        false,
                        &palette,
                    ))
            },
            (846.0, 300.0),
            Env::new(false, 1.0),
        );
        rt.frame(0.0);
        let elements = rt.elements();
        let element = |key| {
            elements
                .iter()
                .find(|element| element.key.as_deref() == Some(key))
                .unwrap_or_else(|| panic!("missing {key}"))
        };
        let help = element("connections-local-host-outpost-help");
        assert_eq!(
            help.text.as_deref(),
            Some("Check that Effort is running on this host and its saved address is correct.")
        );
        let unreachable = element("connections-local-host-outpost").rect;
        let connected = element("connections-local-host-studio").rect;
        assert!((unreachable[3] - connected[3] - 18.0).abs() < 0.5);
        assert_eq!(connected[1], unreachable[1] + unreachable[3]);
    }
}
