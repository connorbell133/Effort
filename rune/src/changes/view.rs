//! `ChangesSurface.tsx` drawn to its classes, with source-backed paint for recorded patch rows.
//! Every ID is the host, session and worker, plus the file's path.

use std::rc::Rc;

use rune::tok::{Family, TextStyle};
use rune::{El, GrowthSpec, Icon, Key, Mods, Span, TextEdit, Tx, col, icon, row, text, text_input};

use super::patch_ink::{LineInk, Patch, Row, Side, What};
use super::{Changes, Diff, File, Hunk, Kind, Line, Source, Status, hunks, split_rows};
use crate::Shell;
use crate::model::{Target, item_key};
use crate::theme::{self, Palette, XS};

const XXS: TextStyle = TextStyle::new(11.0, 400.0).lh(16.0);
const LINE_H: f32 = 17.0;
const SKIPPED_H: f32 = 28.0;
const NUMBER_W: f32 = 36.0;
const MARK_W: f32 = 14.0;
pub(super) const CODE: TextStyle = TextStyle::new(11.0, 400.0).lh(LINE_H).family(Family::Mono);

/// The tab's surface for the open worker.
pub fn surface(s: &Shell, target: &Target, p: &Palette) -> El {
    if s.nav.away(&target.host) {
        // A diff names files a person may act on, so none is shown for a host that is away.
        let line = format!("Changes are read again when host {} is back.", target.host);
        return col().child(centered(target.key("inspector-away"), &line, p));
    }
    let changes = &s.changes;
    let worker = s.nav.worker(target).map_or("", |w| w.name.as_str());
    let to = format!("{worker} in {} on host {}", target.session, target.host);
    let (diff, error) = changes.of(target);
    let root = col().key(target.key("changes"));
    let Some(diff) = diff else {
        let line = match error {
            Some("block_unavailable") => format!(
                "Could not read the changes: no block {} in {}",
                target.worker.as_deref().unwrap_or(""),
                target.session
            ),
            Some(code) => format!("Could not read the changes: {code}"),
            None => "Reading changes…".into(),
        };
        return root.child(centered(target.key("changes-state"), &line, p));
    };
    if diff.source.is_none() && diff.jj.is_none() {
        let line = diff.note.as_deref().unwrap_or("Nothing to show.");
        return root.child(centered(target.key("changes-state"), line, p));
    }
    let files = changes.files(diff);
    let mut root = root
        .child(source_row(s, diff, target, &to, p))
        .child(toolbar(changes, diff, &files, target, &to, p));
    if changes.filter_shown() {
        root = root.child(
            row()
                .key(target.key("changes-filter"))
                .px(8.0)
                .py(6.0)
                .gap(6.0)
                .border_sides([0.0, 0.0, 1.0, 0.0], p.border.alpha(0.6))
                .child(filter_input(
                    &changes.filter.include,
                    target.key("changes-include"),
                    "Files to include",
                    format!("Shows only the matching files of {to}."),
                    |s| &mut s.changes.filter.include,
                    p,
                ))
                .child(filter_input(
                    &changes.filter.exclude,
                    target.key("changes-exclude"),
                    "Files to exclude",
                    format!("Hides the matching files of {to}."),
                    |s| &mut s.changes.filter.exclude,
                    p,
                )),
        );
    }
    let jj = diff.source == Some(Source::Jj);
    if let (Some(_), Some(note)) = (diff.source, &diff.note)
        && (!jj || !diff.files.is_empty())
    {
        root = root.child(note_row(target.key("changes-note"), note, p));
    }
    if files.is_empty() {
        let line = if !diff.files.is_empty() {
            "No file matches the filter."
        } else if diff.source.is_none() || jj {
            diff.note.as_deref().unwrap_or("")
        } else {
            "No changes."
        };
        return root.child(centered(target.key("changes-state"), line, p));
    }
    for file in files {
        root = root.child(file_section(s, file, target, &to, p));
    }
    root.pb(16.0)
}

fn centered(key: String, line: &str, p: &Palette) -> El {
    col().px(20.0).py(48.0).center().child(
        text(line.to_owned())
            .key(key)
            .role("status")
            .font(XS)
            .color(p.muted.alpha(0.7))
            .wrap(),
    )
}

fn note_row(key: String, note: &str, p: &Palette) -> El {
    col()
        .px(12.0)
        .py(6.0)
        .fill(p.muted_surface)
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border.alpha(0.7))
        .child(
            text(note.to_owned())
                .key(key)
                .font(XXS)
                .color(p.muted)
                .wrap(),
        )
}

/// A control of the tab: a button with a name, help and a state.
fn control(key: String, label: &str, help: String, p: &Palette) -> El {
    row()
        .key(key)
        .role("button")
        .label(label.to_owned())
        .description(help)
        .help(label.to_owned())
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .shrink_by(0.0)
        .center()
        .radius(6.0)
}

/// One item of a segmented `ToggleGroup`.
fn segment(key: String, label: &str, help: String, on: bool, p: &Palette) -> El {
    let el = control(key, label, help, p).checked(on).h(24.0).px(9.0);
    if on {
        el.fill(p.bg)
    } else {
        el.hover_fill(p.accent)
    }
}

fn segmented(key: String, label: &str, help: String, p: &Palette) -> El {
    row()
        .key(key)
        .role("group")
        .label(label.to_owned())
        .description(help)
        .shrink_by(0.0)
        .gap(2.0)
        .padding(2.0)
        .radius(8.0)
        .fill(p.input.alpha(p.input.a * 0.4))
}

fn source_row(s: &Shell, diff: &Diff, target: &Target, to: &str, p: &Palette) -> El {
    let mut el = row()
        .key(target.key("changes-source"))
        .min_h(32.0)
        .px(12.0)
        .py(4.0)
        .gap(8.0)
        .center_y()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border.alpha(0.6));
    let muted = |key: &str, line: String| {
        text(line)
            .key(target.key(key))
            .font(XXS)
            .color(p.muted)
            .wrap()
    };
    let recorded = diff.source == Some(Source::Jj);
    if diff.source == Some(Source::Pr) {
        let url = diff.base.clone().unwrap_or_default();
        let number = url.rsplit('/').next().unwrap_or("").to_owned();
        let mut link = text(format!("PR #{number}"))
            .key(target.key("changes-pr"))
            .role("link")
            .label(format!("PR #{number}"))
            .description(format!("Opens the pull request of {to} in the browser."))
            .font(XXS)
            .color(p.muted)
            .focusable(true)
            .focus_ring(2.0, -2.0, p.ring);
        // Only a web address leaves the app.
        if url.starts_with("https://") {
            link = link
                .press_on_return()
                .on_press(move |_: &mut Shell, tx: &mut Tx| {
                    let _ = tx.open_url_redacted(&url);
                });
        } else {
            link = link.aria_disabled(true).description(format!(
                "The pull request for {to} has no HTTPS address to open."
            ));
        }
        return el.child(link);
    }
    let jj = diff.jj.as_ref();
    if jj.is_some_and(|jj| jj.enabled && jj.colocated) {
        el = el.child(
            segmented(
                target.key("changes-comparison-source"),
                "Comparison source",
                format!("Choose live files or the recorded Jujutsu change for {to}."),
                p,
            )
            .child(
                segment(
                    target.key("changes-source-live"),
                    "Live files",
                    format!("Compares the files now on disk for {to}."),
                    !recorded,
                    p,
                )
                .on_press(|s: &mut Shell, _: &mut Tx| s.changes.set_recorded(false))
                .child(text("Live files").font(XS).color(p.fg)),
            )
            .child(
                segment(
                    target.key("changes-source-recorded"),
                    "Recorded @",
                    format!("Compares the change jj last recorded for {to}."),
                    recorded,
                    p,
                )
                .on_press(|s: &mut Shell, _: &mut Tx| s.changes.set_recorded(true))
                .child(text("Recorded @").font(XS).color(p.fg)),
            ),
        );
    } else if jj.is_some_and(|jj| jj.enabled) && !recorded {
        el = el.child(
            control(
                target.key("changes-read-recorded"),
                "Read recorded @",
                format!("Compares the change jj last recorded for {to}."),
                p,
            )
            .on_press(|s: &mut Shell, _: &mut Tx| s.changes.set_recorded(true))
            .child(text("Read recorded @").font(XXS).color(p.fg)),
        );
    } else {
        let name = if diff.source == Some(Source::Checkout) {
            "Live files"
        } else if recorded {
            "Recorded @"
        } else {
            "Jujutsu workspace"
        };
        el = el.child(
            text(name)
                .key(target.key("changes-source-name"))
                .font(TextStyle::new(11.0, 700.0).lh(16.0))
                .color(p.muted),
        );
    }
    if recorded {
        el = el.child(muted("changes-comparison", "@ against its parents".into()));
    }
    if diff.source == Some(Source::Checkout) {
        let against = match (&diff.comparison, &diff.base) {
            (Some(comparison), _) => format!("Against {comparison}"),
            (None, Some(base)) => format!("Against merge-base with {base}"),
            (None, None) => String::new(),
        };
        let branch = diff
            .branch
            .as_ref()
            .map_or(String::new(), |branch| format!("{branch} · "));
        el = el.child(
            muted("changes-comparison", format!("{branch}{against}"))
                .grow(1.0)
                .min_w(0.0),
        );
    }
    if jj.is_some_and(|jj| !jj.enabled) {
        let project = s.jj_setup_project(target);
        let label = "Jujutsu setup";
        let link = text(label)
            .key(target.key("changes-jj-setup"))
            .role("link")
            .label(label)
            .font(XXS)
            .color(p.muted)
            .spans(vec![Span::new(0, label.len()).underline(p.muted)])
            .focus_ring(2.0, -2.0, p.ring);
        el = el.child(if let Some(project) = project {
            let recipient = target.clone();
            link.description(format!(
                "Open the project dashboard for {to} to review Jujutsu setup."
            ))
                .focusable(true)
                .press_on_return()
                .on_press(move |s: &mut Shell, tx: &mut Tx| s.open_jj_setup(&recipient, &project, tx))
        } else {
            link.description(format!("Jujutsu setup is unavailable because the current project for {to} could not be verified."))
                .aria_disabled(true)
        });
    }
    el
}

/// `DiffStatLabel`.
fn stat(additions: u64, deletions: u64, key: String, font: TextStyle, p: &Palette) -> El {
    let n = |v: u64| {
        if v < 1000 {
            v.to_string()
        } else {
            format!("{}k", (v as f64 / 100.0).round() / 10.0)
        }
    };
    let mono = font.family(Family::Mono);
    row()
        .key(key)
        .role("group")
        .label(format!("{additions} additions, {deletions} deletions"))
        .shrink_by(0.0)
        .gap(4.0)
        .child(text(format!("+{}", n(additions))).font(mono).color(p.info))
        .child(
            text(format!("-{}", n(deletions)))
                .font(mono)
                .color(p.error_fg),
        )
}

fn toolbar(
    changes: &Changes,
    diff: &Diff,
    files: &[&File],
    target: &Target,
    to: &str,
    p: &Palette,
) -> El {
    let total = diff.files.len();
    let count = format!(
        "{} {}",
        if files.len() == total {
            total.to_string()
        } else {
            format!("{} of {total}", files.len())
        },
        if total == 1 { "file" } else { "files" }
    );
    let (added, removed) = files
        .iter()
        .fold((0, 0), |(a, d), f| (a + f.additions, d + f.deletions));
    let all_open = !files.is_empty() && files.iter().all(|f| changes.open.contains(&f.path));
    let filtered = files.len() != total;
    let tool = |key: String, label: &str, help: String, on: bool, glyph: &'static Icon| {
        let el = control(key, label, help, p)
            .checked(on)
            .size(28.0, 28.0)
            .child(icon(glyph, 14.0).color(p.fg));
        if on {
            el.fill(p.accent)
        } else {
            el.hover_fill(p.accent)
        }
    };
    let all_label = if all_open {
        "Collapse all files"
    } else {
        "Expand all files"
    };
    let paths: Vec<String> = files.iter().map(|f| f.path.clone()).collect();
    let mut expand = tool(
        target.key("changes-expand-all"),
        all_label,
        format!("{all_label} of {to}."),
        all_open,
        if all_open {
            &theme::CHEVRONS_DOWN_UP
        } else {
            &theme::CHEVRONS_UP_DOWN
        },
    );
    expand = if paths.is_empty() {
        let reason = if total == 0 {
            format!("No changed files to expand for {to}.")
        } else {
            format!("No files match the current filter for {to}.")
        };
        expand.aria_disabled(true).description(reason)
    } else {
        expand.on_press(move |s: &mut Shell, _: &mut Tx| {
            s.changes.open = if all_open {
                Default::default()
            } else {
                paths.iter().cloned().collect()
            };
        })
    };
    let filter_label = if changes.filter_shown() {
        "Hide the file filter"
    } else {
        "Filter files"
    };
    let wrap_label = if changes.wrap {
        "Disable line wrapping"
    } else {
        "Enable line wrapping"
    };
    let layout = |key: &str, label: &str, split: bool, glyph: &'static Icon| {
        segment(
            target.key(key),
            label,
            format!("{label} for {to}."),
            changes.split == split,
            p,
        )
        .on_press(move |s: &mut Shell, _: &mut Tx| s.changes.split = split)
        .child(icon(glyph, 14.0).color(p.fg))
    };
    row()
        .key(target.key("changes-toolbar"))
        .min_h(32.0)
        .px(8.0)
        .gap(4.0)
        .center_y()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border.alpha(0.6))
        .child(
            text(count)
                .key(target.key("changes-count"))
                .font(XS.features("'tnum' 1"))
                .color(p.muted),
        )
        .child(stat(added, removed, target.key("changes-total"), XS, p).mr(4.0))
        .child(expand)
        .child(
            tool(
                target.key("changes-filter-toggle"),
                filter_label,
                format!("{filter_label} of {to}."),
                changes.filter_shown(),
                &theme::LIST_FILTER,
            )
            .on_press(|s: &mut Shell, _: &mut Tx| s.changes.toggle_filter())
            // A filter that hides something stays marked while its inputs are closed.
            .children(
                filtered.then(|| row().size(5.0, 5.0).radius(2.5).fill(p.info).a11y_hidden()),
            ),
        )
        .child(
            segmented(
                target.key("changes-layout"),
                "Diff layout",
                format!("Choose unified or split changes for {to}."),
                p,
            )
            .child(layout(
                "changes-layout-unified",
                "Unified diff view",
                false,
                &theme::ROWS_3,
            ))
            .child(layout(
                "changes-layout-split",
                "Split diff view",
                true,
                &theme::COLUMNS_2,
            )),
        )
        .child(
            tool(
                target.key("changes-wrap"),
                wrap_label,
                format!("{wrap_label} for {to}."),
                changes.wrap,
                &theme::TEXT_WRAP,
            )
            .on_press(|s: &mut Shell, _: &mut Tx| s.changes.wrap = !s.changes.wrap),
        )
}

fn filter_input(
    edit: &TextEdit,
    key: String,
    label: &'static str,
    help: String,
    field: fn(&mut Shell) -> &mut TextEdit,
    p: &Palette,
) -> El {
    text_input(edit, XXS.family(Family::Mono))
        .single_line()
        .key(key)
        .label(label)
        .description(format!(
            "{help} Comma-separated, text or globs (*.ts, src/**, *.{{md,py}}). This filter applies across workers."
        ))
        .placeholder(label, p.muted.alpha(0.7))
        .placeholder_font(XXS)
        .focus_ring(1.0, -1.0, p.ring)
        .on_edit(field)
        .on_input_change(|s: &mut Shell, _: &mut Tx| s.changes.filter.save())
        .grow(1.0)
        .min_w(0.0)
        .h(28.0)
        .px(8.0)
        .py(6.0)
        .radius(6.0)
        .border(1.0, p.border.alpha(0.7))
        .color(p.fg)
}

fn file_section(s: &Shell, file: &File, target: &Target, to: &str, p: &Palette) -> El {
    let changes = &s.changes;
    let open = changes.open.contains(&file.path);
    let path = file.path.clone();
    let (folder, name) = match file.path.rsplit_once('/') {
        Some((folder, name)) => (Some(folder), name),
        None => (None, file.path.as_str()),
    };
    let (word, glyph, tone) = match file.status {
        Status::Added => ("added", &theme::FILE_PLUS, p.info),
        Status::Deleted => ("deleted", &theme::FILE_MINUS, p.error_fg),
        Status::Modified => ("modified", &theme::FILE_PEN, p.muted),
        Status::Renamed => ("renamed", &theme::FILE_SYMLINK, p.muted),
    };
    let moved = file
        .old_path
        .as_ref()
        .map_or(String::new(), |old| format!(" from {old}"));
    let counts = if file.binary {
        "binary".to_owned()
    } else {
        format!("{} additions, {} deletions", file.additions, file.deletions)
    };
    let filename = text(name.to_owned())
        .key(item_key("changes-filename", target, &file.path))
        .font(TextStyle::new(13.0, 400.0).lh(16.0))
        .color(p.fg)
        .truncate();
    let filename = if file.status == Status::Deleted {
        filename.strike(0, name.len(), Some(p.muted.alpha(0.6)))
    } else {
        filename
    };
    let mut names = row()
        .grow(1.0)
        .min_w(0.0)
        .gap(6.0)
        .center_y()
        .child(filename);
    if let Some(folder) = folder {
        names = names.child(text(folder.to_owned()).font(XXS).color(p.muted).truncate());
    }
    let mut header = row()
        .key(item_key("changes-file", target, &file.path))
        .role("button")
        .label(file.path.clone())
        .description(format!(
            "{word}{moved}, {counts}. {} this file's changes for {to}.",
            if open { "Hides" } else { "Shows" }
        ))
        .help(
            file.old_path
                .as_ref()
                .map_or(file.path.clone(), |old| format!("{old} → {}", file.path)),
        )
        .expanded(open)
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .hover_fill(p.accent)
        .on_press(move |s: &mut Shell, _: &mut Tx| {
            if !s.changes.open.remove(&path) {
                s.changes.open.insert(path.clone());
            }
        })
        .h(32.0)
        .pl(8.0)
        .pr(12.0)
        .gap(8.0)
        .center_y()
        .child(
            icon(
                if open {
                    &theme::CHEVRON_DOWN
                } else {
                    &theme::CHEVRON_RIGHT
                },
                14.0,
            )
            .color(p.muted),
        )
        .child(icon(glyph, 14.0).color(tone))
        .child(names);
    header = header.child(if file.binary {
        text("binary").font(XXS).color(p.muted)
    } else {
        stat(
            file.additions,
            file.deletions,
            item_key("changes-stat", target, &file.path),
            XS,
            p,
        )
    });
    let section = col()
        .key(item_key("changes-section", target, &file.path))
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border.alpha(0.5))
        .child(header);
    if !open {
        return section;
    }
    section.child(patch(s, file, target, p))
}

fn patch(s: &Shell, file: &File, target: &Target, p: &Palette) -> El {
    let changes = &s.changes;
    let mut body = col()
        .key(item_key("changes-patch", target, &file.path))
        .role("group")
        .label(format!("Changes in {}", file.path));
    if file.patch.is_empty() {
        let line = if file.binary {
            "Binary file."
        } else if file.truncated {
            "Too large to show here."
        } else {
            "No content changes."
        };
        return body.child(
            text(line)
                .key(item_key("changes-empty-patch", target, &file.path))
                .font(XS)
                .color(p.muted.alpha(0.7))
                .px(12.0)
                .py(8.0),
        );
    }
    if file.truncated {
        body = body.child(note_row(
            item_key("changes-truncated", target, &file.path),
            "This file is too large to show in full. Counts include all changes.",
            p,
        ));
    }
    let patch = changes.ink.paint(s, file, p.dark);
    let base = item_key("diff-line", target, &file.path);
    // Every line the engine sent can be scrolled to: it bounds a file to 3,000 lines of whole
    // hunks (`blockDiffPatch.ts`) and says `truncated` past that.
    if changes.split {
        // A malformed or partial status must never hide actual recorded source lines.
        let has = |side: Side| {
            patch.rows[side as usize]
                .iter()
                .any(|row| matches!(row.what, What::Line(_)))
        };
        let old_side = file.status != Status::Added || has(Side::Old);
        let new_side = file.status != Status::Deleted || has(Side::New);
        let columns = [(Side::Old, old_side), (Side::New, new_side)]
            .into_iter()
            .filter(|(_, present)| *present)
            .map(|(side, _)| {
                let content = column(side, &base, file, &patch, changes.wrap, p);
                let side = side.id();
                if changes.wrap {
                    content.grow(1.0).w(0.0).min_w(0.0)
                } else {
                    col()
                        .key(format!("{base}:viewport:{side}"))
                        .grow(1.0)
                        .w(0.0)
                        .min_w(0.0)
                        .scroll_x()
                        .child(content)
                }
            });
        body = body.child(row().w_full().children(columns));
    } else {
        let lines = column(Side::All, &base, file, &patch, changes.wrap, p);
        body = body.child(if changes.wrap {
            lines
        } else {
            col().scroll_x().child(lines)
        });
    }
    body
}

/// One diff column: Tab enters it, the arrows move by line. Only the rows near the viewport are
/// built, so a frame costs the same however long the open files are.
fn column(side: Side, base: &str, file: &File, patch: &Rc<Patch>, wrap: bool, p: &Palette) -> El {
    let mut el = col()
        .key(format!("{base}:column:{}", side.id()))
        .role("group")
        .label(match side {
            Side::Old => format!("Old lines of {}", file.path),
            Side::New => format!("New lines of {}", file.path),
            Side::All => format!("Lines of {}", file.path),
        })
        .focus_group()
        .selection_group(true);
    if !wrap {
        // The sideways scroll range covers the widest line before its row is built.
        el = el.min_w(NUMBER_W + MARK_W + patch.widths[side as usize]);
    }
    let (keyed, sized, built) = (Rc::clone(patch), Rc::clone(patch), Rc::clone(patch));
    let (base, p) = (Rc::<str>::from(base), p.clone());
    let (key_base, step_base, stepped) = (Rc::clone(&base), Rc::clone(&base), Rc::clone(patch));
    let line = |row: &&Row| matches!(row.what, What::Line(_));
    // Rows out of reach are not built, so the column takes focus for one that scrolls away
    // (see `code_line`) and the arrows go on from that line.
    el.focusable(true)
        .tab_index(-1)
        .on_key_preview(move |s: &mut Shell, event, tx| {
            let down = event.key == Key::Down;
            if !(down || event.key == Key::Up) || event.mods != Mods::default() {
                return false;
            }
            let Some(focused) = tx.focused() else {
                return false;
            };
            let holds = focused.contains(":column:");
            let from = if holds {
                s.changes.parked.as_deref()
            } else {
                Some(focused)
            };
            let rows = &stepped.rows[side as usize];
            let key = |row: &Row| row_key(&step_base, side, row);
            let Some(at) = rows
                .iter()
                .position(|row| from == Some(key(row).as_str()) && line(&row))
            else {
                return false;
            };
            let beside = if down {
                Some(at + 1)
            } else {
                at.checked_sub(1)
            };
            // Rune's own step gives up after 64 rows without a line, so only a line beside is its.
            if !holds
                && beside
                    .and_then(|i| rows.get(i))
                    .is_none_or(|row| line(&row))
            {
                return false;
            }
            let next = if down {
                rows[at + 1..].iter().find(line)
            } else {
                rows[..at].iter().rfind(line)
            };
            reveal(key(next.unwrap_or(&rows[at])), tx);
            true
        })
        .growth(GrowthSpec::default())
        .instant_changes()
        .virtual_rows(
            patch.rows[side as usize].len(),
            LINE_H,
            move |_: &Shell, i| row_key(&key_base, side, &keyed.rows[side as usize][i]).into(),
            move |_: &Shell, i| built_row(&built, side, i, &base, wrap, &p),
        )
        .virtual_rows_version(patch.id)
        .virtual_overscan(0.6, 0.3)
        .virtual_row_estimates(
            move |_: &Shell, i| match sized.rows[side as usize][i].what {
                What::Skipped => SKIPPED_H,
                _ => LINE_H,
            },
        )
        .virtual_row_estimates_version(patch.id)
}

/// Focuses a line that may have no row until it is scrolled to.
fn reveal(key: String, tx: &mut Tx) {
    tx.scroll_into_view(key.clone());
    tx.focus_when_shown(key, true);
}

fn row_key(base: &str, side: Side, row: &Row) -> String {
    let (at, side) = (row.hunk, side.id());
    match row.what {
        What::Skipped => format!("{base}:{at}:{side}:skipped"),
        _ => format!("{base}:{at}:{side}:{}", row.n),
    }
}

fn built_row(patch: &Patch, side: Side, i: usize, base: &str, wrap: bool, p: &Palette) -> El {
    let shown = &patch.rows[side as usize][i];
    let hunk = &patch.hunks[shown.hunk];
    match shown.what {
        What::Skipped => skipped(hunk, p),
        What::Blank => row().h(LINE_H).fill(p.muted_surface).a11y_hidden(),
        What::Line(n) => {
            let line = &hunk.lines[n];
            let (number, old) = match side {
                Side::All => (line.new.or(line.old), line.kind == Kind::Deletion),
                Side::Old => (line.old, true),
                Side::New => (line.new, false),
            };
            let paint = patch.ink[shown.hunk].line(line, old);
            let key = row_key(base, side, shown);
            let column = format!("{base}:column:{}", side.id());
            code_line(key.clone(), line, number, paint, wrap, p).on_focus_change(
                move |s: &mut Shell, focused, tx| {
                    if focused {
                        s.changes.parked = None;
                        return;
                    }
                    if tx.focused().is_some_and(|k| k.starts_with("diff-line:")) {
                        return;
                    }
                    let (key, column) = (key.clone(), column.clone());
                    // The second read is a frame later. A row still drawn then did not scroll
                    // away: the person moved focus.
                    tx.read_presented(key.clone(), move |_: &mut Shell, _, tx| {
                        tx.read_presented(key.clone(), move |s: &mut Shell, drawn, tx| {
                            if drawn.is_none() {
                                s.changes.parked = Some(key);
                                tx.focus(column, false);
                            }
                        });
                    });
                },
            )
        }
    }
}

fn skipped(hunk: &Hunk, p: &Palette) -> El {
    let n = hunk.skipped;
    row()
        .h(SKIPPED_H)
        .px(12.0)
        .center_y()
        .fill(p.muted_surface)
        .child(
            text(format!(
                "{n} unmodified {}",
                if n == 1 { "line" } else { "lines" }
            ))
            .font(XXS)
            .color(p.muted),
        )
}

fn code_line(
    key: String,
    line: &Line,
    number: Option<u64>,
    paint: Option<&LineInk>,
    wrap: bool,
    p: &Palette,
) -> El {
    let (mark, word, tone) = match line.kind {
        Kind::Addition => ("+", "Added line", Some(p.success)),
        Kind::Deletion => ("-", "Removed line", Some(p.destructive)),
        Kind::Context => (" ", "Line", None),
    };
    let number = number.map_or(String::new(), |n| n.to_string());
    // Paint only the exact recorded text: tabs, Unicode and punctuation remain selectable.
    let mut code = text(line.text.clone())
        .key(format!("{key}:code"))
        .font(CODE)
        .color(p.fg)
        .selectable(true);
    if let Some(paint) = paint {
        code = code.color_spans_shared(std::rc::Rc::clone(&paint.syntax));
        if let Some(tone) = tone {
            let background = tone.alpha(if p.dark { 0.20 } else { 0.15 });
            code = code.highlight_texts(|_| {
                paint
                    .words
                    .iter()
                    .cloned()
                    .map(|range| {
                        rune::TextHighlight::new(range, background)
                            .pad(0.0)
                            .vpad(0.0)
                            .radius(0.0)
                    })
                    .collect::<Vec<_>>()
            });
        }
    }
    if wrap {
        code = code.wrap().grow(1.0).min_w(0.0);
    } else {
        code = code.nowrap();
    }
    let mut el = row()
        .key(key)
        .role("listitem")
        .label(format!("{word} {number}: {}", line.text))
        .description("Arrow keys move by line. Page Up and Page Down move by hunk.")
        .focusable(true)
        .focus_ring(1.0, -1.0, p.ring)
        .min_h(LINE_H)
        .child(
            row()
                .w(NUMBER_W)
                .shrink_by(0.0)
                .pr(6.0)
                .justify_end()
                .child(text(number).font(CODE).color(tone.unwrap_or(p.muted))),
        )
        .child(
            text(mark)
                .font(CODE)
                .color(tone.unwrap_or(p.muted))
                .w(MARK_W),
        )
        .child(code);
    if let Some(tone) = tone {
        el = el.fill(tone.alpha(0.15));
    }
    el
}

/// `patchNavigation`: Page Up and Page Down move to the hunk before or after the focused line.
pub fn page_hunk(s: &Shell, down: bool, tx: &mut Tx) -> bool {
    let line = |k: &&str| k.starts_with("diff-line:");
    let focused = match tx.focused().filter(line) {
        Some(column) if column.contains(":column:") => s.changes.parked.as_deref(),
        focused => focused,
    };
    let Some(focused) = focused else {
        return false;
    };
    let mut parts = focused.rsplitn(4, ':');
    let (_, Some(side), Some(hunk), Some(base)) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    let Ok(hunk) = hunk.parse::<usize>() else {
        return false;
    };
    let file = s.changes.target.as_ref().and_then(|target| {
        let mut files = s.changes.diff.iter().flat_map(|diff| &diff.files);
        files.find(|file| item_key("diff-line", target, &file.path) == base)
    });
    let hunks = file.map_or(vec![], |file| hunks(&file.patch));
    // A hunk's first line on this side: its top rows may be blank here, or all of them.
    let line = |at: usize| {
        let mut rows = split_rows(&hunks[at].lines).into_iter();
        let n = match side {
            "old" => rows.position(|(old, _)| old.is_some())?,
            "new" => rows.position(|(_, new)| new.is_some())?,
            _ => 0,
        };
        Some(format!("{base}:{at}:{side}:{n}"))
    };
    // Only a line that exists: a step past the last would take focus when a later diff adds one.
    let next = if down {
        (hunk + 1..hunks.len()).find_map(line)
    } else {
        (0..hunk.min(hunks.len())).rev().find_map(line)
    };
    if let Some(key) = next {
        reveal(key, tx);
    }
    true
}
