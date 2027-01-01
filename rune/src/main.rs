#![forbid(unsafe_code)]

mod approvals;
mod archived_chat;
mod changes;
mod closed_worker;
mod code_block;
mod components;
mod composer;
mod dashboard;
mod engine;
mod file_inspector;
mod fixture;
mod glass_chat_gallery;
mod glass_chat_preview;
mod glass_gallery;
mod glass_panel_preview;
mod glass_preview;
mod glass_window_preview;
mod inspector;
mod integrations;
mod live;
mod live_file;
mod local_snapshot;
mod model;
mod navigation;
mod operator;
mod provision;
mod route;
mod settings;
mod sidebar;
mod start;
mod terminal;
mod theme;
mod tool_rows;
mod transcript_markdown;
mod transcript_rows;
mod transcript_view;
mod ui;
mod view;
mod wake;
mod work_review;
mod worker_actions;

use std::collections::HashMap;

use rune::{AppSpec, Pixels, TextEdit, Tx};

use fixture::Presentation;

use model::{Navigator, Selection, Target};

/// The window's state: the navigator plus what the view keeps per host-qualified worker.
pub struct Shell {
    nav: Navigator,
    drafts: HashMap<Target, TextEdit>,
    composer: composer::Composer,
    /// Where each transcript was left above its end, restored when it mounts again.
    scroll: HashMap<Target, f32>,
    /// The effort or worker row whose actions menu is open.
    menu: Option<Target>,
    worker_selection: worker_actions::WorkerSelection,
    open_rex: worker_actions::open_rex::OpenRex,
    /// The sidebar's `surface-grain` texture, decoded once, at 1x and as captured at 2x.
    grain: Pixels,
    grain_2x: Pixels,
    /// The trace's demonstration metadata (harness, checkout, model), keyed by the exact
    /// fixture workers it describes; empty for any other data source.
    presentation: HashMap<Target, Presentation>,
    /// The workspace panel: its open tab, whether the docked panel was closed, whether the
    /// narrow sheet is open, and whether the open burst's Config disclosure is expanded.
    panel: Panel,
    inspector: inspector::Inspector,
    live_files: live_file::LiveFiles,
    /// The sidebar's two open states, kept apart as `SidebarProvider` keeps them, and the wide
    /// window's chosen width.
    sidebar: sidebar::Sidebar,
    dock_closed: bool,
    sheet_open: bool,
    burst_config: bool,
    /// Set when the window reads from installed engines instead of the fixture.
    live: Option<live::Live>,
    /// The open worker's Changes tab.
    changes: changes::Changes,
    /// Inbox marks and filters, and what this window sent.
    operator: operator::Operator,
    /// Rejections being written on completion reports.
    reviews: work_review::Reviews,
    /// What the open worker's harness asks and writes now, and the answers given here.
    asking: approvals::Asking,
    /// Inbox items shown as macOS notifications, and their clicks.
    notes: integrations::notes::Notes,
    /// The files attached to each draft, sent with it.
    attachments: HashMap<Target, Vec<integrations::attachments::Attachment>>,
    /// The composer a drag of files is over.
    drop_over: Option<Target>,
    /// The composer's mic: the installed app's transcriber and the recording.
    mic: integrations::mic::Mic,
    /// Each session's dashboard: Boards by host and effort, folds and the archive preview.
    dashboard: dashboard::Dashboard,
    /// Back and Forward.
    history: navigation::History,
    /// Electron's `zoomLevel` (View > Zoom In, Zoom Out, Actual Size): 0 is unzoomed.
    zoom_level: f32,
    /// Settings, while open ([`Shell::open_settings`]).
    settings: Option<settings::State>,
    archived_chat: archived_chat::ArchivedChat,
    archived_report: file_inspector::Inspector,
    global_setup: settings::setup::State,
    provision: provision::Provision,
    /// This device's appearance (Settings → Appearance), applied to the whole window.
    appearance: settings::appearance::Appearance,
    /// The open worker's live terminal, and which workers show theirs.
    terminal: terminal::Terminals,
    /// Transcript code blocks' wrap and Copy state.
    code: code_block::Blocks,
    /// Activity disclosures for the current worker.
    tool_rows: tool_rows::Disclosures,
    transcript_controls: transcript_view::Controls,
    /// The redesign's preview (`--scene glass-sidebar`), drawn in place of the window while set.
    glass: Option<glass_preview::Preview>,
    /// The redesign's gallery (`--scene glass-marks` and its siblings), drawn the same way.
    gallery: Option<glass_gallery::Gallery>,
}

/// `RightPanelTabs`'s surfaces.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Panel {
    #[default]
    Session,
    Inbox,
    Work,
    Blocks,
    Bursts,
    Changes,
}

impl Panel {
    fn key(self) -> &'static str {
        match self {
            Self::Session => "session",
            Self::Inbox => "inbox",
            Self::Work => "work",
            Self::Blocks => "blocks",
            Self::Bursts => "bursts",
            Self::Changes => "changes",
        }
    }
}

impl Shell {
    fn from_fixture() -> Self {
        let trace = fixture::trace();
        Self {
            nav: fixture::navigator(&trace),
            drafts: HashMap::new(),
            composer: Default::default(),
            scroll: HashMap::new(),
            menu: None,
            worker_selection: Default::default(),
            open_rex: Default::default(),
            live: None,
            inspector: Default::default(),
            live_files: Default::default(),
            changes: changes::Changes::default(),
            operator: operator::Operator::default(),
            reviews: Default::default(),
            asking: Default::default(),
            notes: Default::default(),
            attachments: HashMap::new(),
            drop_over: None,
            mic: Default::default(),
            dashboard: dashboard::Dashboard::from_fixture(),
            settings: None,
            archived_chat: Default::default(),
            archived_report: Default::default(),
            global_setup: Default::default(),
            provision: Default::default(),
            appearance: Default::default(),
            terminal: Default::default(),
            code: Default::default(),
            tool_rows: Default::default(),
            transcript_controls: Default::default(),
            glass: None,
            gallery: None,
            grain: Pixels::from_rgba(
                theme::GRAIN_TILE,
                theme::GRAIN_TILE,
                theme::GRAIN_RGBA.to_vec(),
            ),
            grain_2x: Pixels::from_rgba(
                theme::GRAIN_TILE * 2,
                theme::GRAIN_TILE * 2,
                theme::GRAIN_2X_RGBA.to_vec(),
            ),
            presentation: fixture::presentation(&trace),
            panel: Panel::default(),
            sidebar: Default::default(),
            dock_closed: false,
            sheet_open: false,
            burst_config: false,
            history: navigation::History::default(),
            zoom_level: 0.0,
        }
    }

    /// Opens or closes a sidebar row's actions menu; closing returns focus to the row.
    fn toggle_menu(&mut self, session: Target, tx: &mut Tx) {
        if self.menu.take().as_ref() != Some(&session) {
            self.menu = Some(session);
        } else {
            tx.focus(
                session.key(if session.worker.is_some() {
                    "worker"
                } else {
                    "session"
                }),
                false,
            );
        }
    }

    /// Saves where the open transcript is scrolled to before it unmounts, unless `staying` is
    /// the worker it shows.
    fn keep_scroll(&self, staying: Option<&Target>, tx: &mut Tx) {
        if let Some(left) = self
            .nav
            .open_target()
            .filter(|t| t.worker.is_some() && Some(*t) != staying)
            .cloned()
        {
            // Pages read back go when it is left, and its offset with them.
            let paged = self
                .live
                .as_ref()
                .and_then(|live| live.transcript_pages.get(&left))
                .is_some_and(|page| page.records.len() > engine::conversation::TRANSCRIPT_PAGE);
            tx.read_scroll_offset(left.key("transcript"), move |s: &mut Shell, at, _| {
                // A transcript left at its end reopens there and keeps following new output.
                match at.filter(|at| !paged && at.offset[1] < at.max[1] - 1.0) {
                    Some(at) => s.scroll.insert(left, at.offset[1]),
                    None => s.scroll.remove(&left),
                };
            });
        }
    }

    /// Opens a target as a new entry: Back returns to what was open before. Settings closes, as
    /// leaving its page does in the renderer, and asks first while the project name holds an edit.
    fn open(&mut self, target: Target, tx: &mut Tx) {
        if self.ask_leave(settings::Leave::Open(target.clone()), tx) {
            return;
        }
        self.global_setup.close_page();
        self.dismiss_archived_chat();
        self.settings = None;
        self.clear_worker_selection();
        if self.nav.open_target() != Some(&target) {
            self.remember(tx);
        }
        self.go(Selection::Open(target), tx);
    }

    /// Shows `to`, first saving where the open transcript is scrolled to. A target is resolved
    /// against the board again; a link the route refused stays refused and reads nothing.
    fn go(&mut self, to: Selection, tx: &mut Tx) {
        self.dismiss_archived_chat();
        if self.global_setup.guide_open {
            self.global_setup.close_page();
        }
        let next = match &to {
            Selection::Open(t) | Selection::Unresolved(t, _) => Some(t),
            Selection::None
            | Selection::Project(..)
            | Selection::NewEffort(_)
            | Selection::AddProject => None,
        };
        // `SidebarControl` closes the drawer on any navigation.
        if to != self.nav.selection {
            self.dashboard.dismiss_worker_close();
            self.close_drawer(tx);
            self.sidebar.scope_menu = false;
            self.sidebar.bursts_menu = None;
            if let Selection::Project(project, _) | Selection::NewEffort(Some(project)) = &to {
                self.sidebar.choose_scope(crate::sidebar::Scope::Project {
                    host: project.host.clone(),
                    key: project.key.clone(),
                });
            }
            // Explicit row opens and scope choices clear the selection at their
            // entry points. A history or link transition only dismisses the preview.
            if next.is_none() {
                self.clear_worker_selection();
            }
            self.dashboard.close_operator_popups();
            self.provision.selection_changed();
            // `MarkdownCodeBlock` keeps wrap and Copied in the component: a worker opens with its
            // blocks wrapped again.
            self.code = Default::default();
            self.tool_rows = Default::default();
            self.inspector.reset_work();
            if self
                .nav
                .open_target()
                .is_some_and(|old| self.live_files.filename(old).is_some())
            {
                self.sheet_open = false;
            }
            self.live_files.leave();
            self.transcript_controls.leave();
        }
        self.keep_scroll(next, tx);
        // The renderer swaps its route at once. Rune fades out what an input's commit removes,
        // which would paint the previous conversation (or the empty state) under this one, and
        // keep it there in a window that stops drawing frames.
        tx.instant();
        if to == Selection::AddProject && self.nav.selection != Selection::AddProject {
            self.provision.open_add_project();
            tx.focus_when_shown("add-project", false);
        }
        if let Selection::NewEffort(project) = &to {
            self.provision.form_for(project.as_ref());
        }
        let target = match to {
            Selection::Open(target) => target,
            Selection::Unresolved(target, error) if !error.is_final() => target,
            other => {
                self.nav.selection = other;
                return;
            }
        };
        self.nav.open(target.clone());
        self.history.reveal(&target);
        if (self.live.is_some() || self.sidebar.scope.is_some())
            && self.dashboard.listing(&target).is_some()
        {
            self.sidebar.scope = Some(self.sidebar_scope_for(&target));
        }
        self.sidebar.folded_hosts.remove(&target.host);
        self.read_selection(target);
        if let Some(open) = self
            .nav
            .open_target()
            .filter(|t| t.worker.is_some())
            .cloned()
        {
            self.drafts.entry(open).or_default();
            self.visit_open();
        }
    }
}

impl Shell {
    /// What the installed Effort app runs for this window besides the engine.
    fn use_installed_helpers(&mut self, owner: &[String], wake: rune::Waker) {
        self.terminal.core.helper =
            engine::transport::terminal_helper().map(|argv| terminal::core::Helper {
                argv,
                owner: Some(owner.to_vec()),
            });
        self.open_rex.enable(
            engine::transport::worker_actions_helper(),
            owner.to_vec(),
            wake,
        );
    }
}

fn shell() -> AppSpec<Shell> {
    AppSpec {
        // `--scene observed` starts from the trace's board observations, for scripted checks.
        scenes: &[
            ("observed", |s| {
                for step in fixture::array(&fixture::trace()["steps"]) {
                    fixture::observe(&mut s.nav, &step["action"]);
                }
            }),
            ("add-project", Shell::stage_add_project),
            ("glass-sidebar", |s| s.glass = Some(Default::default())),
            ("glass-sidebar-row-menu", |s| {
                s.glass = Some(glass_preview::Preview::showing(
                    glass_preview::Overlay::RowMenu("dependency-bump"),
                ))
            }),
            ("glass-sidebar-filter", |s| {
                s.glass = Some(glass_preview::Preview::showing(
                    glass_preview::Overlay::Filter,
                ))
            }),
            ("glass-sidebar-project", |s| {
                s.glass = Some(glass_preview::Preview::showing(
                    glass_preview::Overlay::Project,
                ))
            }),
            ("glass-sidebar-usage", |s| {
                s.glass = Some(glass_preview::Preview::showing(
                    glass_preview::Overlay::Usage,
                ))
            }),
            ("glass-sidebar-effort-menu", |s| {
                s.glass = Some(glass_preview::Preview::showing(
                    glass_preview::Overlay::RowMenu("Mobile nav"),
                ))
            }),
            ("glass-panel-burst-details", |s| {
                s.glass = Some(glass_preview::Preview::panel(
                    glass_panel_preview::Scene::BurstDetails,
                ))
            }),
            ("glass-panel-burst-details-merge-waiting", |s| {
                s.glass = Some(glass_preview::Preview::panel(
                    glass_panel_preview::Scene::BurstDetailsMergeWaiting,
                ))
            }),
            ("glass-panel-burst-details-merged", |s| {
                s.glass = Some(glass_preview::Preview::panel(
                    glass_panel_preview::Scene::BurstDetailsMerged,
                ))
            }),
            ("glass-panel-burst-details-started", |s| {
                s.glass = Some(glass_preview::Preview::panel(
                    glass_panel_preview::Scene::BurstDetailsStarted,
                ))
            }),
            ("glass-panel-burst-details-loading", |s| {
                s.glass = Some(glass_preview::Preview::panel(
                    glass_panel_preview::Scene::BurstDetailsLoading,
                ))
            }),
            ("glass-panel-shell-details", |s| {
                s.glass = Some(glass_preview::Preview::panel(
                    glass_panel_preview::Scene::ShellDetails,
                ))
            }),
            ("glass-panel-burst-changes-filter", |s| {
                s.glass = Some(glass_preview::Preview::panel(
                    glass_panel_preview::Scene::BurstChangesFilter,
                ))
            }),
            ("glass-panel-burst-changes-more", |s| {
                s.glass = Some(glass_preview::Preview::panel(
                    glass_panel_preview::Scene::BurstChangesMore,
                ))
            }),
            ("glass-panel-burst-report", |s| {
                s.glass = Some(glass_preview::Preview::panel(
                    glass_panel_preview::Scene::BurstReport,
                ))
            }),
            ("glass-panel-burst-report-rejecting", |s| {
                s.glass = Some(glass_preview::Preview::panel(
                    glass_panel_preview::Scene::BurstReportRejecting,
                ))
            }),
            ("glass-panel-burst-changes", |s| {
                s.glass = Some(glass_preview::Preview::panel(
                    glass_panel_preview::Scene::BurstChanges,
                ))
            }),
            ("glass-panel-burst-changes-no-match", |s| {
                s.glass = Some(glass_preview::Preview::panel(
                    glass_panel_preview::Scene::BurstChangesNoMatch,
                ))
            }),
            ("glass-panel-burst-details-failed", |s| {
                s.glass = Some(glass_preview::Preview::panel(
                    glass_panel_preview::Scene::BurstDetailsFailed,
                ))
            }),
            ("glass-panel-burst-verdicts", |s| {
                s.glass = Some(glass_preview::Preview::panel(
                    glass_panel_preview::Scene::BurstVerdicts,
                ))
            }),
            ("glass-panel-effort-details", |s| {
                s.glass = Some(glass_preview::Preview::panel(
                    glass_panel_preview::Scene::EffortDetails,
                ))
            }),
            ("glass-panel-effort-checkouts", |s| {
                s.glass = Some(glass_preview::Preview::panel(
                    glass_panel_preview::Scene::EffortCheckouts,
                ))
            }),
            ("glass-panel-effort-work", |s| {
                s.glass = Some(glass_preview::Preview::panel(
                    glass_panel_preview::Scene::EffortWork,
                ))
            }),
            ("glass-panel-effort-checkouts-queued", |s| {
                s.glass = Some(glass_preview::Preview::panel(
                    glass_panel_preview::Scene::EffortCheckoutsQueued,
                ))
            }),
            ("glass-panel-effort-notes", |s| {
                s.glass = Some(glass_preview::Preview::panel(
                    glass_panel_preview::Scene::EffortNotes,
                ))
            }),
            ("glass-window-burst-working", |s| {
                s.glass = Some(glass_preview::Preview::window(
                    glass_window_preview::Scene::BurstWorking,
                ))
            }),
            ("glass-window-orchestrator", |s| {
                s.glass = Some(glass_preview::Preview::window(
                    glass_window_preview::Scene::Orchestrator,
                ))
            }),
            ("glass-window-burst-asks", |s| {
                s.glass = Some(glass_preview::Preview::window(
                    glass_window_preview::Scene::BurstAsks,
                ))
            }),
            ("glass-window-checkouts", |s| {
                s.glass = Some(glass_preview::Preview::window(
                    glass_window_preview::Scene::Checkouts,
                ))
            }),
            ("glass-window-panel-closed", |s| {
                s.glass = Some(glass_preview::Preview::window(
                    glass_window_preview::Scene::PanelClosed,
                ))
            }),
            ("glass-foundations", |s| {
                s.gallery = Some(glass_gallery::Gallery::new(
                    glass_gallery::Page::Foundations,
                ))
            }),
            ("glass-marks", |s| {
                s.gallery = Some(glass_gallery::Gallery::new(glass_gallery::Page::Marks))
            }),
            ("glass-overlays", |s| {
                s.gallery = Some(glass_gallery::Gallery::new(glass_gallery::Page::Overlays))
            }),
            ("glass-rows", |s| {
                s.gallery = Some(glass_gallery::Gallery::new(glass_gallery::Page::Rows))
            }),
            ("glass-panel", |s| {
                s.gallery = Some(glass_gallery::Gallery::new(glass_gallery::Page::Panel))
            }),
            ("glass-controls", |s| {
                s.gallery = Some(glass_gallery::Gallery::new(glass_gallery::Page::Controls))
            }),
            ("glass-chat", |s| {
                s.gallery = Some(glass_gallery::Gallery::new(glass_gallery::Page::Chat))
            }),
            ("glass-chat-burst-working", |s| {
                glass_chat_preview::show(s, glass_chat_preview::Scene::BurstWorking)
            }),
            ("glass-chat-running", |s| {
                glass_chat_preview::show(s, glass_chat_preview::Scene::Running)
            }),
            ("glass-chat-steps", |s| {
                glass_chat_preview::show(s, glass_chat_preview::Scene::Steps)
            }),
            ("glass-chat-finished-turn", |s| {
                glass_chat_preview::show(s, glass_chat_preview::Scene::FinishedTurn)
            }),
            ("glass-chat-questions", |s| {
                glass_chat_preview::show(s, glass_chat_preview::Scene::Questions)
            }),
            ("glass-chat-stopped-kept", |s| {
                glass_chat_preview::show(s, glass_chat_preview::Scene::StoppedKept)
            }),
            ("glass-chat-low-context", |s| {
                glass_chat_preview::show(s, glass_chat_preview::Scene::LowContext)
            }),
            ("glass-chat-slash-menu", |s| {
                glass_chat_preview::show(s, glass_chat_preview::Scene::SlashMenu)
            }),
            ("glass-chat-file-menu", |s| {
                glass_chat_preview::show(s, glass_chat_preview::Scene::FileMenu)
            }),
            ("glass-chat-just-started", |s| {
                glass_chat_preview::show(s, glass_chat_preview::Scene::JustStarted)
            }),
            ("glass-chat-team-lead", |s| {
                glass_chat_preview::show(s, glass_chat_preview::Scene::TeamLead)
            }),
            ("glass-chat-load-failed", |s| {
                glass_chat_preview::show(s, glass_chat_preview::Scene::LoadFailed)
            }),
            ("glass-chat-engine-stopped", |s| {
                glass_chat_preview::show(s, glass_chat_preview::Scene::EngineStopped)
            }),
            ("glass-chat-host-unreachable", |s| {
                glass_chat_preview::show(s, glass_chat_preview::Scene::HostUnreachable)
            }),
            ("glass-chat-exited", |s| {
                glass_chat_preview::show(s, glass_chat_preview::Scene::Exited)
            }),
            ("glass-chat-finished", |s| {
                glass_chat_preview::show(s, glass_chat_preview::Scene::Finished)
            }),
            ("glass-chat-scrolled-up", |s| {
                glass_chat_preview::show(s, glass_chat_preview::Scene::ScrolledUp)
            }),
            ("glass-chat-shell", |s| {
                glass_chat_preview::show(s, glass_chat_preview::Scene::Shell)
            }),
            ("glass-chat-narrow-images", |s| {
                glass_chat_preview::show(s, glass_chat_preview::Scene::NarrowImages)
            }),
        ],
        // The mono slot holds what `font-mono` resolves to in Chromium on a Mac; Settings →
        // Appearance puts a typed family ahead of either.
        families: (theme::FONT_SANS, settings::appearance::MONO_FALLBACK),
        // The packaged app reads this Mac's Effort engine. From a checkout the default is the fixture,
        // and `EFFORT_RUNE_ENGINE=installed` reads the engine.
        setup: Some(|s, wake| {
            let installed = std::env::var("EFFORT_RUNE_ENGINE")
                .map_or(engine::transport::bundled(), |v| v == "installed");
            if installed && s.live.is_none() {
                s.global_setup.enable(wake.clone());
                s.notes.listen(wake.clone());
                s.listen_for_dictation(wake.clone());
                let owner = engine::transport::installed_relay();
                let mut hosts = vec![("local".into(), owner.clone())];
                // A staged proof's host replaces a configured one of the same name: one relay each.
                let staged =
                    engine::transport::staged_hosts(std::env::var("EFFORT_RUNE_HOSTS").ok());
                let launcher = engine::transport::host_relay();
                let configured = engine::transport::legacy_host_names();
                let readable = launcher.is_some() || configured.is_empty();
                let mut connection_status = std::collections::BTreeMap::new();
                if let Some(launcher) = &launcher {
                    for host in configured
                        .into_iter()
                        .filter(|name| staged.iter().all(|(s, _)| s != name))
                    {
                        hosts.push((host.clone(), launcher.legacy_argv(&host)));
                        connection_status.insert(host, engine::ConnectionStatus::default());
                    }
                }
                let staged_names: Vec<_> = staged.iter().map(|(host, _)| host.clone()).collect();
                hosts.extend(staged);
                s.terminal.core.wake = Some(wake.clone());
                s.use_installed_helpers(&owner, wake.clone());
                s.connect(hosts, wake.clone());
                if let Some(live) = &mut s.live {
                    live.installed = Some(wake);
                    if let Some(launcher) = launcher {
                        live.connection_editor = Some(Default::default());
                        live.client.manage_peers(
                            launcher,
                            connection_status.keys().cloned(),
                            staged_names,
                        );
                    }
                    live.connections = readable.then_some(connection_status);
                }
            }
        }),
        poll: Some(|s, now, tx| {
            s.save_sidebar_view();
            s.poll_appearance(now, tx)
                | s.follow_launch_link(tx)
                | s.open_clicked(tx)
                | s.poll(now, tx)
                | s.sync_live_files()
                | s.poll_burst_choices(now, tx)
                | s.poll_global_setup(tx)
                | s.poll_add_project()
                | s.poll_mic(now, tx)
                | s.poll_terminal(tx)
                | s.open_rex.poll()
                | s.poll_code(now)
                | s.transcript_controls.poll(now)
        }),
        on_key: Some(navigation::on_key),
        ..AppSpec::new(
            if engine::transport::bundled() {
                "Effort Rune Preview"
            } else {
                "Effort"
            },
            (960.0, 600.0),
            Shell::from_fixture,
            view::view,
        )
    }
}

fn app() -> rune::App<Shell> {
    // Keep AppKit's standard titled window above the content, including native controls and drag behavior.
    rune::App::new(shell())
        .chrome(rune::Chrome {
            full_size_content: false,
            ..rune::Chrome::DEFAULT
        })
        // As Electron's `window-all-closed` on a Mac: closing the window hides it with its drafts
        // and connections. The Dock icon shows it again; Cmd-Q and the Dock's Quit still quit.
        .keep_running()
        // A window nobody can see does not go on listening.
        .on_close(|s, _| s.mic.cancel())
}

/// The running app's window, for a notification click to show.
static WINDOW: std::sync::OnceLock<rune::AppHandle<Shell>> = std::sync::OnceLock::new();

fn main() {
    let mut args = std::env::args_os().skip(1);
    if args
        .next()
        .is_some_and(|a| a == engine::transport::RELAY_FLAG)
    {
        return engine::transport::run_relay(args.collect());
    }
    // Rune handles windowed launch and headless CLI flags from the same app specification.
    // Chromium's page text, which Effort's renderer is, measures closest to unsmoothed glyphs.
    let app = app().font_smoothing(rune::FontSmoothing::Off);
    let _ = WINDOW.set(app.handle());
    app.run();
}

#[cfg(test)]
mod tests;
