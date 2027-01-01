//! Every icon a component draws, as 24-unit outlines at the stroke its drawing gives it.

use rune::{El, Icon, el, icon};

use crate::ui::tokens::{self, Theme};

/// A 24-unit outline icon with the stroke width its drawing gives it.
macro_rules! stroked {
    ($name:ident, $id:literal, $width:literal, $body:literal) => {
        pub static $name: Icon = Icon {
            name: $id,
            view: 24.0,
            body: concat!(
                r#"<g fill="none" stroke="currentColor" stroke-width=""#,
                $width,
                r#"" stroke-linecap="round" stroke-linejoin="round">"#,
                $body,
                "</g>"
            ),
        };
    };
}

/// A 24-unit outline icon at the stroke most 14-point marks use.
macro_rules! outline {
    ($name:ident, $id:literal, $body:literal) => {
        stroked!($name, $id, "2.2", $body);
    };
}

// The chat's icons. An activity row's are drawn at 14 with a thinner stroke; the chevrons and
// arrows drawn at 12 are heavier so they hold at that size.
stroked!(
    PROMPT,
    "ui-prompt",
    "2",
    r#"<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>"#
);
stroked!(
    READ,
    "ui-read",
    "2",
    r#"<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>"#
);
stroked!(
    IMAGE,
    "ui-image",
    "2",
    r#"<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>"#
);
stroked!(
    EDIT,
    "ui-edit",
    "2",
    r#"<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.4 2.6a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4Z"/>"#
);
stroked!(
    FIND,
    "ui-find",
    "2",
    r#"<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>"#
);
stroked!(DONE, "ui-done", "2", r#"<path d="M20 6 9 17l-5-5"/>"#);
stroked!(
    BRIEF,
    "ui-brief",
    "2",
    r#"<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M9 13h6"/><path d="M9 17h4"/>"#
);
stroked!(
    COPY,
    "ui-copy",
    "2",
    r#"<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>"#
);
stroked!(
    ATTACH,
    "ui-attach",
    "2",
    r#"<path d="M12 5v14"/><path d="M5 12h14"/>"#
);
stroked!(
    CHECK,
    "ui-check",
    "2",
    r#"<path d="m5 12.5 4.5 4.5L19 7.5"/>"#
);
stroked!(
    PANEL_RIGHT,
    "ui-panel-right",
    "2",
    r#"<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/>"#
);
stroked!(
    COLLAPSE_PANEL,
    "ui-collapse-panel",
    "2",
    r#"<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M15 4v16"/>"#
);
stroked!(
    COLLAPSE_SIDEBAR,
    "ui-collapse-sidebar",
    "2",
    r#"<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/>"#
);
// The usage ring: a track, and an arc over it for how much of a limit is used. Paper draws two
// arcs, one for a limit with room and one for a limit that is low.
stroked!(
    USAGE_TRACK,
    "ui-usage-track",
    "3",
    r#"<circle cx="12" cy="12" r="8.5"/>"#
);
stroked!(
    USAGE_ARC,
    "ui-usage-arc",
    "3",
    r#"<path d="M12 3.5a8.5 8.5 0 0 1 6.9 13.5"/>"#
);
stroked!(
    USAGE_ARC_LOW,
    "ui-usage-arc-low",
    "3",
    r#"<path d="M12 3.5a8.5 8.5 0 1 1-7.6 4.7"/>"#
);
stroked!(
    SMALL_CHEVRON_DOWN,
    "ui-small-chevron-down",
    "2.4",
    r#"<path d="m6 9 6 6 6-6"/>"#
);
stroked!(
    SMALL_CHEVRON_RIGHT,
    "ui-small-chevron-right",
    "2.4",
    r#"<path d="m9 18 6-6-6-6"/>"#
);
stroked!(
    SMALL_CHEVRON_LEFT,
    "ui-small-chevron-left",
    "2.4",
    r#"<path d="m15 18-6-6 6-6"/>"#
);
stroked!(
    ARROW_DOWN,
    "ui-arrow-down",
    "2.4",
    r#"<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>"#
);
stroked!(
    SEND,
    "ui-send",
    "2.4",
    r#"<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>"#
);
outline!(
    REMOVE,
    "ui-remove",
    r#"<path d="M18 6 6 18"/><path d="m6 6 12 12"/>"#
);
outline!(
    TICKET,
    "ui-ticket",
    r#"<path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M13 9v6"/>"#
);
/// An activity row's "thinking": three small dots.
pub static THINKING: Icon = Icon {
    name: "ui-thinking",
    view: 24.0,
    body: r#"<g fill="currentColor"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></g>"#,
};

outline!(
    SEARCH,
    "ui-search",
    r#"<path d="M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z"/><path d="M20 20l-3.5-3.5"/>"#
);
// Three lines that shorten toward the bottom.
outline!(
    FILTER,
    "ui-filter",
    r#"<path d="M4 7h16"/><path d="M7 12h10"/><path d="M10 17h4"/>"#
);
outline!(ADD, "ui-add", r#"<path d="M12 5v14"/><path d="M5 12h14"/>"#);
outline!(
    CHEVRON_DOWN,
    "ui-chevron-down",
    r#"<path d="M6 9l6 6 6-6"/>"#
);
outline!(
    CHEVRON_RIGHT,
    "ui-chevron-right",
    r#"<path d="M9 6l6 6-6 6"/>"#
);
outline!(
    TERMINAL,
    "ui-terminal",
    r#"<path d="M5 7l5 5-5 5"/><path d="M13 17h6"/>"#
);
outline!(
    MIC,
    "ui-mic",
    r#"<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/>"#
);
// The microphone while it records: the same mark with its capsule filled.
outline!(
    MIC_ON,
    "ui-mic-on",
    r#"<path fill="currentColor" d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/>"#
);
outline!(
    PROJECT,
    "ui-project",
    r#"<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>"#
);
stroked!(
    SETTINGS,
    "ui-settings",
    "2",
    r#"<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>"#
);
outline!(
    PULL_REQUEST,
    "ui-pull-request",
    r#"<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><path d="M6 9v12"/>"#
);
outline!(
    PULL_REQUEST_MERGED,
    "ui-pull-request-merged",
    r#"<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 9a9 9 0 0 0 9 9"/><path d="M6 9v12"/>"#
);

/// The three dots that open a row's menu.
pub static MORE: Icon = Icon {
    name: "ui-more",
    view: 24.0,
    body: r#"<g fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></g>"#,
};

/// An icon at the size every mark has, in the resting mark colour.
pub fn glyph(icon_: &'static Icon, theme: &Theme) -> El {
    icon(icon_, tokens::MARK).color(theme.mark).a11y_hidden()
}

/// A slot the width of a mark with nothing in it, so a row's marks stay in their columns.
pub fn empty_mark() -> El {
    el().size(tokens::MARK, tokens::MARK).a11y_hidden()
}
