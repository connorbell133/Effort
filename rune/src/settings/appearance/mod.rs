//! Settings → Appearance (`AppearanceSettingsPanel`): this device's appearance mode (`useTheme`),
//! chat width and typography (`useSettings`' client settings), and how the window applies them
//! (`appInit`'s `startClientAppearance`, `applyAppearanceFontVariables`). The renderer keeps them
//! in `localStorage`; a connected Rune window keeps them in `client-settings.json` in its state
//! folder under the same keys and names, so the values read as Electron's do.

pub mod view;

use std::path::PathBuf;

use rune::{ColorScheme, FontSmoothing, TextEdit, Tx};
use serde_json::{Map, Value, json};

use crate::Shell;

/// `useTheme`'s and `useSettings`' `localStorage` keys.
const MODE_KEY: &str = "rex-effort:theme-appearance-mode";
pub(in crate::settings) const CLIENT_KEY: &str = "rex-effort:client-settings";

/// The bounds of `@t3tools/contracts/settings`.
pub const INTERFACE_SIZES: std::ops::RangeInclusive<u8> = 12..=20;
pub const CODE_SIZES: std::ops::RangeInclusive<u8> = 10..=18;
/// `FONT_FAMILY_MAX`: the field's `maxLength`.
pub const FONT_FAMILY_MAX: usize = 200;

/// `DEFAULT_SANS_FONT_STACK`, as Rune's sans slot holds it (`theme::FONT_SANS`).
const SANS_FALLBACK: &str = crate::theme::FONT_SANS;
/// `DEFAULT_CODE_FONT_STACK` resolves to Menlo in Chromium on a Mac (no public SF Mono), which
/// is what Rune's mono slot holds by default.
pub const MONO_FALLBACK: &str = "Menlo";

/// `ThemePreferenceMode`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Mode {
    #[default]
    System,
    Light,
    Dark,
}

impl Mode {
    pub const ALL: [Mode; 3] = [Mode::System, Mode::Light, Mode::Dark];

    pub fn id(self) -> &'static str {
        match self {
            Mode::System => "system",
            Mode::Light => "light",
            Mode::Dark => "dark",
        }
    }

    fn parse(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|m| m.id() == s)
    }

    /// `resolve`: System follows the Mac's appearance as it changes.
    pub fn dark(self, system_dark: bool) -> bool {
        match self {
            Mode::System => system_dark,
            Mode::Light => false,
            Mode::Dark => true,
        }
    }

    /// The native window's appearance: System leaves it to the Mac.
    fn scheme(self) -> ColorScheme {
        match self {
            Mode::System => ColorScheme::System,
            Mode::Light => ColorScheme::Light,
            Mode::Dark => ColorScheme::Dark,
        }
    }
}

/// `ChatWidth`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ChatWidth {
    #[default]
    Comfortable,
    Wide,
    Full,
}

impl ChatWidth {
    pub const ALL: [ChatWidth; 3] = [ChatWidth::Comfortable, ChatWidth::Wide, ChatWidth::Full];

    pub fn id(self) -> &'static str {
        match self {
            ChatWidth::Comfortable => "comfortable",
            ChatWidth::Wide => "wide",
            ChatWidth::Full => "full",
        }
    }

    /// `CHAT_WIDTH_LABELS`.
    pub fn label(self) -> &'static str {
        match self {
            ChatWidth::Comfortable => "Comfortable",
            ChatWidth::Wide => "Wide",
            ChatWidth::Full => "Full",
        }
    }

    fn parse(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|w| w.id() == s)
    }

    /// `--chat-content-max-width`: 46rem, 72rem, or the whole pane.
    pub fn max_w(self) -> f32 {
        match self {
            ChatWidth::Comfortable => crate::theme::CHAT_MAX_W,
            ChatWidth::Wide => 72.0 * 16.0,
            ChatWidth::Full => f32::INFINITY,
        }
    }
}

/// The Appearance page's client settings and the appearance mode (`DEFAULT_CLIENT_SETTINGS`).
#[derive(Clone, Debug, PartialEq)]
pub struct Prefs {
    pub mode: Mode,
    pub chat_width: ChatWidth,
    pub font_sans: String,
    pub font_code: String,
    pub size_interface: u8,
    pub size_code: u8,
    pub smoothing: bool,
}

impl Default for Prefs {
    fn default() -> Self {
        Self {
            mode: Mode::System,
            chat_width: ChatWidth::Comfortable,
            font_sans: String::new(),
            font_code: String::new(),
            size_interface: 16,
            size_code: 13,
            smoothing: true,
        }
    }
}

impl Prefs {
    /// Reads the saved values as the renderer does: `{...DEFAULT_CLIENT_SETTINGS, ...stored}` and
    /// `isThemePreferenceMode`. A value of the wrong kind is the default; a size is clamped as
    /// `clampFontSize` clamps it when applied.
    fn read(saved: &Value) -> Self {
        let d = Self::default();
        let c = &saved[CLIENT_KEY];
        let text = |k: &str, d: String| c[k].as_str().map_or(d, str::to_owned);
        let size = |k: &str, d: u8, r: &std::ops::RangeInclusive<u8>| {
            c[k].as_f64().filter(|n| n.is_finite()).map_or(d, |n| {
                n.round().clamp(*r.start() as f64, *r.end() as f64) as u8
            })
        };
        Self {
            mode: saved[MODE_KEY]
                .as_str()
                .and_then(Mode::parse)
                .unwrap_or_default(),
            chat_width: c["chatWidth"]
                .as_str()
                .and_then(ChatWidth::parse)
                .unwrap_or_default(),
            font_sans: text("fontFamilySans", d.font_sans),
            font_code: text("fontFamilyCode", d.font_code),
            size_interface: size("fontSizeInterface", d.size_interface, &INTERFACE_SIZES),
            size_code: size("fontSizeCode", d.size_code, &CODE_SIZES),
            smoothing: c["fontSmoothing"].as_bool().unwrap_or(d.smoothing),
        }
    }

    /// Writes the mode into `saved` (`setAppearanceMode`'s own key).
    fn write_mode(&self, saved: &mut Value) {
        object(saved)[MODE_KEY] = json!(self.mode.id());
    }

    /// Writes the client settings into `saved` (`updateClientSettings`' snapshot), keeping those
    /// this page does not own (Settings → Notifications' among them).
    fn write_client(&self, saved: &mut Value) {
        let c = object(&mut object(saved)[CLIENT_KEY]);
        c["chatWidth"] = json!(self.chat_width.id());
        c["fontFamilySans"] = json!(self.font_sans);
        c["fontFamilyCode"] = json!(self.font_code);
        c["fontSizeInterface"] = json!(self.size_interface);
        c["fontSizeCode"] = json!(self.size_code);
        c["fontSmoothing"] = json!(self.smoothing);
    }

    /// The root font size against the renderer's 16 px: Rune's sizes are its rem at 16.
    pub fn text_scale(&self) -> f32 {
        f32::from(self.size_interface) / 16.0
    }

    /// The sans and mono slots: the typed list ahead of the default (`appearanceFontStack`).
    fn families(&self) -> (String, String) {
        (
            stack(&self.font_sans, SANS_FALLBACK),
            stack(&self.font_code, MONO_FALLBACK),
        )
    }

    /// `fontSmoothing` is `-webkit-font-smoothing: antialiased`, which Rune draws as `Off`; turned
    /// off, the Mac's own smoothing, `On`.
    fn glyphs(&self) -> FontSmoothing {
        if self.smoothing {
            FontSmoothing::Off
        } else {
            FontSmoothing::On
        }
    }
}

/// `value` as a JSON object, made one if it is not.
pub(in crate::settings) fn object(value: &mut Value) -> &mut Value {
    if !value.is_object() {
        *value = Value::Object(Map::new());
    }
    value
}

/// `quoteFontFamilyName`.
fn quote(name: &str) -> String {
    let bare = name.trim();
    let quoted = bare.len() >= 2
        && (bare.starts_with('"') && bare.ends_with('"')
            || bare.starts_with('\'') && bare.ends_with('\''));
    let plain = bare.chars().next().is_some_and(|c| c.is_ascii_alphabetic())
        && bare.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if bare.is_empty() || quoted || plain {
        bare.to_owned()
    } else {
        format!("\"{}\"", bare.replace('"', ""))
    }
}

/// `appearanceFontStack`.
pub fn stack(custom: &str, fallback: &str) -> String {
    let names: Vec<String> = custom
        .split(',')
        .map(quote)
        .filter(|n| !n.is_empty())
        .collect();
    if names.is_empty() {
        fallback.to_owned()
    } else {
        format!("{}, {fallback}", names.join(", "))
    }
}

/// `FontFamilyVerdict`.
#[derive(Clone, Debug, PartialEq)]
pub enum Verdict {
    Default,
    Apply(String),
    Refused(String),
}

/// `FontProbes`: what the device has, passed in so the rule is tested without fonts.
pub struct Probes<'a> {
    /// Whether the device draws `family` (a list) with a font of its own, not a fallback.
    pub available: &'a dyn Fn(&str) -> bool,
    /// Whether `family` draws every glyph at the same width.
    pub monospace: &'a dyn Fn(&str) -> bool,
}

/// `fontFamilyVerdict`, word for word (EFT-294).
pub fn verdict(input: &str, monospace: bool, probes: &Probes) -> Verdict {
    let value = input.trim();
    if value.is_empty() {
        return Verdict::Default;
    }
    if value.encode_utf16().count() > FONT_FAMILY_MAX {
        return Verdict::Refused(format!("{FONT_FAMILY_MAX} characters at most."));
    }
    // Each offending character once, in order, as `new Set(value.match(…))` lists them.
    let mut bad: Vec<char> = vec![];
    for c in value.chars() {
        if (matches!(c, ';' | '{' | '}' | '\\' | '<' | '>') || c.is_ascii_control())
            && !bad.contains(&c)
        {
            bad.push(c);
        }
    }
    if !bad.is_empty() {
        let said: Vec<String> = bad
            .iter()
            .map(|c| {
                if c.is_ascii_control() {
                    "control characters".into()
                } else {
                    format!("“{c}”")
                }
            })
            .collect();
        return Verdict::Refused(format!("Font names can't contain {}.", said.join(" or ")));
    }
    let names: Vec<&str> = value.split(',').map(str::trim).collect();
    if names.iter().any(|n| n.is_empty()) {
        return Verdict::Refused("A name is missing between two commas.".into());
    }
    if names.iter().any(|n| unquote(n).contains(['"', '\''])) {
        return Verdict::Refused(
            "Quotes may only wrap a whole font name, as in \"My Font\".".into(),
        );
    }
    let shown = if value.chars().count() > 40 {
        format!("{}…", value.chars().take(40).collect::<String>())
    } else {
        value.to_owned()
    };
    if !(probes.available)(value) {
        return Verdict::Refused(format!("{shown} is not installed on this device."));
    }
    if monospace && !(probes.monospace)(value) {
        return Verdict::Refused(format!("{shown} is not a monospaced font."));
    }
    Verdict::Apply(value.to_owned())
}

/// A name without the quotes that wrap all of it.
fn unquote(name: &str) -> &str {
    for q in ['"', '\''] {
        if let Some(inner) = name
            .strip_prefix(q)
            .and_then(|n| n.strip_suffix(q))
            .filter(|_| name.len() >= 2)
        {
            return inner;
        }
    }
    name
}

/// CSS's generic families and the Mac's system names, which every device draws.
const GENERICS: [&str; 7] = [
    "system-ui",
    "sans-serif",
    "serif",
    "monospace",
    "ui-monospace",
    "-apple-system",
    "BlinkMacSystemFont",
];

/// This Mac's installed families, as Chromium's width probes find them: a list is available when
/// one of its names is installed or generic, and monospaced when the first such name is.
pub fn device_probes<R>(f: impl FnOnce(&Probes) -> R) -> R {
    let installed = |name: &str| {
        rune::text::installed_families()
            .iter()
            .find(|f| f.name().eq_ignore_ascii_case(name))
    };
    let names = |list: &str| -> Vec<String> {
        list.split(',')
            .map(|n| unquote(n.trim()).to_owned())
            .collect()
    };
    let generic = |n: &str| GENERICS.iter().any(|g| g.eq_ignore_ascii_case(n));
    let available = |list: &str| {
        names(list)
            .iter()
            .any(|n| generic(n) || installed(n).is_some())
    };
    let monospace = |list: &str| {
        names(list).iter().find_map(|n| {
            if generic(n) {
                Some(n.eq_ignore_ascii_case("monospace") || n.eq_ignore_ascii_case("ui-monospace"))
            } else {
                installed(n).map(|f| f.monospace())
            }
        }) == Some(true)
    };
    f(&Probes {
        available: &available,
        monospace: &monospace,
    })
}

/// `resolveDefaultFamilyLabel` on a Mac: the placeholder naming the font an empty field uses.
pub fn default_label(code: bool) -> &'static str {
    if code { MONO_FALLBACK } else { "SF Pro" }
}

/// Which typed family: the interface's or the code's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Font {
    Sans,
    Code,
}

impl Font {
    pub fn id(self) -> &'static str {
        match self {
            Font::Sans => "interface-font",
            Font::Code => "code-font",
        }
    }

    fn value(self, p: &Prefs) -> &str {
        match self {
            Font::Sans => &p.font_sans,
            Font::Code => &p.font_code,
        }
    }

    fn set(self, p: &mut Prefs, value: String) {
        match self {
            Font::Sans => p.font_sans = value,
            Font::Code => p.font_code = value,
        }
    }

    pub fn monospace(self) -> bool {
        self == Font::Code
    }
}

/// `FontFamilySettingsRow`'s draft: typing applies a usable family 400 ms after the last key, an
/// empty field only when the edit ends (Return or leaving it), and anything else is refused with
/// its reason while the font in use stays.
#[derive(Debug)]
pub struct FontField {
    pub edit: TextEdit,
    /// The text last seen, to notice typing.
    seen: String,
    /// `draftSettled`: no commit is waiting.
    settled: bool,
    /// When the last key was typed, and the value it was typed against.
    pending: Option<(f64, String)>,
}

/// `window.setTimeout(…, 400)`.
const COMMIT_AFTER: f64 = 0.4;

impl FontField {
    fn new(value: &str) -> Self {
        let mut edit = TextEdit::new(value);
        edit.set_caret(value.len());
        Self {
            edit,
            seen: value.into(),
            settled: true,
            pending: None,
        }
    }

    fn set(&mut self, text: &str) {
        *self = Self::new(text);
    }

    /// The refusal to show: only for a settled draft that differs from the font in use.
    pub fn refusal(&self, value: &str, monospace: bool, probes: &Probes) -> Option<String> {
        let draft = self.edit.text.trim();
        if !self.settled || draft == value.trim() {
            return None;
        }
        match verdict(&self.edit.text, monospace, probes) {
            Verdict::Refused(reason) => Some(reason),
            _ => None,
        }
    }
}

/// The page's own state while it shows: the two drafts, the open select, and Advanced.
#[derive(Debug)]
pub struct Page {
    pub sans: FontField,
    pub code: FontField,
    pub menu: Option<Menu>,
    /// `AdvancedSettings`' disclosure, closed each time the page opens.
    pub advanced: bool,
}

impl Page {
    pub fn new(prefs: &Prefs) -> Self {
        Self {
            sans: FontField::new(&prefs.font_sans),
            code: FontField::new(&prefs.font_code),
            menu: None,
            advanced: false,
        }
    }

    pub fn field(&self, font: Font) -> &FontField {
        match font {
            Font::Sans => &self.sans,
            Font::Code => &self.code,
        }
    }

    fn field_mut(&mut self, font: Font) -> &mut FontField {
        match font {
            Font::Sans => &mut self.sans,
            Font::Code => &mut self.code,
        }
    }
}

/// The page's selects, each opening its options.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Menu {
    ChatWidth,
    Size(Font),
}

impl Menu {
    pub fn key(self) -> &'static str {
        match self {
            Menu::ChatWidth => "appearance-chat-width",
            Menu::Size(Font::Sans) => "appearance-interface-font-size",
            Menu::Size(Font::Code) => "appearance-code-font-size",
        }
    }
}

/// The window's appearance: the values, where they are kept, and what was last applied to the
/// window's native appearance and fonts.
#[derive(Debug, Default)]
pub struct Appearance {
    pub prefs: Prefs,
    path: Option<PathBuf>,
    /// The file as read, so a save keeps what this page does not own.
    saved: Value,
    applied: Option<(Mode, (String, String), bool)>,
    /// `Could not save the appearance mode.`, until the next change.
    pub mode_error: bool,
}

impl Appearance {
    /// Reads the values kept at `path`, which later changes are saved to. A missing or
    /// unreadable file keeps the defaults and is not overwritten until something changes.
    pub fn use_saved(&mut self, path: PathBuf) {
        if let Some(saved) = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .filter(Value::is_object)
        {
            self.prefs = Prefs::read(&saved);
            self.saved = saved;
        }
        self.path = Some(path);
    }

    /// The file as read and since saved: Settings → Notifications reads its values from it too.
    pub fn saved(&self) -> &Value {
        &self.saved
    }

    fn save(&mut self, write: fn(&Prefs, &mut Value)) -> std::io::Result<()> {
        let prefs = self.prefs.clone();
        self.store(|saved| write(&prefs, saved))
    }

    /// Saves the file with `write` applied, atomically as the write journal is (`write_atomic`).
    /// Every page that keeps client settings saves through here, so none overwrites another's
    /// values with an older copy. A window with no state folder (the fixture) keeps them for its
    /// own life only.
    pub(in crate::settings) fn store(
        &mut self,
        write: impl FnOnce(&mut Value),
    ) -> std::io::Result<()> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        let mut next = self.saved.clone();
        write(&mut next);
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        crate::engine::recovery::write_atomic(path, next.to_string().as_bytes())?;
        self.saved = next;
        Ok(())
    }

    /// Applies the native appearance, font families and smoothing when they changed: on the
    /// first frame and after each change. Colours, sizes and the chat width are read by the view.
    pub fn apply(&mut self, tx: &mut Tx) -> bool {
        let want = (self.prefs.mode, self.prefs.families(), self.prefs.smoothing);
        if self.applied.as_ref() == Some(&want) {
            return false;
        }
        let was = self.applied.replace(want.clone());
        if was.as_ref().map(|w| w.0) != Some(want.0) {
            tx.set_color_scheme(want.0.scheme());
        }
        if was.as_ref().map(|w| &w.1) != Some(&want.1) {
            tx.set_font_families(want.1.0, want.1.1);
        }
        if was.as_ref().map(|w| w.2) != Some(want.2) {
            tx.set_font_smoothing(self.prefs.glyphs());
        }
        true
    }
}

impl Shell {
    /// `setAppearanceMode`: saved first; a mode that cannot be saved is not applied.
    pub fn set_mode(&mut self, mode: Mode) {
        let a = &mut self.appearance;
        let was = std::mem::replace(&mut a.prefs.mode, mode);
        a.mode_error = a.save(Prefs::write_mode).is_err();
        if a.mode_error {
            a.prefs.mode = was;
        }
    }

    /// `updateClientSettings`: applied whether or not it could be saved, as the renderer logs a
    /// failed `localStorage` write and goes on.
    pub fn update_prefs(&mut self, change: impl FnOnce(&mut Prefs)) {
        let a = &mut self.appearance;
        let before = a.prefs.clone();
        change(&mut a.prefs);
        if a.prefs != before
            && let Err(e) = a.save(Prefs::write_client)
        {
            eprintln!("could not save client settings: {e}");
        }
    }

    fn appearance_page(&mut self) -> Option<&mut Page> {
        match &mut self.settings.as_mut()?.page {
            super::Page::Appearance(page) => Some(&mut **page),
            super::Page::Notifications
            | super::Page::Agents
            | super::Page::Voice(_)
            | super::Page::Effort(_)
            | super::Page::Archived(_) => None,
        }
    }

    /// Opens or closes a select's options.
    pub fn toggle_menu_of(&mut self, menu: Menu) {
        if let Some(page) = self.appearance_page() {
            page.menu = (page.menu != Some(menu)).then_some(menu);
        }
    }

    /// Closes the open select and gives its trigger focus.
    pub fn close_menu_of(&mut self, tx: &mut Tx) {
        if let Some(menu) = self.appearance_page().and_then(|p| p.menu.take()) {
            tx.focus(menu.key(), false);
        }
    }

    /// `commitDraft`: true when the draft was applied (or was the default at the end of an edit).
    fn commit_font(&mut self, font: Font, next: &str, ended: bool) -> bool {
        let Some(page) = self.appearance_page() else {
            return false;
        };
        page.field_mut(font).settled = true;
        let verdict = device_probes(|p| verdict(next, font.monospace(), p));
        let normalized = match verdict {
            Verdict::Refused(_) => return false,
            Verdict::Default if !ended => return false,
            Verdict::Default => String::new(),
            Verdict::Apply(v) => v,
        };
        if normalized != font.value(&self.appearance.prefs) {
            self.update_prefs(|p| font.set(p, normalized));
        }
        true
    }

    /// `flushDraft`: Return, or leaving the field.
    pub fn flush_font(&mut self, font: Font) {
        let value = font.value(&self.appearance.prefs).to_owned();
        let Some(page) = self.appearance_page() else {
            return;
        };
        let field = page.field_mut(font);
        let pending = field.pending.take();
        let draft = field.edit.text.clone();
        let trimmed = draft.trim().to_owned();
        // A draft typed before the value changed (a reset) is dropped, not applied over it.
        let committed = pending.is_none_or(|(_, against)| against == value)
            && trimmed != value
            && self.commit_font(font, &draft, true);
        if (committed || trimmed == value)
            && let Some(page) = self.appearance_page()
        {
            let field = page.field_mut(font);
            if field.edit.text != trimmed {
                field.set(&trimmed);
            }
        }
    }

    /// Escape in a family field: discards uncommitted typing, or is not taken (and closes Settings).
    pub fn escape_font(&mut self, font: Font) -> bool {
        let value = font.value(&self.appearance.prefs).to_owned();
        let Some(page) = self.appearance_page() else {
            return false;
        };
        let field = page.field_mut(font);
        let draft = &field.edit.text;
        if draft.trim() != value.trim() || (!field.settled && *draft != value) {
            field.set(&value);
            return true;
        }
        false
    }

    /// The row's reset: the family and its size back to their defaults.
    pub fn reset_font(&mut self, font: Font) {
        let d = Prefs::default();
        if let Some(page) = self.appearance_page() {
            page.field_mut(font).set("");
        }
        self.update_prefs(|p| {
            font.set(p, String::new());
            match font {
                Font::Sans => p.size_interface = d.size_interface,
                Font::Code => p.size_code = d.size_code,
            }
        });
    }

    /// Notices typing in the family fields and applies a usable family 400 ms after the last key.
    pub fn poll_appearance(&mut self, now: f64, tx: &mut Tx) -> bool {
        let mut changed = self.appearance.apply(tx);
        for font in [Font::Sans, Font::Code] {
            let value = font.value(&self.appearance.prefs).to_owned();
            let Some(page) = self.appearance_page() else {
                break;
            };
            let field = page.field_mut(font);
            if field.edit.text != field.seen {
                field.seen = field.edit.text.clone();
                field.settled = false;
                field.pending = Some((now, value));
                tx.wake_after(std::time::Duration::from_secs_f64(COMMIT_AFTER));
                changed = true;
            }
            let due = match &field.pending {
                Some((at, _)) if now - at >= COMMIT_AFTER => true,
                Some((at, _)) => {
                    tx.wake_after(std::time::Duration::from_secs_f64(
                        COMMIT_AFTER - (now - at),
                    ));
                    false
                }
                None => false,
            };
            if due {
                field.pending = None;
                let next = field.edit.text.clone();
                self.commit_font(font, &next, false);
                changed = true;
            }
        }
        changed | self.appearance.apply(tx)
    }
}

#[cfg(test)]
mod tests;
