//! Checkout mutation selections always come from the exact owner Board, never the merged map lane.

use serde_json::{Value, json};

use super::{
    home::{Checkout, Home, Kind},
    map::{self, Lane},
};
use crate::model::Target;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Action {
    Fork,
    CatchUp,
    MergeBack,
    Abandon,
}

impl Action {
    pub const ALL: [Action; 4] = [Self::Fork, Self::CatchUp, Self::MergeBack, Self::Abandon];

    pub fn op(self) -> &'static str {
        match self {
            Self::Fork => "fork",
            Self::CatchUp => "catch-up",
            Self::MergeBack => "merge-back",
            Self::Abandon => "abandon",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Fork => "Fork…",
            Self::CatchUp => "Catch up",
            Self::MergeBack => "Merge back",
            Self::Abandon => "Abandon",
        }
    }

    pub fn description(self) -> &'static str {
        match self {
            Self::Fork => {
                "Make a new checkout and branch from this one's last commit, for a new burst to work in."
            }
            Self::CatchUp => {
                "Merge what this checkout's base gained into it. Conflicts are listed and nothing changes."
            }
            Self::MergeBack => "Merge this fork into its parent's branch, locally.",
            Self::Abandon => {
                "Remove this checkout from the map and save its work on a branch or Jujutsu bookmark."
            }
        }
    }

    pub fn submit_label(self) -> &'static str {
        if self == Self::Fork {
            "Fork"
        } else {
            self.label()
        }
    }

    pub fn needs_name(self) -> bool {
        self == Self::Fork
    }

    fn maker(self) -> bool {
        self != Self::Fork
    }

    fn valid(self, checkout: &Checkout) -> bool {
        if !checkout.identity_complete
            || checkout.missing
            || !checkout.path.starts_with('/')
            || checkout.path.contains('\0')
        {
            return false;
        }
        if self == Self::Fork {
            // The displayed effort may fork a checkout it knows, including its own main.
            return checkout.kind != Kind::Folder;
        }
        if checkout.elsewhere.is_some() {
            return false;
        }
        if self == Self::CatchUp {
            return matches!(checkout.kind, Kind::Worktree | Kind::Jj)
                && checkout
                    .base
                    .as_deref()
                    .is_some_and(|base| !base.trim().is_empty() && !base.contains('\0'));
        }
        // Existing destructive actions must not touch an effort's own or main checkout.
        if checkout.own || checkout.kind == Kind::Main || checkout.path == checkout.main {
            return false;
        }
        match self {
            Self::MergeBack => {
                checkout.fork.as_deref().is_some_and(valid_name)
                    && checkout.parent.as_deref().is_some_and(|p| !p.is_empty())
            }
            Self::Abandon => match checkout.fork.as_deref().or(checkout.made_by.as_deref()) {
                Some(name) => valid_name(name),
                None => checkout.orphan,
            },
            Self::Fork | Self::CatchUp => false,
        }
    }
}

pub(super) fn valid_name(name: &str) -> bool {
    name.len() <= 64
        && name
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Identity {
    main: String,
    branch: Option<String>,
    head: Option<String>,
    parent: Option<String>,
    base_commit: Option<String>,
    fork: Option<String>,
}

impl Identity {
    fn from_checkout(c: &Checkout) -> Option<Self> {
        let valid_path = |p: &str| p.starts_with('/') && !p.contains('\0');
        if !valid_path(&c.main)
            || c.parent.as_deref().is_some_and(|p| !valid_path(p))
            || [&c.branch, &c.head, &c.base_commit, &c.fork]
                .into_iter()
                .flatten()
                .any(|v| v.trim().is_empty() || v.contains('\0'))
        {
            return None;
        }
        Some(Self {
            main: c.main.clone(),
            branch: c.branch.clone(),
            head: c.head.clone(),
            parent: c.parent.clone(),
            base_commit: c.base_commit.clone(),
            fork: c.fork.clone(),
        })
    }

    fn params(&self) -> Value {
        json!({"main": self.main, "branch": self.branch, "head": self.head, "parent": self.parent, "baseCommit": self.base_commit, "fork": self.fork})
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Selection {
    pub viewer: Target,
    pub owner: Target,
    pub lane: String,
    pub path: String,
    pub name: String,
    pub action: Action,
    identity: Identity,
}

impl Selection {
    pub fn resolve(viewer: &Target, lane: &Lane, homes: &[&Home], action: Action) -> Option<Self> {
        if lane.host != viewer.host || viewer.worker.is_some() {
            return None;
        }
        let path = &lane.checkout.path;
        let owner = map::lane_effort(lane, &viewer.session, action.maker());
        let records = homes.iter().filter(|h| h.host == lane.host).flat_map(|h| {
            h.checkouts
                .iter()
                .flatten()
                .filter(move |c| &c.path == path)
                .map(move |c| (*h, c))
        });
        let selected = if !action.maker() {
            // Fork uses the displayed effort when that Board knows the source, otherwise the
            // map's first known effort. Never borrow a conflicting owner's merged identity.
            let mut known = records.filter(|(home, _)| home.name == owner);
            let selected = known.next()?;
            if known.next().is_some() {
                return None;
            }
            selected
        } else {
            // A conflicting claim must never choose the first project effort's record.
            let candidates: Vec<_> = records.filter(|(_, c)| c.elsewhere.is_none()).collect();
            if candidates
                .iter()
                .filter(|(_, c)| c.made_by.is_some() || c.fork.is_some())
                .count()
                > 1
            {
                return None;
            }
            let claim = candidates
                .iter()
                .find(|(_, c)| c.made_by.is_some() || c.fork.is_some());
            match claim {
                Some((home, _)) if lane.made_in.as_ref().is_some_and(|made| made != &home.name) => {
                    return None;
                }
                Some(pair) => *pair,
                None => candidates.into_iter().find(|(h, _)| h.name == owner)?,
            }
        };
        let (home, checkout) = selected;
        if !action.valid(checkout) {
            return None;
        }
        Some(Self {
            viewer: viewer.clone(),
            owner: Target::session(&home.host, &home.name),
            lane: lane.key.clone(),
            path: checkout.path.clone(),
            name: lane.name.clone(),
            action,
            identity: Identity::from_checkout(checkout)?,
        })
    }

    pub fn summary(&self) -> String {
        let branch = self.identity.branch.as_deref().unwrap_or("unknown branch");
        let head = self.identity.head.as_deref().unwrap_or("unknown commit");
        let parent = self.identity.parent.as_deref().unwrap_or("no parent");
        format!("Branch: {branch} · Commit: {head} · Parent: {parent}")
    }

    pub fn request(&self, name: Option<&str>) -> Option<Value> {
        let mut request = json!({"effort":self.owner.session,"action":self.action.op(),"path":self.path,"expected":self.identity.params()});
        if self.action.needs_name() {
            let name = name?.trim();
            if !valid_name(name) {
                return None;
            }
            request["name"] = name.into();
        }
        Some(request)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn checkout(override_fields: Value) -> Value {
        let mut record = json!({
            "path":"/fixture/fork","main":"/fixture","kind":"worktree",
            "branch":"feature","head":"head","base":"main","base_commit":"base",
            "parent":"/fixture","made_by":"maker","fork":"feature","own":false
        });
        record
            .as_object_mut()
            .unwrap()
            .extend(override_fields.as_object().unwrap().clone());
        record
    }

    fn board(host: &str, effort: &str, checkout: Value) -> Home {
        Home::parse(&json!({"host":host,"name":effort,"blocks":[],"checkouts":[checkout]})).unwrap()
    }

    fn selected(action: Action, checkout: Value) -> Option<Selection> {
        let home = board("local", "fixture", checkout);
        let lanes = map::lanes(&[&home]);
        Selection::resolve(
            &Target::session("local", "fixture"),
            lanes.first()?,
            &[&home],
            action,
        )
    }

    #[test]
    fn maker_identity_is_not_taken_from_the_merged_project_lane() {
        let viewer = board(
            "local",
            "viewer",
            checkout(json!({"made_by":null,"fork":null,"head":"previous"})),
        );
        let owner = board("local", "owner", checkout(json!({})));
        let other_host = board("studio", "owner", checkout(json!({"head":"studio"})));
        let homes = [&viewer, &owner, &other_host];
        let lanes = map::lanes(&homes);
        let lane = lanes.iter().find(|l| l.host == "local").unwrap();
        let s = Selection::resolve(
            &Target::session("local", "viewer"),
            lane,
            &homes,
            Action::MergeBack,
        )
        .unwrap();
        assert_eq!(s.owner, Target::session("local", "owner"));
        assert_eq!(
            s.request(None).unwrap(),
            json!({"effort":"owner","action":"merge-back","path":"/fixture/fork","expected":{"main":"/fixture","branch":"feature","head":"head","parent":"/fixture","baseCommit":"base","fork":"feature"}})
        );
        let changed = board("local", "owner", checkout(json!({"head":"updated"})));
        let homes = [&viewer, &changed];
        let current =
            Selection::resolve(&s.viewer, &map::lanes(&homes)[0], &homes, Action::MergeBack)
                .unwrap();
        assert_ne!(current, s);
        let competing = board("local", "competing", checkout(json!({})));
        let homes = [&viewer, &owner, &competing];
        assert!(
            Selection::resolve(&s.viewer, &map::lanes(&homes)[0], &homes, Action::MergeBack)
                .is_none()
        );
    }

    #[test]
    fn refuses_nonapplicable_incomplete_and_protected_checkouts() {
        for fields in [
            json!({"missing":true}),
            json!({"own":true}),
            json!({"kind":"main"}),
            json!({"path":"/fixture"}),
            json!({"elsewhere":{"effort":"other","what":"its burst"}}),
            json!({"head":4}),
            json!({"parent":"relative"}),
            json!({"fork":"bad/name"}),
        ] {
            assert!(
                selected(Action::MergeBack, checkout(fields.clone())).is_none(),
                "{fields}"
            );
            assert!(
                selected(Action::Abandon, checkout(fields.clone())).is_none(),
                "{fields}"
            );
        }
        let mut incomplete = checkout(json!({}));
        incomplete.as_object_mut().unwrap().remove("base_commit");
        assert!(selected(Action::MergeBack, incomplete).is_none());
        assert!(selected(Action::MergeBack, checkout(json!({"fork":null}))).is_none());
        assert!(
            selected(
                Action::Abandon,
                checkout(json!({"fork":null,"made_by":null}))
            )
            .is_none()
        );
        assert!(
            selected(
                Action::Abandon,
                checkout(json!({"fork":null,"made_by":null,"orphan":true}))
            )
            .is_some()
        );
    }
    #[test]
    fn fork_uses_the_viewers_known_source_while_catch_up_uses_the_maker() {
        // A checkout claimed by another effort remains known to this viewer when its own
        // agent works there. Otherwise the map intentionally excludes the viewer's claim.
        let viewer = Home::parse(&json!({
            "host":"local","name":"viewer",
            "blocks":[{"id":"viewer-agent","name":"Viewer Agent","role":"agent","state":"idle"}],
            "checkouts":[checkout(json!({
                "made_by":null,"fork":null,"head":"viewer-tip","blocks":["viewer-agent"],
                "elsewhere":{"effort":"maker","what":"its burst"}
            }))]
        }))
        .unwrap();
        let maker = board("local", "maker", checkout(json!({"head":"maker-tip"})));
        let remote = board("studio", "viewer", checkout(json!({"head":"remote-tip"})));
        let homes = [&viewer, &maker, &remote];
        let lanes = map::lanes(&homes);
        let lane = lanes.iter().find(|l| l.host == "local").unwrap();
        let target = Target::session("local", "viewer");
        let fork = Selection::resolve(&target, lane, &homes, Action::Fork).unwrap();
        assert_eq!(fork.owner, target);
        assert_eq!(
            fork.request(Some("  fixture-fork  ")).unwrap()["expected"]["head"],
            "viewer-tip"
        );
        assert_eq!(
            fork.request(Some("  fixture-fork  ")).unwrap()["name"],
            "fixture-fork"
        );
        for invalid in ["", "bad/name", "-bad", "hello world"] {
            assert!(fork.request(Some(invalid)).is_none());
        }
        assert!(fork.request(None).is_none());
        let catch = Selection::resolve(&target, lane, &homes, Action::CatchUp).unwrap();
        assert_eq!(catch.owner, Target::session("local", "maker"));
        let params = catch.request(None).unwrap();
        assert_eq!(params["action"], "catch-up");
        assert_eq!(params["expected"]["head"], "maker-tip");
        assert!(params.get("name").is_none());
    }

    #[test]
    fn fork_accepts_main_and_catch_up_requires_a_known_worktree_base() {
        let main = checkout(
            json!({"path":"/fixture","kind":"main","own":true,"fork":null,"made_by":null,"parent":null,"base":null,"base_commit":null}),
        );
        let fork = selected(Action::Fork, main.clone()).unwrap();
        assert_eq!(fork.request(Some("feature-1")).unwrap()["path"], "/fixture");
        assert!(selected(Action::CatchUp, main).is_none());
        for invalid in [
            json!({"missing":true}),
            json!({"kind":"folder"}),
            json!({"head":4}),
        ] {
            assert!(selected(Action::Fork, checkout(invalid)).is_none());
        }
        for invalid in [
            json!({"missing":true}),
            json!({"kind":"folder"}),
            json!({"base":null}),
            json!({"base":""}),
        ] {
            assert!(selected(Action::CatchUp, checkout(invalid)).is_none());
        }
        assert!(selected(Action::CatchUp, checkout(json!({"kind":"jj","own":true}))).is_some());
    }
}
