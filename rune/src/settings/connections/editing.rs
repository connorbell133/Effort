//! Connections page state, confirmation, and private receipt recovery.

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use rune::{BackdropBlur, El, Shadow, Tx, col, el, icon, row, text};

use super::editor::{self, Change, Editor};
use crate::Shell;
use crate::engine::connections::{
    Inventory, Selector, Snapshot,
    editing::{Outcome, Scope},
    setup::Item as SetupItem,
};
use crate::engine::recovery::connection_request_id;
use crate::engine::transport::Client;
use crate::settings::view::button;
use crate::theme::{self, Palette, SM, XS};

const WAIT: Duration = Duration::from_secs(12);
const ADD: &str = "connections-local-add";

#[derive(Default)]
pub(crate) struct EditorState {
    snapshot: Option<Snapshot>,
    draft: Option<Editor>,
    /// The inventory the form opened on. Refresh can never rewrite the expected revision.
    source: Option<Snapshot>,
    state: Status,
    refreshing: bool,
    menu: Option<RowMenu>,
    setup: BTreeMap<String, SetupView>,
}

/// The owner and revision presented when the menu opened. Never act on a replacement row.
struct RowMenu {
    name: String,
    selector: Selector,
}

struct SetupView {
    selector: Selector,
    result: SetupResult,
}

enum SetupResult {
    Checking { id: u64, deadline: Instant },
    Ready(Vec<SetupItem>),
    Failed,
}

#[derive(Default)]
enum Status {
    #[default]
    Idle,
    Waiting {
        id: u64,
        scope: Scope,
        lookup: bool,
        deadline: Instant,
    },
    Recovery {
        scope: Scope,
        reason: Outcome,
        inspected: bool,
    },
    Notice {
        host: String,
        expected: u64,
        outcome: Outcome,
    },
}

impl EditorState {
    pub(crate) fn inventory(&mut self, inventory: Inventory, client: &mut Client) {
        self.snapshot = match inventory {
            Inventory::Ready(snapshot) => Some(snapshot),
            Inventory::Disabled | Inventory::Unavailable => None,
        };
        self.setup.retain(|host, view| {
            let current = self.snapshot.as_ref().is_some_and(|snapshot| {
                snapshot.owner_id == view.selector.owner_id
                    && snapshot
                        .saved_host(host)
                        .is_some_and(|row| row.revision == view.selector.revision)
            });
            if !current && let SetupResult::Checking { id, .. } = view.result {
                client.end_peer_setup_read(host, &view.selector, id);
            }
            current
        });
        if self.refreshing
            && let Status::Recovery { inspected, .. } = &mut self.state
        {
            *inspected = self.snapshot.is_some();
        }
        self.refreshing = false;
    }

    pub(crate) fn discard_hidden(&mut self, client: &mut Client) {
        self.draft = None;
        self.source = None;
        self.menu = None;
        self.cancel_setups(client);
    }

    fn cancel_setups(&mut self, client: &mut Client) {
        for (host, view) in std::mem::take(&mut self.setup) {
            if let SetupResult::Checking { id, .. } = view.result {
                client.end_peer_setup_read(&host, &view.selector, id);
            }
        }
    }

    pub(crate) fn disconnected(&mut self, client: &mut Client) {
        self.snapshot = None;
        self.refreshing = false;
        self.cancel_setups(client);
    }

    pub(crate) fn reply(&mut self, client: &mut Client, id: u64, outcome: Outcome) {
        if !matches!(&self.state, Status::Waiting { id: waiting, .. } if *waiting == id) {
            return;
        }
        let Status::Waiting { scope, lookup, .. } = std::mem::take(&mut self.state) else {
            unreachable!("matched the active request");
        };
        match outcome {
            Outcome::Unconfirmed | Outcome::Unknown if !lookup => self.lookup(client, scope),
            Outcome::Unconfirmed | Outcome::Unknown => {
                self.state = Status::Recovery {
                    scope,
                    reason: outcome,
                    inspected: false,
                };
            }
            Outcome::OwnerUnavailable => {
                self.snapshot = None;
                self.state = Status::Recovery {
                    scope,
                    reason: outcome,
                    inspected: false,
                };
                self.refresh(client);
            }
            outcome => {
                self.refreshing = true; // The client has requested the latest inventory.
                self.state = Status::Notice {
                    host: scope.name,
                    expected: scope.expected_revision,
                    outcome,
                };
            }
        }
    }

    pub(crate) fn peer_setup_reply(
        &mut self,
        host: &str,
        selector: &Selector,
        id: u64,
        rows: Option<Vec<SetupItem>>,
    ) {
        let Some(view) = self.setup.get_mut(host) else {
            return;
        };
        if view.selector == *selector
            && matches!(view.result, SetupResult::Checking { id: waiting, .. } if waiting == id)
        {
            view.result = rows.map_or(SetupResult::Failed, SetupResult::Ready);
        }
    }

    pub(crate) fn peer_setup_disconnected(&mut self, host: &str, client: &mut Client) {
        if let Some(view) = self.setup.remove(host)
            && let SetupResult::Checking { id, .. } = view.result
        {
            client.end_peer_setup_read(host, &view.selector, id);
        }
    }

    fn toggle_setup(&mut self, host: &str, selector: &Selector, client: &mut Client, tx: &mut Tx) {
        if self
            .menu
            .as_ref()
            .is_none_or(|menu| menu.name != host || menu.selector != *selector)
            || self.menu_host(client).is_none()
            || client.peer_setup_capability(host, selector) != Some(Some(true))
        {
            return;
        }
        self.close_menu(tx);
        if self.setup.contains_key(host) {
            self.peer_setup_disconnected(host, client);
            return;
        }
        let result = client
            .peer_setup_read(host, selector)
            .map_or(SetupResult::Failed, |id| {
                let timeout = Duration::from_secs(22);
                tx.wake_after(timeout);
                SetupResult::Checking {
                    id,
                    deadline: Instant::now() + timeout,
                }
            });
        self.setup.insert(
            host.to_owned(),
            SetupView {
                selector: selector.clone(),
                result,
            },
        );
    }

    pub(crate) fn poll(&mut self, client: &mut Client, tx: &mut Tx) -> bool {
        let mut setup_changed = false;
        let now = Instant::now();
        for (host, view) in &mut self.setup {
            if let SetupResult::Checking { id, deadline } = view.result {
                let remaining = deadline.saturating_duration_since(now);
                if remaining.is_zero() {
                    client.end_peer_setup_read(host, &view.selector, id);
                    view.result = SetupResult::Failed;
                    setup_changed = true;
                } else {
                    tx.wake_after(remaining);
                }
            }
        }
        let stale_menu = self.menu.is_some() && self.menu_host(client).is_none();
        if stale_menu {
            self.menu = None;
            tx.focus(super::CHECK, false);
        }
        let Status::Waiting { id, deadline, .. } = &self.state else {
            return stale_menu | setup_changed;
        };
        let remaining = deadline.saturating_duration_since(Instant::now());
        if !remaining.is_zero() {
            tx.wake_after(remaining);
            return stale_menu | setup_changed;
        }
        let id = *id;
        client.end_connection_wait(id);
        self.reply(client, id, Outcome::Unconfirmed);
        if matches!(self.state, Status::Waiting { .. }) {
            tx.wake_after(WAIT);
        }
        true
    }

    fn available(&self, client: &Client) -> bool {
        self.snapshot.is_some()
            && !self.refreshing
            && client.connection_editing_available()
            && matches!(self.state, Status::Idle | Status::Notice { .. })
    }

    fn row_menu_available(&self) -> bool {
        self.snapshot.is_some()
            && !self.refreshing
            && self.draft.is_none()
            && matches!(self.state, Status::Idle | Status::Notice { .. })
    }

    fn menu_host(&self, client: &Client) -> Option<editor::SavedHost> {
        if !self.row_menu_available() {
            return None;
        }
        let selected = self.menu.as_ref()?;
        let snapshot = self.snapshot.as_ref()?;
        let host = snapshot.saved_host(&selected.name)?;
        (snapshot.owner_id == selected.selector.owner_id
            && host.revision == selected.selector.revision
            && (client.connection_editing_available()
                || client
                    .peer_setup_capability(&host.name, &selected.selector)
                    .is_some()))
        .then_some(host)
    }

    fn toggle_menu(&mut self, name: &str, selector: &Selector, client: &Client, tx: &mut Tx) {
        if !self.row_menu_available()
            || (!client.connection_editing_available()
                && client.peer_setup_capability(name, selector).is_none())
        {
            return;
        }
        let Some(snapshot) = self.snapshot.as_ref() else {
            return;
        };
        let Some(host) = snapshot.saved_host(name) else {
            return;
        };
        if snapshot.owner_id != selector.owner_id || host.revision != selector.revision {
            return;
        }
        if self
            .menu
            .as_ref()
            .is_some_and(|menu| menu.name == name && menu.selector == *selector)
        {
            self.close_menu(tx);
        } else {
            self.menu = Some(RowMenu {
                name: name.to_owned(),
                selector: selector.clone(),
            });
        }
    }

    fn close_menu(&mut self, tx: &mut Tx) {
        if let Some(menu) = self.menu.take() {
            tx.focus(more_key(&menu.name), true);
        }
    }

    fn open_menu_action(
        &mut self,
        name: &str,
        selector: &Selector,
        remove: bool,
        client: &Client,
        tx: &mut Tx,
    ) {
        if self
            .menu
            .as_ref()
            .is_none_or(|menu| menu.name != name || menu.selector != *selector)
        {
            return;
        }
        let host = self.menu_host(client).filter(|_| self.available(client));
        self.menu = None;
        if let Some(host) = host {
            self.open(
                if remove {
                    Change::Remove(host)
                } else {
                    Change::Edit(host)
                },
                client,
                tx,
            );
        } else {
            tx.focus(super::CHECK, false);
        }
    }

    fn open(&mut self, change: Change, client: &Client, tx: &mut Tx) {
        if !self.available(client) || self.draft.is_some() {
            return;
        }
        self.menu = None;
        self.source = self.snapshot.clone();
        let field = match &change {
            Change::Add => "name",
            Change::Edit(_) => "address",
            Change::Remove(_) => "dialog",
        };
        let draft = Editor::new(change);
        tx.focus_when_shown(format!("{}-{field}", draft.scope()), field != "dialog");
        self.draft = Some(draft);
        self.state = Status::Idle;
    }

    fn cancel(&mut self, tx: &mut Tx) {
        if let Some(draft) = self.draft.take() {
            let opener = if draft.scope() == ADD {
                ADD.to_owned()
            } else if self.snapshot.as_ref().is_some_and(|snapshot| {
                snapshot.saved_host(&draft.confirmed_name()).is_some()
                    && self
                        .source
                        .as_ref()
                        .is_some_and(|source| source.owner_id == snapshot.owner_id)
            }) {
                more_key(&draft.confirmed_name())
            } else {
                super::CHECK.to_owned()
            };
            tx.focus(opener, true);
        }
        self.source = None;
    }

    fn submit(&mut self, client: &mut Client, tx: &mut Tx) {
        let Some(intent) = editor::take_confirmed(&mut self.draft) else {
            return;
        };
        let source = self.source.take();
        let host = intent.name.clone();
        let expected = source
            .as_ref()
            .and_then(|s| s.rows.get(&host))
            .map_or(0, |row| row.revision);
        let outcome = if let (Some(source), Ok(request_id)) = (source, connection_request_id()) {
            // The original owner was captured before review. A replacement owner never receives this edit.
            if let Some(current) = self
                .snapshot
                .as_ref()
                .filter(|snap| snap.owner_id == source.owner_id)
            {
                let revision = current.rows.get(&host).map_or(0, |row| row.revision);
                if revision != expected {
                    return self.finish_local(
                        host,
                        expected,
                        Outcome::Conflict(revision),
                        client,
                        tx,
                    );
                }
                match source.prepare(intent, request_id) {
                    Ok((scope, action)) => {
                        if let Some(id) = client.connection_edit(scope.clone(), action) {
                            self.wait(id, scope, false);
                            tx.focus(super::CHECK, false);
                            tx.wake_after(WAIT);
                            return;
                        }
                        Outcome::OwnerUnavailable
                    }
                    Err(outcome) => outcome,
                }
            } else {
                Outcome::OwnerUnavailable
            }
        } else {
            Outcome::OwnerUnavailable
        };
        self.finish_local(host, expected, outcome, client, tx);
    }

    fn finish_local(
        &mut self,
        host: String,
        expected: u64,
        outcome: Outcome,
        client: &mut Client,
        tx: &mut Tx,
    ) {
        self.state = Status::Notice {
            host,
            expected,
            outcome,
        };
        self.refresh(client);
        tx.focus(super::CHECK, false);
    }

    fn refresh(&mut self, client: &mut Client) {
        self.refreshing = true;
        client.refresh_connections();
    }

    fn wait(&mut self, id: u64, scope: Scope, lookup: bool) {
        self.state = Status::Waiting {
            id,
            scope,
            lookup,
            deadline: Instant::now() + WAIT,
        };
    }

    fn lookup(&mut self, client: &mut Client, scope: Scope) {
        let reason = match &self.snapshot {
            Some(snapshot) if snapshot.owner_id != scope.owner_id => Outcome::OwnerUnavailable,
            Some(_) => {
                if let Some(id) = client.connection_lookup(scope.clone()) {
                    self.wait(id, scope, true);
                    return;
                }
                Outcome::Unconfirmed
            }
            None => Outcome::Unconfirmed,
        };
        self.state = Status::Recovery {
            scope,
            reason,
            inspected: false,
        };
    }
}

pub(super) fn add(s: &Shell, p: &Palette) -> Option<El> {
    let live = s.live.as_ref()?;
    let state = live.connection_editor.as_ref()?;
    if state.snapshot.is_none() || !live.client.connection_editing_available() {
        return None;
    }
    Some(row()
        .key(ADD)
        .role("button")
        .label("Add connection")
        .description("Save a new connection on this Mac after reviewing its name, address and bridge password.")
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .hover_fill(p.accent)
        .h(24.0)
        .px(7.0)
        .gap(4.5)
        .radius(8.0)
        .center_y()
        .child(icon(&theme::PLUS, 12.0).color(p.muted).a11y_hidden())
        .child(text("Add connection").font(crate::theme::XS_MEDIUM).color(p.muted).a11y_hidden())
        .disabled(!state.available(&live.client))
        .on_press(|s: &mut Shell, tx: &mut Tx| {
            if let Some(live) = &mut s.live && let Some(state) = &mut live.connection_editor {
                state.open(Change::Add, &live.client, tx);
            }
        }))
}

fn more_key(host: &str) -> String {
    format!("connections-local-host-{host}-more")
}

fn revision_text(host: &editor::SavedHost) -> String {
    let saved = if host.password_saved {
        "Bridge password saved"
    } else {
        "No bridge password saved"
    };
    format!("Revision {} · {saved}", host.revision)
}

pub(super) fn row_actions(s: &Shell, name: &str, compact: bool, p: &Palette) -> Option<El> {
    let live = s.live.as_ref()?;
    let state = live.connection_editor.as_ref()?;
    let snapshot = state.snapshot.as_ref()?;
    let host = snapshot.saved_host(name)?;
    let selector = Selector {
        owner_id: snapshot.owner_id.clone(),
        revision: host.revision,
    };
    let setup = setup_action(s, name, &selector);
    if !live.client.connection_editing_available() && setup.is_none() {
        return None;
    }
    let saved = revision_text(&host);
    let open = state
        .menu_host(&live.client)
        .is_some_and(|host| host.name == name);
    let more = more_key(name);
    let name = name.to_owned();
    let target = name.clone();
    let size = if compact { 28.0 } else { 24.0 };
    Some(
        row()
            .size(size, size)
            // The noninteractive saved state keeps its original AX identity. The same information
            // appears on the overflow tooltip and in the edit dialog, without widening the row.
            .child(
                text(saved.clone())
                    .key(format!("connections-local-host-{name}-revision"))
                    .description(format!("Saved state for {name} on this Mac."))
                    .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
                    .truncate()
                    .font(XS)
                    .color(rune::Color::TRANSPARENT),
            )
            .child(
                row()
                    .key(more)
                    .role("button")
                    .label(format!("More actions for {name}"))
                    .description(format!(
                        "Opens available actions for {name} on this Mac. {saved}."
                    ))
                    .help(saved)
                    .expanded(open)
                    .focusable(true)
                    .press_on_return()
                    .focus_ring(2.0, -2.0, p.ring)
                    .size(size, size)
                    .center()
                    .radius(8.0)
                    .fill(if open {
                        p.accent
                    } else {
                        rune::Color::TRANSPARENT
                    })
                    .hover_fill(p.accent)
                    .child(
                        icon(&theme::ELLIPSIS, 14.0)
                            .color(if open { p.fg } else { p.muted })
                            .a11y_hidden(),
                    )
                    .disabled(!state.row_menu_available())
                    .on_press(move |s: &mut Shell, tx: &mut Tx| {
                        if let Some(live) = &mut s.live
                            && let Some(state) = &mut live.connection_editor
                        {
                            state.toggle_menu(&target, &selector, &live.client, tx);
                        }
                    }),
            ),
    )
}

/// A negotiated owner method is available only on the exact selected committed peer.
fn setup_action(s: &Shell, name: &str, selector: &Selector) -> Option<bool> {
    let live = s.live.as_ref()?;
    let status = live.connections.as_ref()?.get(name)?;
    let reachable = matches!(
        status.state,
        crate::engine::ConnectionState::Up | crate::engine::ConnectionState::Outdated
    );
    match live.client.peer_setup_capability(name, selector)? {
        Some(true) => Some(reachable),
        Some(false) => None,
        None if !reachable => Some(false),
        None => None,
    }
}

pub(super) fn setup_detail(s: &Shell, name: &str, p: &Palette) -> Option<El> {
    let state = s.live.as_ref()?.connection_editor.as_ref()?;
    let view = state.setup.get(name)?;
    if setup_action(s, name, &view.selector) != Some(true) {
        return None;
    }
    let key = format!("connections-local-host-{name}-setup");
    let mut detail = col()
        .key(format!("{key}-details"))
        .mt(8.0)
        .pt(4.0)
        .child(el().h(1.0).fill(p.border));
    detail = match &view.result {
        SetupResult::Checking { .. } => detail.child(
            text(format!("Checking setup on {name}…"))
                .key(format!("{key}-status"))
                .role("status")
                .font(XS)
                .color(p.muted)
                .py(4.0),
        ),
        SetupResult::Failed => detail.child(
            text(format!("Could not check setup on {name}."))
                .key(format!("{key}-status"))
                .role("alert")
                .font(XS)
                .color(p.destructive)
                .py(4.0),
        ),
        SetupResult::Ready(items) => {
            let mut list = col()
                .key(format!("{key}-list"))
                .role("list")
                .label(format!("Setup checks on {name}"));
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    list = list.child(el().h(1.0).fill(p.border));
                }
                list = list.child(crate::settings::setup::view::status_row(
                    &format!("{key}-{}", item.id),
                    &item.label,
                    item.required,
                    item.evidence.as_deref(),
                    &item.detail,
                    p,
                ));
            }
            detail.child(list)
        }
    };
    Some(detail)
}

fn actions_menu(s: &Shell, window: f32, p: &Palette) -> Option<El> {
    let live = s.live.as_ref()?;
    let state = live.connection_editor.as_ref()?;
    let host = state.menu_host(&live.client)?;
    let name = &host.name;
    let key = format!("connections-local-host-{name}");
    let selector = &state.menu.as_ref()?.selector;
    let setup = setup_action(s, name, selector);
    let edit_available = live.client.connection_editing_available();
    let compact = window < 640.0;
    let text_style = if compact {
        rune::tok::TextStyle::new(16.0, 400.0).lh(24.0)
    } else {
        SM
    };
    let action = |remove: bool| {
        let target = name.to_owned();
        let selector = state
            .menu
            .as_ref()
            .expect("validated menu")
            .selector
            .clone();
        let (kind, label, caption, help, tone) = if remove {
            (
                "remove",
                format!("Remove {name}"),
                "Remove from this Effort",
                format!(
                    "Review removal of {name} from this Mac and deletion of its saved bridge password."
                ),
                p.destructive,
            )
        } else {
            (
                "edit",
                format!("Edit {name}"),
                "Edit connection…",
                format!(
                    "Review changes to {name}’s address and saved bridge password, based on revision {}.",
                    host.revision
                ),
                p.fg,
            )
        };
        let item = row()
            .key(format!("{key}-{kind}"))
            .role("menuitem")
            .label(label)
            .description(help)
            .focusable(true)
            .press_on_return()
            .no_focus_ring()
            .focus_fill(p.accent)
            .hover_fill(p.accent)
            .min_h(if compact { 32.0 } else { 28.0 })
            .px(8.0)
            .py(4.0)
            .gap(8.0)
            .center_y()
            .radius(4.0)
            .children((!remove).then(|| {
                icon(&theme::PENCIL, if compact { 18.0 } else { 16.0 })
                    .color(p.muted.alpha(0.8))
                    .mx(-2.0)
                    .a11y_hidden()
            }))
            .child(text(caption).font(text_style).color(tone).a11y_hidden())
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                if let Some(live) = &mut s.live
                    && let Some(state) = &mut live.connection_editor
                {
                    state.open_menu_action(&target, &selector, remove, &live.client, tx);
                }
            });
        if !remove && setup != Some(true) {
            item.autofocus()
        } else {
            item
        }
    };
    let setup_item = setup.map(|enabled| {
        let target = name.to_owned();
        let selector = selector.clone();
        let show = state.setup.contains_key(name);
        let label = if show { "Hide setup" } else { "Setup" };
        let item = row()
            .key(format!("{key}-setup"))
            .role("menuitem")
            .label(format!("{label} for {name}"))
            .description(format!("Read the setup checks on {name}."))
            .focusable(true)
            .press_on_return()
            .no_focus_ring()
            .focus_fill(p.accent)
            .hover_fill(p.accent)
            .min_h(if compact { 32.0 } else { 28.0 })
            .px(8.0)
            .py(4.0)
            .gap(8.0)
            .center_y()
            .radius(4.0)
            .disabled(!enabled)
            .child(
                icon(&theme::LIST_CHECKS, if compact { 18.0 } else { 16.0 })
                    .color(p.muted.alpha(0.8))
                    .mx(-2.0)
                    .a11y_hidden(),
            )
            .child(
                text(label)
                    .font(text_style)
                    .color(p.fg.alpha(if enabled { 1.0 } else { 0.64 }))
                    .a11y_hidden(),
            )
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                if let Some(live) = &mut s.live
                    && let Some(state) = &mut live.connection_editor
                {
                    state.toggle_setup(&target, &selector, &mut live.client, tx);
                }
            });
        if enabled { item.autofocus() } else { item }
    });
    Some(
        col()
            .key(format!("{key}-menu"))
            .role("menu")
            .label(format!("More actions for {name}"))
            .focus_group()
            .anchored(more_key(name), rune::Side::Bottom, rune::Align::End, 4.0)
            .anchored_round()
            .modal_tx(true, |s: &mut Shell, tx: &mut Tx| {
                if let Some(state) = s
                    .live
                    .as_mut()
                    .and_then(|live| live.connection_editor.as_mut())
                {
                    state.close_menu(tx);
                }
            })
            .min_w(160.0_f32.min((window - 32.0).max(0.0)))
            .max_w((window - 32.0).max(0.0))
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
            .children(setup_item)
            .children(edit_available.then(|| action(false)))
            .children(
                edit_available.then(|| el().h(1.0).mx(8.0).my(4.0).fill(p.border).a11y_hidden()),
            )
            .children(edit_available.then(|| action(true))),
    )
}

pub(super) fn notice(s: &Shell, p: &Palette) -> Option<El> {
    let live = s.live.as_ref()?;
    let state = live.connection_editor.as_ref()?;
    let (name, stage, message) = match &state.state {
        Status::Idle => return None,
        Status::Waiting { scope, lookup, .. } => (
            &scope.name,
            "pending",
            if *lookup {
                format!("Checking the original receipt for {}.", scope.name)
            } else {
                format!(
                    "Waiting for the local owner to confirm the change to {}.",
                    scope.name
                )
            },
        ),
        Status::Recovery { scope, reason, .. } => (
            &scope.name,
            "recovery",
            match reason {
                Outcome::Unknown => format!(
                    "No receipt for {} is available yet. Read the saved list before starting a new change.",
                    scope.name
                ),
                Outcome::OwnerUnavailable => format!(
                    "The original owner of {} is unavailable. Reconnect to it to check the receipt.",
                    scope.name
                ),
                _ => format!(
                    "The change to {} is unconfirmed. Check the original receipt.",
                    scope.name
                ),
            },
        ),
        Status::Notice {
            host,
            expected,
            outcome,
        } => (
            host,
            if matches!(outcome, Outcome::Conflict(_)) {
                "conflict"
            } else {
                "result"
            },
            match outcome {
                Outcome::Committed(revision) => format!("Saved {host} at revision {revision}."),
                Outcome::Conflict(revision) => format!(
                    "{host} changed after revision {expected}. The owner reports revision {revision}. Reopen the saved connection to review it."
                ),
                Outcome::PasswordRejected => format!(
                    "The host refused the bridge password for {host}. Check the password, then review the saved connection again."
                ),
                Outcome::LimitReached => format!(
                    "The local owner could not save {host} because its connection or receipt limit was reached."
                ),
                _ => format!(
                    "Could not send the change to {host}. Refresh the saved list and review the connection again."
                ),
            },
        ),
    };
    let key = format!("connections-local-host-{name}-{stage}");
    let mut content = col()
        .key(key.clone())
        .role("group")
        .label(format!("Connection change for {name}"))
        .gap(8.0)
        .px(12.0)
        .py(10.0)
        .radius(8.0)
        .fill(p.muted_surface)
        .child(
            text(message)
                .key(format!("{key}-status"))
                .role("status")
                .wrap()
                .font(XS)
                .color(p.fg),
        );
    if let Status::Recovery {
        scope, inspected, ..
    } = &state.state
    {
        let check = button(
            format!("{key}-lookup"),
            "Check receipt",
            format!("Look up the original confirmation for {name} on this Mac."),
            p,
        )
        .disabled(
            !live.client.connection_editing_available()
                || state
                    .snapshot
                    .as_ref()
                    .is_none_or(|snap| snap.owner_id != scope.owner_id),
        )
        .on_press(|s: &mut Shell, tx: &mut Tx| {
            if let Some(live) = &mut s.live
                && let Some(state) = &mut live.connection_editor
                && let Status::Recovery { scope, .. } = &state.state
            {
                state.lookup(&mut live.client, scope.clone());
                tx.wake_after(WAIT);
            }
        });
        content = content.child(check);
        if *inspected {
            content = content.child(button(format!("{key}-dismiss"), "Continue with saved list",
                format!("Close the unconfirmed result for {name}. Any new edit starts from the refreshed list."), p)
                .on_press(|s: &mut Shell, tx: &mut Tx| {
                    if let Some(state) = s.live.as_mut().and_then(|live| live.connection_editor.as_mut())
                        && matches!(state.state, Status::Recovery { inspected: true, .. })
                    {
                        state.state = Status::Idle;
                        tx.focus(super::CHECK, false);
                    }
                }));
        }
    }
    if matches!(state.state, Status::Recovery { .. } | Status::Notice { .. }) {
        content = content.child(button(format!("{key}-refresh"), "Refresh saved list",
            format!("Read current saved connections and revisions on this Mac after the change to {name}."), p)
            .on_press(|s: &mut Shell| {
                if let Some(live) = &mut s.live && let Some(state) = &mut live.connection_editor {
                    state.refresh(&mut live.client);
                }
            }));
    }
    Some(content)
}

pub(crate) fn overlay(s: &Shell, width: f32, p: &Palette) -> Option<El> {
    if s.settings
        .as_ref()
        .is_none_or(|state| state.section() != super::super::Section::Connections)
    {
        return None;
    }
    let state = s.live.as_ref()?.connection_editor.as_ref()?;
    let Some(draft) = state.draft.as_ref() else {
        return actions_menu(s, width, p);
    };
    let expected = state
        .source
        .as_ref()
        .and_then(|snap| snap.rows.get(&draft.confirmed_name()))
        .map_or(0, |row| row.revision);
    Some(
        col()
            .key("connections-local-editor-overlay")
            .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
            .center()
            .fill(p.bg.alpha(if p.dark { 0.64 } else { 0.6 }))
            .backdrop_blur(BackdropBlur::new(4.0))
            .child(editor::dialog::<Shell>(
                draft,
                |s| s.live.as_mut()?.connection_editor.as_mut()?.draft.as_mut(),
                |s, tx| {
                    if let Some(state) = s
                        .live
                        .as_mut()
                        .and_then(|live| live.connection_editor.as_mut())
                    {
                        state.cancel(tx);
                    }
                },
                |s, tx| {
                    if let Some(live) = &mut s.live
                        && let Some(state) = &mut live.connection_editor
                    {
                        state.submit(&mut live.client, tx);
                    }
                },
                (width - 32.0).max(0.0),
                expected,
                p,
            )),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::DirBuilderExt;
    use std::path::PathBuf;

    use rune::a11y::{Action, ActionData};
    use rune::{Ime, Runtime};

    use crate::tests::{act, has_state, labelled, node, pump, tree, window_sized};

    const STUDIO: &str = "connections-local-host-studio";
    const SPARE: &str = "connections-local-host-spare";

    struct Stage(PathBuf);

    impl Stage {
        fn new() -> Self {
            let name = connection_request_id().unwrap().replace('-', "");
            let dir = std::env::temp_dir().join(format!("rune-atomic-connections-{name}"));
            std::fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
            Self(dir)
        }

        fn window(&self, flags: &[&str]) -> Runtime<Shell> {
            let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("relay/fixtures/native-connection-editor.mjs");
            let argv: Vec<_> = [
                "node".to_owned(),
                path.to_string_lossy().into_owned(),
                self.0.to_string_lossy().into_owned(),
            ]
            .into_iter()
            .chain(flags.iter().map(|flag| (*flag).to_owned()))
            .collect();
            let mut rt = window_sized((1100.0, 790.0));
            rt.update(|s, _| {
                s.connect_editor_fixture(argv, self.0.join("native"));
            });
            click(&mut rt, "settings");
            click(&mut rt, "settings-section-connections");
            pump(
                &mut rt,
                "a negotiated fixture and its connected studio",
                |nodes| {
                    labelled(nodes, &format!("{STUDIO}-status"), "Connected")
                        && node(nodes, ADD).is_some_and(|n| !has_state(&n, "disabled"))
                },
            );
            rt
        }
    }

    impl Drop for Stage {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn click(rt: &mut Runtime<Shell>, key: &str) {
        act(rt, key, Action::Click);
    }

    fn row_action(rt: &mut Runtime<Shell>, host: &str, action: &str) {
        click(rt, &format!("{host}-more"));
        click(rt, &format!("{host}-{action}"));
    }

    fn type_value(rt: &mut Runtime<Shell>, key: &str, value: &str) {
        assert!(
            rt.accessibility_action(key, Action::SetValue, Some(ActionData::Value(value.into()))),
            "{key}"
        );
        rt.frame(0.0);
    }

    fn pid(rt: &mut Runtime<Shell>, host: &str) -> u32 {
        let mut pid = None;
        rt.update(|s, _| pid = s.live.as_ref().unwrap().client.fixture_peer_pid(host));
        pid.expect("the selected synthetic peer has a relay")
    }

    fn revision(rt: &mut Runtime<Shell>, key: &str, value: u64, password: bool) {
        let expected = format!(
            "Revision {value} · {}",
            if password {
                "Bridge password saved"
            } else {
                "No bridge password saved"
            }
        );
        pump(rt, &expected, |nodes| {
            labelled(nodes, &format!("{key}-revision"), &expected)
        });
    }

    #[test]
    #[ignore = "requires Node 24 or later for the isolated owner fixture"]
    fn editable_row_actions_are_a_scoped_keyboard_overflow() {
        use crate::tests::{press, rect};
        use rune::Key;

        let stage = Stage::new();
        let mut rt = stage.window(&[]);
        let trigger = format!("{STUDIO}-more");
        let popup = format!("{STUDIO}-menu");
        let edit = format!("{STUDIO}-edit");
        let remove = format!("{STUDIO}-remove");

        let nodes = tree(&rt);
        let more = node(&nodes, &trigger).expect("the row has one More actions button");
        assert_eq!(more["name"], "More actions for studio");
        assert!(more["description"].as_str().unwrap().contains("Revision 1"));
        assert!(
            more["description"]
                .as_str()
                .unwrap()
                .contains("Bridge password saved")
        );
        assert!(has_state(&more, "collapsed"));
        let revision =
            node(&nodes, &format!("{STUDIO}-revision")).expect("saved state stays accessible");
        assert_eq!(revision["name"], "Revision 1 · Bridge password saved");
        assert_eq!(
            revision["description"],
            "Saved state for studio on this Mac."
        );
        assert!(
            !revision["actions"]
                .as_array()
                .is_some_and(|actions| actions.iter().any(|action| action == "click"))
        );
        assert_eq!(rect(&rt, &trigger)[2..], [24.0, 24.0]);
        assert!(node(&nodes, &edit).is_none() && node(&nodes, &remove).is_none());

        act(&mut rt, &trigger, Action::Focus);
        press(&mut rt, Key::Enter);
        rt.settle_all();
        rt.frame(0.0);
        let nodes = tree(&rt);
        assert_eq!(node(&nodes, &popup).unwrap()["role"], "menu");
        let edit_node = node(&nodes, &edit).unwrap();
        let remove_node = node(&nodes, &remove).unwrap();
        assert_eq!(edit_node["role"], "menu-item");
        assert_eq!(remove_node["role"], "menu-item");
        assert_eq!(edit_node["name"], "Edit studio");
        assert_eq!(remove_node["name"], "Remove studio");
        assert!(
            edit_node["description"]
                .as_str()
                .unwrap()
                .contains("revision 1")
        );
        assert!(
            remove_node["description"]
                .as_str()
                .unwrap()
                .contains("studio")
        );
        assert!(has_state(&edit_node, "focused"));
        assert_eq!(rect(&rt, &edit)[3], 28.0);
        assert_eq!(rect(&rt, &remove)[3], 28.0);
        let anchor = rect(&rt, &trigger);
        let menu = rect(&rt, &popup);
        assert!(menu[2] >= 160.0);
        assert!((menu[0] + menu[2] - anchor[0] - anchor[2]).abs() <= 1.0);

        press(&mut rt, Key::Down);
        assert!(has_state(&node(&tree(&rt), &remove).unwrap(), "focused"));
        press(&mut rt, Key::Escape);
        rt.settle_all();
        rt.frame(0.0);
        let nodes = tree(&rt);
        assert!(node(&nodes, &popup).is_none());
        assert!(node(&nodes, &edit).is_none() && node(&nodes, &remove).is_none());
        assert!(has_state(&node(&nodes, &trigger).unwrap(), "focused"));

        press(&mut rt, Key::Enter);
        press(&mut rt, Key::Enter);
        let nodes = tree(&rt);
        assert!(node(&nodes, &format!("{edit}-dialog")).is_some());
        assert!(node(&nodes, &popup).is_none());
        assert!(node(&nodes, &format!("{edit}-confirm")).is_none());
        click(&mut rt, &format!("{edit}-cancel"));
        assert!(has_state(&node(&tree(&rt), &trigger).unwrap(), "focused"));

        rt.update(|s, _| {
            let state = s.live.as_mut().unwrap().connection_editor.as_mut().unwrap();
            state.state = Status::Notice {
                host: "studio".into(),
                expected: 1,
                outcome: Outcome::Committed(2),
            };
        });
        rt.frame(0.0);
        press(&mut rt, Key::Enter);
        press(&mut rt, Key::Escape);
        rt.settle_all();
        rt.frame(0.0);
        assert!(node(&tree(&rt), &format!("{STUDIO}-result-status")).is_some());

        // Replacing the owner while its menu is open must not send a stale row action to the replacement.
        click(&mut rt, &trigger);
        rt.update(|s, tx| {
            let live = s.live.as_mut().unwrap();
            let state = live.connection_editor.as_mut().unwrap();
            let original = state.menu.as_ref().expect("studio menu").selector.clone();
            state.snapshot.as_mut().unwrap().owner_id = connection_request_id().unwrap();
            state.open_menu_action("studio", &original, false, &live.client, tx);
            assert!(state.draft.is_none() && state.menu.is_none());
            assert!(matches!(state.state, Status::Notice { .. }));
        });
        rt.frame(0.0);
        assert!(node(&tree(&rt), &format!("{edit}-dialog")).is_none());
    }

    #[test]
    #[ignore = "requires Node 24 or later for the isolated owner fixture"]
    fn committed_peer_setup_menu_is_conditional_and_details_are_selector_bound() {
        use crate::tests::{press, rect};
        use rune::Key;

        let stage = Stage::new();
        let mut rt = stage.window(&[]);
        // The owner fixture seeds only Studio. Create the second committed row through the
        // existing scoped synthetic editor before simulating its negotiated capability.
        click(&mut rt, ADD);
        type_value(&mut rt, "connections-local-add-name", "Spare");
        type_value(
            &mut rt,
            "connections-local-add-address",
            "http://127.0.0.1:4102",
        );
        click(&mut rt, "connections-local-add-review");
        click(&mut rt, "connections-local-add-confirm");
        revision(&mut rt, SPARE, 1, false);
        pump(&mut rt, "spare’s relay", |nodes| {
            labelled(nodes, &format!("{SPARE}-status"), "Connected")
        });

        let trigger = format!("{STUDIO}-more");
        let setup = format!("{STUDIO}-setup");
        let edit = format!("{STUDIO}-edit");
        rt.update(|s, _| {
            let live = s.live.as_mut().unwrap();
            live.client.fixture_peer_setup_capability("studio", true);
            live.client.fixture_peer_setup_capability("spare", false);
        });
        rt.frame(0.0);
        assert!(node(&tree(&rt), &setup).is_none());
        act(&mut rt, &trigger, Action::Focus);
        press(&mut rt, Key::Enter);
        rt.settle_all();
        rt.frame(0.0);
        let first = node(&tree(&rt), &setup).expect("negotiated Setup is the first menu item");
        assert!(has_state(&first, "focused"));
        assert!(!has_state(&first, "disabled"));
        assert!(node(&tree(&rt), &format!("{SPARE}-setup")).is_none());
        press(&mut rt, Key::Down);
        assert!(has_state(&node(&tree(&rt), &edit).unwrap(), "focused"));
        press(&mut rt, Key::Escape);
        rt.settle_all();
        rt.frame(0.0);
        assert!(has_state(&node(&tree(&rt), &trigger).unwrap(), "focused"));

        let status_key = format!("{STUDIO}-status");
        let closed_trigger = rect(&rt, &trigger);
        let closed_status = rect(&rt, &status_key);

        // Reply correlation is scoped to both the original owner/revision and the exact request.
        rt.update(|s, _| {
            let live = s.live.as_mut().unwrap();
            let state = live.connection_editor.as_mut().unwrap();
            let snapshot = state.snapshot.as_ref().unwrap();
            let selector = Selector {
                owner_id: snapshot.owner_id.clone(),
                revision: 1,
            };
            state.setup.insert(
                "studio".into(),
                SetupView {
                    selector: selector.clone(),
                    result: SetupResult::Checking {
                        id: 77,
                        deadline: Instant::now() + WAIT,
                    },
                },
            );
            let rows = vec![
                SetupItem {
                    id: "rex".into(),
                    label: "Studio Rex".into(),
                    required: true,
                    detail: "Studio checked".into(),
                    evidence: Some("Studio verified".into()),
                },
                SetupItem {
                    id: "github".into(),
                    label: "Studio GitHub".into(),
                    required: false,
                    detail: "Synthetic optional check.".into(),
                    evidence: None,
                },
            ];
            let mut old = selector.clone();
            old.revision += 1;
            state.peer_setup_reply("studio", &old, 77, Some(rows.clone()));
            state.peer_setup_reply("studio", &selector, 76, Some(rows.clone()));
            state.peer_setup_reply("spare", &selector, 77, Some(rows.clone()));
            assert!(matches!(
                state.setup["studio"].result,
                SetupResult::Checking { .. }
            ));
            assert!(!state.setup.contains_key("spare"));
            state.peer_setup_reply("studio", &selector, 77, Some(rows));
        });
        rt.frame(0.0);
        assert_eq!(
            node(&tree(&rt), &format!("{setup}-rex")).unwrap()["name"],
            "Studio Rex"
        );
        assert!(node(&tree(&rt), &format!("{SPARE}-setup-rex")).is_none());
        let expanded_trigger = rect(&rt, &trigger);
        let expanded_status = rect(&rt, &status_key);
        let relative = |trigger: [f32; 4], status: [f32; 4]| {
            [
                trigger[0] + trigger[2] / 2.0 - status[0] - status[2] / 2.0,
                trigger[1] + trigger[3] / 2.0 - status[1] - status[3] / 2.0,
            ]
        };
        let closed = relative(closed_trigger, closed_status);
        let expanded = relative(expanded_trigger, expanded_status);
        assert!(
            (expanded[0] - closed[0]).abs() <= 1.0 && (expanded[1] - closed[1]).abs() <= 1.0,
            "adding setup details moved the More trigger relative to the identity: closed {closed:?}, expanded {expanded:?}"
        );
        let details = rect(&rt, &format!("{setup}-details"));
        assert!((details[0] - expanded_status[0]).abs() <= 1.0);
        assert!(
            (details[0] + details[2] - expanded_trigger[0] - expanded_trigger[2]).abs() <= 1.0,
            "Setup details must span the identity and control columns"
        );

        act(&mut rt, &format!("{SPARE}-more"), Action::Click);
        rt.settle_all();
        rt.frame(0.0);
        assert!(node(&tree(&rt), &format!("{SPARE}-setup")).is_none());
        assert!(node(&tree(&rt), &format!("{SPARE}-edit")).is_some());
        press(&mut rt, Key::Escape);
        rt.settle_all();
        rt.frame(0.0);

        rt.update(|s, _| {
            let live = s.live.as_mut().unwrap();
            live.connections
                .as_mut()
                .unwrap()
                .get_mut("studio")
                .unwrap()
                .state = crate::engine::ConnectionState::Down;
        });
        rt.frame(0.0);
        act(&mut rt, &trigger, Action::Click);
        rt.settle_all();
        rt.frame(0.0);
        assert!(has_state(&node(&tree(&rt), &setup).unwrap(), "disabled"));
        assert!(has_state(&node(&tree(&rt), &edit).unwrap(), "focused"));
        assert!(node(&tree(&rt), &format!("{setup}-rex")).is_none());
    }

    #[test]
    #[ignore = "requires Node 24 or later for the isolated owner fixture"]
    fn confirmed_credential_edit_looks_up_its_receipt_before_replacing_studio() {
        let stage = Stage::new();
        let mut rt = stage.window(&["--ambiguous", "--unknown-lookup"]);
        let old_pid = pid(&mut rt, "studio");
        row_action(&mut rt, STUDIO, "edit");
        let address = format!("{STUDIO}-edit-address");
        type_value(&mut rt, &address, "http://outside.example");
        assert!(node(&tree(&rt), &format!("{STUDIO}-edit-address-error")).is_some());
        type_value(&mut rt, &address, "HTTP://127.0.0.1:4101/");
        let secret = format!("fixture-{}", connection_request_id().unwrap());
        act(&mut rt, &format!("{STUDIO}-edit-password"), Action::Focus);
        rt.ime(Ime::Commit(secret.clone()));
        rt.frame(0.0);
        assert!(!rt.accessibility_json().to_string().contains(&secret));
        assert!(!format!("{:?}", rt.elements()).contains(&secret));
        click(&mut rt, &format!("{STUDIO}-edit-review"));
        assert_eq!(pid(&mut rt, "studio"), old_pid);
        click(&mut rt, &format!("{STUDIO}-edit-confirm"));

        let lookup = format!("{STUDIO}-recovery-lookup");
        pump(
            &mut rt,
            "a lookup after the original owner has no immediate receipt",
            |nodes| node(nodes, &lookup).is_some(),
        );
        assert_eq!(pid(&mut rt, "studio"), old_pid);
        click(&mut rt, &lookup);
        revision(&mut rt, STUDIO, 2, true);
        pump(&mut rt, "studio’s replacement relay", |nodes| {
            labelled(nodes, &format!("{STUDIO}-status"), "Connected")
        });
        assert_ne!(pid(&mut rt, "studio"), old_pid);
        assert!(!rt.accessibility_json().to_string().contains(&secret));
    }

    #[test]
    #[ignore = "requires Node 24 or later for the isolated owner fixture"]
    fn add_conflict_keep_forget_and_remove_follow_their_own_revision() {
        let stage = Stage::new();
        let mut rt = stage.window(&["--conflict"]);
        click(&mut rt, ADD);
        type_value(&mut rt, "connections-local-add-name", "Spare");
        type_value(
            &mut rt,
            "connections-local-add-address",
            "http://127.0.0.1:4102",
        );
        click(&mut rt, "connections-local-add-cancel");
        assert!(node(&tree(&rt), SPARE).is_none());
        click(&mut rt, ADD);
        type_value(&mut rt, "connections-local-add-name", "Spare");
        type_value(
            &mut rt,
            "connections-local-add-address",
            "http://127.0.0.1:4102",
        );
        click(&mut rt, "connections-local-add-review");
        click(&mut rt, "connections-local-add-confirm");
        revision(&mut rt, SPARE, 1, false);
        pump(&mut rt, "spare’s relay", |nodes| {
            labelled(nodes, &format!("{SPARE}-status"), "Connected")
        });
        let spare_pid = pid(&mut rt, "spare");

        let edit = format!("{STUDIO}-edit");
        row_action(&mut rt, STUDIO, "edit");
        click(&mut rt, &format!("{edit}-forget"));
        click(&mut rt, &format!("{edit}-review"));
        click(&mut rt, &format!("{edit}-confirm"));
        revision(&mut rt, STUDIO, 2, true);
        assert!(node(&tree(&rt), &format!("{STUDIO}-conflict-status")).is_some());
        assert_eq!(pid(&mut rt, "spare"), spare_pid);

        row_action(&mut rt, STUDIO, "edit");
        click(&mut rt, &format!("{edit}-forget"));
        click(&mut rt, &format!("{edit}-keep"));
        click(&mut rt, &format!("{edit}-review"));
        click(&mut rt, &format!("{edit}-confirm"));
        revision(&mut rt, STUDIO, 3, true);
        row_action(&mut rt, STUDIO, "edit");
        click(&mut rt, &format!("{edit}-forget"));
        click(&mut rt, &format!("{edit}-review"));
        click(&mut rt, &format!("{edit}-confirm"));
        revision(&mut rt, STUDIO, 4, false);

        row_action(&mut rt, STUDIO, "remove");
        click(&mut rt, &format!("{STUDIO}-remove-cancel"));
        assert!(node(&tree(&rt), STUDIO).is_some());
        row_action(&mut rt, STUDIO, "remove");
        click(&mut rt, &format!("{STUDIO}-remove-confirm"));
        pump(&mut rt, "only studio was removed", |nodes| {
            node(nodes, STUDIO).is_none()
        });
        assert_eq!(pid(&mut rt, "spare"), spare_pid);
    }
}
