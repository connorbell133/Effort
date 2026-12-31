//! Effort's renderer tokens and icons, from `packages/ui/src/index.css` and lucide-react 0.564.
//! Each value names the CSS token or class it comes from, so a change on the React side can be
//! followed here. Where CSS mixes colours, the comment gives the mix and the hex is its result.

use rune::tok::TextStyle;
use rune::{Color, Icon, hex, oklch};

/// `--font-sans` starts with `-apple-system`: SF on macOS. Only that name: given the CSS list with
/// Inter in it, Rune drew the bundled Inter (2% wider than the renderer's text).
pub const FONT_SANS: &str = "-apple-system";

/// Tailwind `text-sm` (14/20) and `text-xs` (12/16), at `font-normal` and `font-medium`.
pub const SM: TextStyle = TextStyle::new(14.0, 400.0).lh(20.0);
pub const SM_MEDIUM: TextStyle = TextStyle::new(14.0, 500.0).lh(20.0);
pub const XS: TextStyle = TextStyle::new(12.0, 400.0).lh(16.0);
pub const XS_MEDIUM: TextStyle = TextStyle::new(12.0, 500.0).lh(16.0);
/// Assistant prose: `text-sm leading-relaxed` (14 × 1.625).
pub const MESSAGE: TextStyle = TextStyle::new(14.0, 400.0).lh(22.75);
/// The composer textarea: `--font-size-prompt` falls back to `text-sm`, at a 21 pt line.
pub const PROMPT: TextStyle = TextStyle::new(14.0, 400.0).lh(21.0);

/// `--chat-content-max-width` (46rem).
pub const CHAT_MAX_W: f32 = 736.0;
/// `.chat-composer-lane` and `.messages-timeline-scroll` inline padding at `sm` and up (3rem).
pub const CHAT_LANE_INSET: f32 = 48.0;
/// `--app-scrollbar-width` in the desktop renderer.
pub const APP_SCROLLBAR_W: f32 = 6.0;
/// `--workspace-topbar-height`.
pub const TOPBAR_H: f32 = 52.0;
/// `--workspace-titlebar-control-size`: the sidebar toggle is `1.75rem` from `sm` (40rem), else `2rem`.
pub fn titlebar_control(window: f32) -> f32 {
    if window >= 640.0 { 28.0 } else { 32.0 }
}

/// Content starts below the native titlebar. Align the toggle's 16-point glyph with the sidebar
/// icon column using the content-only `--workspace-controls-left-inset`.
pub fn controls_left(window: f32) -> f32 {
    8.0 + 8.0 - (titlebar_control(window) - 16.0) / 2.0
}

/// `--workspace-titlebar-content-left`: past the toggle and `--workspace-titlebar-control-gap`.
pub fn titlebar_content_left(window: f32) -> f32 {
    controls_left(window) + titlebar_control(window) + 12.0
}
/// The sidebar's default width (`threadSidebarWidth`), its 1 px `border-r` included.
pub const SIDEBAR_W: f32 = 256.0;

/// Keep the desktop port's existing sidebar width when moving the native controls into their
/// own titlebar. Changing this minimum would also resize the conversation and Inspector.
pub fn sidebar_min_width() -> f32 {
    272.0
}

/// `resolveThreadSidebarMaximumWidth`: what leaves the chat `40rem`, never under the minimum.
pub fn sidebar_max_width(window: f32) -> f32 {
    sidebar_min_width().max(window.floor() - 640.0)
}

/// `threadSidebarWidth.ts`: the width the operator chose (`None`: the default), never under
/// `13rem`, clamped to the window. Electron's macOS minimum is over the default, so the default
/// is 272 at every size.
pub fn sidebar_width(window: f32, chosen: Option<f32>) -> f32 {
    let preferred = chosen.map_or(SIDEBAR_W, |w| w.max(13.0 * 16.0));
    preferred.clamp(sidebar_min_width(), sidebar_max_width(window))
}

/// `SIDEBAR_MOBILE_QUERY` (`max-width: 767px`): narrower, the sidebar is a drawer over the
/// window, closed until opened.
pub fn sidebar_is_drawer(window: f32) -> bool {
    window <= 767.0
}

/// The drawer's width: `SIDEBAR_WIDTH_MOBILE`, `calc(100vw - var(--spacing) * 3)`.
pub fn sidebar_drawer_width(window: f32) -> f32 {
    window - 12.0
}
/// `rightPanelLayout.ts`: the inspector docks, open, when the row beside the sidebar is at
/// least `(20 + 27.5)rem`, at `23.75rem` wide, capped at 70 % of the window and at what leaves
/// the chat `27.5rem`.
pub const INSPECTOR_DOCK_ROW: f32 = (20.0 + 27.5) * 16.0;
pub const INSPECTOR_W: f32 = 23.75 * 16.0;
pub const INSPECTOR_MIN_W: f32 = 20.0 * 16.0;
pub const CHAT_MIN_W: f32 = 27.5 * 16.0;

#[derive(Clone)]
pub struct Palette {
    pub dark: bool,
    pub bg: Color,
    pub fg: Color,
    pub muted: Color,
    pub border: Color,
    /// `bg-sidebar`, under the [`GRAIN_RGBA`] tile.
    pub sidebar: Color,
    /// `--sidebar-icon-color`: 85 % muted over the sidebar.
    pub sidebar_icon: Color,
    pub row_hover: Color,
    pub row_active: Color,
    pub row_selected: Color,
    /// The light theme's `ring-1 ring-inset ring-sidebar-border/70` on the active row.
    pub row_active_ring: Option<Color>,
    pub ring: Color,
    pub info: Color,
    pub destructive: Color,
    /// `bg-muted`, the setup guide's progress track.
    pub muted_surface: Color,
    /// `--chat-composer-glass-surface` at `--glass-opacity` (80 %) over the page.
    pub composer: Color,
    pub composer_outline: Color,
    /// `bg-accent`: the open inspector tab and the pressed panel toggle.
    pub accent: Color,
    /// `dropdown-glass`: `--popover` at 18 % + 80 % of the rest, unblurred, and its 1 px border.
    pub popover: Color,
    pub popover_border: Color,
    /// `--input`: a select's border (and, at 32 %, its dark fill).
    pub input: Color,
    /// The workspace panel's current row (`bg-black/[0.035] dark:bg-white/[0.08]`).
    pub panel_current: Color,
    /// `border-border/65`, between panel sections.
    pub panel_rule: Color,
    /// `text-warning` (`--color-amber-500`): a question's icon.
    pub warning: Color,
    /// `text-warning-foreground`: Needs you and Unfinished in the sidebar.
    pub warning_fg: Color,
    /// `bg-success` (`--color-emerald-500`): a finished worker's dot.
    pub success: Color,
    /// `text-success-foreground`: an unread completion.
    pub success_fg: Color,
    /// `text-error-foreground`: Exited.
    pub error_fg: Color,
    /// `text-violet-500`: a merge decision's icon.
    pub violet: Color,
    /// `bg-message` (`--message-surface`): the person's own turn.
    pub message: Color,
    /// `bg-card`: a sent message's card.
    pub card: Color,
    /// `bg-secondary`: the pressed Chat or Terminal button (`--card` light, white 3 % dark).
    pub secondary: Color,
}

impl Palette {
    pub fn new(dark: bool) -> Self {
        let c = |s| hex(s).expect("palette colour");
        if dark {
            let fg = c("#f5f5f5");
            Self {
                dark,
                bg: c("#171717"),
                fg,
                muted: c("#a3a3a3"),
                border: c("#303030"),
                sidebar: c("#1c1c1c"),
                // 85 % #a3a3a3 over #1c1c1c
                sidebar_icon: c("#8f8f8f"),
                row_hover: fg.alpha(0.08),
                row_active: fg.alpha(0.11),
                row_selected: fg.alpha(0.07),
                row_active_ring: None,
                ring: oklch(0.571, 0.21, 264.0),
                // `--color-blue-400`
                info: oklch(0.707, 0.165, 254.624),
                // `color-mix(in srgb, var(--color-red-500) 90%, white)`
                destructive: c("#fb414a"),
                muted_surface: Color::WHITE.alpha(0.03),
                // `--surface-raised` (#212121) at 80 % over #171717
                composer: c("#1f1f1f"),
                composer_outline: Color::WHITE.alpha(0.05),
                accent: Color::WHITE.alpha(0.04),
                // `--card` #212121
                popover: c("#212121").alpha(0.836),
                popover_border: fg.alpha(0.1),
                input: Color::WHITE.alpha(0.11),
                panel_current: Color::WHITE.alpha(0.08),
                panel_rule: c("#303030").alpha(0.65),
                warning: oklch(0.769, 0.188, 70.08),
                // `--color-amber-400`, `--color-emerald-400`, `--color-red-400`
                warning_fg: oklch(0.828, 0.189, 84.429),
                success: oklch(0.696, 0.17, 162.48),
                success_fg: oklch(0.765, 0.177, 163.223),
                error_fg: oklch(0.704, 0.191, 22.216),
                violet: oklch(0.606, 0.25, 292.717),
                // `--message-surface: var(--border)`
                message: c("#303030"),
                card: c("#212121"),
                secondary: Color::WHITE.alpha(0.03),
            }
        } else {
            let (fg, border) = (c("#171717"), c("#e5e5e5"));
            Self {
                dark,
                bg: c("#ffffff"),
                fg,
                muted: c("#707070"),
                border,
                sidebar: c("#f5f5f5"),
                // 85 % #707070 over #f5f5f5
                sidebar_icon: c("#848484"),
                row_hover: c("#fafafa"),
                row_active: c("#ffffff"),
                row_selected: c("#ffffff"),
                row_active_ring: Some(border.alpha(0.7)),
                ring: oklch(0.488, 0.217, 264.0),
                // `--color-blue-700`
                info: oklch(0.488, 0.243, 264.376),
                // `--color-red-500`
                destructive: c("#fb2c36"),
                muted_surface: c("#fafafa"),
                // `--card` (#fafafa) at 80 % over white
                composer: c("#fbfbfb"),
                composer_outline: Color::BLACK.alpha(0.08),
                // `--sidebar`
                accent: c("#f5f5f5"),
                // `--card` #fafafa
                popover: c("#fafafa").alpha(0.836),
                popover_border: fg.alpha(0.1),
                // `--color-neutral-300`
                input: c("#d4d4d4"),
                panel_current: Color::BLACK.alpha(0.035),
                panel_rule: border.alpha(0.65),
                warning: oklch(0.769, 0.188, 70.08),
                // `--color-amber-700`, `--color-emerald-700`, `--color-red-700`
                warning_fg: oklch(0.555, 0.163, 48.998),
                success: oklch(0.696, 0.17, 162.48),
                success_fg: oklch(0.508, 0.118, 165.612),
                error_fg: oklch(0.505, 0.213, 27.518),
                violet: oklch(0.606, 0.25, 292.717),
                // 55 % `--border` (#e5e5e5) over `--accent` (#f5f5f5)
                message: c("#ececec"),
                card: c("#fafafa"),
                secondary: c("#fafafa"),
            }
        }
    }
}

/// `surface-grain`: Chromium's rendering of the CSS fractal-noise tile at 1x, captured from the
/// reference renderer, as 256 × 256 straight-alpha sRGB RGBA8 (the PNG's pixels, undecoded so the
/// shell needs no PNG decoder). Tiled at 256 pt, as `--surface-grain-size` sets it.
pub const GRAIN_RGBA: &[u8] = include_bytes!("../assets/surface-grain-1x.rgba");
pub const GRAIN_TILE: u32 = 256;
/// The same texture as Chromium rasterises it at 2x, 512 pixels for the same 256 points.
pub const GRAIN_2X_RGBA: &[u8] = include_bytes!("../assets/surface-grain-2x.rgba");

macro_rules! lucide {
    ($name:ident, $id:literal, $stroke:literal, $body:literal) => {
        pub static $name: Icon = Icon {
            name: $id,
            view: 24.0,
            body: concat!(
                r#"<g fill="none" stroke="currentColor" stroke-width=""#,
                $stroke,
                r#"" stroke-linecap="round" stroke-linejoin="round">"#,
                $body,
                "</g>"
            ),
        };
    };
}

/// `top` at `k` of its own opacity, drawn over the opaque `base`.
pub fn over(top: Color, k: f32, base: Color) -> Color {
    let k = top.a * k;
    let mix = |top: f32, base: f32| base + (top - base) * k;
    Color {
        r: mix(top.r, base.r),
        g: mix(top.g, base.g),
        b: mix(top.b, base.b),
        ..base
    }
}

lucide!(
    INFO,
    "info",
    "2",
    r#"<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>"#
);
lucide!(
    SHIELD_QUESTION,
    "shield-question-mark",
    "2",
    r#"<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="M9.1 9a3 3 0 0 1 5.82 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>"#
);
lucide!(
    STETHOSCOPE,
    "stethoscope",
    "2",
    r#"<path d="M11 2v2"/><path d="M5 2v2"/><path d="M5 3H4a2 2 0 0 0-2 2v4a6 6 0 0 0 12 0V5a2 2 0 0 0-2-2h-1"/><path d="M8 15a6 6 0 0 0 12 0v-3"/><circle cx="20" cy="10" r="2"/>"#
);
lucide!(
    ACTIVITY,
    "activity",
    "2",
    r#"<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>"#
);
lucide!(
    INBOX,
    "inbox",
    "2",
    r#"<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>"#
);
lucide!(
    LIST_TODO,
    "list-todo",
    "2",
    r#"<path d="M13 5h8"/><path d="M13 12h8"/><path d="M13 19h8"/><path d="m3 17 2 2 4-4"/><rect x="3" y="4" width="6" height="6" rx="1"/>"#
);
lucide!(
    BOXES,
    "boxes",
    "2",
    r#"<path d="M2.97 12.92A2 2 0 0 0 2 14.63v3.24a2 2 0 0 0 .97 1.71l3 1.8a2 2 0 0 0 2.06 0L12 19v-5.5l-5-3-4.03 2.42Z"/><path d="m7 16.5-4.74-2.85"/><path d="m7 16.5 5-3"/><path d="M7 16.5v5.17"/><path d="M12 13.5V19l3.97 2.38a2 2 0 0 0 2.06 0l3-1.8a2 2 0 0 0 .97-1.71v-3.24a2 2 0 0 0-.97-1.71L17 10.5l-5 3Z"/><path d="m17 16.5-5-3"/><path d="m17 16.5 4.74-2.85"/><path d="M17 16.5v5.17"/><path d="M7.97 4.42A2 2 0 0 0 7 6.13v4.37l5 3 5-3V6.13a2 2 0 0 0-.97-1.71l-3-1.8a2 2 0 0 0-2.06 0l-3 1.8Z"/><path d="M12 8 7.26 5.15"/><path d="m12 8 4.74-2.85"/><path d="M12 13.5V8"/>"#
);
lucide!(
    ZAP,
    "zap",
    "2",
    r#"<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>"#
);
lucide!(
    ELLIPSIS,
    "ellipsis",
    "2",
    r#"<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>"#
);
lucide!(
    PENCIL,
    "pencil",
    "2",
    r#"<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>"#
);
lucide!(
    BRUSH_CLEANING,
    "brush-cleaning",
    "2",
    r#"<path d="m16 22-1-4"/><path d="M19 14a1 1 0 0 0 1-1v-1a2 2 0 0 0-2-2h-3a1 1 0 0 1-1-1V4a2 2 0 0 0-4 0v5a1 1 0 0 1-1 1H6a2 2 0 0 0-2 2v1a1 1 0 0 0 1 1"/><path d="M19 14H5l-1.973 6.767A1 1 0 0 0 4 22h16a1 1 0 0 0 .973-1.233z"/><path d="m8 22 1-4"/>"#
);
lucide!(
    MESSAGE_CIRCLE_QUESTION,
    "message-circle-question-mark",
    "2",
    r#"<path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>"#
);
lucide!(
    CIRCLE_CHECK,
    "circle-check",
    "2",
    r#"<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>"#
);
lucide!(
    GIT_MERGE,
    "git-merge",
    "2",
    r#"<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/>"#
);
lucide!(
    FILE_TEXT,
    "file-text",
    "2",
    r#"<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>"#
);
lucide!(
    MAIL,
    "mail",
    "2",
    r#"<path d="m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7"/><rect x="2" y="4" width="20" height="16" rx="2"/>"#
);
lucide!(
    MAIL_OPEN,
    "mail-open",
    "2",
    r#"<path d="M21.2 8.4c.5.38.8.97.8 1.6v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V10a2 2 0 0 1 .8-1.6l8-6a2 2 0 0 1 2.4 0l8 6Z"/><path d="m22 10-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 10"/>"#
);
lucide!(
    ARCHIVE_RESTORE,
    "archive-restore",
    "2",
    r#"<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h2"/><path d="M20 8v11a2 2 0 0 1-2 2h-2"/><path d="m9 15 3-3 3 3"/><path d="M12 12v9"/>"#
);
lucide!(
    NOTEBOOK_PEN,
    "notebook-pen",
    "2",
    r#"<path d="M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4"/><path d="M2 6h4"/><path d="M2 10h4"/><path d="M2 14h4"/><path d="M2 18h4"/><path d="M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"/>"#
);
lucide!(
    SEND,
    "send",
    "2",
    r#"<path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/>"#
);
lucide!(
    ARCHIVE,
    "archive",
    "2",
    r#"<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>"#
);
lucide!(
    MESSAGE_SQUARE,
    "message-square",
    "2",
    r#"<path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/>"#
);
lucide!(
    PANEL_LEFT_CLOSE,
    "panel-left-close",
    "2",
    r#"<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m16 15-3-3 3-3"/>"#
);
lucide!(
    PANEL_LEFT,
    "panel-left",
    "2",
    r#"<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>"#
);
lucide!(
    PANEL_RIGHT,
    "panel-right",
    "2",
    r#"<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/>"#
);
lucide!(
    CHEVRON_DOWN,
    "chevron-down",
    "2",
    r#"<path d="m6 9 6 6 6-6"/>"#
);
lucide!(
    SEARCH,
    "search",
    "2",
    r#"<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>"#
);
lucide!(
    PLUS,
    "plus",
    "2",
    r#"<path d="M5 12h14"/><path d="M12 5v14"/>"#
);
lucide!(
    BOT,
    "bot",
    "1.5",
    r#"<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>"#
);
lucide!(
    CIRCLE_DASHED,
    "circle-dashed",
    "2",
    r#"<path d="M10.1 2.182a10 10 0 0 1 3.8 0"/><path d="M13.9 21.818a10 10 0 0 1-3.8 0"/><path d="M17.609 3.721a10 10 0 0 1 2.69 2.7"/><path d="M2.182 13.9a10 10 0 0 1 0-3.8"/><path d="M20.279 17.609a10 10 0 0 1-2.7 2.69"/><path d="M21.818 10.1a10 10 0 0 1 0 3.8"/><path d="M3.721 6.391a10 10 0 0 1 2.7-2.69"/><path d="M6.391 20.279a10 10 0 0 1-2.69-2.7"/>"#
);
lucide!(
    TERMINAL,
    "terminal",
    "2",
    r#"<path d="M12 19h8"/><path d="m4 17 6-6-6-6"/>"#
);
lucide!(
    TERMINAL_THIN,
    "terminal-1.5",
    "1.5",
    r#"<path d="M12 19h8"/><path d="m4 17 6-6-6-6"/>"#
);
lucide!(
    CHECK_CHECK,
    "check-check",
    "2",
    r#"<path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/>"#
);
lucide!(
    LIST_FILTER,
    "list-filter",
    "2",
    r#"<path d="M2 5h20"/><path d="M6 12h12"/><path d="M9 19h6"/>"#
);
lucide!(
    LIST_CHECKS,
    "list-checks",
    "2",
    r#"<path d="M13 5h8"/><path d="M13 12h8"/><path d="M13 19h8"/><path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/>"#
);
lucide!(
    CIRCLE_ALERT,
    "circle-alert",
    "2",
    r#"<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>"#
);
lucide!(
    SETTINGS,
    "settings",
    "2",
    r#"<path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/><circle cx="12" cy="12" r="3"/>"#
);
lucide!(
    LOADER_CIRCLE,
    "loader-circle",
    "2",
    r#"<path d="M21 12a9 9 0 1 1-6.219-8.56"/>"#
);
lucide!(
    PAPERCLIP,
    "paperclip",
    "2",
    r#"<path d="m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551"/>"#
);
lucide!(
    MIC,
    "mic",
    "2",
    r#"<path d="M12 19v3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><rect x="9" y="2" width="6" height="13" rx="3"/>"#
);
lucide!(
    MIC_OFF,
    "mic-off",
    "2",
    r#"<path d="M12 19v3"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/><path d="M16.95 16.95A7 7 0 0 1 5 12v-2"/><path d="M18.89 13.23A7 7 0 0 0 19 12v-2"/><path d="m2 2 20 20"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12"/>"#
);
/// lucide `square` as `DictateButton` draws it, `fill-current`.
pub static SQUARE_FILLED: Icon = Icon {
    name: "square",
    view: 24.0,
    body: r#"<rect width="18" height="18" x="3" y="3" rx="2" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>"#,
};
lucide!(
    DOWNLOAD,
    "download",
    "2",
    r#"<path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/>"#
);
lucide!(
    FILE,
    "file",
    "2",
    r#"<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/>"#
);
lucide!(
    FILE_PLUS,
    "file-plus",
    "2",
    r#"<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M9 15h6"/><path d="M12 18v-6"/>"#
);
lucide!(
    FILE_MINUS,
    "file-minus",
    "2",
    r#"<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M9 15h6"/>"#
);
lucide!(
    FILE_DIFF,
    "file-diff",
    "2",
    r#"<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M9 10h6"/><path d="M12 13V7"/><path d="M9 17h6"/>"#
);
lucide!(
    FILE_PEN,
    "file-pen",
    "2",
    r#"<path d="M12.659 22H18a2 2 0 0 0 2-2V8a2.4 2.4 0 0 0-.706-1.706l-3.588-3.588A2.4 2.4 0 0 0 14 2H6a2 2 0 0 0-2 2v9.34"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M10.378 12.622a1 1 0 0 1 3 3.003L8.36 20.637a2 2 0 0 1-.854.506l-2.867.837a.5.5 0 0 1-.62-.62l.836-2.869a2 2 0 0 1 .506-.853z"/>"#
);
lucide!(
    FILE_SYMLINK,
    "file-symlink",
    "2",
    r#"<path d="M4 11V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.706.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h7"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="m10 18 3-3-3-3"/>"#
);
lucide!(
    CHEVRONS_DOWN_UP,
    "chevrons-down-up",
    "2",
    r#"<path d="m7 20 5-5 5 5"/><path d="m7 4 5 5 5-5"/>"#
);
lucide!(
    CHEVRONS_UP_DOWN,
    "chevrons-up-down",
    "2",
    r#"<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>"#
);
lucide!(
    COLUMNS_2,
    "columns-2",
    "2",
    r#"<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M12 3v18"/>"#
);
lucide!(
    ROWS_3,
    "rows-3",
    "2",
    r#"<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M21 9H3"/><path d="M21 15H3"/>"#
);
lucide!(
    TEXT_WRAP,
    "text-wrap",
    "2",
    r#"<path d="m16 16-3 3 3 3"/><path d="M3 12h14.5a1 1 0 0 1 0 7H13"/><path d="M3 19h6"/><path d="M3 5h18"/>"#
);
lucide!(
    GIT_BRANCH,
    "git-branch",
    "2",
    r#"<path d="M15 6a9 9 0 0 0-9 9V3"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/>"#
);
lucide!(
    ARROW_LEFT,
    "arrow-left",
    "2",
    r#"<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>"#
);
lucide!(
    ARROW_RIGHT,
    "arrow-right",
    "2",
    r#"<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>"#
);
lucide!(
    CHEVRON_RIGHT,
    "chevron-right",
    "2",
    r#"<path d="m9 18 6-6-6-6"/>"#
);
lucide!(
    FOLDER,
    "folder",
    "2",
    r#"<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>"#
);
lucide!(
    CORNER_LEFT_UP,
    "corner-left-up",
    "2",
    r#"<path d="M14 9 9 4 4 9"/><path d="M20 20h-7a4 4 0 0 1-4-4V4"/>"#
);
lucide!(
    HOUSE,
    "house",
    "2",
    r#"<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>"#
);
lucide!(
    FOLDER_GIT_2,
    "folder-git-2",
    "2",
    r#"<path d="M18 19a5 5 0 0 1-5-5v8"/><path d="M9 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v5"/><circle cx="13" cy="12" r="2"/><circle cx="20" cy="19" r="2"/>"#
);
/// `HarnessIcon`'s Claude Code mark, a 256 × 257 fill in `#d97757`; a test keeps it in step.
pub static CLAUDE: Icon = Icon {
    name: "harness-claude",
    view: 257.0,
    body: concat!(
        r#"<path fill="currentColor" transform="translate(0.5 0)" d=""#,
        include_str!("../assets/claude-mark.d"),
        r#""/>"#
    ),
};
/// `HarnessIcon`'s Codex and OpenCode marks for the Session model row.
pub static CODEX: Icon = Icon {
    name: "harness-codex",
    view: 411.0,
    body: concat!(
        r#"<path fill="currentColor" fill-rule="evenodd" transform="translate(-100 -100)" d=""#,
        include_str!("../assets/codex-mark.d"),
        r#""/>"#
    ),
};
pub static OPENCODE: Icon = Icon {
    name: "harness-opencode",
    view: 30.0,
    body: r#"<g fill="currentColor" transform="translate(3 0)"><path fill-rule="evenodd" d="M0 0h24v30H0V0Zm6 6v18h12V6H6Z"/><path d="M6 15h12v9H6z" opacity="0.4"/></g>"#,
};
pub fn claude_color() -> Color {
    hex("#d97757").expect("claude colour")
}
#[cfg(test)]
pub const HARNESS_SOURCE: &str = include_str!("../../packages/ui/src/components/HarnessIcon.tsx");
// `sidebar/EffortIcon.tsx`: the ▱ effort silhouette.
lucide!(EFFORT, "effort", "1.5", r#"<path d="M7 5h15l-5 14H2Z"/>"#);

/// The send button's arrow, drawn inline in `ChatComposer.tsx` on a 14 pt grid.
pub static ARROW_UP: Icon = Icon {
    name: "send-arrow",
    view: 14.0,
    body: r#"<path d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

/// `RexIcon`: the mascot outline (`packages/ui/src/assets/logo-outline-*.svg`) at the
/// `stroke-width="14"` the button mark gives it, white in dark and black in light.
pub static REX: Icon = Icon {
    name: "rex",
    view: 168.0,
    body: r#"<g fill="none" stroke="currentColor" stroke-width="14" stroke-linejoin="round"><path d="M79 17 C93 16 111 17 127 23 C148 31 160 47 159 65 C158 88 137 109 109 118 C100 121 88 123 73 124 C86 128 100 129 111 129 C106 148 93 158 76 159 C56 160 42 150 35 136 C32 131 22 131 21 125 C19 119 28 116 29 112 C31 106 13 105 12 98 C11 92 23 88 26 82 C31 73 25 69 17 64 C8 59 11 52 20 51 C29 50 36 46 34 39 C33 34 29 28 35 25 C41 22 50 31 56 27 C61 24 57 13 64 10 C70 6 75 13 79 17 Z"/> <ellipse cx="68" cy="94" rx="10.5" ry="13"/></g>"#,
};
#[cfg(test)]
pub const REX_SOURCE: &str = include_str!("../../packages/ui/src/assets/logo-outline-white.svg");

/// The renderer's wordmark (`packages/ui/src/assets/effort-wordmark.svg`), masked in the text
/// colour as `SidebarWordmark` draws it. Rune caps an icon's viewBox at 4096, so this copy halves
/// the 5089 × 1495 viewBox and scales the same paths by 0.5; a test keeps the paths in step.
#[cfg(test)]
pub const WORDMARK_SOURCE: &str = include_str!("../../packages/ui/src/assets/effort-wordmark.svg");
pub static WORDMARK: Icon = Icon::svg(
    "effort-wordmark",
    include_str!("../assets/effort-wordmark.svg"),
);
/// `aspect-[5089/1495] h-5`.
pub const WORDMARK_SIZE: (f32, f32) = (20.0 * 5089.0 / 1495.0, 20.0);

// `SettingInheritance`'s marker.
lucide!(
    LAYERS,
    "layers",
    "2",
    r#"<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"/><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"/>"#
);
lucide!(
    PLAY,
    "play",
    "2",
    r#"<path d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 0 3.46L8.008 20.73A2 2 0 0 1 5 19z"/>"#
);
lucide!(
    POWER,
    "power",
    "2",
    r#"<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/>"#
);
lucide!(
    TRIANGLE_ALERT,
    "triangle-alert",
    "2",
    r#"<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>"#
);
lucide!(
    X,
    "x",
    "2",
    r#"<path d="M18 6 6 18"/><path d="m6 6 12 12"/>"#
);
// `SettingsSidebarNav`'s section icons (`settingsNavIcons.logic.ts`).
lucide!(
    PALETTE,
    "palette",
    "2",
    r#"<path d="M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z"/><circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/>"#
);
lucide!(
    BELL,
    "bell",
    "2",
    r#"<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>"#
);
lucide!(
    CLIPBOARD_CHECK,
    "clipboard-check",
    "2",
    r#"<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/>"#
);
lucide!(
    NETWORK,
    "network",
    "2",
    r#"<rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3"/><path d="M12 12V8"/>"#
);
lucide!(
    SERVER,
    "server",
    "2",
    r#"<rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><path d="M6 6h.01M6 18h.01"/>"#
);
lucide!(
    REFRESH_CW,
    "refresh-cw",
    "2",
    r#"<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8m0-5v5h-5M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16m5 0H3v5"/>"#
);
lucide!(
    CHEVRONS_LEFT_RIGHT_ELLIPSIS,
    "chevrons-left-right-ellipsis",
    "2",
    r#"<path d="m18 8 4 4-4 4M6 8l-4 4 4 4m3-4h.01M12 12h.01M15 12h.01"/>"#
);
lucide!(
    BOT_2,
    "bot-2",
    "2",
    r#"<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>"#
);
lucide!(
    CIRCLE_HELP,
    "circle-question-mark",
    "2",
    r#"<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>"#
);
// `SettingResetButton`'s icon.
lucide!(
    UNDO_2,
    "undo-2",
    "2",
    r#"<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/>"#
);
// `MarkdownCodeBlock`'s Copy, and Copied after it.
lucide!(
    COPY,
    "copy",
    "2",
    r#"<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>"#
);
lucide!(CHECK, "check", "2", r#"<path d="M20 6 9 17l-5-5"/>"#);

lucide!(
    VIDEO,
    "video",
    "2",
    r#"<path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>"#
);

lucide!(
    LAYOUT_DASHBOARD,
    "layout-dashboard",
    "2",
    r#"<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>"#
);

lucide!(
    TICKET,
    "ticket",
    "2",
    r#"<path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M13 5v2"/><path d="M13 17v2"/><path d="M13 11v2"/>"#
);

lucide!(
    CIRCLE_X,
    "circle-x",
    "2",
    r#"<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>"#
);

lucide!(CIRCLE, "circle", "2", r#"<circle cx="12" cy="12" r="10"/>"#);
