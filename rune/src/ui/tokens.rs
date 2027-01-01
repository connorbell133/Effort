//! The one theme: every colour, text style, radius and shared size the interface draws with,
//! taken from the Paper file's tokens. Nothing else under `ui/` writes a colour, a text style or
//! a radius as a literal; a test in `ui/mod.rs` keeps that true.

use rune::tok::TextStyle;
use rune::{Color, hex};

/// The colours, by what they are for. Paper's names, with its `accent` called `needs_you`.
#[derive(Clone, Debug, PartialEq)]
pub struct Theme {
    /// The window behind everything, under the three backdrop lights.
    pub page: Color,
    pub backdrop_warm: Color,
    pub backdrop_cool: Color,
    pub backdrop_deep: Color,
    /// A glass pane's tint over the blurred backdrop.
    pub surface: Color,
    /// A card raised off a pane: the search field, an ask card, the setup guide.
    pub raised: Color,
    /// The row that is open.
    pub active: Color,
    pub hover: Color,
    pub line: Color,
    /// The stronger border of a field the person types in.
    pub field_line: Color,
    /// Laid over `field_line` while the composer has focus: the two together are `text`.
    pub field_focus: Color,
    pub field: Color,
    pub shadow: Color,
    /// A menu or popover: the raised fill laid over the glass tint.
    pub overlay: Color,
    pub text: Color,
    pub body: Color,
    pub quiet: Color,
    /// Icons and marks at rest.
    pub mark: Color,
    pub idle: Color,
    /// The faintest mark: the bars of a picture that stands in for one not loaded.
    pub unlit: Color,
    pub needs_you: Color,
    pub failed: Color,
    pub done: Color,
    pub merged: Color,
    /// A filled button, and the words on it.
    pub button: Color,
    pub button_text: Color,
    /// The tint over the chat region of the window. A setting.
    pub chat_tint: Color,
    /// How far a glass pane blurs what is behind it, in points.
    pub glass_blur: f32,
}

/// White at `alpha` of 255, as Paper writes its text and line colours.
fn white(alpha: u8) -> Color {
    Color::WHITE.alpha(f32::from(alpha) / 255.0)
}

/// Black at `alpha` of 255.
fn black(alpha: u8) -> Color {
    Color::BLACK.alpha(f32::from(alpha) / 255.0)
}

fn solid(code: &str) -> Color {
    hex(code).expect("a six-digit colour")
}

impl Theme {
    /// Glass, the only look.
    pub fn glass() -> Self {
        Self {
            page: solid("#3a2f33"),
            backdrop_warm: solid("#8c5f42"),
            backdrop_cool: solid("#6e4f86"),
            backdrop_deep: solid("#3d5263"),
            surface: solid("#1e1a1c").alpha(0.8),
            raised: white(0x17),
            active: white(0x17),
            hover: white(0x0d),
            line: white(0x1f),
            field_line: white(0x6b),
            // What white at `text`'s 0xf0 is made of over white at `field_line`'s 0x6b; change
            // it with either.
            field_focus: Color::WHITE.alpha(f32::from(0xf0 - 0x6b_u8) / f32::from(0xff - 0x6b_u8)),
            field: black(0x40),
            shadow: black(0x66),
            // `raised` (white at 9 %) over `surface` (#1e1a1c at 80 %), worked out as CSS
            // blends them; change it with either.
            overlay: solid("#373335").alpha(0.818),
            text: white(0xf0),
            body: white(0xb8),
            quiet: white(0xa3),
            mark: white(0x8c),
            idle: white(0x6b),
            unlit: white(0x38),
            needs_you: solid("#ffc857"),
            failed: solid("#ff8478"),
            done: solid("#5fb98c"),
            merged: solid("#b79cff"),
            button: white(0xe6),
            button_text: solid("#1e1a1c"),
            chat_tint: black(0x14),
            glass_blur: 40.0,
        }
    }
}

// Text. Five sizes: fact 12, menu 13, row 14, effort 15, title 16. The suffix says the line
// height when it is not the size's own: `_MENU` sits on an 18-point menu line, `_ROW` on a
// 20-point row line.
pub const FACT: TextStyle = TextStyle::new(12.0, 400.0).lh(16.0);
pub const FACT_MEDIUM: TextStyle = TextStyle::new(12.0, 500.0).lh(16.0);
pub const FACT_SEMIBOLD: TextStyle = TextStyle::new(12.0, 600.0).lh(16.0);
pub const FACT_MENU: TextStyle = TextStyle::new(12.0, 400.0).lh(18.0);
pub const FACT_MENU_MEDIUM: TextStyle = TextStyle::new(12.0, 500.0).lh(18.0);
pub const FACT_MENU_MONO: TextStyle = FACT_MENU.mono();
pub const FACT_ROW: TextStyle = TextStyle::new(12.0, 400.0).lh(20.0);
pub const FACT_ROW_MONO: TextStyle = FACT_ROW.mono();
pub const MENU: TextStyle = TextStyle::new(13.0, 400.0).lh(18.0);
pub const MENU_MEDIUM: TextStyle = TextStyle::new(13.0, 500.0).lh(18.0);
pub const MENU_SEMIBOLD: TextStyle = TextStyle::new(13.0, 600.0).lh(18.0);
pub const MENU_ROW: TextStyle = TextStyle::new(13.0, 400.0).lh(20.0);
pub const MENU_ROW_MONO: TextStyle = MENU_ROW.mono();
/// A notice's paragraph, on a 19-point line.
pub const MENU_LOOSE: TextStyle = TextStyle::new(13.0, 400.0).lh(19.0);
pub const ROW: TextStyle = TextStyle::new(14.0, 400.0).lh(20.0);
pub const ROW_MEDIUM: TextStyle = TextStyle::new(14.0, 500.0).lh(20.0);
pub const ROW_SEMIBOLD: TextStyle = TextStyle::new(14.0, 600.0).lh(20.0);
pub const ROW_TITLE: TextStyle = TextStyle::new(14.0, 400.0).lh(22.0);
pub const EFFORT: TextStyle = TextStyle::new(15.0, 600.0).lh(20.0);
/// A notice's title, on the title's 22-point line.
pub const EFFORT_TITLE: TextStyle = TextStyle::new(15.0, 600.0).lh(22.0);
pub const TITLE: TextStyle = TextStyle::new(16.0, 600.0).lh(22.0);

/// How bright the unlit cells of a running pixel symbol are, as a share of `text`: Paper's
/// unlit white (22 %) over its text white (94 %).
pub const UNLIT_SHARE: f32 = 56.0 / 240.0;
/// A coloured button is its state colour at this share for the fill, and this for the edge.
pub const TINT_FILL: f32 = 0.18;
pub const TINT_EDGE: f32 = 0.45;
/// An added or removed line of a diff is filled with its colour at this share.
pub const DIFF_TINT: f32 = 0.16;

// Space.
/// Inside a small control, and between stacked lines of text.
pub const TIGHT: f32 = 4.0;
/// Between a usage row's lines, and between the buttons that answer a question.
pub const HALF_PAD: f32 = 6.0;
pub const GAP: f32 = 8.0;
/// Inside a field, and around a zone's hairline.
pub const SNUG: f32 = 10.0;
pub const PAD: f32 = 12.0;
/// One step of nesting: a burst under its effort.
pub const INDENT: f32 = 20.0;
/// Above and below a row's 20-point line.
pub const ROW_INSET: f32 = 7.0;

// Sizes.
/// A small control: a text button, a reply field.
pub const ROW_H: f32 = 26.0;
/// A menu item, and a dialog's button.
pub const ITEM_H: f32 = 30.0;
/// A square button in the composer and the chat's top bar.
pub const CONTROL: f32 = 28.0;
/// A bar or a field that spans its pane: the sidebar's header, search field and footer, a tab
/// row.
pub const BAR_H: f32 = 32.0;
/// A one-line row with its inset above and below; an ask card's head.
pub const ROW_LINE_H: f32 = LINE_H + 2.0 * ROW_INSET;
/// The bar across the top of the chat.
pub const TOP_BAR_H: f32 = 52.0;
/// The health line above the sidebar's footer.
pub const HEALTH_H: f32 = 36.0;
/// One line of a diff.
pub const DIFF_LINE_H: f32 = 18.0;
/// A row's line, which its marks centre on.
pub const LINE_H: f32 = 20.0;
/// A pixel symbol.
pub const SYMBOL: f32 = 16.0;
/// Every other mark and icon.
pub const MARK: f32 = 14.0;
/// A chevron or arrow beside a line of small text.
pub const ICON_SMALL: f32 = 12.0;
/// An icon that is a button on its own bar: settings, the panel toggles, send.
pub const ICON_LARGE: f32 = 16.0;
/// An icon button's target, around a `MARK` icon.
pub const ICON_BUTTON: f32 = 22.0;
/// How far an icon button reaches past its icon on each side.
pub const ICON_BUTTON_BLEED: f32 = (ICON_BUTTON - MARK) / 2.0;
pub const SIDEBAR_W: f32 = 332.0;
pub const PANEL_W: f32 = 380.0;
/// The widest the chat's timeline and composer get: the reading width.
pub const READING_W: f32 = 820.0;
/// The narrowest a picture in a grid of three gets. Where three to a row would be narrower,
/// the grid holds two.
pub const IMAGE_MIN_W: f32 = 160.0;

// Radii.
pub const RADIUS_SMALL: f32 = 4.0;
/// A menu item. Paper writes this one as a number, not a token.
pub const RADIUS_ITEM: f32 = 5.0;
pub const RADIUS_ROW: f32 = 6.0;
/// Code blocks and images.
pub const RADIUS_LARGE: f32 = 8.0;
/// Cards and menus.
pub const RADIUS_CARD: f32 = 10.0;
/// The composer, a message bubble, the usage popover.
pub const RADIUS_XL: f32 = 12.0;
pub const RADIUS_PANEL: f32 = 22.0;
