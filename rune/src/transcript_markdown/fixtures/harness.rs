#[path = "../../model.rs"]
// The production model includes the tool-row view's methods; this harness has only Markdown.
#[allow(dead_code)]
pub mod model;
#[path = "../../theme.rs"]
pub mod theme;
#[path = "../mod.rs"]
pub mod transcript_markdown;
