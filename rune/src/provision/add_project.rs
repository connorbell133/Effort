//! Add project navigation and owner-folder browser state.

use std::path::Path;

use rune::{
    Align, BackdropBlur, El, FileDialogOptions, Key, Mods, ScrollSpec, Shadow, Side, Tx, col, icon,
    row, text,
};
use serde_json::Value;

use super::view::{action, action_surface};
use crate::Shell;
use crate::engine::config::{Call, DESKTOP_FOLDERS, PROJECT_FOLDERS, Reply};
use crate::model::{HostState, Selection, encode_key, host_key};
use crate::theme::{self, Palette, SM, XS, XS_MEDIUM};

#[derive(Clone, Debug, Eq, PartialEq)]
struct FolderRequest {
    id: u64,
    host: String,
    path: Option<String>,
    from: Option<FolderBinding>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct FolderBinding {
    operation: &'static str,
    epoch: u64,
}

fn folder_binding(
    host: &str,
    multiple_hosts: bool,
    epoch: impl Fn(&str) -> Option<u64>,
) -> Option<FolderBinding> {
    // Like the React picker, a Mac by itself uses its native chooser.
    if host == "local" && !multiple_hosts {
        return None;
    }
    [PROJECT_FOLDERS, DESKTOP_FOLDERS]
        .into_iter()
        .find_map(|operation| {
            if host == "local" && operation == DESKTOP_FOLDERS {
                return None;
            }
            epoch(operation).map(|epoch| FolderBinding { operation, epoch })
        })
}

#[derive(Debug)]
struct Folder {
    path: String,
    name: String,
    checkout: bool,
}

#[derive(Debug)]
struct Listing {
    path: String,
    parent: Option<String>,
    home: String,
    checkout: bool,
    folders: Vec<Folder>,
}

impl Listing {
    fn parse(value: &Value) -> Option<Self> {
        if value.as_object()?.len() != 5 {
            return None;
        }
        let folders = value["folders"]
            .as_array()?
            .iter()
            .map(|folder| {
                if folder.as_object()?.len() != 3 {
                    return None;
                }
                Some(Folder {
                    path: folder["path"].as_str()?.to_owned(),
                    name: folder["name"].as_str()?.to_owned(),
                    checkout: folder["repo"].as_bool()?,
                })
            })
            .collect::<Option<_>>()?;
        Some(Self {
            path: value["path"].as_str()?.to_owned(),
            parent: match value.get("parent")? {
                Value::Null => None,
                parent => Some(parent.as_str()?.to_owned()),
            },
            home: value["home"].as_str()?.to_owned(),
            checkout: value["repo"].as_bool()?,
            folders,
        })
    }

    fn validates(&self, request: &FolderRequest) -> bool {
        let mut paths = std::collections::HashSet::new();
        normalize(&self.home).as_deref() == Some(self.home.as_str())
            && normalize(&self.path).as_deref() == Some(self.path.as_str())
            && self.path == *request.path.as_ref().unwrap_or(&self.home)
            && self.parent.as_deref() == parent(&self.path)
            && self.folders.iter().all(|folder| {
                !folder.name.is_empty()
                    && !folder.name.starts_with('.')
                    && !folder.name.contains(['/', '\0'])
                    && Some(folder.path.as_str())
                        == Path::new(&self.path).join(&folder.name).to_str()
                    && paths.insert(folder.path.as_str())
            })
    }
}

fn absolute(path: &str) -> bool {
    path.starts_with('/') && !path.contains('\0')
}

pub(super) fn normalize(path: &str) -> Option<String> {
    if !absolute(path) {
        return None;
    }
    let mut parts = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            _ => parts.push(part),
        }
    }
    Some(format!("/{}", parts.join("/")))
}

fn parent(path: &str) -> Option<&str> {
    if !absolute(path) {
        return None;
    }
    Path::new(path).parent().and_then(Path::to_str)
}

#[derive(Default)]
enum FolderState {
    #[default]
    Closed,
    Loading,
    Ready(Listing),
    Local(Option<String>),
    Failed(String),
}

/// The exact current folder and owner negotiation, never carried across a
/// second selection or reconnect. The request's sequence also changes for native pickers.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct AddScope {
    pub(super) host: String,
    pub(super) path: String,
    generation: u64,
    epoch: u64,
    binding: Option<FolderBinding>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct AddReview {
    pub(super) scope: AddScope,
    pub(super) key: String,
    pub(super) root: String,
    pub(super) selected: String,
}

#[derive(Default)]
pub(super) struct Browser {
    sequence: u64,
    request: Option<FolderRequest>,
    state: FolderState,
    host_menu: bool,
    binding: Option<FolderBinding>,
    native_dialog: Option<u64>,
    return_focus: Option<&'static str>,
    fixture: Option<Value>,
    confirmed: Option<(String, String)>,
    pub(super) review: Option<AddReview>,
}

impl Browser {
    fn begin(&mut self, host: &str, path: Option<String>) -> Option<FolderRequest> {
        if host.is_empty() {
            return None;
        }
        let path = match path {
            Some(path) => Some(normalize(&path)?),
            None => None,
        };
        self.binding = None;
        self.native_dialog = None;
        self.review = None;
        self.sequence = self.sequence.checked_add(1)?;
        let request = FolderRequest {
            id: self.sequence,
            host: host.to_owned(),
            path,
            from: None,
        };
        self.request = Some(request.clone());
        self.state = FolderState::Loading;
        Some(request)
    }

    fn complete(&mut self, request: &FolderRequest, reply: Result<Listing, String>) {
        if self.request.as_ref() != Some(request) || !matches!(self.state, FolderState::Loading) {
            return;
        }
        self.state = match reply {
            Ok(listing) if listing.validates(request) => FolderState::Ready(listing),
            Ok(_) => FolderState::Failed("This host returned an invalid folder listing.".into()),
            Err(message) => FolderState::Failed(message),
        };
    }

    pub(super) fn close(&mut self) {
        self.request = None;
        self.state = FolderState::Closed;
        self.host_menu = false;
        self.binding = None;
        self.native_dialog = None;
        self.return_focus = None;
        self.confirmed = None;
        self.review = None;
    }

    pub(super) fn return_focus_to(&mut self, trigger: &'static str) {
        self.return_focus = Some(trigger);
    }

    fn navigate(
        &mut self,
        host: &str,
        path: Option<String>,
        from: Option<FolderBinding>,
        tx: &mut Tx,
    ) {
        self.host_menu = false;
        self.confirmed = None;
        if let Some(mut request) = self.begin(host, path) {
            request.from = from;
            self.request = Some(request);
            tx.request_poll();
        }
    }

    pub(super) fn open(&mut self) {
        self.begin("local", None);
    }

    pub(super) fn load_fixture(&mut self) {
        self.fixture = Some(
            serde_json::from_str(include_str!(
                "../../../tests/fixtures/rune/add-project-folders.json"
            ))
            .expect("add project fixture is JSON"),
        );
        self.open();
    }

    fn pick_local(s: &mut Shell, tx: &mut Tx) {
        let browser = &mut s.provision.add_project;
        if s.nav.selection != Selection::AddProject
            || browser.binding.is_some()
            || browser.native_dialog.is_some()
            || !browser
                .request
                .as_ref()
                .is_some_and(|request| request.host == "local")
            || browser.fixture.is_some()
        {
            return;
        }
        let Some(token) = browser.sequence.checked_add(1) else {
            return;
        };
        browser.sequence = token;
        browser.review = None;
        browser.native_dialog = Some(token);
        let options = FileDialogOptions {
            title: "Open existing folder".into(),
            add_to_recent: false,
            ..FileDialogOptions::default()
        };
        tx.open_folder(options, move |s: &mut Shell, result, tx| {
            let browser = &mut s.provision.add_project;
            if s.nav.selection != Selection::AddProject || browser.native_dialog != Some(token) {
                return;
            }
            browser.native_dialog = None;
            match result {
                Ok(Some(path)) => match path.to_str().and_then(normalize) {
                    Some(path) => browser.state = FolderState::Local(Some(path)),
                    None => {
                        browser.state =
                            FolderState::Failed("Choose an absolute folder on This Mac.".into())
                    }
                },
                Ok(None) => {}
                Err(_) => {
                    browser.state =
                        FolderState::Failed("Could not open the folder picker on This Mac.".into())
                }
            }
            tx.focus_when_shown("add-project-native-choose", false);
        });
    }

    pub(super) fn poll(s: &mut Shell) -> bool {
        let browser = &mut s.provision.add_project;
        let Some(request) = browser
            .request
            .clone()
            .filter(|_| matches!(browser.state, FolderState::Loading))
        else {
            return false;
        };
        if let Some(fixture) = &browser.fixture {
            let result = &fixture[&request.host][request.path.as_deref().unwrap_or("home")];
            let reply = match result["error"].as_str() {
                Some(error) => Err(error.to_owned()),
                None => Listing::parse(result)
                    .ok_or_else(|| "The fixture has no folder at this location.".into()),
            };
            browser.complete(&request, reply);
            return true;
        }
        if browser.binding.is_some() {
            return false;
        }
        let multiple_hosts = s.nav.hosts.iter().any(|(host, _)| host != "local");
        let selected = s.live.as_mut().and_then(|live| {
            let host = &request.host;
            let desktop_add = (host != "local")
                .then(|| {
                    let epoch = live.client.config_epoch(host, DESKTOP_FOLDERS)?;
                    (live.client.config_epoch(host, "project.inspect") == Some(epoch)
                        && live.client.config_epoch(host, "provisioning.lookup") == Some(epoch)
                        && live.client.writable(host, "project.lead.open").is_ok())
                    .then_some(FolderBinding {
                        operation: DESKTOP_FOLDERS,
                        epoch,
                    })
                })
                .flatten();
            let binding = desktop_add.or_else(|| {
                folder_binding(host, multiple_hosts, |op| {
                    live.client.config_epoch(host, op)
                })
            })?;
            Some((live, binding))
        });
        if let Some(from) = request.from
            && selected.as_ref().map(|(_, binding)| *binding) != Some(from)
        {
            browser.binding = Some(from);
            browser.peer_left(&request.host);
            return true;
        }
        let Some((live, binding)) = selected else {
            if request.host == "local" {
                browser.state = FolderState::Local(None);
            } else {
                browser.complete(
                    &request,
                    Err(format!(
                        "Folder browsing is unavailable on {}.",
                        request.host
                    )),
                );
            }
            return true;
        };

        browser.binding = Some(binding);
        if let Some(crate::engine::Update::Config { reply, .. }) = live.client.config(|reads| {
            let path = request.path.as_deref();
            if binding.operation == PROJECT_FOLDERS {
                reads.project_folders(&request.host, request.id, path)
            } else {
                reads.desktop_folders(&request.host, request.id, path)
            }
        }) {
            browser.read_reply(&request.host, &reply, |op| {
                live.client.config_epoch(&request.host, op)
            });
        }
        true
    }

    pub(super) fn read_reply(
        &mut self,
        host: &str,
        reply: &Reply,
        current_epoch: impl FnOnce(&str) -> Option<u64>,
    ) {
        let Some(binding) = self.binding else { return };
        let Some(request) = self.request.clone().filter(|request| request.host == host) else {
            return;
        };
        let refused = || Err(format!("Could not read folders on {}.", host_label(host)));
        let result = match reply {
            Reply::ProjectFolders {
                request: id,
                listing,
            } if *id == request.id && binding.operation == PROJECT_FOLDERS => {
                Listing::parse(listing)
                    .ok_or_else(|| "The host returned an invalid folder listing.".into())
            }
            Reply::DesktopFolders {
                request: id,
                listing,
            } if *id == request.id && binding.operation == DESKTOP_FOLDERS => {
                Listing::parse(listing)
                    .ok_or_else(|| "The host returned an invalid folder listing.".into())
            }
            Reply::Refused { call, .. } | Reply::Lost { call } => match call {
                Call::ProjectFolders { request: id }
                    if *id == request.id && binding.operation == PROJECT_FOLDERS =>
                {
                    refused()
                }
                Call::DesktopFolders { request: id }
                    if *id == request.id && binding.operation == DESKTOP_FOLDERS =>
                {
                    refused()
                }
                _ => return,
            },
            _ => return,
        };
        if current_epoch(binding.operation) != Some(binding.epoch) {
            self.peer_left(host);
            return;
        }
        self.complete(&request, result);
    }

    pub(super) fn peer_left(&mut self, host: &str) {
        if host == "local" {
            self.review = None;
        }
        if self.fixture.is_none()
            && (host != "local" || self.binding.is_some())
            && self
                .request
                .as_ref()
                .is_some_and(|request| request.host == host)
        {
            self.host_menu = false;
            self.state = FolderState::Failed(format!(
                "The connection to {} changed. Choose the host again.",
                host_label(host)
            ));
        }
    }

    fn confirm_fixture(&mut self, host: &str, path: &str) {
        if self.fixture.is_some() && self.current_folder() == Some((host, path)) {
            self.confirmed = Some((host.to_owned(), path.to_owned()));
        }
    }

    fn browse_from(
        &mut self,
        host: &str,
        opened: &str,
        generation: Option<u64>,
        path: Option<String>,
        tx: &mut Tx,
    ) {
        if self.current_folder() == Some((host, opened))
            && self.request.as_ref().map(|request| request.id) == generation
        {
            self.navigate(host, path, self.binding, tx);
        }
    }

    /// Only an explicit selection from the current local picker or authenticated desktop owner can be submitted.
    pub(super) fn project_scope(s: &Shell) -> Option<AddScope> {
        let browser = &s.provision.add_project;
        let request = browser.request.as_ref()?;
        if s.nav.selection != Selection::AddProject
            || browser.fixture.is_some()
            || browser.native_dialog.is_some()
        {
            return None;
        }
        let host = &request.host;
        let path = match &browser.state {
            FolderState::Local(Some(path)) if host == "local" => path,
            FolderState::Ready(listing) => &listing.path,
            _ => return None,
        };
        let client = &s.live.as_ref()?.client;
        let epoch = client.config_epoch(host, "project.inspect")?;
        if host != "local"
            && !browser.binding.is_some_and(|binding| {
                binding.operation == DESKTOP_FOLDERS && binding.epoch == epoch
            })
        {
            return None;
        }
        // The existing write journal persists before dispatch, but cannot settle
        // an uncertain launch unless this same owner offers its receipt lookup.
        if client.config_epoch(host, "provisioning.lookup") != Some(epoch) {
            return None;
        }
        if let Some(binding) = browser.binding
            && (client.config_epoch(host, binding.operation) != Some(binding.epoch)
                || binding.epoch != epoch)
        {
            return None;
        }
        Some(AddScope {
            host: host.clone(),
            path: path.clone(),
            generation: browser.sequence,
            epoch,
            binding: browser.binding,
        })
    }

    fn current_folder(&self) -> Option<(&str, &str)> {
        let FolderState::Ready(listing) = &self.state else {
            return None;
        };
        Some((&self.request.as_ref()?.host, &listing.path))
    }
}

pub(super) fn host_label(host: &str) -> &str {
    if host == "local" { "This Mac" } else { host }
}

fn path_label(path: &str) -> &str {
    Path::new(path)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("/")
}

pub(super) fn folder_key(purpose: &str, host: &str, path: Option<&str>) -> String {
    encode_key(purpose, std::iter::once(host).chain(path))
}

const HOST_PICKER: &str = "add-project-host";

fn can_browse(s: &Shell, name: &str, state: HostState) -> bool {
    name == "local"
        || (state == HostState::Available
            && (s.provision.add_project.fixture.is_some()
                || s.live.as_ref().is_some_and(|live| {
                    folder_binding(name, true, |op| live.client.config_epoch(name, op)).is_some()
                })))
}

fn host_picker(s: &Shell, host: &str, p: &Palette) -> El {
    let browser = &s.provision.add_project;
    let first = s
        .nav
        .hosts
        .iter()
        .find(|(name, state)| name == host && can_browse(s, name, *state))
        .or_else(|| {
            s.nav
                .hosts
                .iter()
                .find(|(name, state)| can_browse(s, name, *state))
        })
        .map(|(name, _)| host_key(HOST_PICKER, name));
    let mut picker = col().key("add-project-host-picker").child(
        action_surface(
            HOST_PICKER,
            host_label(host),
            format!(
                "Choose the host whose folders will be shown. Currently browsing {}.",
                host_label(host)
            ),
            true,
            p,
        )
        .fill(if p.dark {
            p.input.alpha(p.input.a * 0.32)
        } else {
            p.bg
        })
        .border(1.0, p.input)
        .border_layout()
        .expanded(browser.host_menu)
        .justify_between()
        .child(
            text(host_label(host).to_owned())
                .font(SM)
                .color(p.fg)
                .a11y_hidden(),
        )
        .child(
            icon(&theme::CHEVRON_DOWN, 14.0)
                .color(p.muted)
                .a11y_hidden(),
        )
        .on_key_preview(move |s: &mut Shell, event, tx: &mut Tx| {
            if event.key != Key::Down || event.mods != Mods::default() {
                return false;
            }
            let Some(first) = &first else { return false };
            s.provision.add_project.host_menu = true;
            tx.focus_when_shown(first.clone(), true);
            true
        })
        .on_press(|s: &mut Shell| s.provision.add_project.host_menu ^= true),
    );
    if browser.host_menu {
        let options = s.nav.hosts.iter().map(|(name, state)| {
            let ready = can_browse(s, name, *state);
            let label = host_label(name);
            let title = if ready {
                label.to_owned()
            } else if *state == HostState::Available {
                format!("{label} (folder browsing unavailable)")
            } else {
                format!("{label} (not reachable)")
            };
            let help = if *state != HostState::Available && name != "local" {
                format!("The connection to {label} is unavailable.")
            } else if !ready {
                format!("{label} does not offer folder browsing.")
            } else if name == "local"
                && browser.fixture.is_none()
                && !s.live.as_ref().is_some_and(|live| {
                    s.nav.hosts.iter().any(|(host, _)| host != "local")
                        && live.client.offers(name, PROJECT_FOLDERS)
                })
            {
                "Use the native folder picker on This Mac.".into()
            } else {
                format!("Read the home folder on {label}.")
            };
            let current = name == host;
            let name = name.clone();
            action(host_key(HOST_PICKER, &name), &title, help, ready, p)
                .role("option")
                .checked(current)
                .on_press(move |s: &mut Shell, tx: &mut Tx| {
                    if s.nav.selection != Selection::AddProject
                        || !s.provision.add_project.host_menu
                        || !s
                            .nav
                            .hosts
                            .iter()
                            .any(|(host, state)| host == &name && can_browse(s, host, *state))
                    {
                        return;
                    }
                    let browser = &mut s.provision.add_project;
                    let current = browser
                        .request
                        .as_ref()
                        .is_some_and(|request| request.host == name);
                    if !current || matches!(browser.state, FolderState::Failed(_)) {
                        browser.navigate(&name, None, None, tx);
                    } else {
                        browser.host_menu = false;
                    }
                    tx.focus_when_shown(HOST_PICKER, false);
                })
        });
        picker = picker.child(
            col()
                .key("add-project-host-options")
                .role("listbox")
                .label("Hosts")
                .focus_group()
                .focus_group_wrap(false)
                .anchored_fit("add-project-host-picker", Side::Bottom, Align::Start, 4.0)
                .anchored_round()
                .w_full()
                .paint_order(2)
                .padding(4.0)
                .fill(p.bg)
                .radius(8.0)
                .border(1.0, p.border)
                .border_layout()
                .children(options),
        );
    }
    col()
        .key("add-project-host-field")
        .gap(6.0)
        .paint_order(2)
        .child(text("Host").font(XS_MEDIUM).color(p.fg))
        .child(picker)
}

fn folder_browser(browser: &Browser, host: &str, p: &Palette) -> El {
    let listing = match &browser.state {
        FolderState::Ready(listing) => Some(listing),
        _ => None,
    };
    let generation = browser.request.as_ref().map(|request| request.id);
    let current_path = listing.map(|listing| listing.path.as_str());
    let opened_for_parent = current_path.map(str::to_owned);
    let opened_for_home = opened_for_parent.clone();
    let parent = listing.and_then(|listing| listing.parent.clone());
    let can_go_home = listing.is_some_and(|listing| listing.path != listing.home);
    let parent_help = match (&parent, current_path) {
        (Some(parent), Some(current)) => format!(
            "Browse {parent}, the parent of {current} on {}.",
            host_label(host)
        ),
        (None, Some(current)) => format!("{current} on {} has no parent folder.", host_label(host)),
        _ => format!(
            "No parent folder is available on {} until the current folder loads.",
            host_label(host)
        ),
    };
    let home_help = match listing {
        Some(listing) if can_go_home => format!(
            "Browse {}, the home folder on {}.",
            listing.home,
            host_label(host)
        ),
        Some(listing) => format!(
            "You are already browsing {}, the home folder on {}.",
            listing.home,
            host_label(host)
        ),
        None => format!(
            "No home folder is available on {} until the current folder loads.",
            host_label(host)
        ),
    };
    let on_host = host.to_owned();
    let home_host = on_host.clone();
    let displayed_path = listing
        .map(|listing| listing.path.as_str())
        .or_else(|| {
            browser
                .request
                .as_ref()
                .and_then(|request| request.path.as_deref())
        })
        .unwrap_or(if matches!(browser.state, FolderState::Loading) {
            "Reading folders…"
        } else {
            ""
        });
    let toolbar = row()
        .key("add-project-folder-toolbar")
        .h(37.0)
        .px(8.0)
        .gap(4.0)
        .center_y()
        .fill(p.muted_surface.alpha(p.muted_surface.a * 0.4))
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border)
        .border_layout()
        .child(
            action_surface(
                folder_key("add-project-parent", host, current_path),
                "Parent folder",
                parent_help,
                parent.is_some(),
                p,
            )
            .size(24.0, 24.0)
            .px(0.0)
            .center()
            .child(
                icon(&theme::CORNER_LEFT_UP, 14.0)
                    .color(p.muted)
                    .a11y_hidden(),
            )
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                if let (Some(path), Some(opened)) = (&parent, &opened_for_parent) {
                    s.provision.add_project.browse_from(
                        &on_host,
                        opened,
                        generation,
                        Some(path.clone()),
                        tx,
                    );
                }
            }),
        )
        .child(
            action_surface(
                folder_key("add-project-home", host, current_path),
                "Home folder",
                home_help,
                can_go_home,
                p,
            )
            .size(24.0, 24.0)
            .px(0.0)
            .center()
            .child(icon(&theme::HOUSE, 14.0).color(p.muted).a11y_hidden())
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                if let Some(opened) = opened_for_home.as_ref().filter(|_| can_go_home) {
                    s.provision
                        .add_project
                        .browse_from(&home_host, opened, generation, None, tx);
                }
            }),
        )
        .child(
            text(displayed_path.to_owned())
                .key("add-project-current-folder")
                .font(XS.mono())
                .align(Align::End)
                .color(p.muted)
                .grow(1.0)
                .min_w(0.0)
                .truncate(),
        );
    let mut list = col()
        .key("add-project-folders")
        .label("Folder")
        .role("list")
        .h(256.0)
        .py(4.0)
        .min_h(0.0)
        .scroll(ScrollSpec::default());
    if matches!(browser.state, FolderState::Loading) {
        list = list.child(
            text(format!("Reading folders on {}…", host_label(host)))
                .key("add-project-loading")
                .role("status")
                .font(SM)
                .color(p.muted)
                .px(12.0)
                .py(8.0),
        );
    }
    if let Some(listing) = listing {
        for folder in &listing.folders {
            let id = folder_key("add-project-folder", host, Some(&folder.path));
            let opened = listing.path.clone();
            let path = folder.path.clone();
            let owner = host.to_owned();
            let glyph = if folder.checkout {
                &theme::FOLDER_GIT_2
            } else {
                &theme::FOLDER
            };
            list = list.child(
                action_surface(
                    id,
                    &folder.name,
                    format!(
                        "Browse {path} on {}.{}",
                        host_label(host),
                        if folder.checkout {
                            " This folder is a checkout."
                        } else {
                            ""
                        }
                    ),
                    true,
                    p,
                )
                .radius(0.0)
                .px(12.0)
                .gap(8.0)
                .child(
                    icon(glyph, 16.0)
                        .color(if folder.checkout { p.fg } else { p.muted })
                        .a11y_hidden(),
                )
                .child(
                    text(folder.name.clone())
                        .font(SM)
                        .color(if folder.checkout { p.fg } else { p.muted })
                        .grow(1.0)
                        .truncate()
                        .a11y_hidden(),
                )
                .children(
                    folder
                        .checkout
                        .then(|| text("checkout").font(XS).color(p.muted).a11y_hidden()),
                )
                .child(
                    icon(&theme::CHEVRON_RIGHT, 14.0)
                        .color(p.muted.alpha(0.6))
                        .a11y_hidden(),
                )
                .on_press(move |s: &mut Shell, tx: &mut Tx| {
                    s.provision.add_project.browse_from(
                        &owner,
                        &opened,
                        generation,
                        Some(path.clone()),
                        tx,
                    );
                }),
            );
        }
        if listing.folders.is_empty() {
            list = list.child(
                text("No folders in here.")
                    .key("add-project-empty")
                    .font(SM)
                    .color(p.muted)
                    .px(12.0)
                    .py(8.0),
            );
        }
    }
    col()
        .key("add-project-folder-field")
        .gap(6.0)
        .child(text("Folder").font(XS_MEDIUM).color(p.fg))
        .child(
            col()
                .key("add-project-browser")
                .border(1.0, p.border)
                .border_layout()
                .radius(8.0)
                .clip_rounded(8.0)
                .child(toolbar)
                .child(list),
        )
}

fn close(s: &mut Shell, tx: &mut Tx) {
    if s.provision.add_project.host_menu {
        s.provision.add_project.host_menu = false;
        tx.focus_when_shown(HOST_PICKER, true);
    } else {
        let trigger = s.provision.add_project.return_focus;
        if !s.back(tx) {
            s.go(Selection::None, tx);
        }
        if let Some(trigger) = trigger {
            tx.focus_when_shown(trigger, true);
        }
    }
}

pub(super) fn view(s: &Shell, height: f32, p: &Palette) -> El {
    let browser = &s.provision.add_project;
    let host = browser
        .request
        .as_ref()
        .map_or("local", |request| request.host.as_str());
    let (listing, confirm_path) = match &browser.state {
        FolderState::Ready(listing) => (Some(listing), Some(listing.path.as_str())),
        FolderState::Local(Some(path)) => (None, Some(path.as_str())),
        _ => (None, None),
    };
    let confirm = confirm_path.map_or_else(
        || "Add project".into(),
        |path| format!("Add {}", path_label(path)),
    );
    let help = listing.filter(|listing| !listing.checkout).map(|listing| {
        format!(
            "{} has no git or jj checkout in it. A project is normally a folder marked checkout.",
            path_label(&listing.path)
        )
    });
    let mut panel = col()
        .key("add-project-panel")
        .px(24.0)
        .pt(4.0)
        .pb(24.0)
        .gap(16.0)
        .child(host_picker(s, host, p));
    if matches!(browser.state, FolderState::Local(_))
        || (host == "local"
            && browser.fixture.is_none()
            && browser.binding.is_none()
            && matches!(browser.state, FolderState::Failed(_)))
    {
        let chooser = action(
            "add-project-native-choose",
            "Open existing folder",
            "Choose an existing project folder using the native folder picker on This Mac.",
            browser.native_dialog.is_none(),
            p,
        )
        .on_press(Browser::pick_local);
        let mut field = col()
            .key("add-project-folder-field")
            .gap(6.0)
            .child(text("Folder").font(XS_MEDIUM).color(p.fg))
            .child(chooser);
        if let FolderState::Local(Some(path)) = &browser.state {
            field = field.child(
                text(path.to_owned())
                    .key(folder_key("add-project-native-selection", host, Some(path)))
                    .role("status")
                    .font(SM)
                    .color(p.fg)
                    .description(format!("Selected {path} on This Mac."))
                    .wrap(),
            );
        }
        panel = panel.child(field);
    } else {
        panel = panel.child(folder_browser(browser, host, p));
    }
    if let FolderState::Failed(message) = &browser.state {
        let can_go_home = browser
            .request
            .as_ref()
            .is_some_and(|request| request.path.is_some())
            && s.nav
                .hosts
                .iter()
                .any(|(name, state)| name == host && can_browse(s, name, *state));
        let owner = host.to_owned();
        panel = panel.child(
            col()
                .key("add-project-error")
                .role("alert")
                .gap(4.0)
                .child(text(message.clone()).font(SM).color(p.fg).wrap())
                .children(can_go_home.then(|| {
                    action(
                        "add-project-recover-home",
                        "Back to the home folder",
                        "Retry from the home folder on this host.",
                        true,
                        p,
                    )
                    .on_press(move |s: &mut Shell, tx: &mut Tx| {
                        let browser = &mut s.provision.add_project;
                        browser.navigate(&owner, None, browser.binding, tx)
                    })
                })),
        );
    }
    let confirmed = browser
        .confirmed
        .as_ref()
        .map(|(host, path)| format!("Selected {path} on {} (fixture).", host_label(host)));
    let expected = browser
        .current_folder()
        .map(|(host, path)| (host.to_owned(), path.to_owned()));
    let scope = Browser::project_scope(s);
    let available =
        scope.as_ref().is_some_and(|scope| s.add_capable(scope)) && browser.review.is_none();
    let confirm_help = confirm_path.map_or_else(
        || {
            format!(
                "Choose an absolute folder on {} before adding a project.",
                host_label(host)
            )
        },
        |path| {
            if browser.fixture.is_some() {
                format!("Add {path} on {} as a project.", host_label(host))
            } else if available
                || (scope.is_some()
                    && (s.provision_busy()
                        || scope.as_ref().is_some_and(|scope| s.add_unresolved(scope))
                        || browser.review.is_some()))
            {
                format!(
                    "Add {path} on {} after checking its owning project.",
                    host_label(host)
                )
            } else {
                format!(
                    "Selected {path} on {}. Adding projects is unavailable here.",
                    host_label(host)
                )
            }
        },
    );
    panel = panel
        .child(
            action_surface(
                folder_key("add-project-confirm", host, confirm_path),
                &confirm,
                confirm_help,
                (browser.fixture.is_some() && expected.is_some()) || available,
                p,
            )
            .fill(if p.dark {
                p.input.alpha(p.input.a * 0.32)
            } else {
                p.popover
            })
            .border(1.0, p.input)
            .border_layout()
            .center()
            .child(text(confirm).font(SM).color(p.fg).a11y_hidden())
            .on_press(move |s: &mut Shell| {
                if let Some(scope) = &scope {
                    s.start_add_project(scope.clone());
                } else if let Some((host, path)) = &expected {
                    s.provision.add_project.confirm_fixture(host, path);
                }
            }),
        )
        .children(
            (confirm_path.is_some()
                && browser.fixture.is_none()
                && !available
                && !s.provision_busy()
                && browser.review.is_none())
            .then(|| {
                text("Adding projects is unavailable here.")
                    .key("add-project-confirm-unavailable")
                    .font(XS)
                    .color(p.muted)
                    .wrap()
            }),
        )
        .children(help.map(|help| {
            text(help)
                .key("add-project-checkout-help")
                .font(XS)
                .color(p.muted)
                .wrap()
        }))
        .children(confirmed.map(|message| {
            text(message)
                .key("add-project-fixture-confirmed")
                .role("status")
                .font(SM)
                .color(p.muted)
        }))
        .children(browser.review.as_ref().map(|review| {
            let enabled = Browser::project_scope(s).as_ref() == Some(&review.scope)
                && s.add_capable(&review.scope);
            let captured = review.clone();
            col()
                .key("add-project-owner-review")
                .gap(8.0)
                .child(text("Open the owning project?").font(SM).color(p.fg))
                .child(
                    text(format!(
                        "Selected {}. The Team Lead will work in {}.",
                        review.selected, review.root
                    ))
                    .font(SM)
                    .color(p.muted)
                    .wrap(),
                )
                .child(
                    action(
                        folder_key(
                            "add-project-confirm-owner",
                            &review.scope.host,
                            Some(&review.scope.path),
                        ),
                        "Open owning project",
                        format!(
                            "Open the owning project {} on {} for the selected folder {}.",
                            review.root,
                            host_label(&review.scope.host),
                            review.scope.path
                        ),
                        enabled,
                        p,
                    )
                    .on_press(move |s: &mut Shell| s.confirm_add_project(captured.clone())),
                )
                .child(
                    action(
                        "add-project-cancel-review",
                        "Cancel",
                        "Return to the current folder without opening a project.",
                        true,
                        p,
                    )
                    .on_press(|s: &mut Shell, tx: &mut Tx| {
                        if let Some(review) = s.provision.add_project.review.take() {
                            tx.focus_when_shown(
                                folder_key(
                                    "add-project-confirm",
                                    &review.scope.host,
                                    Some(&review.scope.path),
                                ),
                                false,
                            );
                        }
                    }),
                )
        }))
        .children(super::status(s, p));
    let heading = col().key("add-project-header").px(24.0).pt(24.0).pb(12.0).gap(8.0)
        .child(text("Add project").key("add-project-title").role("heading")
            .font(rune::tok::TextStyle::new(20.0, 600.0).lh(27.5)).color(p.fg))
        .child(text("Choose the host the project lives on, then its folder there. Its agents and files stay on that host.")
            .font(SM).color(p.muted).wrap());
    let popup = col()
        .key("add-project")
        .role("dialog")
        .label("Add project")
        .description(
            "Choose a host and its absolute project folder. Escape returns to the previous page.",
        )
        .focusable(true)
        .no_focus_ring()
        .w_full()
        .max_w(576.0)
        .max_h(height * 0.85)
        .fill(p.bg)
        .border(1.0, p.border)
        .border_layout()
        .radius(16.0)
        .clip_rounded(16.0)
        .box_shadow(Shadow {
            x: 0.0,
            y: 24.0,
            blur: if p.dark { 72.0 } else { 64.0 },
            spread: if p.dark { -20.0 } else { -24.0 },
            color: rune::Color::BLACK.alpha(if p.dark { 0.90 } else { 0.65 }),
            inset: false,
        })
        .modal_tx(true, close)
        .on_escape(close)
        .child(heading)
        .child(col().min_h(0.0).scroll(ScrollSpec::default()).child(panel))
        .child(
            action_surface(
                "add-project-close",
                "Close",
                "Cancel adding this project.",
                true,
                p,
            )
            .pin(None, Some(8.0), Some(8.0), None)
            .size(28.0, 28.0)
            .px(0.0)
            .center()
            .child(icon(&theme::X, 16.0).color(p.muted).a11y_hidden())
            .on_press(|s: &mut Shell, tx: &mut Tx| {
                s.provision.add_project.host_menu = false;
                close(s, tx);
            }),
        );
    col()
        .key("add-project-backdrop")
        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .padding(24.0)
        .fill(p.bg.alpha(if p.dark { 0.64 } else { 0.60 }))
        .backdrop_blur(BackdropBlur::new(4.0))
        .center()
        .child(popup)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn home(path: &str) -> Listing {
        Listing {
            path: path.into(),
            parent: parent(path).map(str::to_owned),
            home: path.into(),
            checkout: false,
            folders: vec![],
        }
    }

    #[test]
    fn exact_host_and_path_survive_confirmation_without_accepting_stale_replies() {
        let mut browser = Browser::default();
        let local = browser.begin("local", None).unwrap();
        let peer = browser.begin("studio", None).unwrap();
        browser.complete(&local, Ok(home("/Users/fixture")));
        assert!(matches!(browser.state, FolderState::Loading));
        assert_eq!(browser.current_folder(), None);
        browser.complete(&peer, Ok(home("/Users/fixture")));
        assert_eq!(browser.current_folder(), Some(("studio", "/Users/fixture")));
        browser.confirm_fixture("studio", "/Users/fixture");
        assert_eq!(browser.confirmed, None);
        browser.close();
        browser.complete(&peer, Ok(home("/Users/fixture")));
        assert!(matches!(browser.state, FolderState::Closed));
        let reopened = browser.begin("studio", None).unwrap();
        assert_ne!(peer, reopened);
    }

    #[test]
    fn duplicate_or_misplaced_folders_cannot_be_selected() {
        let mut browser = Browser::default();
        let request = browser.begin("studio", None).unwrap();
        let mut listing = home("/Users/fixture");
        listing.folders.push(Folder {
            path: "/private/Other".into(),
            name: "Other".into(),
            checkout: true,
        });
        browser.complete(&request, Ok(listing));
        assert!(matches!(browser.state, FolderState::Failed(_)));
        let request = browser.begin("studio", None).unwrap();
        let mut listing = home("/Users/fixture");
        for _ in 0..2 {
            listing.folders.push(Folder {
                path: "/Users/fixture/Work".into(),
                name: "Work".into(),
                checkout: true,
            });
        }
        browser.complete(&request, Ok(listing));
        assert!(matches!(browser.state, FolderState::Failed(_)));
        assert_eq!(browser.current_folder(), None);
    }

    #[test]
    fn desktop_reply_must_match_the_host_request_and_current_connection() {
        let mut browser = Browser::default();
        let same_path = "/Users/fixture/Atlas:100%@studio";
        let studio = browser.begin("studio", Some(same_path.into())).unwrap();
        browser.binding = Some(FolderBinding {
            operation: DESKTOP_FOLDERS,
            epoch: 2,
        });
        let attic = browser.begin("attic", Some(same_path.into())).unwrap();
        browser.binding = Some(FolderBinding {
            operation: DESKTOP_FOLDERS,
            epoch: 2,
        });
        let listing = serde_json::json!({
            "path": same_path, "home": "/Users/fixture", "parent": "/Users/fixture",
            "repo": false, "folders": []
        });
        let old = Reply::DesktopFolders {
            request: studio.id,
            listing: listing.clone(),
        };
        let current = Reply::DesktopFolders {
            request: attic.id,
            listing,
        };
        browser.read_reply("studio", &old, |_| Some(2));
        browser.read_reply("studio", &current, |_| Some(2));
        assert!(matches!(browser.state, FolderState::Loading));
        browser.peer_left("attic");
        browser.read_reply("attic", &current, |_| Some(2));
        assert!(matches!(browser.state, FolderState::Failed(_)));
        assert_eq!(browser.request.as_ref().unwrap().host, "attic");
        assert_eq!(browser.current_folder(), None);
    }

    #[test]
    fn private_folder_source_prefers_negotiation_and_preserves_native_and_desktop_choices() {
        let both = |_: &str| Some(12);
        assert!(folder_binding("local", false, both).is_none());
        assert_eq!(
            folder_binding("local", true, both).unwrap().operation,
            PROJECT_FOLDERS
        );
        assert_eq!(
            folder_binding("studio", true, both).unwrap().operation,
            PROJECT_FOLDERS
        );
        let legacy = |op: &str| (op == DESKTOP_FOLDERS).then_some(13);
        assert_eq!(
            folder_binding("studio", true, legacy).unwrap().operation,
            DESKTOP_FOLDERS
        );
        assert!(folder_binding("local", true, legacy).is_none());
        assert!(folder_binding("studio", true, |_| None).is_none());
    }

    #[test]
    fn private_folder_results_check_current_epoch_source_and_strict_shape() {
        let mut browser = Browser::default();
        let path = "/Users/fixture/Atlas:100%@studio";
        let bind = FolderBinding {
            operation: PROJECT_FOLDERS,
            epoch: 2,
        };
        let listing = serde_json::json!({
            "path": path, "home": "/Users/fixture", "parent": "/Users/fixture",
            "repo": true, "folders": []
        });
        let request = browser.begin("studio", Some(path.into())).unwrap();
        browser.binding = Some(bind);
        browser.read_reply(
            "studio",
            &Reply::DesktopFolders {
                request: request.id,
                listing: listing.clone(),
            },
            |_| Some(2),
        );
        assert!(matches!(browser.state, FolderState::Loading));
        let late = Reply::ProjectFolders {
            request: request.id,
            listing: listing.clone(),
        };
        browser.read_reply("studio", &late, |_| Some(3));
        assert!(matches!(browser.state, FolderState::Failed(_)));
        assert!(browser.current_folder().is_none());

        let request = browser.begin("studio", Some(path.into())).unwrap();
        browser.binding = Some(FolderBinding { epoch: 3, ..bind });
        browser.read_reply("studio", &late, |_| Some(3));
        assert!(matches!(browser.state, FolderState::Loading));
        let mut malformed = listing.clone();
        malformed["host"] = "studio".into();
        browser.read_reply(
            "studio",
            &Reply::ProjectFolders {
                request: request.id,
                listing: malformed,
            },
            |_| Some(3),
        );
        assert!(matches!(browser.state, FolderState::Failed(_)));

        let request = browser.begin("studio", Some(path.into())).unwrap();
        browser.binding = Some(FolderBinding { epoch: 3, ..bind });
        browser.read_reply(
            "studio",
            &Reply::ProjectFolders {
                request: request.id,
                listing,
            },
            |_| Some(3),
        );
        assert_eq!(browser.current_folder(), Some(("studio", path)));
        browser.peer_left("studio");
        assert!(browser.current_folder().is_none());
    }

    #[test]
    fn errors_and_unmatched_paths_cannot_confirm() {
        let mut browser = Browser::default();
        assert!(browser.begin("studio", Some("relative".into())).is_none());
        let request = browser.begin("studio", Some("/repo".into())).unwrap();
        browser.complete(&request, Ok(home("/elsewhere")));
        assert!(matches!(browser.state, FolderState::Failed(_)));
        assert_eq!(browser.current_folder(), None);
        let request = browser.begin("studio", None).unwrap();
        browser.complete(&request, Err("Fixture owner unavailable".into()));
        assert!(matches!(browser.state, FolderState::Failed(ref message)
            if message == "Fixture owner unavailable"));
        assert_eq!(browser.current_folder(), None);
    }
}
