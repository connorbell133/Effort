//! What everything sits on: the window's backdrop, the glass pane that blurs it, and the pane
//! lifted off the window that menus and popovers are.

mod backdrop;
mod glass;
mod lifted;

pub use backdrop::backdrop;
pub use glass::glass;
pub use lifted::{EDGE, lifted};
