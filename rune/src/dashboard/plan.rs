//! Presentation of owner upkeep lines, corresponding to dashboard.logic.ts's upkeepPlan.
//! Parsed labels never select resources by themselves: a checkbox requires an exact owner skip key.

use super::archive::{Preview, Resource};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Kind {
    Retire,
    Remove,
    Forget,
    Update,
    Kept,
    Other,
}

impl Kind {
    pub fn key(self) -> &'static str {
        match self {
            Self::Retire => "retire",
            Self::Remove => "remove",
            Self::Forget => "forget",
            Self::Update => "update",
            Self::Kept => "kept",
            Self::Other => "other",
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            Self::Retire => "Retire",
            Self::Remove => "Remove worktree and branch",
            Self::Forget => "Forget finished bursts",
            Self::Update => "Update checkouts",
            Self::Kept => "Kept",
            Self::Other => "Other",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Item {
    pub name: String,
    pub detail: Option<String>,
    pub title: Option<String>,
    pub skip_hint: Option<String>,
    pub owner: Option<Resource>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Section {
    pub kind: Kind,
    pub items: Vec<Item>,
}

fn item(name: &str, detail: Option<String>, title: Option<&str>, skip: Option<&str>) -> Item {
    Item {
        name: name.into(),
        detail,
        title: title.map(str::to_owned),
        skip_hint: skip.map(str::to_owned),
        owner: None,
    }
}
fn base(path: &str) -> &str {
    let path = path.trim_end_matches('/');
    path.rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or(path)
}
fn remove(step: &str) -> Option<Item> {
    let (fork, tail) = if let Some(fork) = step.strip_prefix("remove fork ") {
        let (name, tail) = fork.split_once(": ")?;
        (Some(name), tail)
    } else {
        (None, step.strip_prefix("remove ")?)
    };
    let (path, tail) = tail.split_once(" and branch ")?;
    if !path.starts_with('/') {
        return None;
    }
    let (branch, tail) = tail.split_once(" (")?;
    if branch.is_empty() || branch.chars().any(char::is_whitespace) {
        return None;
    }
    let (reason, extra) = tail.split_once(')')?;
    if !extra.is_empty() && !extra.starts_with("; ignored files go with it: ") {
        return None;
    }
    let summary = if fork.is_some() {
        format!("merged into {}", reason.strip_prefix("merged back into ")?)
    } else {
        let n = reason.strip_prefix('#')?.strip_suffix(" merged")?;
        if n.is_empty() || !n.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        reason.into()
    };
    Some(item(
        fork.unwrap_or_else(|| base(path)),
        Some(format!("{branch} · {summary}{extra}")),
        Some(path),
        Some(fork.unwrap_or(path)),
    ))
}

fn parse(line: &str) -> Vec<(Kind, Item)> {
    let step = line.strip_prefix("would ").unwrap_or(line);
    if line
        .strip_prefix("rex-effort ")
        .and_then(|r| r.strip_suffix(" --yes does it"))
        .is_some_and(|command| !command.is_empty() && !command.chars().any(char::is_whitespace))
    {
        return vec![];
    }
    if let Some(rest) = step.strip_prefix("retire ").filter(|s| !s.is_empty()) {
        let (name, title) = rest
            .split_once(" → ")
            .map_or((rest, None), |(name, title)| (name, Some(title)));
        return vec![(Kind::Retire, item(name, None, title, Some(name)))];
    }
    if let Some(row) = remove(step) {
        return vec![(Kind::Remove, row)];
    }
    if let Some((name, path)) = line
        .strip_prefix("would archive fork ")
        .and_then(|s| s.strip_suffix(") with its files and a recovery bookmark"))
        .and_then(|s| s.split_once(" ("))
        .filter(|(_, p)| p.starts_with('/'))
    {
        return vec![(
            Kind::Other,
            item(
                name,
                Some("Archive files and create a recovery bookmark".into()),
                Some(path),
                Some(name),
            ),
        )];
    }
    if let Some((path, branch)) = line
        .strip_prefix("would update ")
        .and_then(|s| s.strip_suffix(')'))
        .and_then(|s| s.rsplit_once(" ("))
        .filter(|(p, b)| p.starts_with('/') && !b.contains(['(', ')']))
    {
        return vec![(
            Kind::Update,
            item(
                base(path),
                Some(format!("Fast-forward {branch}")),
                Some(path),
                Some(path),
            ),
        )];
    }
    if let Some((n, _)) = step
        .strip_prefix("free the holds of ")
        .and_then(|s| s.split_once(" block"))
        .filter(|(n, r)| {
            !n.is_empty()
                && n.bytes().all(|b| b.is_ascii_digit())
                && matches!(
                    *r,
                    " that is gone" | " that are gone" | "s that is gone" | "s that are gone"
                )
        })
    {
        return vec![(
            Kind::Other,
            item(
                &format!("Holds of {n} gone block{}", if n == "1" { "" } else { "s" }),
                None,
                None,
                Some("holds of gone blocks"),
            ),
        )];
    }
    if let Some((name, detail)) = line.strip_prefix("kept ").and_then(|s| s.split_once(": ")) {
        let path = name.starts_with('/');
        return vec![(
            Kind::Kept,
            item(
                if path { base(name) } else { name },
                Some(detail.into()),
                path.then_some(name),
                None,
            ),
        )];
    }
    if let Some((prefix, names)) = step
        .strip_prefix("forget ")
        .and_then(|s| s.split_once(": "))
        && prefix.split_once(" finished ").is_some_and(|(n, tail)| {
            !n.is_empty()
                && n.bytes().all(|b| b.is_ascii_digit())
                && matches!(tail, "burst" | "bursts")
        })
    {
        return names
            .split(", ")
            .map(|name| (Kind::Forget, item(name, None, None, Some(name))))
            .collect();
    }
    // Another branch is checked out there, so nothing in the checkout changed.
    if let Some((path, _)) = line
        .strip_suffix(", fetched only")
        .and_then(|s| s.split_once(": on "))
        .filter(|(p, _)| p.starts_with('/'))
    {
        let detail = line[path.len() + 2..].to_owned();
        return vec![(Kind::Kept, item(base(path), Some(detail), Some(path), None))];
    }
    if let Some((path, detail)) = line
        .split_once(": ")
        .filter(|(p, _)| p.starts_with('/') && !p.chars().any(char::is_whitespace))
    {
        return vec![(
            Kind::Update,
            item(base(path), Some(detail.into()), Some(path), None),
        )];
    }
    let sentence = super::archive::sentence(line);
    vec![(Kind::Other, item(&sentence, None, None, None))]
}

pub(super) fn sections(lines: &[String]) -> Vec<Section> {
    let mut groups = std::collections::BTreeMap::<Kind, Vec<Item>>::new();
    for (kind, row) in lines.iter().flat_map(|line| parse(line)) {
        let items = groups.entry(kind).or_default();
        if !items
            .iter()
            .any(|i| i.name == row.name && i.detail == row.detail)
        {
            items.push(row);
        }
    }
    groups
        .into_iter()
        .map(|(kind, items)| Section { kind, items })
        .collect()
}

/// Bind every skip group exactly once using the authority in upkeep.preview. Unknown display
/// formats retain the owner's resource label and checkbox, so visual parsing cannot hide a choice.
pub(super) fn for_preview(preview: &Preview) -> Vec<Section> {
    let mut sections = sections(&preview.lines);
    let mut used = std::collections::HashSet::new();
    for section in &mut sections {
        for row in &mut section.items {
            if let Some(resource) = preview
                .resources
                .iter()
                .find(|r| r.skip_key.is_some() && r.skip_key == row.skip_hint)
                && used.insert(resource.skip_key.clone().unwrap())
            {
                row.owner = Some(resource.clone());
            }
        }
    }
    let remaining: Vec<_> = preview
        .resources
        .iter()
        .filter(|r| r.skip_key.as_ref().is_some_and(|k| used.insert(k.clone())))
        .map(|r| Item {
            name: r.label.clone(),
            detail: None,
            title: None,
            skip_hint: r.skip_key.clone(),
            owner: Some(r.clone()),
        })
        .collect();
    if !remaining.is_empty() {
        if let Some(last) = sections.last_mut().filter(|s| s.kind == Kind::Other) {
            last.items.extend(remaining);
        } else {
            sections.push(Section {
                kind: Kind::Other,
                items: remaining,
            });
        }
    }
    sections
}

pub(super) fn summary(lines: &[String]) -> String {
    sections(lines)
        .iter()
        .filter(|s| s.kind != Kind::Kept)
        .map(|s| format!("{}: {}", s.kind.label(), s.items.len()))
        .collect::<Vec<_>>()
        .join(" · ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dashboard::Upkeep;

    #[test]
    fn groups_match_the_reference_renderer_plan() {
        let lines = [
            "kept /wt/demo-example-b: its branch has commits that are not in the merged PR",
            "would remove /wt/demo-example-a and branch feat/example-a (#2 merged)",
            "kept /wt/rex-effort-mac-app: Orchestrator still works in it",
            "kept /wt/rex-effort-mac-app: Orchestrator still works in it",
            "would retire sample-chat",
            "/repo/rex-effort: main is up to date",
            "would forget 2 finished bursts: sample-menu, sample-review",
            "rex-effort sweep --yes does it",
            "something new",
            "would tidy something new",
        ]
        .map(String::from);
        let plan = sections(&lines);
        let projected: Vec<_> = plan
            .iter()
            .map(|s| {
                (
                    s.kind,
                    s.items.iter().map(|i| i.name.as_str()).collect::<Vec<_>>(),
                )
            })
            .collect();
        assert_eq!(
            projected,
            [
                (Kind::Retire, vec!["sample-chat"]),
                (Kind::Remove, vec!["demo-example-a"]),
                (Kind::Forget, vec!["sample-menu", "sample-review"]),
                (Kind::Update, vec!["rex-effort"]),
                (Kind::Kept, vec!["demo-example-b", "rex-effort-mac-app"]),
                (Kind::Other, vec!["Something new", "Tidy something new"])
            ]
        );
        assert_eq!(
            plan[1].items[0].detail.as_deref(),
            Some("feat/example-a · #2 merged")
        );
        assert_eq!(
            plan[1].items[0].skip_hint.as_deref(),
            Some("/wt/demo-example-a")
        );
        assert_eq!(
            summary(&lines),
            "Retire: 1 · Remove worktree and branch: 1 · Forget finished bursts: 2 · Update checkouts: 1 · Other: 2"
        );
    }

    #[test]
    fn a_checkout_that_was_only_fetched_is_kept_not_counted_as_updated() {
        let fetched = "/Users/me/My Repo: on feat/x, fetched only".to_owned();
        let kept = Section {
            kind: Kind::Kept,
            items: vec![item(
                "My Repo",
                Some("on feat/x, fetched only".into()),
                Some("/Users/me/My Repo"),
                None,
            )],
        };
        assert_eq!(sections(std::slice::from_ref(&fetched)), [kept]);
        let lines = [fetched, "/repo/b: main is up to date".into()];
        assert_eq!(summary(&lines), "Update checkouts: 1");
        assert_eq!(summary(&lines[..1]), "");
    }

    #[test]
    fn the_plan_displays_exact_owner_skip_groups_without_guessing() {
        let preview = Preview {
            action: Upkeep::Sweep,
            host: "local".into(),
            effort: "fixture".into(),
            block: None,
            inputs: "".into(),
            lines: [
                "would retire Worker A",
                "would update /fixture (main)",
                "would free the holds of 2 blocks that are gone",
                "kept /fixture/other: Writer still works in it",
            ]
            .map(String::from)
            .into(),
            resources: vec![
                Resource {
                    id: "a".into(),
                    fingerprint: "1".into(),
                    label: "Worker A".into(),
                    skip_key: Some("Worker A".into()),
                },
                Resource {
                    id: "b".into(),
                    fingerprint: "2".into(),
                    label: "Another resource in the same group".into(),
                    skip_key: Some("Worker A".into()),
                },
                Resource {
                    id: "c".into(),
                    fingerprint: "3".into(),
                    label: "New owner operation".into(),
                    skip_key: Some("new-action".into()),
                },
            ],
        };
        let plan = for_preview(&preview);
        assert_eq!(
            plan[0].items[0].owner.as_ref().map(|r| r.id.as_str()),
            Some("a")
        );
        assert_eq!(
            plan[1].items[0].detail.as_deref(),
            Some("Fast-forward main")
        );
        assert!(
            plan[1].items[0].owner.is_none(),
            "A matching display path without an owner group is never interactive"
        );
        let owner_ids: Vec<_> = plan
            .iter()
            .flat_map(|s| &s.items)
            .filter_map(|i| i.owner.as_ref().map(|r| r.id.as_str()))
            .collect();
        assert_eq!(owner_ids, ["a", "c"]);
        assert!(
            plan.iter().find(|s| s.kind == Kind::Kept).unwrap().items[0]
                .owner
                .is_none()
        );
        assert!(
            plan.last()
                .unwrap()
                .items
                .iter()
                .any(|i| i.skip_hint.as_deref() == Some("holds of gone blocks"))
        );
    }
}
