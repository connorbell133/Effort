//! What the window shows before anything is chosen: why this Mac's engine is not answering, what
//! is still loading, and the way to a first project (`ProjectPicker`'s words).

use rune::{El, LiveRegion, Tx, col, row, text};

use crate::Shell;
use crate::components::{load_error, small_button};
use crate::engine::identity::matching_build;
use crate::engine::transport::LocalEngine;
use crate::model::HostState;
use crate::theme::{self, Palette, SM, SM_MEDIUM, XS};

/// Where a window with nothing open stands.
enum Start {
    /// An engine or a list is on its way: what the wait is for.
    Waiting(&'static str),
    NoProjects,
    ChooseProject,
    /// The sidebar has something to open.
    Chosen,
}

fn stand(s: &Shell) -> Start {
    let Some(live) = &s.live else {
        return Start::Chosen;
    };
    if s.nav.sessions.is_empty() && live.client.local_engine() == Some(LocalEngine::Starting) {
        return Start::Waiting("Connecting to Effort…");
    }
    let mut hosts = s.nav.hosts.iter();
    let unread = |host: &str| !live.client.listed(host) && s.nav.stale_reason(host).is_none();
    if s.nav.sessions.is_empty()
        && hosts.any(|(host, _)| unread(host) && live.client.list_error(host).is_none())
    {
        return Start::Waiting("Loading projects…");
    }
    if s.sidebar_chosen_scope().is_some() {
        Start::Chosen
    } else if !s.sidebar_projects().is_empty() {
        Start::ChooseProject
    } else if live.client.listed("local") {
        Start::NoProjects
    } else {
        // Why it is unknown is said above the list.
        Start::Chosen
    }
}

/// Why this Mac's engine is not answering and what to do about it. Nothing while it answers or
/// is on its way. The Retry it offers starts the engine again.
fn engine_error(s: &Shell, key: &str, retry_key: &str, p: &Palette) -> Option<El> {
    let (title, why) = match s.live.as_ref()?.client.local_engine()? {
        LocalEngine::Starting => return None,
        LocalEngine::Missing => (
            "Effort was not found on This Mac",
            format!(
                "This window works through the installed Effort app's engine. Install or update Effort (the build {}), then retry.",
                matching_build()
            ),
        ),
        LocalEngine::Incompatible => (
            "This Effort engine does not work with this preview",
            format!(
                "The engine on This Mac is another version than this window understands. Install or update Effort (the build {}), quit the older engine, then retry.",
                matching_build()
            ),
        ),
        LocalEngine::Stuck => (
            "The Effort engine cannot start",
            "An earlier engine process still holds its lock without answering. Quit that rex-effort-engine process (Activity Monitor), then retry.".into(),
        ),
        LocalEngine::Failed => (
            "The Effort engine did not start",
            "It ended before it answered. Effort keeps trying. If this stays, open Rex, install or update Effort, then retry.".into(),
        ),
    };
    let retry = small_button(
        retry_key.to_owned(),
        "Retry",
        "Looks for the installed Effort again and connects to its engine.".into(),
        None,
        p,
    )
    .press_on_return()
    .on_press(|s: &mut Shell, _: &mut Tx| s.reconnect_local());
    Some(load_error(
        key.to_owned(),
        title.into(),
        why,
        Some(retry),
        p,
    ))
}

/// The same over the sidebar's rows, in the place of a list that could not be read.
pub(crate) fn sidebar_engine_error(s: &Shell, p: &Palette) -> Option<El> {
    engine_error(s, "sessions-error:local", "sessions-retry:local", p).map(|el| el.mb(8.0))
}

/// What the sidebar says instead of an empty list.
pub(crate) fn sidebar_note(s: &Shell, p: &Palette) -> Option<El> {
    let line = match stand(s) {
        Start::Waiting(what) => what,
        Start::NoProjects => "No projects yet",
        Start::ChooseProject => "Choose a project above to list its efforts.",
        Start::Chosen => return None,
    };
    Some(
        text(line)
            .key("sidebar-note")
            .role("status")
            .live_region(LiveRegion::Polite)
            .font(XS)
            .color(p.muted)
            .wrap()
            .padding(10.0),
    )
}

/// The conversation's place while nothing is open.
pub(crate) fn page(s: &Shell, window: f32, p: &Palette) -> El {
    let body = col().grow(1.0).center().px(theme::CHAT_LANE_INSET);
    if s.nav.sessions.is_empty() {
        let rex_down = || {
            let (why, title) = (
                s.live.as_ref().and(s.nav.stale_reason("local"))?,
                "Could not list efforts on This Mac",
            );
            let away = s
                .nav
                .hosts
                .contains(&("local".into(), HostState::Unavailable));
            (!away).then(|| load_error("engine-error".into(), title.into(), why, None, p))
        };
        if let Some(error) = engine_error(s, "engine-error", "engine-retry", p).or_else(rex_down) {
            return body.child(error.max_w(420.0));
        }
    }
    let line = |line: &'static str| {
        text(line)
            .key("conversation-empty")
            .font(SM)
            .color(p.muted)
            .wrap()
    };
    let start = |title: &'static str, why: &'static str, action: El| {
        body.clone().child(
            col()
                .items_center()
                .gap(8.0)
                .child(
                    text(title)
                        .key("conversation-start")
                        .role("heading")
                        .font(SM_MEDIUM)
                        .color(p.fg),
                )
                .child(line(why))
                .child(row().pt(4.0).child(action)),
        )
    };
    match stand(s) {
        Start::Waiting(what) => body.child(line(what).role("status")),
        Start::Chosen => body.child(line("Select a session or worker in the sidebar.")),
        Start::NoProjects => start(
            "No projects yet",
            if s.sidebar_has_other() {
                "Add one, or choose Other sessions in the sidebar's project list."
            } else {
                "Add the folder of a project to start working on it."
            },
            small_button(
                "start-add-project".into(),
                "Add project…",
                "Open the project folder picker for This Mac or a connected desktop host.".into(),
                None,
                p,
            )
            .press_on_return()
            .on_press(|s: &mut Shell, tx: &mut Tx| {
                s.sidebar.scope_menu = true;
                s.open_add_project_from_sidebar(tx);
            }),
        ),
        Start::ChooseProject => start(
            "Choose a project",
            "The sidebar then lists its efforts and their workers.",
            small_button(
                "start-choose-project".into(),
                "Choose a project",
                "Opens the sidebar's project list.".into(),
                None,
                p,
            )
            .press_on_return()
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                // The list opens from the sidebar, so that has to show.
                if theme::sidebar_is_drawer(window) {
                    tx.instant();
                    s.sidebar.drawer_open = true;
                } else if s.sidebar.closed {
                    tx.instant();
                    s.sidebar.closed = false;
                    s.sidebar.save();
                }
                s.sidebar.scope_menu = true;
            }),
        ),
    }
}
