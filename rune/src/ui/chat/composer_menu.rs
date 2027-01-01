use rune::{El, col};

use crate::ui::menus;
use crate::ui::tokens::{self, Theme};

/// How wide the menu above the composer is.
const COMPOSER_MENU_W: f32 = 340.0;

/// The menu that opens above the composer while a "/" or an "@" is typed: a command and what it
/// does on each row, or a file's name and its folder. `items` are MenuItems with `code` set.
pub fn composer_menu(pane: El, items: Vec<El>, theme: &Theme) -> El {
    col()
        .pb(tokens::GAP)
        .child(menus::menu(pane, COMPOSER_MENU_W, items, theme))
}
