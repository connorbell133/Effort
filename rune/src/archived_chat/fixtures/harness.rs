//! Standalone test harness. Import the real model rather than cloning its target or chat types.
//! The application will import archived_chat directly after the dependency gates clear.

#[allow(dead_code)]
#[path = "../../model.rs"]
pub mod model;

#[path = "../mod.rs"]
pub mod archived_chat;
