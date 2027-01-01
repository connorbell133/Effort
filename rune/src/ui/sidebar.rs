//! The sidebar, laid out from the layers above: the wordmark, the project and its summary, the
//! search field, the tree, and the footer. One project at a time.

use rune::{El, ScrollSpec, col, el, row, text};

use super::controls;
use super::marks;
use super::surface;
use super::tokens::{self, Theme};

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

/// The engine needs attention: what is wrong in the failed colour, and the one thing to do.
pub fn health_line(words: &str, action: Option<(El, &str)>, theme: &Theme) -> El {
    row()
        .role("alert")
        .label(words.to_owned())
        .min_h(tokens::HEALTH_H)
        .px(tokens::PAD)
        .gap(tokens::GAP)
        .center_y()
        .radius(tokens::RADIUS_CARD)
        .fill(theme.raised)
        .child(
            text(words.to_owned())
                .font(tokens::MENU_MEDIUM)
                .color(theme.failed)
                .grow(1.0)
                .min_w(0.0)
                .a11y_hidden(),
        )
        .children(action.map(|(button, word)| {
            controls::focus(button, theme)
                .radius(tokens::RADIUS_SMALL)
                .child(
                    text(word.to_owned())
                        .font(tokens::MENU_MEDIUM)
                        .color(theme.text)
                        .a11y_hidden(),
                )
        }))
}

/// The setup guide, while it has steps left: how many are done, over a thin bar.
pub fn setup_guide(button: El, done: usize, total: usize, theme: &Theme) -> El {
    let share = if total == 0 {
        0.0
    } else {
        done as f32 / total as f32
    };
    controls::focus(button, theme)
        .w_full()
        .px(tokens::PAD)
        .py(tokens::SNUG)
        .gap(tokens::GAP)
        .radius(tokens::RADIUS_CARD)
        .fill(theme.raised)
        .hover_fill(theme.active)
        .child(
            row()
                .gap(tokens::GAP)
                .center_y()
                .child(
                    text("Setup guide")
                        .font(tokens::MENU_MEDIUM)
                        .color(theme.text)
                        .grow(1.0)
                        .a11y_hidden(),
                )
                .child(
                    text(format!("{done} of {total}"))
                        .font(tokens::FACT)
                        .color(theme.quiet)
                        .a11y_hidden(),
                ),
        )
        .child(controls::track(share, 2.0, theme.line, theme.text).w_full())
}

/// The last line: a link to the project's page at the left, settings at the right.
pub fn footer_bar(project: Option<El>, settings: El, theme: &Theme) -> El {
    row()
        .h(tokens::BAR_H)
        .px(tokens::PAD)
        .gap(tokens::GAP)
        .center_y()
        .child(row().grow(1.0).min_w(0.0).children(project.map(|button| {
            controls::focus(button, theme)
                .gap(tokens::GAP)
                .center_y()
                .radius(tokens::RADIUS_SMALL)
                .hover_group()
                .child(marks::glyph(&marks::PROJECT, theme))
                .child(
                    text("Project")
                        .font(tokens::MENU)
                        .color(theme.quiet)
                        .group_color(theme.text)
                        .a11y_hidden(),
                )
        })))
        .child(
            controls::icon_button(settings, &marks::SETTINGS, false, theme)
                .mr(-tokens::ICON_BUTTON_BLEED),
        )
}
