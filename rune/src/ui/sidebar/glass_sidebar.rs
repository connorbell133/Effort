use rune::{El, ScrollSpec, col, el, row, text};

use crate::ui::controls;
use crate::ui::marks;
use crate::ui::surface;
use crate::ui::tokens::{self, Theme};

/// What the sidebar shows above and below its tree.
pub struct Sidebar<'a> {
    /// The open project's name.
    pub project: &'a str,
    /// The button around the project's name, which opens the list of projects.
    pub project_button: El,
    /// Whether another project has something that needs you: an amber dot by the name.
    pub elsewhere: bool,
    /// What in this project needs you, such as "4 need you · 1 failed".
    pub summary: Option<&'a str>,
    /// The search text input, keyed and bound to its text.
    pub search: El,
    /// The tree: the Team lead's group, the Efforts label, then each effort's group.
    pub tree: Vec<El>,
    /// From the top: a health line when the engine needs attention, the setup guide while it
    /// has steps left, then the footer bar.
    pub footer: Vec<El>,
}

/// The sidebar as one glass pane, `SIDEBAR_W` wide and as tall as its parent.
pub fn sidebar(parts: Sidebar, theme: &Theme) -> El {
    let mut name = row()
        .gap(tokens::TIGHT + 2.0)
        .center_y()
        .child(
            text(parts.project.to_owned())
                .font(tokens::TITLE)
                .color(theme.text)
                .shrink()
                .truncate()
                .a11y_hidden(),
        )
        .child(marks::glyph(&marks::CHEVRON_DOWN, theme));
    if parts.elsewhere {
        name = name.child(
            el().size(tokens::TIGHT + 2.0, tokens::TIGHT + 2.0)
                .radius(tokens::RADIUS_SMALL)
                .fill(theme.needs_you)
                .role("img")
                .label("Another project needs you"),
        );
    }
    let mut project = col()
        .px(tokens::PAD)
        .pt(tokens::SNUG)
        .pb(tokens::PAD)
        .gap(2.0)
        .child(
            controls::focus(parts.project_button, theme)
                .self_start()
                .max_w_full()
                .radius(tokens::RADIUS_SMALL)
                .child(name),
        );
    if let Some(summary) = parts.summary {
        project = project.child(
            text(summary.to_owned())
                .font(tokens::MENU)
                .color(theme.quiet),
        );
    }
    surface::glass(col(), theme)
        .key("sidebar")
        .role("navigation")
        .label("Efforts")
        .w(tokens::SIDEBAR_W)
        .h_full()
        .padding(tokens::PAD)
        .child(
            row()
                .h(tokens::BAR_H)
                .px(tokens::PAD)
                .center_y()
                .child(marks::wordmark(theme)),
        )
        .child(project)
        .child(controls::search_field(parts.search, "Search", theme))
        .child(
            col()
                .key("sidebar-tree")
                .grow(1.0)
                .min_h(0.0)
                .scroll(ScrollSpec::default())
                .children(parts.tree),
        )
        .child(
            col()
                .pt(tokens::INDENT)
                .gap(tokens::TIGHT + 2.0)
                .children(parts.footer),
        )
}
