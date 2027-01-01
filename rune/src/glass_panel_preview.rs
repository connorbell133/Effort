//! The redesign's right panel on sample data (`--scene glass-panel-burst-changes` and its
//! siblings): each tab as Paper's States page draws it, so a tab can be put beside its drawing.
//! Nothing here is connected: a press does nothing. This file is scaffolding and goes when the
//! real panel is rebuilt from `ui/panel/tabs`.

use rune::{Cx, El, Tx, col, el, row};

use crate::Shell;
use crate::ui::panel::tabs::{self, ChangedFile, Changes};
use crate::ui::panel::{self, Change, ChangesSummary, FileChange, FileRow, Tab};
use crate::ui::surface;
use crate::ui::tokens::{self, Theme};

/// Which of Paper's panel drawings the preview shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scene {
    /// "Panel · Changes".
    BurstChanges,
    /// "Panel · other states", "Changes with a filter that matches nothing".
    BurstChangesNoMatch,
}

/// A sample button: everything a control needs, and a press that does nothing.
fn button(key: &str, name: &str) -> El {
    row()
        .key(format!("glass-panel-{key}"))
        .role("button")
        .label(name.to_owned())
        .description("Not connected in this preview.")
        .on_press(|_: &mut Shell, _: &mut Tx| {})
}

/// A burst's tab strip: Details, Changes with its count, and the button that closes the panel.
fn burst_tabs(names: &[(&'static str, &'static str)], open: &str, theme: &Theme) -> El {
    let list = names.iter().map(|&(label, count)| Tab {
        button: button(&format!("tab-{label}"), label),
        label,
        count,
        open: label == open,
    });
    panel::panel_tabs(
        list.collect(),
        Some(button("collapse", "Close the panel")),
        theme,
    )
}

fn file<'a>(
    name: &'a str,
    folder: &'a str,
    added: Option<&'a str>,
    removed: Option<&'a str>,
    change: FileChange,
    lines: Vec<(&'a str, Change, &'a str)>,
) -> ChangedFile<'a> {
    ChangedFile {
        row: FileRow {
            name,
            folder,
            added,
            removed,
            open: !lines.is_empty(),
            change,
        },
        button: button(&format!("file-{name}"), name),
        lines,
    }
}

fn burst_changes(theme: &Theme) -> Vec<El> {
    let files = vec![
        file(
            "CartSummary.tsx",
            "src/checkout",
            Some("96"),
            Some("31"),
            FileChange::Edited,
            vec![
                ("41", Change::Same, "  const items = useCart();"),
                ("42", Change::Removed, "  const total = sum(items);"),
                ("42", Change::Added, "  const totals = useTotals(items);"),
                ("43", Change::Added, "  const { tax, shipping } = totals;"),
                ("44", Change::Same, " "),
                ("45", Change::Same, "  return ("),
                ("46", Change::Removed, "    <Total value={total} />"),
                ("46", Change::Added, "    <Totals {...totals} />"),
            ],
        ),
        file(
            "totals.ts",
            "src/checkout",
            Some("58"),
            None,
            FileChange::New,
            vec![],
        ),
        file(
            "totals.test.ts",
            "src/checkout",
            Some("28"),
            None,
            FileChange::New,
            vec![],
        ),
        file(
            "OldSummary.tsx",
            "src/checkout/legacy",
            None,
            Some("6"),
            FileChange::Deleted,
            vec![],
        ),
    ];
    tabs::changes(
        Changes {
            summary: ChangesSummary {
                files: "4 files",
                added: Some("+182"),
                removed: Some("−37"),
                compared: Some("cart-summary, since it branched from main"),
                filtered: false,
                divider: true,
            },
            filter: button("filter", "Filter files"),
            more: Some((button("more", "More view options"), false)),
            files,
            message: None,
        },
        theme,
    )
}

fn burst_changes_no_match(theme: &Theme) -> Vec<El> {
    tabs::changes(
        Changes {
            summary: ChangesSummary {
                files: "0 of 4 files",
                added: None,
                removed: None,
                compared: None,
                filtered: true,
                divider: false,
            },
            filter: button("filter", "Filter files"),
            more: None,
            files: vec![],
            message: Some(panel::panel_message(
                "No changed file matches “README”",
                "The filter looks at file names and folders.",
                Some((button("clear-filter", "Clear filter"), "Clear filter")),
                theme,
            )),
        },
        theme,
    )
}

pub fn view(scene: Scene, cx: &mut Cx<Shell>) -> El {
    let theme = Theme::glass();
    let (width, height) = cx.window_size();
    const CHANGES: [(&str, &str); 2] = [("Details", ""), ("Changes", "4")];
    let (strip, lines) = match scene {
        Scene::BurstChanges => (
            burst_tabs(&CHANGES, "Changes", &theme),
            burst_changes(&theme),
        ),
        Scene::BurstChangesNoMatch => (
            burst_tabs(&CHANGES, "Changes", &theme),
            burst_changes_no_match(&theme),
        ),
    };
    let lines = std::iter::once(strip).chain(lines).collect();
    el().key("glass-panel-preview")
        .w_full()
        .h_full()
        .child(surface::backdrop(&theme, [width, height]))
        .child(
            col()
                .w_full()
                .h_full()
                .padding(tokens::PAD)
                .items_start()
                .child(panel::glass_panel(true, lines, &theme).key("glass-panel")),
        )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::glass_preview::Preview;
    use crate::tests::{rect, window_sized};

    /// Each drawing's panel is as wide and as tall as Paper draws it.
    #[test]
    fn each_panel_is_the_size_paper_draws_it() {
        for (scene, height) in [
            (Scene::BurstChanges, 427.0),
            (Scene::BurstChangesNoMatch, 210.0),
        ] {
            let mut rt = window_sized((404.0, 700.0));
            rt.update(|s, _| s.glass = Some(Preview::panel(scene)));
            rt.frame(0.0);
            let panel = rect(&rt, "glass-panel");
            assert_eq!(panel[2], 380.0, "{scene:?}");
            // The test window draws at scale 1, where a row that lines texts up by their
            // baselines rounds up to half a point taller than at scale 2, which the pictures
            // are compared at. A missing or extra line is 18 or more.
            let off = panel[3] - height;
            assert!((0.0..=3.0).contains(&off), "{scene:?} is {off} taller");
        }
    }
}
