//! Settings for one effort on its own host: the renderer's Checkout policy (Settings → Agents)
//! and Project setup (the project dashboard), with their conflict rules. [`Field`] is
//! `useCommitOnBlur` (EFT-307, EFT-331) and [`Setup`] is `ProjectSetupForm`'s revision check
//! (EFT-290). The engine validates and stores every value; this module only decides when a
//! write is sent and what the page says about it.

pub mod appearance;
pub mod archived;
pub(crate) mod components;
mod connections;
pub(crate) use connections::editing as connection_editor;
mod about;
pub mod effort;
pub mod notifications;
pub mod setup;
mod setup_action_client;
mod setup_action_process;
mod setup_action_receipt;
pub mod setup_actions;
pub mod view;
pub mod voice;

use rune::{TextEdit, Tx};
use serde_json::{Value, json};

use crate::Shell;
use crate::engine::config::{Call, Project, Reply, SettingRow};
use crate::engine::{HostStatus, Update};
use crate::model::{SessionKind, Target};

/// The checkout cap's config key, the field `config-sync.test.mjs` checks in Electron.
pub const CAP_KEY: &str = "burst.checkout_policy.max_checkouts";
pub const CAP_TITLE: &str = "Max parallel checkouts";
/// `PROJECT_SETUP_LIMITS.name`.
const NAME_LIMIT: usize = 128;

/// An input that commits on blur or Return (`useCommitOnBlur`). While it holds an edit, the
/// saved value is still the row's: when another client saves something else meanwhile, the edit
/// is kept and [`Field::elsewhere`] says what was saved. Only Return (write the edit over it)
/// or Escape (take the saved value) settles that; leaving the field writes nothing.
#[derive(Debug, Default)]
pub struct Field {
    pub edit: TextEdit,
    /// The field holds a draft (it was focused, or left during a conflict).
    editing: bool,
    /// The saved value the draft started from.
    base: String,
    focused: bool,
}

impl Field {
    fn set_text(&mut self, text: &str) {
        if self.edit.text != text {
            self.edit = TextEdit::new(text);
            self.edit.set_caret(text.len());
        }
    }

    /// Only an edit can conflict: a field focused but unchanged follows a value saved elsewhere.
    fn edited(&self) -> bool {
        self.editing && self.edit.text != self.base
    }

    /// The value saved elsewhere while this field held an edit of an older one.
    pub fn elsewhere<'a>(&self, saved: &'a str) -> Option<&'a str> {
        (self.edited() && self.edit.text != saved && saved != self.base).then_some(saved)
    }

    /// The saved value is now `saved`. Returns an edit to write: one kept through a conflict
    /// that has since cleared while the field was not focused, as leaving it would have.
    pub fn saved(&mut self, saved: &str) -> Option<String> {
        if !self.editing {
            self.set_text(saved);
            return None;
        }
        if !self.edited() && saved != self.base {
            self.base = saved.into();
            self.set_text(saved);
            return None;
        }
        if self.focused || self.elsewhere(saved).is_some() {
            return None;
        }
        self.editing = false;
        let draft = std::mem::take(&mut self.edit.text);
        self.set_text(saved);
        (draft != self.base && draft != saved).then_some(draft)
    }

    pub fn focus(&mut self, saved: &str) {
        self.focused = true;
        // Coming back to a draft kept through a conflict keeps it, and what it was based on.
        if !self.editing {
            self.editing = true;
            self.base = saved.into();
            self.set_text(saved);
        }
    }

    /// Leaving the field: the edit to write, if any. During a conflict nothing is written and
    /// the draft stays.
    pub fn blur(&mut self, saved: &str) -> Option<String> {
        self.focused = false;
        if !self.editing || self.elsewhere(saved).is_some() {
            return None;
        }
        self.editing = false;
        let next = std::mem::take(&mut self.edit.text);
        self.set_text(saved);
        (next != self.base && next != saved).then_some(next)
    }

    /// Return: during a conflict, the person chose to write their edit over the newer value.
    /// Otherwise the field is left as by [`Field::blur`].
    pub fn submit(&mut self, saved: &str) -> Option<String> {
        if self.elsewhere(saved).is_some() {
            self.editing = false;
            self.focused = false;
            self.base = saved.into();
            let next = std::mem::take(&mut self.edit.text);
            self.set_text(saved);
            return Some(next);
        }
        self.blur(saved)
    }

    /// Escape throws the edit away and takes the saved value, also one saved elsewhere. False
    /// when there was nothing to discard, so the page may close instead.
    pub fn escape(&mut self, saved: &str) -> bool {
        if !self.editing || (self.edit.text == saved && self.elsewhere(saved).is_none()) {
            return false;
        }
        self.base = saved.into();
        self.set_text(saved);
        true
    }
}

/// `checkoutCapProblem`: why a typed cap cannot be saved, or `None` (empty resets it).
pub fn cap_problem(text: &str) -> Option<String> {
    let t = text.trim();
    let digits = !t.is_empty() && t.bytes().all(|b| b.is_ascii_digit());
    // Number.isSafeInteger: at most 2^53 - 1.
    if t.is_empty() || (digits && t.parse::<u64>().is_ok_and(|n| n < 1 << 53)) {
        return None;
    }
    let shown = if t.chars().count() > 24 {
        format!("{}…", t.chars().take(24).collect::<String>())
    } else {
        t.to_owned()
    };
    let fix = "Enter 1 or more, or 0 for no cap. Not saved.";
    let number = decimal(t);
    Some(match number {
        Some(n) if n < 0.0 => format!("{shown} is below 0. {fix}"),
        Some(n) if n.fract() != 0.0 => format!("{shown} is not a whole number. {fix}"),
        _ if digits => format!("{shown} is too large. {fix}"),
        _ => format!("{shown} has characters other than digits. {fix}"),
    })
}

/// `/^-?(\d+\.?\d*|\.\d+)$/` read as a number: the plain decimals whose value is the fault.
fn decimal(t: &str) -> Option<f64> {
    let body = t.strip_prefix('-').unwrap_or(t);
    let (whole, fraction) = body.split_once('.').unwrap_or((body, ""));
    let ok = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    let plain = ok(whole) && ok(fraction) && (!whole.is_empty() || !fraction.is_empty());
    let dot_only = whole.is_empty() && !body.contains('.');
    (plain && !dot_only).then(|| t.parse().ok()).flatten()
}

/// `projectSetup`'s rule for the name: the problem a save would be refused for.
pub fn name_problem(name: &str) -> Option<String> {
    let name = name.trim();
    let length = name.encode_utf16().count();
    if name.is_empty() {
        Some("Enter a project name.".into())
    } else if length > NAME_LIMIT {
        Some(format!(
            "Use {NAME_LIMIT} characters or fewer (now {length})."
        ))
    } else {
        None
    }
}

/// `settingValueText`: lists joined, objects as JSON, empty for nothing set.
pub fn value_text(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Array(items) => items.iter().map(value_text).collect::<Vec<_>>().join(", "),
        other => other.to_string(),
    }
}

/// Project setup (`ProjectSetupForm`): the name as edited, the setup it was loaded from, and the
/// setup as saved now. A save carries the loaded revision, and the engine refuses it if
/// another client saved since.
#[derive(Debug, Default)]
pub struct Setup {
    pub name: TextEdit,
    /// The setup the form loaded or last saved.
    pub baseline: Option<Project>,
    /// The setup as last read.
    pub saved: Option<Project>,
    pub busy: bool,
    pub error: Option<String>,
    /// Said after a save the engine confirmed.
    pub confirmed: bool,
}

impl Setup {
    pub fn dirty(&self) -> bool {
        self.baseline
            .as_ref()
            .is_some_and(|b| self.name.text != b.name)
    }

    /// Another client saved this setup after the form loaded it, while it holds an edit.
    /// Engines from before EFT-290 send no revision, and their saves are not checked.
    pub fn changed_elsewhere(&self) -> bool {
        let revision = |p: &Option<Project>| p.as_ref().and_then(|p| p.revision.clone());
        self.dirty()
            && revision(&self.saved).is_some()
            && revision(&self.baseline).is_some()
            && revision(&self.saved) != revision(&self.baseline)
    }

    fn load(&mut self, project: Project) {
        self.name = TextEdit::new(project.name.clone());
        self.baseline = Some(project.clone());
        self.saved = Some(project);
    }

    /// A read arrived: a form with no edits shows it.
    fn read(&mut self, project: Project) {
        if self.dirty() {
            self.saved = Some(project);
        } else {
            self.load(project);
        }
    }

    /// Load saved setup (and Cancel): the edits go, the saved setup shows.
    pub fn take_saved(&mut self) {
        self.error = None;
        if let Some(saved) = self.saved.clone() {
            self.load(saved);
        }
    }

    /// Keep my edits: the form now counts as based on the newer setup, so Save replaces it.
    pub fn keep_edits(&mut self) {
        self.error = None;
        self.baseline.clone_from(&self.saved);
    }
}

/// Settings while open. Nothing else marks it open.
/// Where leaving Settings was going when an unsaved project setup edit stopped it.
#[derive(Clone, Debug, PartialEq)]
pub enum Leave {
    /// Back or Escape.
    Close,
    /// Another effort in the picker.
    Pick(Target),
    /// A session or worker from the sidebar.
    Open(Target),
    Page(crate::model::Selection),
    /// Another section in the section nav.
    Section(Section),
}

/// The sections with a page in this build; the nav draws the rest unavailable.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Section {
    /// `/settings` opens it, as the renderer's index route redirects there.
    Appearance,
    Notifications,
    Setup,
    Connections,
    /// Its Checkout policy, with Project setup.
    Agents,
    /// This Mac's dictation model.
    Voice,
    /// The shown effort's own settings, read-only.
    Effort,
    /// The blocks every effort closed, read-only.
    Archived,
    /// Which builds of the preview and the engine are running.
    About,
}

impl Section {
    pub const ALL: &[Section] = &[
        Section::Appearance,
        Section::Notifications,
        Section::Voice,
        Section::Setup,
        Section::Connections,
        Section::Agents,
        Section::Effort,
        Section::Archived,
        Section::About,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Section::Appearance => "appearance",
            Section::Notifications => "notifications",
            Section::Setup => "setup",
            Section::Connections => "connections",
            Section::Agents => "agents",
            Section::Voice => "voice",
            Section::Effort => "effort",
            Section::Archived => "archived",
            Section::About => "about",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Section::Appearance => "Appearance",
            Section::Notifications => "Notifications",
            Section::Setup => "Setup",
            Section::Connections => "Connections",
            Section::Agents => "Agents",
            Section::Voice => "Voice",
            Section::Effort => "Effort",
            Section::Archived => "Archived",
            Section::About => "About",
        }
    }
}

/// The page shown, and what it keeps while it shows (dropped when another section opens).
#[derive(Debug)]
pub enum Page {
    Appearance(Box<appearance::Page>),
    Notifications,
    Setup,
    Connections,
    Agents,
    Voice(voice::Page),
    Effort(effort::Page),
    Archived(archived::Page),
    About,
}

/// The discard dialog's two buttons, `Keep editing` first as the renderer focuses it.
pub const KEEP_EDITING: &str = "settings-keep-editing";
pub const DISCARD_EDITS: &str = "settings-discard-edits";

#[derive(Debug)]
pub struct State {
    /// The control that opened Settings, focused again when it closes.
    pub opener: String,
    /// Leaving waits on the discard dialog while this is set.
    pub leaving: Option<Leave>,
    pub page: Page,
    /// The effort shown, on its own host. Writes go there and nowhere else.
    pub target: Option<Target>,
    pub rows: Option<Result<Vec<SettingRow>, String>>,
    /// The newest call whose rows or project were applied, per kind; an older answer is stale.
    rows_id: u64,
    project_id: u64,
    pub cap: Field,
    /// Why the cap as typed or sent was not saved.
    pub cap_refused: Option<String>,
    pub setup: Setup,
    pub project_error: Option<String>,
}

impl State {
    fn new(opener: String, target: Option<Target>, page: Page) -> Self {
        Self {
            opener,
            leaving: None,
            page,
            target,
            rows: None,
            rows_id: 0,
            project_id: 0,
            cap: Field::default(),
            cap_refused: None,
            setup: Setup::default(),
            project_error: None,
        }
    }

    pub fn section(&self) -> Section {
        match self.page {
            Page::Appearance(_) => Section::Appearance,
            Page::Notifications => Section::Notifications,
            Page::Setup => Section::Setup,
            Page::Connections => Section::Connections,
            Page::Agents => Section::Agents,
            Page::Voice(_) => Section::Voice,
            Page::Effort(_) => Section::Effort,
            Page::Archived(_) => Section::Archived,
            Page::About => Section::About,
        }
    }

    pub fn row(&self, key: &str) -> Option<&SettingRow> {
        self.rows
            .as_ref()?
            .as_ref()
            .ok()?
            .iter()
            .find(|r| r.key == key)
    }

    /// The cap as saved now, as text.
    pub fn cap_saved(&self) -> String {
        self.row(CAP_KEY)
            .map(|r| value_text(&r.value))
            .unwrap_or_default()
    }
}

/// The breadcrumb's current section.
pub const HEADING: &str = "settings-heading";
/// The modal's popup, focused when Settings opens.
pub const MODAL: &str = "settings-page";

impl Shell {
    /// Opens Settings on the open effort (else the first effort), and focuses the modal itself
    /// (`AppRouteModal`'s `initialFocus`). `opener` is the key of the control that opened it,
    /// focused again by [`Shell::close_settings`].
    pub fn open_settings(&mut self, opener: &str, tx: &mut Tx) {
        self.dismiss_archived_chat();
        let open = self
            .nav
            .open_target()
            .map(|t| Target::session(&t.host, &t.session));
        let target = open
            .filter(|t| self.is_effort(t))
            .or_else(|| self.efforts().into_iter().next());
        // The page replaces the conversation, which comes back where it was left.
        self.keep_scroll(None, tx);
        // `SidebarUtilityMenu` closes the drawer as it opens Settings.
        self.close_drawer(tx);
        // As `Shell::go`: the renderer swaps its route at once, and a fading page would stay painted
        // under the modal in a window that stops drawing frames.
        tx.instant();
        let page = Page::Appearance(Box::new(appearance::Page::new(&self.appearance.prefs)));
        self.sidebar.scope_menu = false;
        self.sidebar.bursts_menu = None;
        self.global_setup.close_page();
        self.settings = Some(State::new(opener.into(), None, page));
        if let Some(target) = target {
            self.pick_settings(target);
        }
        tx.focus(MODAL, false);
    }

    /// Closes Settings (Escape, Close, a press on the backdrop and Back), leaving the
    /// conversation's selection and scroll as they were. An unsaved project setup edit asks first
    /// ([`Shell::ask_leave`]); an unsent cap edit is dropped.
    pub fn close_settings(&mut self, tx: &mut Tx) {
        self.dismiss_archived_chat();
        if self.ask_leave(Leave::Close, tx) {
            return;
        }
        if let Some(state) = self.settings.take() {
            self.global_setup.close_page();
            // Gone at once, as the route it stands for, not left fading in a still window.
            tx.instant();
            // `AppRouteModal`'s `finalFocus`: the opener with its ring after a keyboard (or
            // assistive) close. After a pointer press Rune's modal still gives the opener focus
            // on its own, but without the ring, which is what the renderer avoids by not focusing.
            if tx.press_activation().is_none() {
                tx.focus(state.opener, true);
            }
        }
    }

    /// Whether leaving must wait: the project setup holds an unsaved edit, so the discard dialog
    /// asks first, as the renderer's `useBlocker` does for in-app navigation (`ProjectSetup.tsx`).
    /// The desktop never holds its window open for it, and neither does Rune.
    pub fn ask_leave(&mut self, leave: Leave, tx: &mut Tx) -> bool {
        let Some(state) = &mut self.settings else {
            return false;
        };
        if !state.setup.dirty() {
            return false;
        }
        state.leaving = Some(leave);
        tx.focus(KEEP_EDITING, false);
        true
    }

    /// `Keep editing` (or Escape in the dialog): nothing leaves, and the name field has focus.
    pub fn keep_editing(&mut self, tx: &mut Tx) {
        let Some(state) = &mut self.settings else {
            return;
        };
        state.leaving = None;
        if let Some(target) = &state.target {
            tx.focus(target.key("project-name"), false);
        }
    }

    /// `Discard edits`: drops the unsaved setup and goes where leaving was going.
    pub fn discard_edits(&mut self, tx: &mut Tx) {
        let Some(state) = &mut self.settings else {
            return;
        };
        let Some(leave) = state.leaving.take() else {
            return;
        };
        state.setup.take_saved();
        match leave {
            Leave::Close => self.close_settings(tx),
            Leave::Pick(target) => {
                tx.focus(target.key("settings-effort"), false);
                self.pick_settings(target);
            }
            Leave::Open(target) => self.open(target, tx),
            Leave::Page(page) => self.open_provision_page(page, tx),
            Leave::Section(section) => self.show_section(section, tx),
        }
    }

    /// A section picked in the nav: its page replaces the shown one, which asks first while the
    /// project setup holds an edit. The new page's drafts start from the saved values.
    pub fn choose_section(&mut self, section: Section, tx: &mut Tx) {
        let shown = self.settings.as_ref().map(State::section);
        if shown == Some(section) || self.ask_leave(Leave::Section(section), tx) {
            return;
        }
        self.show_section(section, tx);
    }

    fn show_section(&mut self, section: Section, tx: &mut Tx) {
        let page = match section {
            Section::Appearance => {
                Page::Appearance(Box::new(appearance::Page::new(&self.appearance.prefs)))
            }
            Section::Notifications => {
                // The page's message is its own state, as the renderer's, so it starts clear.
                self.notes.test_failed = None;
                Page::Notifications
            }
            Section::Connections => Page::Connections,
            Section::Agents => Page::Agents,
            Section::Voice => Page::Voice(voice::Page::new()),
            Section::Setup => Page::Setup,
            Section::Effort => Page::Effort(effort::Page::default()),
            Section::Archived => Page::Archived(archived::Page::default()),
            Section::About => Page::About,
        };
        let Some(state) = &mut self.settings else {
            return;
        };
        // A route change: the previous page is gone at once, as in `Shell::go`.
        tx.instant();
        state.page = page;
        tx.focus(format!("settings-section-{}", section.id()), false);
        if section == Section::Setup {
            self.open_global_setup(tx);
        } else {
            self.global_setup.close_page();
        }
        self.read_archive();
    }

    /// Escape in Settings: an open select closes, then a field's edit is discarded, and only
    /// then does Settings close.
    pub fn settings_escape(&mut self, tx: &mut Tx) {
        let (menu, appearance) = match self.settings.as_ref().map(|s| &s.page) {
            None => return,
            Some(Page::Setup) => return self.close_settings(tx),
            Some(Page::Voice(_)) => {
                if self.close_voice_menu() {
                    return tx.focus(voice::view::SELECT, false);
                }
                return self.close_settings(tx);
            }
            Some(Page::Appearance(page)) => (page.menu.is_some(), true),
            // Nothing on it is edited: a source popover or the picker's options close, then
            // Settings does.
            Some(Page::Effort(page)) if page.source.is_some() => return self.close_source(tx),
            Some(Page::Effort(page)) if page.menu => return self.close_effort_picker(tx),
            Some(Page::Effort(_)) => return self.close_settings(tx),
            Some(_) => (false, false),
        };
        if !appearance {
            return self.cap_escape(tx);
        }
        if menu {
            return self.close_menu_of(tx);
        }
        let focused = tx.focused().map(str::to_owned);
        let font = [appearance::Font::Sans, appearance::Font::Code]
            .into_iter()
            .find(|f| focused.as_deref() == Some(appearance::view::family_key(*f)));
        if !font.is_some_and(|f| self.escape_font(f)) {
            self.close_settings(tx);
        }
    }

    /// An effort picked in Settings: the shown one stays as it is, another asks first when the
    /// project setup holds an edit.
    pub fn choose_settings(&mut self, target: Target, tx: &mut Tx) {
        let shown = self.settings.as_ref().and_then(|s| s.target.as_ref());
        if shown == Some(&target) || self.ask_leave(Leave::Pick(target.clone()), tx) {
            return;
        }
        self.pick_settings(target);
    }

    /// The efforts Settings offers, on every host: `settingsEfforts` leaves out plain sessions,
    /// which have no config to write.
    pub fn efforts(&self) -> Vec<Target> {
        self.nav
            .sessions
            .iter()
            .filter(|s| s.kind == SessionKind::Effort)
            .map(|s| Target::session(&s.host, &s.id))
            .collect()
    }

    fn is_effort(&self, target: &Target) -> bool {
        self.nav
            .session(&target.host, &target.session)
            .is_some_and(|s| s.kind == SessionKind::Effort)
    }

    /// Shows `target`'s settings, read from its own host. What was typed for another effort is
    /// dropped, unsent.
    pub fn pick_settings(&mut self, target: Target) {
        let Some(state) = &mut self.settings else {
            return;
        };
        let opener = std::mem::take(&mut state.opener);
        let page = std::mem::replace(&mut state.page, Page::Agents);
        *state = State::new(opener, Some(target), page);
        self.read_settings();
    }

    /// No effort is shown: nothing is read, and the page says there is none.
    fn show_no_effort(&mut self) {
        if let Some(state) = &mut self.settings {
            let opener = std::mem::take(&mut state.opener);
            let page = std::mem::replace(&mut state.page, Page::Agents);
            *state = State::new(opener, None, page);
        }
    }

    /// Reads both parts again from the shown effort's host.
    fn read_settings(&mut self) {
        let (Some(state), Some(live)) = (&mut self.settings, &mut self.live) else {
            return;
        };
        let Some(target) = state.target.clone() else {
            return;
        };
        let mut refused = vec![];
        for call in [Call::Settings, Call::Project] {
            refused.extend(
                live.client
                    .config(|r| r.config_read(&target.host, &target.session, call)),
            );
        }
        for update in refused {
            self.settings_update(update);
        }
    }

    /// Whether the shown effort's host takes `op` from this window.
    pub fn settings_offer(&self, op: &str) -> bool {
        let target = self.settings.as_ref().and_then(|s| s.target.as_ref());
        match (target, &self.live) {
            (Some(t), Some(live)) => live.client.offers(&t.host, op),
            _ => false,
        }
    }

    /// The cap field gained or lost focus.
    pub fn cap_focus(&mut self, on: bool) {
        let Some(state) = &mut self.settings else {
            return;
        };
        let saved = state.cap_saved();
        if on {
            state.cap.focus(&saved);
        } else if let Some(next) = state.cap.blur(&saved) {
            self.commit_cap(next);
        }
    }

    pub fn cap_submit(&mut self, tx: &mut Tx) {
        let Some(state) = &mut self.settings else {
            return;
        };
        let saved = state.cap_saved();
        if let Some(next) = state.cap.submit(&saved) {
            self.commit_cap(next);
        }
        tx.blur();
    }

    /// Escape in the cap field: discard the edit, or close Settings when there is none.
    pub fn cap_escape(&mut self, tx: &mut Tx) {
        let Some(state) = &mut self.settings else {
            return;
        };
        let saved = state.cap_saved();
        if !state.cap.escape(&saved) {
            self.close_settings(tx);
        }
    }

    /// Writes the cap as typed to this effort's own config, or refuses it with the reason.
    /// Empty removes the effort's own value.
    fn commit_cap(&mut self, next: String) {
        let Some(state) = &mut self.settings else {
            return;
        };
        state.cap_refused = cap_problem(&next);
        if state.cap_refused.is_some() || next.trim() == state.cap_saved() {
            return;
        }
        // `Number(v)` then `JSON.stringify`: the count as JSON, so "09" is written as 9.
        let value = next.trim().parse::<u64>().ok().map(|n| n.to_string());
        self.write_setting(CAP_KEY, value);
    }

    /// Reset: removes this effort's own value, so the inherited one applies.
    pub fn reset_setting(&mut self, key: &str) {
        self.write_setting(key, None);
    }

    fn write_setting(&mut self, key: &str, value: Option<String>) {
        let (Some(state), Some(live)) = (&mut self.settings, &mut self.live) else {
            return;
        };
        let Some(target) = state.target.clone() else {
            return;
        };
        let refused = live
            .client
            .config(|r| r.config_set(&target.host, &target.session, key, value));
        if let Some(update) = refused {
            self.settings_update(update);
        }
    }

    /// Save project setup: the name as typed, trimmed, with the revision the form loaded.
    pub fn save_setup(&mut self) {
        let (Some(state), Some(live)) = (&mut self.settings, &mut self.live) else {
            return;
        };
        let setup = &mut state.setup;
        let Some(target) = state.target.clone() else {
            return;
        };
        if setup.busy
            || !setup.dirty()
            || setup.changed_elsewhere()
            || name_problem(&setup.name.text).is_some()
        {
            return;
        }
        let revision = setup.baseline.as_ref().and_then(|b| b.revision.clone());
        let changes = json!({"name": setup.name.text.trim()});
        setup.busy = true;
        setup.error = None;
        setup.confirmed = false;
        let refused = live.client.config(|r| {
            r.config_setup(&target.host, &target.session, changes, revision.as_deref())
        });
        if let Some(update) = refused {
            self.settings_update(update);
        }
    }

    /// Applies an engine update that concerns Settings. Others are ignored.
    pub fn settings_update(&mut self, update: Update) {
        if self.global_setup_update(&update) {
            return;
        }
        // The archive is every effort's, read whichever effort the page shows.
        match &update {
            Update::Host {
                host,
                status: HostStatus::Ready,
            } => self.reread_archive(host),
            Update::Sessions { .. } => self.read_archive(),
            u if archived::is_archived(u) => return self.archived_update(update),
            _ => {}
        }
        let Some(state) = &mut self.settings else {
            return;
        };
        let Some(target) = state.target.clone() else {
            return;
        };
        match update {
            // A host that comes back, or a save from any client, is read again.
            Update::Host { host, status } if host == target.host => {
                if matches!(status, HostStatus::Ready | HostStatus::RexDown) {
                    self.read_settings();
                }
            }
            Update::ConfigChanged { host } if host == target.host => self.read_settings(),
            Update::Config {
                host,
                session,
                id,
                reply,
            } if host == target.host && session == target.session => {
                self.config_reply(id, reply);
            }
            _ => {}
        }
    }

    fn config_reply(&mut self, id: u64, reply: Reply) {
        let readable = self.settings_offer("settings");
        let Some(state) = &mut self.settings else {
            return;
        };
        let mut reread = false;
        let mut commit = None;
        match reply {
            Reply::Settings(rows) if id >= state.rows_id => {
                state.rows_id = id;
                state.rows = Some(Ok(rows));
                let saved = state.cap_saved();
                commit = state.cap.saved(&saved);
            }
            // A write answers with its own key's rows: they replace those rows and keep the rest.
            Reply::Written(written) if id >= state.rows_id => {
                state.rows_id = id;
                state.cap_refused = None;
                if let Some(Ok(rows)) = &mut state.rows {
                    let key = |r: &SettingRow| r.key.clone();
                    rows.retain(|r| !written.iter().any(|w| key(w) == key(r)));
                    rows.extend(written);
                }
                let saved = state.cap_saved();
                commit = state.cap.saved(&saved);
            }
            // The host's global settings are the mic's and Voice's (`crate::settings::voice`).
            Reply::Settings(_) | Reply::Written(_) | Reply::Global(_) => {}
            Reply::Incidents { .. }
            | Reply::DesktopFolders { .. }
            | Reply::ProjectFolders { .. }
            | Reply::HarnessSettings { .. }
            | Reply::SetupSkills { .. }
            | Reply::Inspected { .. }
            | Reply::SessionList { .. }
            | Reply::EffortProject { .. }
            | Reply::LaunchAgents(_)
            | Reply::LaunchCatalog { .. }
            | Reply::ClosedHandoffSnapshot { .. } => {}
            Reply::Project(project) => {
                if id >= state.project_id {
                    state.project_id = id;
                    state.project_error = None;
                    state.setup.read(project);
                }
            }
            // `normalized`: the form shows what the engine stored.
            Reply::Saved(project) => {
                state.project_id = state.project_id.max(id);
                state.setup.busy = false;
                state.setup.confirmed = true;
                state.setup.load(project);
            }
            Reply::Refused { call, message } => match call {
                Call::Settings => state.rows = Some(Err(message)),
                Call::Global => {}
                Call::Incidents { .. }
                | Call::HarnessSettings { .. }
                | Call::SetupSkills { .. }
                | Call::Inspect { .. }
                | Call::DesktopFolders { .. }
                | Call::ProjectFolders { .. }
                | Call::SessionList { .. }
                | Call::EffortProject { .. }
                | Call::LaunchAgents
                | Call::LaunchCatalog { .. }
                | Call::ClosedHandoffSnapshot { .. } => {}
                Call::Project => state.project_error = Some(message),
                Call::Set { .. } | Call::Unset { .. } => {
                    state.cap_refused = Some(format!("Could not change {CAP_TITLE}: {message}"));
                    // An older host's bridge words a lost reply as a failure: the change may be saved.
                    reread = readable;
                }
                Call::Setup => {
                    state.setup.busy = false;
                    state.setup.error = Some(message);
                    // If the refusal was a newer save, reading it shows the notice and both ways on.
                    reread = true;
                }
            },
            Reply::Lost { call } => {
                let lost = "The host did not confirm this change. It may have been saved: the saved value is read again, and nothing is sent again by itself.";
                match call {
                    Call::Set { .. } | Call::Unset { .. } => {
                        state.cap_refused = Some(lost.into());
                        // Another host can lose one reply and stay connected.
                        reread = readable;
                    }
                    Call::Setup => {
                        state.setup.busy = false;
                        state.setup.error = Some(lost.into());
                    }
                    Call::Settings
                    | Call::Global
                    | Call::Project
                    | Call::Incidents { .. }
                    | Call::HarnessSettings { .. }
                    | Call::SetupSkills { .. }
                    | Call::Inspect { .. }
                    | Call::DesktopFolders { .. }
                    | Call::ProjectFolders { .. }
                    | Call::SessionList { .. }
                    | Call::EffortProject { .. }
                    | Call::LaunchAgents
                    | Call::LaunchCatalog { .. }
                    | Call::ClosedHandoffSnapshot { .. } => {}
                }
                // A host that is gone is read again when it comes back.
            }
        }
        if let Some(next) = commit {
            self.commit_cap(next);
        }
        if reread {
            self.read_settings();
        }
    }
}

/// Whether `update` is for Settings alone, so the rest of the window need not see it.
pub fn only_settings(update: &Update) -> bool {
    matches!(update, Update::Config { .. } | Update::ConfigChanged { .. })
        || archived::is_archived(update)
}

#[cfg(test)]
mod tests;
