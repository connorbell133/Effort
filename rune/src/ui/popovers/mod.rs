//! What else opens over the window: the usage popover, the confirm dialog and the hover card.
//! The look only, as with menus: the caller anchors and closes them.

mod confirm_dialog;
mod hover_card;
mod hover_card_fact;
mod usage_popover;
mod usage_provider;
mod usage_row;

pub use confirm_dialog::confirm_dialog;
pub use hover_card::hover_card;
pub use hover_card_fact::hover_card_fact;
pub use usage_popover::usage_popover;
pub use usage_provider::usage_provider;
pub use usage_row::usage_row;
