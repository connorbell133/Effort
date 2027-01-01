//! What a person presses or types in. The caller hands each control an element that already has
//! its key, accessible name, description and handler; the control adds the look and the
//! keyboard focus.
//!
//! Paper draws each of these at rest. Hover and keyboard focus are not in Paper: a quiet control
//! brightens to the text colour under the pointer, and focus draws the field line around it.

mod ask_button;
mod filter_field;
mod focus;
mod icon_button;
mod jump_to_latest;
mod meter;
mod note_field;
mod reply_field;
mod search_field;
mod track;
mod voice_button;
mod zone_label;

pub use ask_button::{Tone, ask_button};
pub use filter_field::filter_field;
pub use focus::focus;
pub use icon_button::icon_button;
pub use jump_to_latest::jump_to_latest;
pub use meter::meter;
pub use note_field::note_field;
pub use reply_field::reply_field;
pub use search_field::search_field;
pub use track::track;
pub use voice_button::voice_button;
pub use zone_label::zone_label;
