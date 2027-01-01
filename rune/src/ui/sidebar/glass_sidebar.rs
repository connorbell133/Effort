use rune::{El, ScrollSpec, col, el, icon, row, text};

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
    /// The button at the top that hides the sidebar.
    pub collapse: El,
    /// A glass card of its own, as tall as what it holds, for showing the sidebar alone. Off:
    /// no glass, because it sits inside the window's, and as tall as its parent.
    pub framed: bool,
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

/// The whole left sidebar, `SIDEBAR_W` wide.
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
    // Framed: a glass card as tall as what it holds. Unframed: it fills the window's glass, and
    // the tree stretches and scrolls so the footer stays at the bottom.
    let (pane, tree) = if parts.framed {
        (
            surface::glass(col(), theme)
                .self_start()
                .padding(tokens::PAD + surface::EDGE),
            col(),
        )
    } else {
        (
            col().h_full().padding(tokens::PAD),
            col().grow(1.0).min_h(0.0).scroll(ScrollSpec::default()),
        )
    };
    // The collapse icon is 16 in a 22 button, which bleeds past it on each side.
    let bleed = (tokens::ICON_BUTTON - tokens::ICON_LARGE) / 2.0;
    pane.key("sidebar")
        .role("navigation")
        .label("Efforts")
        .w(tokens::SIDEBAR_W)
        .child(
            row()
                .h(tokens::BAR_H)
                .px(tokens::PAD)
                .gap(tokens::SNUG - bleed)
                .center_y()
                .child(
                    controls::focus(parts.collapse, theme)
                        .size(tokens::ICON_BUTTON, tokens::ICON_BUTTON)
                        .center()
                        .radius(tokens::RADIUS_SMALL)
                        .hover_group()
                        .ml(-bleed)
                        .child(
                            icon(&marks::COLLAPSE_SIDEBAR, tokens::ICON_LARGE)
                                .color(theme.mark)
                                .group_color(theme.text)
                                .a11y_hidden(),
                        ),
                )
                .child(marks::wordmark(theme)),
        )
        .child(project)
        .child(controls::search_field(parts.search, "Search", theme))
        .child(tree.key("sidebar-tree").children(parts.tree))
        .child(
            col()
                .pt(tokens::INDENT)
                .gap(tokens::TIGHT + 2.0)
                .children(parts.footer),
        )
}
