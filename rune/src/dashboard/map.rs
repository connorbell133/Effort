//! The checkout map (`shared/checkoutMap.ts`): every checkout of the repositories one or more
//! efforts on a host work in, as a tree of lanes. A lane is a checkout: a fork hangs under the
//! checkout it came from, any other under its repository's main checkout. Each lane knows the
//! efforts that know it, the effort whose burst made it (`made_in`) and the agents working there
//! with their own effort and host. Pure; a port that keeps the renderer's rules one for one.

use std::collections::{HashMap, HashSet};

use super::home::{Checkout, Home, Kind};
use crate::model::Status;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AgentState {
    Working,
    NeedsYou,
    Unfinished,
    Idle,
    Done,
}

impl AgentState {
    /// `agentState`: accepted and exited read as done.
    pub fn of(status: Status) -> Self {
        match status {
            Status::Working => Self::Working,
            Status::NeedsYou => Self::NeedsYou,
            Status::Unfinished => Self::Unfinished,
            Status::Idle => Self::Idle,
            Status::Done | Status::Accepted | Status::Exited => Self::Done,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Working => "working",
            Self::NeedsYou => "needs you",
            Self::Unfinished => "unfinished",
            Self::Idle => "idle",
            Self::Done => "done",
        }
    }

    fn busy(self) -> bool {
        matches!(self, Self::Working | Self::NeedsYou | Self::Unfinished)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Agent {
    pub id: String,
    pub name: String,
    pub effort: String,
    pub host: String,
    pub state: AgentState,
    pub writer: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trouble {
    Missing,
    TwoWriters,
    Orphan,
}

impl Trouble {
    pub fn label(self) -> &'static str {
        match self {
            Self::Missing => "missing",
            Self::TwoWriters => "two writers",
            Self::Orphan => "orphan",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Origin {
    Fork,
    Base,
    Root,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LanePr {
    pub n: u64,
    pub state: String,
    pub ci: Option<String>,
    pub merge_ready: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Lane {
    /// Host and path: two hosts can hold the same path.
    pub key: String,
    pub host: String,
    pub checkout: Checkout,
    pub name: String,
    /// The efforts whose blocks or bursts know this checkout.
    pub efforts: Vec<String>,
    /// The effort whose burst made it: the one that can merge it back or abandon it.
    pub made_in: Option<String>,
    pub parent_key: Option<String>,
    pub origin: Origin,
    pub agents: Vec<Agent>,
    pub pr: Option<LanePr>,
    pub trouble: Vec<Trouble>,
    /// Its PR is merged or closed and nobody works there any more: faded and folded.
    pub finished: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub enum RowKind {
    Lane(Box<Lane>),
    Fold {
        parent_key: String,
        count: usize,
        open: bool,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Row {
    pub kind: RowKind,
    pub depth: usize,
    pub last: bool,
    /// Whether the line of each depth carries on below this row.
    pub rails: Vec<bool>,
}

fn base(path: &str) -> String {
    let trimmed = path.trim_end_matches('/');
    trimmed.rsplit('/').next().unwrap_or(trimmed).to_owned()
}

/// `sharedByArea`: writers of separate areas, none overlapping, write the checkout once.
fn shared_by_area(c: &Checkout) -> bool {
    c.writers > 1 && !c.overlap && c.areas.as_ref().map_or(0, |a| a.len()) == c.writers as usize
}

/// `partIn`: its writer, or a writer its areas name; else a helper.
fn writes_in(c: &Checkout, name: &str) -> bool {
    c.writer.as_deref() == Some(name) || c.areas.as_ref().is_some_and(|a| a.contains_key(name))
}

/// `laneEffort`: a command on the burst that made the checkout runs in the effort that made it;
/// any other in the effort on screen when it knows the checkout, else the first that does.
pub fn lane_effort<'a>(lane: &'a Lane, home: &'a str, maker: bool) -> &'a str {
    if let (true, Some(made_in)) = (maker, &lane.made_in) {
        return made_in;
    }
    if lane.efforts.iter().any(|e| e == home) {
        home
    } else {
        lane.efforts.first().map_or(home, String::as_str)
    }
}

/// `mapLanes`: the same checkout in two efforts on one host is one lane.
pub fn lanes(homes: &[&Home]) -> Vec<Lane> {
    let mut lanes: Vec<Lane> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    // lane → (other writers, orchestrators)
    let mut writers: HashMap<String, (u32, u32)> = HashMap::new();
    for home in homes {
        let workers: HashMap<&str, _> = home
            .blocks
            .iter()
            .filter(|b| matches!(b.role.as_deref(), Some("orchestrator" | "agent")))
            .map(|b| (b.id.as_str(), b))
            .collect();
        let prs: HashMap<&str, _> = home.prs.iter().map(|p| (p.url.as_str(), p)).collect();
        for c in home.checkouts.iter().flatten() {
            // Another effort's checkout is its lane, from its own Board: this effort neither shows
            // nor acts on it, unless its own agents work there (EFT-337).
            if c.elsewhere.is_some() && !c.blocks.iter().any(|id| workers.contains_key(id.as_str()))
            {
                continue;
            }
            let key = format!("{}:{}", home.host, c.path);
            let i = *at.entry(key.clone()).or_insert_with(|| {
                lanes.push(Lane {
                    key: key.clone(),
                    host: home.host.clone(),
                    checkout: c.clone(),
                    name: base(&c.path),
                    efforts: vec![],
                    made_in: c.made_by.as_ref().map(|_| home.name.clone()),
                    parent_key: None,
                    origin: Origin::Root,
                    agents: vec![],
                    pr: None,
                    trouble: vec![],
                    finished: false,
                });
                lanes.len() - 1
            });
            let lane = &mut lanes[i];
            if lane.checkout != *c {
                // What one effort knows and another does not: a burst's record, the PR, the count.
                let k = &mut lane.checkout;
                if k.made_by.is_none() && c.made_by.is_some() {
                    lane.made_in = Some(home.name.clone());
                }
                macro_rules! fill {
                    ($($f:ident),*) => { $(if k.$f.is_none() { k.$f = c.$f.clone(); })* };
                }
                fill!(
                    branch,
                    head,
                    base,
                    base_commit,
                    parent,
                    fork,
                    made_by,
                    writer,
                    changes,
                    pr
                );
                k.own |= c.own;
                for h in &c.helpers {
                    if !k.helpers.contains(h) {
                        k.helpers.push(h.clone());
                    }
                }
                if let Some(areas) = &c.areas {
                    k.areas.get_or_insert_default().extend(areas.clone());
                }
                for b in &c.blocks {
                    if !k.blocks.contains(b) {
                        k.blocks.push(b.clone());
                    }
                }
                k.orphan &= c.orphan;
                k.missing |= c.missing;
            }
            if !lane.efforts.contains(&home.name)
                && (!c.blocks.is_empty() || c.made_by.is_some() || c.kind == Kind::Main)
            {
                lane.efforts.push(home.name.clone());
            }
            // Every effort's orchestrator writes in its main checkout; only one of them counts.
            let orch = c
                .blocks
                .iter()
                .filter(|id| {
                    workers.get(id.as_str()).and_then(|b| b.role.as_deref()) == Some("orchestrator")
                })
                .count() as u32;
            let own = if shared_by_area(c) { 1 } else { c.writers };
            let entry = writers.entry(key).or_default();
            entry.0 += own.saturating_sub(orch);
            entry.1 += orch;
            for id in &c.blocks {
                let Some(b) = workers.get(id.as_str()) else {
                    continue;
                };
                if lane.agents.iter().any(|a| a.id == *id) {
                    continue;
                }
                lane.agents.push(Agent {
                    id: id.clone(),
                    name: b.name.clone(),
                    effort: home.name.clone(),
                    host: home.host.clone(),
                    state: AgentState::of(home.status(b)),
                    writer: writes_in(c, &b.name),
                });
            }
            if let Some(pr) = &c.pr {
                let known = prs.get(pr.url.as_str());
                if lane.pr.is_none() || known.is_some() {
                    lane.pr = Some(LanePr {
                        n: pr.n,
                        state: pr.state.clone(),
                        ci: known.and_then(|p| p.ci.clone()),
                        merge_ready: known.is_some_and(|p| p.merge_ready),
                    });
                }
            }
        }
    }
    for lane in &mut lanes {
        let (w, o) = writers[&lane.key];
        let c = &mut lane.checkout;
        c.writers = w + o.min(1);
        lane.trouble = [
            (c.missing, Trouble::Missing),
            (c.writers > 1, Trouble::TwoWriters),
            (c.orphan, Trouble::Orphan),
        ]
        .into_iter()
        .filter_map(|(on, t)| on.then_some(t))
        .collect();
        lane.finished = ended(lane);
    }
    // A fork under the checkout it came from; anything else under its main checkout, off its base.
    let index: HashMap<String, usize> = lanes
        .iter()
        .enumerate()
        .map(|(i, l)| (l.key.clone(), i))
        .collect();
    for i in 0..lanes.len() {
        let c = &lanes[i].checkout;
        if c.kind == Kind::Main || c.path == c.main {
            continue;
        }
        let host = &lanes[i].host;
        let parent = c
            .parent
            .as_ref()
            .and_then(|p| index.get(&format!("{host}:{p}")))
            .copied();
        let main = index.get(&format!("{host}:{}", c.main)).copied();
        let link = match (parent, main) {
            (Some(p), _) if p != i && lanes[p].checkout.kind != Kind::Main => {
                Some((p, Origin::Fork))
            }
            (_, Some(m)) if m != i => Some((m, Origin::Base)),
            _ => None,
        };
        if let Some((p, origin)) = link {
            lanes[i].parent_key = Some(lanes[p].key.clone());
            lanes[i].origin = origin;
        }
    }
    // A cycle of parents (a record pointing back at its own fork): cut it at the lane met again.
    for i in 0..lanes.len() {
        let mut seen = HashSet::from([lanes[i].key.clone()]);
        let mut next = lanes[i].parent_key.clone();
        while let Some(p) = next {
            if seen.insert(p.clone()) {
                next = index.get(&p).and_then(|&j| lanes[j].parent_key.clone());
                continue;
            }
            let cut = index[&p];
            lanes[cut].parent_key = None;
            lanes[cut].origin = Origin::Root;
            break;
        }
    }
    keep_open(&mut lanes);
    lanes
}

/// Its PR is merged or closed and nobody works there any more.
fn ended(lane: &Lane) -> bool {
    lane.checkout.kind != Kind::Main
        && lane
            .pr
            .as_ref()
            .is_some_and(|p| p.state == "merged" || p.state == "closed")
        && !lane.agents.iter().any(|a| a.state.busy())
        && !lane.checkout.missing
}

/// A folded lane's children are not drawn: a lane is not finished while a lane below it is not.
fn keep_open(lanes: &mut [Lane]) {
    let index: HashMap<String, usize> = lanes
        .iter()
        .enumerate()
        .map(|(i, l)| (l.key.clone(), i))
        .collect();
    for i in 0..lanes.len() {
        if lanes[i].finished {
            continue;
        }
        let mut p = lanes[i]
            .parent_key
            .as_ref()
            .and_then(|k| index.get(k))
            .copied();
        while let Some(j) = p.filter(|&j| lanes[j].finished) {
            lanes[j].finished = false;
            p = lanes[j]
                .parent_key
                .as_ref()
                .and_then(|k| index.get(k))
                .copied();
        }
    }
}

/// Within a parent: lanes with someone working or waiting first, then with anyone, then by name.
fn order(a: &Lane, b: &Lane) -> std::cmp::Ordering {
    let active = |l: &Lane| {
        l.agents
            .iter()
            .any(|x| x.state != AgentState::Done && x.state != AgentState::Idle)
    };
    active(b)
        .cmp(&active(a))
        .then((!b.agents.is_empty()).cmp(&!a.agents.is_empty()))
        .then_with(|| a.name.cmp(&b.name))
}

/// `mapRows`: lanes depth first under their parents, finished lanes folded into one row per
/// parent unless it is `expanded`. With `effort`, only lanes it knows and the lanes above them.
pub fn rows(lanes: &[Lane], effort: Option<&str>, expanded: &HashSet<String>) -> Vec<Row> {
    let mut shown: Vec<Lane> = lanes.to_vec();
    if let Some(effort) = effort {
        let parent: HashMap<&str, Option<&str>> = lanes
            .iter()
            .map(|l| (l.key.as_str(), l.parent_key.as_deref()))
            .collect();
        let mut keep = HashSet::new();
        for l in lanes {
            if l.efforts.iter().any(|e| e == effort) || l.agents.iter().any(|a| a.effort == effort)
            {
                let mut k = Some(l.key.as_str());
                while let Some(key) = k.filter(|k| keep.insert(k.to_string())) {
                    k = parent.get(key).copied().flatten();
                }
            }
        }
        // Finished is judged again among the lanes shown: another effort's fork, not shown, holds
        // no lane open here.
        shown = lanes
            .iter()
            .filter(|l| keep.contains(&l.key))
            .map(|l| Lane {
                finished: ended(l),
                ..l.clone()
            })
            .collect();
        keep_open(&mut shown);
    }
    let keys: HashSet<&str> = shown.iter().map(|l| l.key.as_str()).collect();
    let mut children: HashMap<Option<&str>, Vec<&Lane>> = HashMap::new();
    for l in &shown {
        let p = l.parent_key.as_deref().filter(|p| keys.contains(p));
        children.entry(p).or_default().push(l);
    }
    let mut out = vec![];
    walk(&children, None, 0, &[], expanded, &mut out);
    out
}

fn walk(
    children: &HashMap<Option<&str>, Vec<&Lane>>,
    parent: Option<&str>,
    depth: usize,
    rails: &[bool],
    expanded: &HashSet<String>,
    out: &mut Vec<Row>,
) {
    let mut all = children.get(&parent).cloned().unwrap_or_default();
    all.sort_by(|a, b| order(a, b));
    let open = parent.is_some_and(|p| expanded.contains(p));
    let finished = if parent.is_none() {
        0
    } else {
        all.iter().filter(|l| l.finished).count()
    };
    let active: Vec<&Lane> = if open {
        let (done, live): (Vec<&Lane>, Vec<&Lane>) = all.iter().partition(|l| l.finished);
        live.into_iter().chain(done).collect()
    } else {
        all.iter()
            .copied()
            .filter(|l| parent.is_none() || !l.finished)
            .collect()
    };
    let total = active.len() + usize::from(finished > 0);
    for (i, lane) in active.iter().enumerate() {
        let last = i + 1 == total;
        out.push(Row {
            kind: RowKind::Lane(Box::new((*lane).clone())),
            depth,
            last,
            rails: rails.to_vec(),
        });
        let mut below = rails.to_vec();
        below.push(!last);
        walk(children, Some(&lane.key), depth + 1, &below, expanded, out);
    }
    if finished > 0 {
        out.push(Row {
            kind: RowKind::Fold {
                parent_key: parent.unwrap_or_default().to_owned(),
                count: finished,
                open,
            },
            depth,
            last: true,
            rails: rails.to_vec(),
        });
    }
}

/// `tipParts`: branch, uncommitted paths, PR and its checks.
pub fn tip(lane: &Lane) -> Vec<String> {
    let c = &lane.checkout;
    let mut parts = vec![c.branch.clone().unwrap_or_else(|| {
        match c.kind {
            Kind::Jj => "jj workspace",
            Kind::Folder => "folder",
            _ => "detached",
        }
        .into()
    })];
    if !c.missing {
        parts.push(match c.changes {
            None => "changes unknown".into(),
            Some(0) => "clean".into(),
            Some(n) => format!("{n} uncommitted"),
        });
    }
    if let Some(pr) = &lane.pr {
        let mut s = format!("#{} {}", pr.n, pr.state);
        if let Some(ci) = &pr.ci {
            s += &format!(" · checks {ci}");
        }
        if pr.merge_ready {
            s += " · ready";
        }
        parts.push(s);
    }
    parts
}

/// `originText`: forked from its parent, made off a base, or the repository itself.
pub fn origin_text(lane: &Lane, lanes: &[Lane]) -> String {
    let c = &lane.checkout;
    if lane.origin == Origin::Fork {
        let parent = lanes
            .iter()
            .find(|l| Some(&l.key) == lane.parent_key.as_ref())
            .map(|l| l.name.clone())
            .or_else(|| c.parent.clone())
            .unwrap_or_default();
        return format!("forked from {parent}");
    }
    if c.kind == Kind::Main {
        return "main checkout".into();
    }
    if let Some(base) = &c.base {
        return format!("off {base}");
    }
    match c.kind {
        Kind::Jj => "jj workspace",
        Kind::Folder => "folder",
        _ => "worktree",
    }
    .into()
}

#[cfg(test)]
/// `AGENT_MARK` and `agentText`: the state in a mark and words, so it reads without colour.
pub fn agent_text(a: &Agent) -> String {
    let mark = match a.state {
        AgentState::Working => "●",
        AgentState::NeedsYou => "▲",
        AgentState::Unfinished => "!",
        AgentState::Idle => "○",
        AgentState::Done => "✓",
    };
    let name = if a.writer {
        a.name.clone()
    } else {
        format!("({})", a.name)
    };
    format!("{mark} {name} {}", a.state.label())
}

#[cfg(test)]
/// `mapLines`: the map as text, as `rex-effort board` prints it.
pub fn lines(lanes: &[Lane], effort: Option<&str>, expanded: &HashSet<String>) -> Vec<String> {
    rows(lanes, effort, expanded)
        .iter()
        .map(|row| {
            let prefix = tree_prefix(row);
            match &row.kind {
                RowKind::Fold { count, open, .. } => format!(
                    "{prefix}… {count} finished{}",
                    if *open { " (shown above)" } else { "" }
                ),
                RowKind::Lane(l) => {
                    let mut parts = vec![
                        if l.host == "local" {
                            l.name.clone()
                        } else {
                            format!("{}@{}", l.name, l.host)
                        },
                        origin_text(l, lanes),
                        tip(l).join(", "),
                    ];
                    parts.extend(l.trouble.iter().map(|t| t.label().to_uppercase()));
                    parts.extend(l.agents.iter().map(agent_text));
                    format!(
                        "{prefix}{}{}",
                        parts.join("  "),
                        if l.finished { "  (finished)" } else { "" }
                    )
                }
            }
        })
        .collect()
}

#[cfg(test)]
/// `treePrefix`: "├─ ", "└─ " and "│  " as a terminal draws it.
pub fn tree_prefix(row: &Row) -> String {
    if row.depth == 0 {
        return String::new();
    }
    let mut s: String = row.rails[1..]
        .iter()
        .map(|on| if *on { "│  " } else { "   " })
        .collect();
    s += if row.last { "└─ " } else { "├─ " };
    s
}
