//! What each tab of the right panel holds under its tab strip: the lines `glass_panel` takes
//! after `panel_tabs`. One file per tab of Paper's panel screens, named after it.

mod burst_details;
mod changes;
mod checkouts;
mod effort_details;
mod notes;
mod report;
mod shell;
mod work;

pub use burst_details::{BurstDetails, burst_details};
pub use changes::{ChangedFile, Changes, changes};
pub use checkouts::{Checkouts, Lane, checkouts};
pub use effort_details::{EffortDetails, effort_details};
pub use notes::{Handoff, Notes, notes};
pub use report::{Rejecting, Report, report};
pub use shell::{Shell, shell};
pub use work::work;
