//! The lines of the right panel.

mod detail_row;
mod diff_block;
mod diff_line;
mod file_row;
mod note_row;
mod panel_tabs;
mod section_head;
mod verdict_bar;
mod work_row;

pub use detail_row::detail_row;
pub use diff_block::diff_block;
pub use diff_line::{Change, diff_line};
pub use file_row::{FileChange, FileRow, file_row};
pub use note_row::note_row;
pub use panel_tabs::{Tab, panel_tabs};
pub use section_head::section_head;
pub use verdict_bar::{Verdict, verdict_bar};
pub use work_row::{WorkRow, WorkTone, work_row};
