//! The selected worker's harness discovery and composer choices. Discovery is ephemeral and
//! scoped to the exact host, effort, block and Board harness; drafts belong to Shell's Target map.
mod favorites;
#[cfg(test)]
mod tests;
mod view;

use std::collections::HashMap;

use rune::{Key, KeyEvent, Mods, TextEdit, Tx};
use serde_json::json;

use crate::Shell;
use crate::engine::composer::{Command, Model, Models, Pick, Scope};
use crate::engine::{
    HostStatus, Read, Update,
    recovery::{Rejected, State as Delivery},
};
use crate::model::Target;
use crate::wake::Wake;

pub use view::{command_menu, model_control};

pub fn effort_label(level: &str) -> String {
    if level == "xhigh" {
        return "Extra high".into();
    }
    let mut chars = level.chars();
    chars
        .next()
        .map(|c| c.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

pub fn bare(text: &str) -> bool {
    matches!(text.trim(), "/model" | "/effort")
}

fn query(edit: &TextEdit) -> Option<(&str, bool)> {
    if edit.is_composing() {
        return None;
    }
    let head = edit.text.get(..edit.focus)?;
    let (sigil, rest) = head.split_at_checked(1)?;
    if !matches!(sigil, "/" | "$") || rest.chars().any(char::is_whitespace) {
        return None;
    }
    Some((rest, sigil == "$"))
}

fn search<'a>(commands: &'a [Command], query: &str, skill: bool) -> Vec<&'a Command> {
    let q = query.to_lowercase();
    let mut ranked: Vec<_> = commands
        .iter()
        .filter(|c| !skill || c.skill)
        .filter_map(|c| {
            let name = c.name.to_lowercase();
            let rank = if q.is_empty() || name == q {
                0
            } else if name.starts_with(&q) {
                1
            } else if name.split(['-', '_', ':']).any(|p| p.starts_with(&q)) {
                2
            } else if name.contains(&q) {
                3
            } else if c.description.to_lowercase().contains(&q) {
                4
            } else {
                return None;
            };
            Some((rank, c))
        })
        .collect();
    ranked.sort_by_key(|(rank, _)| *rank);
    ranked.into_iter().map(|(_, c)| c).collect()
}

fn filtered_models<'a>(models: &'a Models, filter: &str) -> impl Iterator<Item = &'a Model> {
    let query = filter.trim().to_lowercase();
    models.models.iter().filter(move |model| {
        query.is_empty()
            || format!("{} {} {}", model.label, model.id, model.description)
                .to_lowercase()
                .contains(&query)
    })
}

fn complete(edit: &mut TextEdit, command: &Command) {
    let Some(tail) = edit.text.get(edit.focus..) else {
        return;
    };
    let head = format!("{} ", command.typed());
    let caret = head.len();
    let suffix = tail
        .trim_start_matches(|c: char| !c.is_whitespace())
        .trim_start_matches(char::is_whitespace);
    let next = head + suffix;
    edit.replace_text_recorded(next);
    edit.set_selection(caret, caret);
}

#[derive(Default)]
pub struct Composer {
    scope: Option<Scope>,
    commands: Option<Result<Vec<Command>, String>>,
    models: Option<Result<Option<Models>, String>>,
    at: Option<f64>,
    picker: bool,
    dismissed: Option<String>,
    highlighted: Option<(String, String)>,
    filter: TextEdit,
    favorites: favorites::Favorites,
    favorites_unfolded: bool,
    card: Option<(Target, f32)>,
    pending: HashMap<String, (Scope, Option<String>)>,
    /// A delivered /model line is not confirmation of the TUI applying it. Until the owner
    /// reports that choice, a model-qualified effort line could restore the previous model.
    awaiting_model: HashMap<Scope, String>,
}

impl Composer {
    pub fn measure_card(&mut self, target: &Target, width: f32) -> bool {
        if !width.is_finite()
            || width <= 0.0
            || self
                .card
                .as_ref()
                .is_some_and(|(old, w)| old == target && (w - width).abs() < 0.25)
        {
            return false;
        }
        self.card = Some((target.clone(), width));
        true
    }

    fn card_width(&self, target: &Target) -> Option<f32> {
        self.card
            .as_ref()
            .filter(|(owner, _)| owner == target)
            .map(|(_, width)| *width)
    }

    fn reset(&mut self, scope: Option<Scope>) {
        self.scope = scope;
        self.commands = None;
        self.models = None;
        self.at = None;
        self.picker = false;
        self.dismissed = None;
        self.highlighted = None;
        self.filter.clear();
        self.favorites.closed();
        self.favorites_unfolded = false;
    }
    pub fn leave(&mut self) {
        self.reset(None);
    }
    /// Whether `id` is an unsettled model or effort choice made in this window.
    pub(crate) fn chose(&self, id: &str) -> bool {
        self.pending.contains_key(id)
    }
    fn is_for(&self, target: &Target) -> bool {
        self.scope.as_ref().is_some_and(|s| s.target == *target)
    }
    pub(crate) fn favorite_refusal(&self, target: &Target) -> Option<&'static str> {
        if self.picker && self.is_for(target) {
            self.favorites.unconfirmed_write()
        } else {
            None
        }
    }

    pub(crate) fn dismiss_favorite_refusal(&mut self, target: &Target) {
        if self.favorite_refusal(target).is_some() {
            self.favorites.dismiss_unconfirmed_write();
        }
    }

    fn available_models(&self, target: &Target) -> Option<&Models> {
        self.is_for(target)
            .then_some(self.models.as_ref())?
            .and_then(|m| m.as_ref().ok())?
            .as_ref()
    }
    fn matches(&self, target: &Target, edit: &TextEdit) -> Vec<&Command> {
        if !self.is_for(target)
            || self.picker
            || self.dismissed.as_ref() == Some(&edit.text)
            || !edit.focused
        {
            return vec![];
        }
        let Some((q, skill)) = query(edit) else {
            return vec![];
        };
        let Some(Ok(commands)) = &self.commands else {
            return vec![];
        };
        search(commands, q, skill)
    }
    // Use the same visible order for shortcuts and the rendered list. The current model
    // remains visible beside favorites; searching shows every matching owner-projected row.
    fn model_rows<'a>(&self, models: &'a Models) -> (Vec<&'a Model>, Option<(usize, usize)>) {
        let mut rows: Vec<_> = filtered_models(models, &self.filter.text).collect();
        let Some(favorites) = self.favorites.visible() else {
            return (rows, None);
        };
        let favorite = |model: &Model| {
            favorites::key(&models.harness, &model.id).is_some_and(|key| favorites.contains(&key))
        };
        if !self.filter.text.trim().is_empty() || !rows.iter().any(|model| favorite(model)) {
            return (rows, None);
        }
        let current = models.current().map(|model| model.id.as_str());
        let rest: Vec<_> = rows
            .iter()
            .copied()
            .filter(|model| !favorite(model) && current != Some(model.id.as_str()))
            .collect();
        rows.retain(|model| favorite(model) || current == Some(model.id.as_str()));
        let fold = (!rest.is_empty()).then_some((rows.len(), rest.len()));
        if self.favorites_unfolded {
            rows.extend(rest);
        }
        (rows, fold)
    }

    fn active(&self, edit: &TextEdit, items: &[&Command]) -> usize {
        let q = query(edit).map(|(q, _)| q);
        self.highlighted
            .as_ref()
            .filter(|(query, _)| Some(query.as_str()) == q)
            .and_then(|(_, id)| items.iter().position(|c| c.typed() == *id))
            .unwrap_or(0)
    }
    pub fn update(&mut self, update: &Update) {
        self.favorites.receive(update);
        match update {
            Update::Host { host, status }
                if *status != HostStatus::Ready
                    && self
                        .scope
                        .as_ref()
                        .is_some_and(|scope| scope.target.host == *host) =>
            {
                self.leave()
            }
            Update::Failed {
                host,
                read: Read::Board { session },
                code,
            } if code == "ambiguous_session"
                && self.scope.as_ref().is_some_and(|scope| {
                    scope.target.host == *host && scope.target.session == *session
                }) =>
            {
                // The owner no longer identifies this effort uniquely. Drop its projected
                // catalog and controls, retaining drafts and journaled delivery state.
                self.leave()
            }
            Update::ComposerCommands { scope, commands } if self.scope.as_ref() == Some(scope) => {
                self.commands = Some(Ok(commands.clone()))
            }
            Update::ComposerModels { scope, models } if self.scope.as_ref() == Some(scope) => {
                if let Some(models) = models {
                    if scope.harness.as_deref().is_some_and(|hint| {
                        matches!(hint, "codex" | "claude" | "opencode") && hint != models.harness
                    }) {
                        self.models = Some(Err("harness_changed".into()));
                        self.commands = Some(Err("harness_changed".into()));
                        return;
                    }
                    if self
                        .awaiting_model
                        .get(scope)
                        .is_some_and(|id| models.current().is_some_and(|current| current.id == *id))
                    {
                        self.awaiting_model.remove(scope);
                    }
                }
                self.models = Some(Ok(models.clone()))
            }
            Update::Failed {
                read: Read::ComposerCommands(scope),
                code,
                ..
            } if self.scope.as_ref() == Some(scope) => self.commands = Some(Err(code.clone())),
            Update::Failed {
                read: Read::ComposerModels(scope),
                code,
                ..
            } if self.scope.as_ref() == Some(scope) => self.models = Some(Err(code.clone())),
            _ => {}
        }
    }
}

impl Shell {
    pub fn composer_tick(&mut self, now: f64, tx: &mut Tx) -> bool {
        let favorites_changed = self.favorites_tick();
        let scope = self
            .nav
            .open_target()
            .and_then(|target| self.nav.worker(target).map(|worker| (target, worker)))
            .filter(|(target, worker)| {
                target.worker.is_some()
                    && !self.terminal_shown(target)
                    && matches!(
                        worker.role.as_deref(),
                        None | Some("agent" | "orchestrator")
                    )
            })
            .filter(|(target, _)| {
                self.live.as_ref().is_some_and(|live| {
                    live.client
                        .usable(&target.host, "harness.models", true)
                        .is_ok()
                        || live
                            .client
                            .usable(&target.host, "harness.commands", true)
                            .is_ok()
                })
            })
            .map(|(target, worker)| Scope::new(target.clone(), worker.harness.as_deref()));
        let changed = self.composer.scope != scope;
        if changed {
            self.composer.reset(scope.clone());
        }
        let Some(scope) = scope else {
            return changed || favorites_changed;
        };
        let Some(live) = &mut self.live else {
            return changed || favorites_changed;
        };
        let mut completed = Vec::new();
        for (id, (scope, expected_model)) in &self.composer.pending {
            let entry = live.client.submissions().iter().find(|e| &e.id == id);
            if entry.is_none_or(|entry| entry.state.finished()) {
                if entry.is_some_and(|entry| matches!(entry.state, Delivery::Refused(_))) {
                    self.operator.refused.insert(
                        scope.target.clone(),
                        "Model or effort change was refused. The draft is kept.".into(),
                    );
                    if self.composer.awaiting_model.get(scope) == expected_model.as_ref() {
                        self.composer.awaiting_model.remove(scope);
                    }
                }
                completed.push(id.clone());
            }
        }
        for id in &completed {
            self.composer.pending.remove(id);
        }
        if !completed.is_empty() {
            self.composer.at = None;
        }
        // The owner reports the actual current values. Read again after an explicit choice and
        // periodically while the same composer remains open. Never send a read that is in flight.
        if self.composer.at.is_none_or(|at| now - at >= 3.0) {
            self.composer.at = Some(now);
            let commands = self.composer.commands.is_none();
            let models = !matches!(&self.composer.models, Some(Err(code)) if code == "unsupported_operation");
            let updates = live.client.read_composer(&scope, commands, models);
            let news = !updates.is_empty();
            for update in &updates {
                self.composer.update(update);
            }
            tx.wake_after_key(Wake::Composer.into(), std::time::Duration::from_secs(3));
            return changed || favorites_changed || news || !completed.is_empty();
        }
        tx.wake_after_key(Wake::Composer.into(), std::time::Duration::from_secs(3));
        changed || favorites_changed || !completed.is_empty()
    }

    fn composer_target(&self, target: &Target) -> bool {
        self.nav.open_target() == Some(target)
            && self.nav.worker(target).is_some_and(|worker| {
                self.composer.scope.as_ref()
                    == Some(&Scope::new(target.clone(), worker.harness.as_deref()))
            })
    }

    pub fn composer_bare(&mut self, target: &Target) -> bool {
        if !self.drafts.get(target).is_some_and(|d| bare(&d.text)) {
            return false;
        }
        if self.nav.open_target() != Some(target) {
            return true;
        }
        self.open_model_favorites();
        if self.composer.available_models(target).is_some()
            && self.attachments.get(target).is_none_or(Vec::is_empty)
        {
            if let Some(draft) = self.drafts.get_mut(target) {
                draft.clear();
            }
        } else {
            self.operator.refused.insert(target.clone(), "Model or effort picker is unavailable or the draft contains files. The draft is kept; no command was sent.".into());
        }
        true
    }

    fn open_model_favorites(&mut self) {
        self.composer.picker = true;
        self.composer.filter.clear();
        self.composer.favorites_unfolded = false;
        self.composer.favorites.opened();
        self.favorites_tick();
    }

    fn choice_blocked(&self, target: &Target) -> Option<String> {
        if !self.composer_target(target) {
            return Some("This worker is no longer selected.".into());
        }
        self.send_blocked(target).or_else(|| self.live.as_ref().filter(|l| l.client.submissions().iter().any(|e| e.host == target.host && e.op == "block.send" && e.params["effort"] == target.session && target.worker.as_deref().is_some_and(|b| e.params["block"] == b) && !e.state.finished())).map(|_| "A delivery to this worker is pending or unconfirmed. Check it before choosing again.".into()))
    }

    fn waiting_for_model(&self, target: &Target) -> bool {
        self.composer.scope.as_ref().is_some_and(|scope| {
            scope.target == *target && self.composer.awaiting_model.contains_key(scope)
        })
    }

    fn effort_blocked(&self, target: &Target) -> bool {
        self.waiting_for_model(target)
            && self
                .composer
                .available_models(target)
                .is_some_and(|models| {
                    models.effort_line.as_deref() == Some("/model {model} --reasoning={effort}")
                })
    }

    fn model_shortcut(&mut self, target: &Target, event: &KeyEvent) -> bool {
        if !self.composer.picker
            || !self.composer_target(target)
            || event.mods.shift
            || event.mods.alt
            || event.mods.ctrl
        {
            return false;
        }
        let Key::Command(digit @ '1'..='9') = event.key else {
            return false;
        };
        let index = digit as usize - '1' as usize;
        let Some(model) = self
            .composer
            .available_models(target)
            .and_then(|models| self.composer.model_rows(models).0.get(index).copied())
        else {
            return false;
        };
        let pick = Pick::Model(model.id.clone());
        self.choose(target, pick);
        true
    }

    // A row's callback belongs to the harness whose catalog was rendered. The same bare model
    // ID on another harness must not turn an obsolete row into a choice for the new harness.
    fn choose_offered(&mut self, target: &Target, harness: &str, pick: Pick) {
        if self
            .composer
            .available_models(target)
            .is_some_and(|models| models.harness == harness)
        {
            self.choose(target, pick);
        }
    }

    fn choose(&mut self, target: &Target, pick: Pick) {
        if self.choice_blocked(target).is_some()
            || (matches!(pick, Pick::Effort(_)) && self.effort_blocked(target))
        {
            return;
        }
        let Some(line) = self
            .composer
            .available_models(target)
            .and_then(|models| models.line(&pick))
        else {
            return;
        };
        let Some(scope) = self.composer.scope.clone() else {
            return;
        };
        let expected_model = match &pick {
            Pick::Model(id) => Some(id.clone()),
            _ => None,
        };
        let (Some(live), Some(block)) = (&mut self.live, &target.worker) else {
            return;
        };
        let params = json!({"effort": target.session, "block": block, "text": line});
        match live.client.submit(&target.host, "block.send", params) {
            Ok(id) => {
                if let Some(model) = &expected_model {
                    self.composer
                        .awaiting_model
                        .insert(scope.clone(), model.clone());
                }
                self.composer.pending.insert(id, (scope, expected_model));
                self.operator.refused.remove(target);
            }
            Err(Rejected::NotSent(code)) => {
                self.operator.refused.insert(
                    target.clone(),
                    format!("Choice not sent ({code}). The draft is kept."),
                );
            }
            Err(Rejected::Unconfirmed(_)) => {
                self.operator.refused.insert(target.clone(), "This choice is unconfirmed. Check the original worker before choosing again. The draft is kept.".into());
            }
        }
    }

    fn pick_command(&mut self, target: &Target, id: &str, tx: &mut Tx) {
        if !self.composer_target(target) || self.composer.picker {
            return;
        }
        let Some(edit) = self.drafts.get_mut(target) else {
            return;
        };
        // Clicking an AX option may move focus away from the field before activation; verify
        // against the live query/catalog regardless of focus, then restore the same editor.
        let Some((q, skill)) = query(edit) else {
            return;
        };
        let Some(Ok(commands)) = &self.composer.commands else {
            return;
        };
        let Some(command) = search(commands, q, skill)
            .into_iter()
            .find(|c| c.typed() == id)
        else {
            return;
        };
        complete(edit, command);
        self.composer.highlighted = None;
        tx.focus(target.key("composer"), false);
    }

    pub fn composer_key(&mut self, target: &Target, event: &KeyEvent, tx: &mut Tx) -> bool {
        if event.mods != Mods::default()
            || self.mic.asking(target)
            || self.mic.recording(target)
            || !self.composer_target(target)
        {
            return false;
        }
        let Some(edit) = self.drafts.get(target) else {
            return false;
        };
        if event.key == Key::Enter && bare(&edit.text) {
            return false;
        }
        let items = self.composer.matches(target, edit);
        if items.is_empty() {
            return false;
        }
        let active = self.composer.active(edit, &items);
        match event.key {
            Key::Up | Key::Down => {
                let next = if event.key == Key::Up {
                    (active + items.len() - 1) % items.len()
                } else {
                    (active + 1) % items.len()
                };
                self.composer.highlighted =
                    Some((query(edit).unwrap().0.into(), items[next].typed()));
            }
            Key::Escape => self.composer.dismissed = Some(edit.text.clone()),
            Key::Enter | Key::Tab => {
                if event.key == Key::Enter
                    && query(edit).is_some_and(|(q, _)| q == items[active].name)
                {
                    return false;
                }
                let id = items[active].typed();
                self.pick_command(target, &id, tx);
            }
            _ => return false,
        }
        true
    }
}
