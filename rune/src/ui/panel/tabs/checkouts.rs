use rune::El;

use crate::ui::marks::PixelStatus;
use crate::ui::panel::{CheckoutLane, checkout_lane, lane_agent, section_head};
use crate::ui::tokens::Theme;

/// One checkout of the Checkouts tab.
pub struct Lane<'a> {
    pub lane: CheckoutLane<'a>,
    /// The blocks working in it: each one's element, which carries its key and the words that
    /// name it and its state, and its status. The panel has no room for their names.
    pub agents: Vec<(El, PixelStatus)>,
}

/// What an effort's Checkouts tab shows.
pub struct Checkouts<'a> {
    /// How many checkouts there are, such as "5 checkouts".
    pub count: &'a str,
    /// What about them needs attention, such as "1 needs a look". `""` for nothing.
    pub note: &'a str,
    /// The words at the right that show or hide the finished checkouts: their button, and the
    /// words, such as "Show finished (2)".
    pub finished: Option<(El, &'a str)>,
    pub lanes: Vec<Lane<'a>>,
    /// The checkouts that wait for another to finish, each saying which, under a "Queued" head
    /// that counts them.
    pub queued: Vec<Lane<'a>>,
}

/// An effort's Checkouts tab: a head that counts the checkouts, then a lane for each, then the
/// queued ones under their own head.
pub fn checkouts(parts: Checkouts, theme: &Theme) -> Vec<El> {
    let lane = |Lane { lane, agents }: Lane| {
        let agents = agents
            .into_iter()
            .map(|(agent, status)| lane_agent(agent, None, status, theme));
        checkout_lane(&lane, agents.collect(), theme)
    };
    let mut lines = vec![section_head(
        parts.count,
        parts.note,
        parts.finished.into_iter().collect(),
        theme,
    )];
    lines.extend(parts.lanes.into_iter().map(lane));
    if !parts.queued.is_empty() {
        let count = parts.queued.len().to_string();
        lines.push(section_head("Queued", &count, vec![], theme));
        lines.extend(parts.queued.into_iter().map(lane));
    }
    lines
}
