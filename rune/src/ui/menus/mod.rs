//! The popup menu and what goes in it. These are the look only: the caller's pane carries the
//! key and role, and the caller anchors it, makes it modal and closes it.

mod menu;
mod menu_caption;
mod menu_divider;
mod menu_host;
mod menu_item;

pub use menu::menu;
pub use menu_caption::menu_caption;
pub use menu_divider::menu_divider;
pub use menu_host::menu_host;
pub use menu_item::{Item, menu_item};
