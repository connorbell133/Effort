//! Rune elements for the isolated row slice. The shell supplies the existing Markdown body and
//! a scoped press handler. The layout never reads metadata or carries out an intent itself.

use std::collections::HashSet;
use std::rc::Rc;

use rune::{Color, Cursor, El, ScrollSpec, Tx, col, icon, row, text, tok::Family, tok::TextStyle};

use crate::model::Target;
use crate::theme::{self, Palette};

use super::projected::{ActionKind, Card, Disclosure};
use super::{Bubble, CopyControl, Kind, Reveal, Row, Upload};

pub type Press<S> = Rc<dyn Fn(&mut S, &str, &mut Tx)>;

const TINY: TextStyle = TextStyle::new(11.0, 400.0).lh(16.0);
const TINY_MEDIUM: TextStyle = TextStyle::new(11.0, 500.0).lh(16.0);
const MONO: TextStyle = TINY.family(Family::Mono);
const CARD_TITLE: TextStyle = TextStyle::new(13.0, 500.0).lh(19.5);

/// CSS surfaces composite their translucent token in sRGB over the chat background.
fn chat_overlay(p: &Palette, color: Color, opacity: f32) -> Color {
    let [r, g, b, a] = color.premul_srgb(opacity);
    let [bg_r, bg_g, bg_b, _] = p.bg.premul_srgb(1.0);
    let [red, green, blue] = [(r, bg_r), (g, bg_g), (b, bg_b)]
        .map(|(over, under)| ((over + under * (1.0 - a)) * 255.0).round() as u8);
    Color::srgb_u8(red, green, blue)
}

/// MessagesTimeline's `bg-muted/40` preserves the muted surface's own alpha.
pub(crate) fn output_background(p: &Palette) -> Color {
    chat_overlay(p, p.muted_surface, 0.4)
}

/// The desktop Dark focus color resolved in the 5fab3817 paired capture.
/// Light uses the shared theme's `--ring`.
pub(crate) fn control_ring(p: &Palette) -> Color {
    if p.dark {
        Color::srgb(0x4269e8)
    } else {
        p.ring
    }
}

/// The native HTML summary uses the renderer's base `outline-ring/50`.
pub(crate) fn summary_ring(p: &Palette) -> Color {
    chat_overlay(p, control_ring(p), 0.5)
}

pub struct Prose<'a> {
    pub body: El,
    pub author_key: Option<String>,
    pub copy: Option<&'a CopyControl>,
    pub copied: bool,
    /// Already formatted using the host UI's locale.
    pub time: Option<(&'a str, &'a str)>,
    pub coarse_pointer: bool,
}

pub fn prose<S: 'static>(line: &Row<'_>, prose: Prose<'_>, press: &Press<S>, p: &Palette) -> El {
    let right = line.kind == Kind::User;
    let max_width = f32::from(Bubble::MAX_WIDTH_PERCENT) / 100.0;
    let mut group = col()
        .hover_group()
        .pt(f32::from(line.geometry.top))
        .pb(f32::from(line.geometry.bottom));
    if let Some(key) = &line.key {
        group = group.key(format!("{key}:row"));
    }
    if right {
        group = group.items_end().gap(4.0);
        if !line.uploads.is_empty() {
            let mut files = row()
                .max_w_frac(max_width)
                .flex_wrap()
                .justify_end()
                .gap(f32::from(Upload::GAP));
            for file in &line.uploads {
                files = files.child(file_card(file, p));
            }
            group = group.child(files);
        }
        if let Some(corners) = line.bubble {
            let mut bubble = col()
                .role("group")
                .label("You")
                .max_w_frac(max_width)
                .fill(p.message)
                .padding(f32::from(Bubble::PADDING))
                .corners([
                    16.0,
                    f32::from(corners.top_right),
                    f32::from(corners.bottom_right),
                    16.0,
                ])
                .child(prose.body);
            if let Some(author) = prose.author_key {
                bubble = bubble.key(author);
            }
            group = group.child(bubble);
        }
    } else {
        group = group
            .px(4.0)
            .gap(f32::from(line.geometry.metadata_gap))
            .child(prose.body);
    }
    if !right && line.grouped_next {
        return group;
    }
    let always_visible = line.metadata_visible(Reveal {
        coarse_pointer: prose.coarse_pointer,
        ..Reveal::default()
    });
    let mut meta = row()
        .h(f32::from(line.geometry.metadata_height))
        .gap(8.0)
        .center_y()
        .group_opacity(if always_visible { 1.0 } else { 0.0 }, 1.0);
    if let Some(key) = &line.key {
        let meta_key = format!("{key}:metadata");
        meta = meta.key(meta_key.clone()).group_focus_within(meta_key);
    }
    if right {
        meta = meta.w_full().max_w_frac(max_width).pr(4.0).justify_end();
        meta = append_time(meta, prose.time, p);
    }
    if let Some(copy) = prose.copy {
        let button = button(row(), &copy.id, copy.name, &copy.help, p)
            .center()
            .size(24.0, f32::from(line.geometry.metadata_height))
            .child(
                icon(
                    if prose.copied {
                        &theme::CHECK
                    } else {
                        &theme::COPY
                    },
                    12.0,
                )
                .color(if prose.copied { p.info } else { p.muted })
                .a11y_hidden(),
            );
        meta = meta.child(if prose.copied {
            button.disabled(true)
        } else {
            on_press(button, &copy.id, press)
        });
    }
    if !right {
        meta = append_time(meta, prose.time, p);
    }
    group.child(meta)
}

fn append_time(meta: El, time: Option<(&str, &str)>, p: &Palette) -> El {
    if let Some((short, full)) = time {
        meta.child(
            text(short.to_owned())
                .font(theme::XS)
                .color(p.muted)
                .help(full.to_owned()),
        )
    } else {
        meta
    }
}

fn file_card(file: &Upload<'_>, p: &Palette) -> El {
    row()
        .w(f32::from(Upload::FILE_WIDTH))
        .max_w_frac(1.0)
        .center_y()
        .gap(12.0)
        .px(8.0)
        .py(8.0)
        .radius(16.0)
        .fill(p.message)
        .child(
            row()
                .size(36.0, 36.0)
                .shrink_by(0.0)
                .radius(8.0)
                .center()
                .fill(p.bg.alpha(0.6))
                .child(icon(&theme::FILE_TEXT, 16.0).color(p.muted).a11y_hidden()),
        )
        .child(
            col()
                .min_w(0.0)
                .child(
                    text(file.name.to_owned())
                        .font(theme::SM_MEDIUM)
                        .color(p.fg)
                        .truncate(),
                )
                .child(
                    text(
                        file.file_type
                            .as_deref()
                            .unwrap_or(if file.image_candidate {
                                "Image"
                            } else {
                                "File"
                            })
                            .to_owned(),
                    )
                    .font(theme::XS)
                    .color(p.muted),
                ),
        )
}

/// System/raw/output styles use recorded text verbatim. The thinking body is supplied by the
/// existing Markdown renderer with its foreground tokens replaced by muted foreground.
pub fn special<S: 'static>(
    line: &Row<'_>,
    muted_markdown: Option<El>,
    disclosure: Option<&Disclosure>,
    press: &Press<S>,
    p: &Palette,
) -> Option<El> {
    let content = match line.kind {
        Kind::System => {
            let rule = || {
                row()
                    .grow(1.0)
                    .h(1.0)
                    .fill(p.border.alpha(0.7))
                    .a11y_hidden()
            };
            row()
                .center_y()
                .gap(8.0)
                .pt(8.0)
                .pb(8.0)
                .role("separator")
                .label(line.body.to_string())
                .child(rule())
                .child(
                    text(line.body.to_string())
                        .font(TINY_MEDIUM)
                        .color(p.muted)
                        .wrap()
                        .px(8.0)
                        .py(4.0)
                        .a11y_hidden(),
                )
                .child(rule())
        }
        Kind::Thinking => col().px(4.0).child(muted_markdown.unwrap_or_else(|| {
            text(line.body.to_string())
                .font(theme::SM)
                .color(p.muted)
                .wrap_anywhere()
        })),
        Kind::Raw => text(line.body.to_string())
            .font(MONO)
            .color(p.muted.alpha(0.7))
            .truncate()
            .help(line.body.to_string())
            .px(4.0),
        Kind::Output => {
            let mut output = col().px(4.0);
            if let Some(disclosure) = disclosure {
                output = output.child(disclosure_button(disclosure, press, p));
            }
            if disclosure.is_none_or(|d| d.expanded) {
                output = output.child(
                    col()
                        .mt(4.0)
                        .max_h(384.0)
                        .radius(6.0)
                        .fill(output_background(p))
                        .scroll(ScrollSpec {
                            stick_bottom: false,
                        })
                        .child(
                            col().scroll_x().padding(8.0).child(
                                text(line.body.to_string())
                                    .font(MONO.lh(15.125))
                                    .color(p.muted)
                                    .nowrap()
                                    .selectable(true),
                            ),
                        ),
                );
            }
            output
        }
        _ => return None,
    };
    let content = if let Some(key) = &line.key {
        content.key(format!("{key}:row"))
    } else {
        content
    };
    Some(col().pb(8.0).child(content))
}

pub struct EndpointWorker {
    pub name: String,
    pub state: String,
}

pub fn cards<S: 'static>(
    cards: &[Card<'_>],
    endpoint_worker: &impl Fn(&Target) -> Option<EndpointWorker>,
    attached_work: Option<El>,
    context: &str,
    open: &HashSet<String>,
    press: &Press<S>,
    p: &Palette,
) -> El {
    let mut lane = col().gap(6.0).pb(8.0);
    for card in cards {
        let fields = card.action.fields;
        let heading = row().center_y().min_h(20.0).px(10.0).gap(6.0);
        let heading = if card.action.kind == ActionKind::Send {
            heading.child(icon(&theme::SEND, 12.0).color(p.muted).a11y_hidden())
        } else {
            heading
        };
        let section = col()
            .radius(12.0)
            .border(1.0, p.border.alpha(0.65))
            .border_layout()
            .fill(p.card)
            .px(4.0)
            .py(6.0)
            .role("group")
            .label(card.title.clone())
            .child(heading.child(text(card.title.clone()).font(TINY_MEDIUM).color(p.muted)));
        match card.action.kind {
            ActionKind::Note => {
                lane = lane.child(section.child(note_destination(card, press, p)));
                continue;
            }
            ActionKind::Send => {
                lane = lane.child(
                    section
                        .child(send_destination(card, endpoint_worker, press, p))
                        .child(send_text(card, context, open, press, p)),
                );
                continue;
            }
            _ => {}
        }
        let lead = fields["name"]
            .as_str()
            .or_else(|| fields["session"].as_str());
        let mut section = section.gap(4.0);
        if let Some(link) = card.link() {
            let label = lead.unwrap_or(link.name);
            let control = button(row(), &link.id, link.name, &link.help, p)
                .role("link")
                .px(10.0)
                .min_h(24.0)
                .center_y()
                .child(
                    text(label.to_owned())
                        .font(theme::XS_MEDIUM)
                        .color(p.fg)
                        .truncate()
                        .a11y_hidden(),
                );
            section = section.child(on_press(control, &link.id, press));
        } else if let Some(label) = lead {
            section = section.child(
                text(label.to_owned())
                    .font(theme::XS_MEDIUM)
                    .color(p.fg)
                    .px(10.0)
                    .truncate(),
            );
        }
        if let Some(body) = card.text {
            let description = text(body.to_owned())
                .wrap_anywhere()
                .font(theme::XS)
                .color(p.muted)
                .px(10.0);
            if let Some(control) = card.text_disclosure(open, context) {
                let mut clamped = button(col(), &control.id, control.name, &control.help, p)
                    .expanded(control.expanded)
                    .child(description);
                if !control.expanded {
                    clamped = clamped.max_h(48.0).clip_y();
                }
                section = section.child(on_press(clamped, &control.id, press));
            } else {
                section = section.child(description);
            }
        }
        for (field, label) in [
            ("profile", "Profile"),
            ("branch", "Branch"),
            ("brief", "Brief"),
            ("report", "Report"),
            ("screen", "Saved screen"),
            ("repo", "Repository"),
        ] {
            if fields[field].as_str().is_some_and(|s| !s.is_empty()) {
                let metadata = if matches!(field, "profile" | "branch") {
                    fields[field].as_str().unwrap_or(label)
                } else {
                    label
                };
                section = section.child(
                    text(metadata.to_owned())
                        .font(theme::XS)
                        .color(p.muted)
                        .truncate()
                        .px(10.0),
                );
            }
        }
        if card.report_path.is_some() {
            section = section.child(text("Report").font(theme::XS).color(p.muted).px(10.0));
        }
        if card.action.kind == ActionKind::Sweep {
            for (key, label) in [
                ("retired", "Retired"),
                ("removed", "Removed"),
                ("kept", "Kept"),
                ("forgotten", "Forgotten"),
            ] {
                for item in fields[key].as_array().into_iter().flatten() {
                    if let Some(name) = item["name"].as_str().or_else(|| item["path"].as_str()) {
                        section = section.child(
                            text(format!("{label}  {name}"))
                                .font(theme::XS)
                                .color(p.muted)
                                .truncate()
                                .px(10.0),
                        );
                    }
                }
            }
        }
        lane = lane.child(section);
    }
    if let Some(work) = attached_work {
        lane = lane.child(work);
    }
    lane
}

fn destination_row() -> El {
    // ThreadDetailsControl's title row: min-h-8, px-2.5, gap-2.5, pt-1.5 and a 1 pt border.
    row()
        .min_h(32.0)
        .items_start()
        .px(11.0)
        .pt(7.0)
        .pb(1.0)
        .gap(10.0)
}

fn note_destination<S: 'static>(card: &Card<'_>, press: &Press<S>, p: &Palette) -> El {
    let fields = card.action.fields;
    let label = fields["text"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| format!("note {}", fields["cleared"]));
    let row = destination_row()
        .child(
            icon(&theme::NOTEBOOK_PEN, 14.0)
                .mt(1.0)
                .color(p.muted)
                .a11y_hidden(),
        )
        .child(
            text(label)
                .font(CARD_TITLE)
                .color(p.fg)
                .wrap_anywhere()
                .max_lines(2)
                .min_w(0.0)
                .grow(1.0),
        );
    if let Some(link) = card.link() {
        // Keep the existing link name and contextual help, with the note on the title row.
        let row = button(row, &link.id, link.name, &link.help, p).role("link");
        on_press(row, &link.id, press)
    } else {
        row
    }
}

fn send_destination<S: 'static>(
    card: &Card<'_>,
    endpoint_worker: &impl Fn(&Target) -> Option<EndpointWorker>,
    press: &Press<S>,
    p: &Palette,
) -> El {
    let fields = card.action.fields;
    let worker = card
        .sender
        .as_ref()
        .or(card.route.as_ref())
        .and_then(endpoint_worker);
    let endpoint = if card.sender.is_some() {
        worker
            .as_ref()
            .map(|worker| worker.name.clone())
            .unwrap_or_else(|| "Sender".into())
    } else if card.received {
        match fields["by"].as_str() {
            Some("app") => "Effort app",
            Some("board") => "Board",
            _ => "Sender unknown",
        }
        .into()
    } else {
        fields["name"]
            .as_str()
            .unwrap_or("Recipient unknown")
            .to_owned()
    };
    let effort = card
        .sender
        .as_ref()
        .or(card.route.as_ref())
        .map(|target| target.session.as_str());
    let caption = effort.unwrap_or("Received in this conversation");
    let mut row = destination_row()
        .child(
            text(if card.received { "From" } else { "To" })
                .font(CARD_TITLE)
                .color(p.muted),
        )
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .child(text(endpoint).font(CARD_TITLE).color(p.fg).truncate())
                .child(text(caption).font(theme::XS).color(p.muted).truncate()),
        );
    if let Some(link) = card.link() {
        // The reference displays a raw Rex StateDot only for a live endpoint.
        // The independently scoped destination link retains its existing semantics.
        if let Some(worker) = worker {
            row = row.child(
                crate::view::state_dot(&worker.state, p)
                    .key(format!("{}:state-dot", link.id))
                    .mt(6.0),
            );
        }
        row = row.child(
            icon(&theme::CHEVRON_RIGHT, 14.0)
                .color(p.muted)
                .a11y_hidden(),
        );
        on_press(
            button(row, &link.id, link.name, &link.help, p).role("link"),
            &link.id,
            press,
        )
    } else {
        row
    }
}

fn send_text<S: 'static>(
    card: &Card<'_>,
    context: &str,
    open: &HashSet<String>,
    press: &Press<S>,
    p: &Palette,
) -> El {
    let meta = col().min_h(20.0).pl(36.0).pr(10.0);
    let Some(body) = card.text else {
        return meta;
    };
    let text = text(body).wrap_anywhere().font(theme::XS).color(p.muted);
    if let Some(control) = card.text_disclosure(open, context) {
        let disclosure = button(meta, &control.id, control.name, &control.help, p)
            .focus_ring(2.0, -2.0, summary_ring(p))
            .expanded(control.expanded)
            .child(text.max_lines(if control.expanded { 0 } else { 3 }));
        on_press(disclosure, &control.id, press)
    } else {
        meta.child(text)
    }
}

fn disclosure_button<S: 'static>(d: &Disclosure, press: &Press<S>, p: &Palette) -> El {
    let section = button(row(), &d.id, d.name, &d.help, p)
        .focus_ring(2.0, -2.0, summary_ring(p))
        .expanded(d.expanded)
        .center_y()
        .gap(4.0)
        .child(
            icon(
                if d.expanded {
                    &theme::CHEVRON_DOWN
                } else {
                    &theme::CHEVRON_RIGHT
                },
                10.0,
            )
            .color(p.muted)
            .a11y_hidden(),
        )
        .child(text(d.name).font(TINY).color(p.muted).a11y_hidden());
    on_press(section, &d.id, press)
}

fn button(el: El, id: &str, name: &str, help: &str, p: &Palette) -> El {
    el.key(id.to_owned())
        .role("button")
        .label(name.to_owned())
        .description(help.to_owned())
        .focusable(true)
        .press_on_return()
        .cursor(Cursor::Pointer)
        .radius(6.0)
        .focus_ring(2.0, -2.0, control_ring(p))
        .hover_fill(p.accent)
}

fn on_press<S: 'static>(el: El, id: &str, press: &Press<S>) -> El {
    let id = id.to_owned();
    let press = Rc::clone(press);
    el.on_press(move |state: &mut S, tx: &mut Tx| press(state, &id, tx))
}
