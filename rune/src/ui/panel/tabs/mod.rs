//! What each tab of the right panel holds under its tab strip: the lines `glass_panel` takes
//! after `panel_tabs`. One file per tab of Paper's panel screens, named after it.

mod changes;

pub use changes::{ChangedFile, Changes, changes};
