//! `VoiceSettings`: the Dictation section with Refresh models, and its Transcription model row
//! (status under the description, a `w-60` select), in `SettingsSection` / `SettingsGroup` /
//! `SettingsRow` geometry. Every control is keyed by purpose (`voice-…`); each option by its
//! model, which is not secret.

use rune::{El, LiveRegion, Tx, col, row, text};

use super::{Page, available, label};
use crate::Shell;
use crate::integrations::dictation::{OLLAMA, Ollama, WHISPER};
use crate::settings::appearance::view::{listbox, option, select_trigger};
use crate::settings::components::compact_viewport;
use crate::settings::view::{card, section, setting_row};
use crate::theme::{Palette, SM_MEDIUM, XS};

pub const REFRESH: &str = "voice-refresh";
pub const SELECT: &str = "voice-model";
pub const STATUS: &str = "voice-model-status";
/// The select's container, `w-full min-w-0 sm:w-60`.
const SELECT_W: f32 = 240.0;
/// `disabled:opacity-64`.
const DISABLED: f32 = 0.64;

/// What the page shows, derived as `VoiceSettings` derives it.
struct Shown {
    pending: bool,
    unavailable: bool,
    selected: String,
    installed: Vec<String>,
    /// The selection is not Whisper and not installed.
    missing: bool,
}

fn shown(s: &Shell, page: &Page) -> Shown {
    let unavailable = !available(s.mic.found.as_ref());
    let selected = s.mic.selection.clone().unwrap_or(WHISPER.into());
    let installed: Vec<String> = page
        .models
        .iter()
        .flat_map(|m| m.names.iter().map(|n| format!("{OLLAMA}{n}")))
        .collect();
    Shown {
        // The renderer's pending ends at its unsupported answer.
        pending: !unavailable && page.pending(s.mic.selection.is_some()),
        unavailable,
        missing: selected != WHISPER && !installed.contains(&selected),
        selected,
        installed,
    }
}

/// The status lines under the row's description.
fn status_lines(page: &Page, v: &Shown) -> Vec<String> {
    let availability = match page.models.as_ref().map(|m| m.ollama) {
        Some(Ollama::Offline) => Some("Ollama is unavailable on this Mac."),
        Some(Ollama::Unsupported) => Some("Ollama 0.40 or later is required for dictation."),
        Some(Ollama::Partial) => Some("Some Ollama models could not be checked. Refresh to retry."),
        _ if v.installed.is_empty() => Some("No compatible Ollama models are installed."),
        _ => None,
    };
    let first = if v.unavailable {
        Some("Voice isn’t available in this client. Dictation runs in the Effort desktop app on the Mac hosting Effort.".to_owned())
    } else if let Some(error) = &page.error {
        Some(error.clone())
    } else if v.pending {
        Some("Checking local models…".to_owned())
    } else {
        availability.map(str::to_owned)
    };
    let missing = (v.missing && !v.pending && !v.unavailable).then(|| {
        "The selected model is unavailable. Choose Whisper or refresh the model list.".to_owned()
    });
    first.into_iter().chain(missing).collect()
}

/// The page in `SettingsPageContainer`'s column.
pub fn page(s: &Shell, page: &Page, body: El, p: &Palette) -> El {
    let v = shown(s, page);
    let lines = status_lines(page, &v);
    // `<div role="status">`: present even when empty, so a change is announced.
    let status = col()
        .key(STATUS)
        .role("status")
        .label(lines.join(" "))
        .live_region(LiveRegion::Polite)
        .children(
            lines
                .into_iter()
                .map(|line| text(line).wrap().font(XS).color(p.muted).a11y_hidden()),
        );
    let row_el = setting_row(
        "voice-model-row".into(),
        "Transcription model",
        "Choose Effort’s Whisper model or an installed Ollama model that accepts audio.",
        Some(status),
        trigger(page, &v, p),
        None,
        p,
    );
    body.child(
        section(
            "voice-dictation".into(),
            "Dictation",
            "Dictation runs on the Mac hosting Effort. It uses the same model across all efforts.",
            Some(refresh(&v, p)),
            p,
        )
        .child(card("voice-dictation", vec![row_el], p)),
    )
}

/// `Button size="sm" variant="outline"`: `h-7 px-2.5 rounded-lg text-sm font-medium`.
fn refresh(v: &Shown, p: &Palette) -> El {
    let enabled = !v.pending && !v.unavailable;
    let el = row()
        .key(REFRESH)
        .role("button")
        .label("Refresh models")
        .description(if v.unavailable {
            "Checks this Mac for local dictation models again. Unavailable: this window has no Effort app to ask."
        } else {
            "Checks this Mac again for Whisper and the installed Ollama models that accept audio. Nothing is downloaded."
        })
        .h(28.0)
        .px(9.0)
        .center_y()
        .radius(8.0)
        .border(1.0, p.input)
        .border_layout()
        .fill(if p.dark {
            p.input.alpha(p.input.a * 0.32)
        } else {
            p.popover
        })
        .child(text("Refresh models").font(SM_MEDIUM).color(p.fg));
    if !enabled {
        return el.aria_disabled(true).opacity(DISABLED);
    }
    el.focusable(true)
        .focus_ring(2.0, -2.0, p.ring)
        .hover_fill(p.accent.alpha(p.accent.a * 0.5))
        .on_press(|s: &mut Shell, _: &mut Tx| s.refresh_models())
}

fn trigger(page: &Page, v: &Shown, p: &Palette) -> El {
    let now = label(&v.selected);
    let enabled = !v.pending && page.models.is_some() && !v.unavailable;
    let help = if enabled {
        format!("The model every effort on this Mac dictates with; now {now}. Opens its options.")
    } else {
        format!(
            "The model every effort on this Mac dictates with; now {now}. Unavailable until the local models are checked."
        )
    };
    let el = select_trigger(SELECT, page.menu, "Transcription model", now, help, p);
    let el = if compact_viewport() {
        el.w_full().min_w(0.0)
    } else {
        el.w(SELECT_W)
    };
    if !enabled {
        return el.aria_disabled(true).opacity(DISABLED);
    }
    el.on_press(|s: &mut Shell, _: &mut Tx| s.toggle_voice_menu())
}

/// `SelectPopup`: Whisper, the selection when it is missing (disabled), then each installed model.
pub fn options(s: &Shell, page: &Page, p: &Palette) -> El {
    let v = shown(s, page);
    let mut models = vec![WHISPER.to_owned()];
    if v.missing {
        models.push(v.selected.clone());
    }
    models.extend(v.installed.iter().cloned());
    let mut list = listbox(SELECT, "Transcription model", SELECT_W, p).modal_tx(
        true,
        |s: &mut Shell, tx: &mut Tx| {
            s.close_voice_menu();
            tx.focus(SELECT, false);
        },
    );
    for (i, model) in models.into_iter().enumerate() {
        let title = label(&model);
        let chosen = model == v.selected;
        let item = option(
            &format!("{SELECT}-option:{model}"),
            title.clone(),
            chosen,
            p,
        );
        let item = if v.missing && i == 1 {
            // Shown so the selection reads true, but it cannot be picked again.
            item.aria_disabled(true)
                .opacity(DISABLED)
                .description(format!(
                    "{title} is selected but is not installed with audio support on this Mac. Choose another model."
                ))
        } else {
            let pick = model.clone();
            item.description(format!(
                "Dictate with {title} in every effort on this Mac. Saved to this Mac's Effort settings."
            ))
            .on_press(move |s: &mut Shell, tx: &mut Tx| {
                // As the select's `onValueChange`, the chosen one changes nothing.
                if chosen {
                    s.close_voice_menu();
                } else {
                    s.pick_model(pick.clone());
                }
                tx.focus(SELECT, false);
            })
        };
        list = list.child(item);
    }
    list
}
