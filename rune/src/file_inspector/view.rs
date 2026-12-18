use rune::tok::{Family, TextStyle};
use rune::{El, Icon, LoopSpec, ScrollSpec, Tx, col, icon, row, text};

use super::{Action, Body, Content, Failure, File, Inspector, OpenFile, Origin};
use crate::theme::{self, Palette, XS, XS_MEDIUM};

const HEADER_HEIGHT: f32 = 40.0;
const DIRECTORY: TextStyle = TextStyle::new(11.0, 400.0).lh(16.0).family(Family::Mono);
const EYE: Icon = Icon {
    name: "eye",
    view: 24.0,
    body: r#"<g fill="none" stroke="currentColor" stroke-width="2"><path d="M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0"/><circle cx="12" cy="12" r="3"/></g>"#,
};
const CODE: Icon = Icon {
    name: "code",
    view: 24.0,
    body: r#"<path d="m16 18 6-6-6-6M8 6l-6 6 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

pub type Dispatch<S> = fn(&mut S, u64, Action, &mut Tx);

fn source_language(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or("").to_ascii_lowercase();
    let language = match name.as_str() {
        "dockerfile" | "makefile" => name.as_str(),
        _ => name
            .rsplit_once('.')
            .filter(|(stem, _)| !stem.is_empty())
            .map_or("text", |(_, ext)| ext),
    };
    match language {
        "mdx" | "mdown" | "mkd" => "markdown".into(),
        other => other.to_owned(),
    }
}

/// The inspector shell owns the File tab and close, focus, and split layout. This renders only
/// the File body. Both callers use read-only Markdown and source rendering. The first
/// argument to the source callback is the language of the owner-resolved path.
pub fn region<S: 'static>(
    inspector: &Inspector,
    p: &Palette,
    markdown: impl FnOnce(&str, u64) -> El,
    source_view: impl FnOnce(&str, &str, u64) -> El,
    dispatch: Dispatch<S>,
) -> Option<El> {
    let file = inspector.open.as_ref()?;
    let name = file.display_path().rsplit('/').next().unwrap_or("");
    let context = format!(
        "{} in {} on host {}",
        file.selection.worker, file.selection.effort, file.selection.target.host
    );
    let target = &file.selection.target;
    let region_name = if name.is_empty() {
        "File".into()
    } else {
        format!("File: {name}")
    };
    let purpose = match file.selection.origin {
        Origin::Live => format!("File preview for {context}."),
        Origin::ArchivedReport(_) => format!("Archived report preview for {context}."),
    };
    let mut outer = col()
        .key(target.key("file-region"))
        .role("region")
        .label(region_name)
        .description(purpose)
        .w_full()
        .min_w(0.0)
        .min_h(0.0)
        .grow(1.0)
        .fill(p.bg);

    if !name.is_empty() {
        outer = outer.child(header(file, name, &context, p, dispatch));
    }
    if matches!(
        &file.body,
        Body::Ready(File {
            content: Content::Text {
                truncated: true,
                ..
            },
            ..
        })
    ) {
        outer = outer.child(
            row()
                .key(target.key("file-truncated"))
                .role("status")
                .label("Longer than 1 MiB: showing its start.")
                .px(12.0)
                .py(6.0)
                .fill(p.warning.alpha(0.08))
                .border_sides([0.0, 0.0, 1.0, 0.0], p.warning.alpha(0.2))
                .child(
                    text("Longer than 1 MiB: showing its start.")
                        .font(DIRECTORY.family(Family::Named(theme::FONT_SANS)))
                        .color(p.warning_fg),
                ),
        );
    }

    let status = |role, label| {
        col()
            .key(target.key("file-status"))
            .role(role)
            .label(label)
            .description(format!("File preview for {context}."))
            .grow(1.0)
            .min_h(0.0)
            .w_full()
            .px(24.0)
            .gap(12.0)
            .center()
    };
    let body = match &file.body {
        Body::Empty => status("status", "No file selected")
            .child(text("No file selected").font(XS).color(p.muted)),
        Body::Disconnected => status("status", "File owner disconnected").child(
            text("Reconnect to view this file.")
                .font(XS)
                .color(p.muted)
                .wrap(),
        ),
        Body::Unsupported => status("status", "File preview unavailable").child(
            text("File preview is unavailable for this connection.")
                .font(XS)
                .color(p.muted)
                .wrap(),
        ),
        Body::Loading(_) => status("status", "Loading file").child(
            icon(&theme::LOADER_CIRCLE, 20.0)
                .color(p.muted)
                .looping(LoopSpec::rotation(1.0))
                .a11y_hidden(),
        ),
        Body::Unavailable(error) => {
            let message = match error {
                Failure::Unavailable => "This file is unavailable.",
                Failure::UnsupportedType => "This file type cannot be previewed.",
            };
            let unavailable =
                status("alert", message).child(text(message).font(XS).color(p.destructive).wrap());
            if matches!(error, Failure::Unavailable) {
                let view = file.view;
                unavailable.child(
                    control(
                        target.key("file-retry"),
                        "Try again",
                        format!("Requests {name} again for {context}."),
                        p,
                    )
                    .px(8.0)
                    .h(24.0)
                    .border(1.0, p.border)
                    .child(text("Try again").font(XS_MEDIUM).color(p.fg))
                    .on_press(move |s: &mut S, tx: &mut Tx| dispatch(s, view, Action::Retry, tx)),
                )
            } else {
                unavailable
            }
        }
        Body::Ready(file_data) => {
            let rendered = file.markdown() && !file.source;
            let inner = match &file_data.content {
                Content::Text { text: source, .. } if rendered => col()
                    .w_full()
                    .px(16.0)
                    .py(12.0)
                    .child(markdown(source, file.view)),
                Content::Text { text: source, .. } => col().w_full().px(12.0).py(4.0).child(
                    source_view(&source_language(file.display_path()), source, file.view).w_full(),
                ),
                #[cfg(test)]
                Content::Image(pixels) => {
                    let (width, height) = pixels.size();
                    col().w_full().padding(12.0).items_center().child(
                        row()
                            .key(target.key("file-image"))
                            .role("img")
                            .label(name)
                            .description(format!("Image preview for {context}."))
                            .size(width as f32, height as f32)
                            .max_w_full()
                            .pixels_fit(pixels, rune::SurfaceFit::Fit),
                    )
                }
            };
            col()
                .key(target.key("file-content"))
                .role("group")
                .label("File contents")
                .grow(1.0)
                .min_h(0.0)
                .w_full()
                .child(
                    col()
                        // Both views occupy React's same ScrollArea. A new file
                        // selection has a fresh identity, while its view toggle
                        // retains the current vertical offset.
                        .key(format!("{}:{}", target.key("file-scroll"), file.view))
                        .grow(1.0)
                        .min_h(0.0)
                        .w_full()
                        .scroll(ScrollSpec::default())
                        .scroll_edge_fade(24.0)
                        .scroll_margin(24.0)
                        .child(inner),
                )
        }
    };
    Some(outer.child(body))
}

fn header<S: 'static>(
    file: &OpenFile,
    name: &str,
    context: &str,
    p: &Palette,
    dispatch: Dispatch<S>,
) -> El {
    let target = &file.selection.target;
    let view = file.view;
    let dir = file
        .display_path()
        .rsplit_once('/')
        .map_or("/", |(dir, _)| if dir.is_empty() { "/" } else { dir });
    let copy = control(
        target.key("file-copy-path"),
        "Copy file path",
        format!("Copies the owner-resolved path of {name} for {context}."),
        p,
    )
    .size(24.0, 24.0)
    .child(icon(&theme::COPY, 12.0).color(p.muted).a11y_hidden());
    let copy = if file.path_to_copy().is_some() {
        copy.on_press(move |s: &mut S, tx: &mut Tx| dispatch(s, view, Action::CopyPath, tx))
    } else {
        copy.aria_disabled(true).focusable(false)
    };
    let mut header = row()
        .key(target.key("file-header"))
        .w_full()
        .h(HEADER_HEIGHT)
        .min_h(HEADER_HEIGHT)
        .px(12.0)
        .gap(8.0)
        .center_y()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border.alpha(0.6))
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .gap(8.0)
                .items_baseline()
                .child(
                    text(name)
                        .font(XS_MEDIUM)
                        .color(p.fg)
                        .truncate()
                        .shrink_by(0.0)
                        .max_w_frac(0.65),
                )
                .child(
                    text(dir)
                        .font(DIRECTORY)
                        .color(p.muted)
                        .shrink()
                        .min_w(0.0)
                        .truncate_middle(),
                ),
        )
        .child(copy);
    if file.markdown() {
        let toggle = |id, label: &'static str, glyph, active, action| {
            control(
                target.key(id),
                label,
                format!(
                    "Shows the {} view of {name} for {context}.",
                    label.to_lowercase()
                ),
                p,
            )
            .size(32.0, 24.0)
            .checked(active)
            .fill(if active {
                if p.dark {
                    p.input.alpha(p.input.a * 0.72)
                } else {
                    p.bg
                }
            } else {
                p.input.alpha(0.0)
            })
            .child(
                icon(glyph, 14.0)
                    .color(if active { p.fg } else { p.muted })
                    .a11y_hidden(),
            )
            .on_press(move |s: &mut S, tx: &mut Tx| dispatch(s, view, action, tx))
        };
        header = header.child(
            row()
                .key(target.key("file-view"))
                .role("group")
                .label("View")
                .padding(2.0)
                .gap(2.0)
                .radius(8.0)
                .fill(p.input.alpha(p.input.a * 0.4))
                .child(toggle(
                    "file-rendered",
                    "Rendered",
                    &EYE,
                    !file.source,
                    Action::Rendered,
                ))
                .child(toggle(
                    "file-source",
                    "Source",
                    &CODE,
                    file.source,
                    Action::Source,
                )),
        );
    }
    header
}

fn control(key: String, label: &str, description: String, p: &Palette) -> El {
    row()
        .key(key)
        .role("button")
        .label(label)
        .description(description)
        .focusable(true)
        .press_on_return()
        .focus_ring(2.0, -2.0, p.ring)
        .hover_fill(p.accent)
        .center()
        .radius(6.0)
}
