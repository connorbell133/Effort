//! Settings → Voice (`_chat.settings.voice.tsx`): the model every effort dictates with on this
//! Mac. The models offered are the installed Effort app's helper's `models` answer (Whisper, and
//! the local Ollama models that take audio; nothing is pulled or downloaded). The choice is this
//! Mac's global `burst.dictation_model`, saved through the engine's `settings.set` and read back by
//! the mic ([`crate::integrations::mic::Mic::selection`]), so Voice and the composer's mic never
//! hold separate copies. As the desktop's `dictationModels(select)`, a pick is checked against a
//! fresh model list before it is saved.

pub mod view;

use serde_json::Value;

use super::Page as Shown;
use crate::Shell;
use crate::engine::Update;
use crate::engine::config::{Call, Reply};
use crate::integrations::dictation::{Ask, Found, Models, WHISPER};
use crate::integrations::mic::{MODEL_KEY, STOPPED};

/// The desktop's refusal when the picked model is no longer installed.
pub const GONE: &str =
    "That local dictation model is unavailable. Refresh the model list and try again.";
const LOST: &str = "The engine went away before confirming the model. It may have been saved: the saved model is read again, and nothing is sent again by itself.";

/// What the page asks the helper for next.
#[derive(Clone, Debug, PartialEq)]
enum Want {
    /// The model list (on opening, and Refresh models).
    Refresh,
    /// The model list, then save `model` if it is still offered.
    Select(String),
}

/// The page while shown (`VoiceSettings`' state).
#[derive(Debug, Default)]
pub struct Page {
    /// The select's options are open.
    pub menu: bool,
    want: Option<Want>,
    /// The `models` request out: its id and what it was for.
    out: Option<(u64, Want)>,
    /// The model whose save the engine has not answered yet.
    saving: Option<String>,
    pub models: Option<Models>,
    pub error: Option<String>,
}

impl Page {
    /// Opening asks for the model list, as the renderer's first `load()`.
    pub fn new() -> Self {
        Self {
            want: Some(Want::Refresh),
            ..Self::default()
        }
    }

    /// Something is out: the list, a save, or the selection itself.
    pub fn pending(&self, selection_read: bool) -> bool {
        self.want.is_some() || self.out.is_some() || self.saving.is_some() || !selection_read
    }

    /// `load(select)`: clears the error and asks for the list again.
    fn load(&mut self, want: Want) {
        self.error = None;
        self.want = Some(want);
    }
}

/// Whether this window can dictate at all, as the renderer's `unavailable`: the installed app's
/// helper was found and speaks this build's protocol.
pub fn available(found: Option<&Found>) -> bool {
    matches!(found, Some(Found::Helper(_)))
}

impl Shell {
    fn voice(&mut self) -> Option<&mut Page> {
        match &mut self.settings.as_mut()?.page {
            Shown::Voice(page) => Some(page),
            _ => None,
        }
    }

    pub(crate) fn voice_shown(&self) -> bool {
        matches!(
            self.settings.as_ref().map(|s| &s.page),
            Some(Shown::Voice(_))
        )
    }

    /// Refresh models.
    pub fn refresh_models(&mut self) {
        if let Some(page) = self.voice() {
            page.load(Want::Refresh);
        }
    }

    /// An option picked: checked against a fresh list, then saved.
    pub fn pick_model(&mut self, model: String) {
        if let Some(page) = self.voice() {
            page.menu = false;
            page.load(Want::Select(model));
        }
    }

    pub fn toggle_voice_menu(&mut self) {
        if let Some(page) = self.voice() {
            page.menu = !page.menu;
        }
    }

    /// Escape or a press outside: the options close. False when they were not open.
    pub fn close_voice_menu(&mut self) -> bool {
        self.voice().is_some_and(|p| std::mem::take(&mut p.menu))
    }

    /// Sends what the page wants once the helper can answer, and notices a helper that stopped
    /// with a request out. True when the page changed.
    pub(crate) fn poll_voice(&mut self) -> bool {
        let ready = self.mic.ready();
        let Some(Shown::Voice(page)) = self.settings.as_mut().map(|s| &mut s.page) else {
            return false;
        };
        if page.out.is_some() && !ready {
            page.out = None;
            page.error = Some(STOPPED.into());
            return true;
        }
        if !ready || page.out.is_some() {
            return false;
        }
        let Some(want) = page.want.take() else {
            return false;
        };
        let id = self.mic.id();
        let sent = self.mic.send(id, &Ask::Models);
        let Some(Shown::Voice(page)) = self.settings.as_mut().map(|s| &mut s.page) else {
            return false;
        };
        if sent {
            page.out = Some((id, want));
        } else {
            page.error = Some(STOPPED.into());
        }
        true
    }

    /// The helper's answer to the page's `models` request. False when `id` is not the page's.
    pub(crate) fn voice_answer(&mut self, id: u64, result: &Result<Value, String>) -> bool {
        let live = self.live.is_some();
        let Some(page) = self.voice() else {
            return false;
        };
        let Some((_, want)) = page.out.take_if(|(out, _)| *out == id) else {
            return false;
        };
        let models = match result {
            Ok(ok) => {
                Models::parse(ok).ok_or("The dictation helper's model list was not understood.")
            }
            Err(why) => Err(why.as_str()),
        };
        let models = match models {
            Ok(models) => models,
            Err(why) => {
                page.error = Some(why.to_owned());
                return true;
            }
        };
        let Want::Select(model) = want else {
            page.models = Some(models);
            return true;
        };
        // As the desktop: a model gone since the list was shown is refused, and the list shown
        // stays until Refresh.
        if !models.offers(&model) {
            page.error = Some(GONE.into());
            return true;
        }
        page.models = Some(models);
        if !live {
            page.error = Some("No engine is connected, so the model cannot be saved.".into());
            return true;
        }
        page.saving = Some(model.clone());
        let Some(live) = &mut self.live else {
            return true;
        };
        let value = Value::String(model).to_string();
        if let Some(update) = live
            .client
            .config(|r| r.config_set_global("local", MODEL_KEY, value))
        {
            self.mic_update(&update);
        }
        true
    }

    /// The engine's answer to the page's save.
    pub(crate) fn voice_update(&mut self, update: &Update) {
        let Update::Config {
            host,
            session,
            reply,
            ..
        } = update
        else {
            return;
        };
        if host != "local" || !session.is_empty() {
            return;
        }
        let Some(page) = self.voice().filter(|p| p.saving.is_some()) else {
            return;
        };
        let ours = |call: &Call| matches!(call, Call::Set { key } if key == MODEL_KEY);
        match reply {
            Reply::Written(rows) if rows.iter().any(|r| r.key == MODEL_KEY) => page.saving = None,
            Reply::Refused { call, message } if ours(call) => {
                page.saving = None;
                page.error = Some(message.clone());
            }
            Reply::Lost { call } if ours(call) => {
                page.saving = None;
                page.error = Some(LOST.into());
            }
            _ => {}
        }
    }
}

/// The select's label for `model`: `Whisper small.en (default)` or `Ollama · NAME`.
pub fn label(model: &str) -> String {
    if model == WHISPER {
        return "Whisper small.en (default)".into();
    }
    let name = model
        .strip_prefix(crate::integrations::dictation::OLLAMA)
        .unwrap_or(model);
    format!("Ollama · {name}")
}

#[cfg(test)]
mod tests;
