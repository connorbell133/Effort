//! The lines of the right panel, and in `tabs` what each of its tabs holds.

mod changes_summary;
mod checkout_lane;
mod detail_row;
mod diff_block;
mod diff_line;
mod file_row;
mod glass_panel;
mod lane_agent;
mod note_row;
mod panel_message;
mod panel_tabs;
mod panel_text;
mod section_head;
mod setup;
mod subagent_list;
pub mod tabs;
mod verdict_bar;
mod work_row;

pub use changes_summary::{ChangesSummary, changes_summary};
pub use checkout_lane::{CheckoutLane, checkout_lane};
pub use detail_row::detail_row;
pub use diff_block::diff_block;
pub use diff_line::{Change, diff_line};
pub use file_row::{FileChange, FileRow, file_row};
pub use glass_panel::glass_panel;
pub use lane_agent::lane_agent;
pub use note_row::note_row;
pub use panel_message::panel_message;
pub use panel_tabs::{Tab, panel_tabs};
pub use panel_text::{handoff_text, task_text};
pub use section_head::section_head;
pub use setup::setup;
pub use subagent_list::subagent_list;
pub use verdict_bar::{Verdict, verdict_bar};
pub use work_row::{WorkRow, WorkTone, work_row};
