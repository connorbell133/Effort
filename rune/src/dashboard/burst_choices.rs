//! The Electron dashboard's Burst placement and run-only choice rules, scoped to the selected Board.

use rune::TextEdit;

use super::home::Home;
use crate::engine::{BurstSpec, burst::BurstPlacement};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) enum CheckoutChoice {
    #[default]
    Automatic,
    Known(String),
    Repo,
    Directory,
}

#[derive(Default)]
pub(super) struct Choices {
    pub checkout: CheckoutChoice,
    pub after: Option<String>,
    pub path: TextEdit,
    pub name: TextEdit,
    pub added: Vec<String>,
    pub omitted: Vec<String>,
}

pub(super) fn predecessors(home: &Home) -> Vec<(String, String)> {
    let live = home
        .blocks
        .iter()
        .filter(|b| {
            b.role.as_deref() == Some("agent")
                && home
                    .details
                    .get(&b.id)
                    .is_some_and(|d| d.checkout.is_some())
        })
        .map(|b| (b.id.clone(), b.name.clone()));
    let queued = home
        .queue
        .iter()
        .filter(|(name, status)| status != "failed" && home.queued_checkouts.contains_key(name))
        .map(|(name, _)| (name.clone(), name.clone()));
    live.chain(queued).collect()
}

fn valid_text(value: &str) -> bool {
    !value.trim().is_empty() && !value.contains('\0')
}

impl Choices {
    pub fn spec(&self, home: &Home, profile: &str) -> Result<BurstSpec, &'static str> {
        let mut spec = BurstSpec::automatic(profile);
        let name = self.name.text.trim();
        if !name.is_empty() {
            if name.encode_utf16().count() > 64 {
                return Err("64 characters at most.");
            }
            if name.contains('/') {
                return Err("No slash: it separates folders.");
            }
            if name.contains('\0')
                || (name.is_ascii() && !name.bytes().any(|c| c.is_ascii_alphanumeric()))
            {
                return Err("Needs a letter or digit: its branch is named from them.");
            }
            // The owner performs the full NFKD slug/name validation for non-ASCII text.
            spec.name = Some(name.into());
        }
        let path = self.path.text.trim();
        spec.placement = if let Some(after) = &self.after {
            if !predecessors(home).iter().any(|(id, _)| id == after) {
                return Err("The predecessor is no longer available on this effort's Board.");
            }
            BurstPlacement::After(after.clone())
        } else {
            match &self.checkout {
                CheckoutChoice::Automatic => BurstPlacement::Automatic,
                CheckoutChoice::Known(path) => {
                    if !home
                        .checkouts
                        .iter()
                        .flatten()
                        .any(|c| &c.path == path && !c.missing)
                    {
                        return Err("The checkout is no longer available on this effort's Board.");
                    }
                    BurstPlacement::Dir(path.clone())
                }
                CheckoutChoice::Repo if valid_text(path) => BurstPlacement::Repo(path.into()),
                CheckoutChoice::Directory if valid_text(path) => BurstPlacement::Dir(path.into()),
                _ => return Err("Enter a repository or directory path on this host."),
            }
        };
        if self
            .added
            .iter()
            .any(|s| !valid_text(s) || s.encode_utf16().count() > 1024)
        {
            return Err("The selected skill path is invalid.");
        }
        spec.skills = self.added.clone();
        Ok(spec)
    }
}

pub(super) fn inputs(home: &Home) -> String {
    let mut blocks: Vec<_> = home
        .details
        .iter()
        .map(|(id, detail)| (id, &detail.checkout, &detail.branch))
        .collect();
    blocks.sort();
    format!(
        "{}{:?}{blocks:?}",
        super::upkeep_inputs(home),
        home.queued_checkouts
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn selected_checkout_and_predecessor_must_be_current_on_this_board() {
        let mut board = Home::parse(&json!({
            "host":"studio", "name":"fixture",
            "blocks":[{"id":"a","name":"Worker","role":"agent","state":"working","checkout":"/fixture/a"},
                      {"id":"b","name":"Worker","role":"shell","state":"idle","checkout":"/fixture/a"}],
            "queue":[{"name":"Queued A","status":"waiting","checkout":"/fixture/a"},
                     {"name":"Queued B","status":"failed","checkout":"/fixture/a"}],
            "checkouts":[{"path":"/fixture/a","main":"/fixture","kind":"worktree"},
                         {"path":"/fixture/missing","main":"/fixture","kind":"worktree","missing":true}]
        })).unwrap();
        assert_eq!(
            predecessors(&board),
            [
                ("a".into(), "Worker".into()),
                ("Queued A".into(), "Queued A".into())
            ]
        );
        let mut choices = Choices {
            checkout: CheckoutChoice::Known("/fixture/a".into()),
            ..Choices::default()
        };
        assert_eq!(
            choices.spec(&board, "backend").unwrap().placement,
            BurstPlacement::Dir("/fixture/a".into())
        );
        choices.after = Some("Queued A".into());
        assert_eq!(
            choices.spec(&board, "backend").unwrap().placement,
            BurstPlacement::After("Queued A".into())
        );
        board.queued_checkouts.clear();
        assert!(choices.spec(&board, "backend").is_err());
        choices.after = None;
        choices.checkout = CheckoutChoice::Known("/fixture/missing".into());
        assert!(choices.spec(&board, "backend").is_err());
    }

    #[test]
    fn named_placement_and_added_skills_are_exactly_the_checked_options() {
        let board = Home::default();
        let mut choice = Choices {
            checkout: CheckoutChoice::Repo,
            ..Choices::default()
        };
        assert!(choice.spec(&board, "backend").is_err());
        choice.path.text = "  /fixture/repo  ".into();
        choice.name.text = " EFT-123  ".into();
        choice.added = vec!["/fixture/skill".into()];
        let spec = choice.spec(&board, "backend").unwrap();
        assert_eq!(
            spec.params("fixture"),
            json!({"effort":"fixture","profile":"backend","repo":"/fixture/repo","name":"EFT-123","skills":["/fixture/skill"]})
        );
        assert_eq!(
            spec.launch("fixture", "task", &["omit".into()]),
            json!({"effort":"fixture","profile":"backend","repo":"/fixture/repo","name":"EFT-123","skills":["/fixture/skill"],"task":"task","without":["omit"]})
        );
        choice.name.text = "bad/name".into();
        assert!(choice.spec(&board, "backend").is_err());
        choice.name.text = "x".repeat(65);
        assert!(choice.spec(&board, "backend").is_err());
    }
}
