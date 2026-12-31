//! What the effort dashboard reads from one effort's Board (`board --json`, `EffortHome`): its
//! blocks, PRs, checkouts and which blocks the inbox names. Pure; the engine's fields keep their
//! meaning and nothing is inferred from names.

use std::collections::{BTreeMap, HashMap, HashSet};

use serde_json::Value;

use crate::model::{Status, Worker};

/// One effort's Board on one host.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Home {
    pub host: String,
    /// The engine's effort name (its config), which upkeep and actions take.
    pub name: String,
    /// `home.engine`: who acts for the effort (`serve`, `board`), `None` when no one does, and
    /// `Unknown` when the Board does not say.
    pub engine: Option<Option<String>>,
    pub blocks: Vec<Worker>,
    pub prs: Vec<Pr>,
    pub tickets: Vec<Ticket>,
    pub work_sources: [Option<String>; 2],
    /// `None` for a Board without checkouts (an older owner): the map is not shown.
    pub checkouts: Option<Vec<Checkout>>,
    /// Blocks with an actionable ask or merge decision, and blocks that reported done.
    pub asks: HashSet<String>,
    pub reported: HashSet<String>,
    /// Actionable asks and merge decisions: the Needs you count.
    pub needs_you: usize,
    /// Queued bursts as (name, status): a cleanup preview reads them.
    pub queue: Vec<(String, String)>,
    /// Checkout paths of queued bursts, so dependencies remain owner-scoped.
    pub queued_checkouts: BTreeMap<String, String>,
    /// `home.orchestrator`: the lead's block ID.
    pub orchestrator: Option<String>,
    /// `home.at`, the Board's last activity when the portfolio does not say.
    pub at: Option<String>,
    /// `home.prs_at`: absent on a Board that does not check PRs (no metric), else when it last did.
    pub prs_at: Option<Option<String>>,
    /// `revision`: the host that observed this Board and when.
    pub observed: Option<(String, String)>,
    /// Asks and merge decisions, in `needsYou` order (asks first).
    pub needs: Vec<Need>,
    /// What the Blocks table says of each block beyond its row: its parent, task and `now`.
    pub details: HashMap<String, Detail>,
    /// Each block's work round, checkout and rejection, which a verdict binds to.
    pub work: HashMap<String, crate::work_review::Work>,
    /// When each completion report (`InboxItem.id`) was made: the DONE a verdict judges.
    pub reported_at: HashMap<String, String>,
}

/// One `needsYou` row.
#[derive(Clone, Debug, PartialEq)]
pub struct Need {
    pub id: String,
    pub merge: bool,
    pub block: Option<String>,
    pub title: String,
    pub text: String,
    pub actionable: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Detail {
    pub parent: Option<String>,
    pub task: String,
    pub now: String,
    pub unfinished: Option<String>,
    /// The harness it runs (`claude`, `codex`, …), when the Board says.
    pub harness: Option<String>,
    /// A profile identifies a burst even when it runs a plain command.
    pub profile: Option<String>,
    /// Its checkout's path, the branch the Board saw it on and its role there (`writer`, `helper`).
    pub checkout: Option<String>,
    pub branch: Option<String>,
    pub checkout_role: Option<String>,
    /// A block with an open PR is not a settled DONE burst.
    pub open_pr: bool,
    pub ports: Vec<u64>,
    pub holds: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Pr {
    pub url: String,
    pub state: String,
    pub ci: Option<String>,
    pub merge_ready: bool,
    pub repo: Option<String>,
    pub number: Option<u64>,
    pub title: Option<String>,
    pub review: Option<String>,
    pub block: Option<String>,
    pub draft: bool,
    pub linked: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Ticket {
    pub id: String,
    pub title: String,
    pub state: String,
    pub parent: Option<String>,
    pub prs: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Main,
    Worktree,
    Jj,
    Folder,
}

/// `Checkout` in `shared/effort.ts`, as far as the map and upkeep read it.
#[derive(Clone, Debug, PartialEq)]
pub struct Checkout {
    pub path: String,
    pub main: String,
    pub kind: Kind,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub base: Option<String>,
    pub base_commit: Option<String>,
    pub parent: Option<String>,
    pub fork: Option<String>,
    pub own: bool,
    /// Whether the owner supplied all required nullable identity fields.
    pub identity_complete: bool,
    pub made_by: Option<String>,
    pub writer: Option<String>,
    pub helpers: Vec<String>,
    pub writers: u32,
    pub blocks: Vec<String>,
    pub changes: Option<u64>,
    pub pr: Option<CheckoutPr>,
    pub orphan: bool,
    /// Another effort whose records name it (`effort`, `what`): never this effort's to act on.
    pub elsewhere: Option<(String, String)>,
    pub missing: bool,
    pub areas: Option<BTreeMap<String, Vec<String>>>,
    pub overlap: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CheckoutPr {
    pub n: u64,
    pub state: String,
    pub url: String,
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(string)
        .collect()
}

fn string(v: &Value) -> Option<String> {
    v.as_str().map(str::to_owned)
}

impl Home {
    /// `None` when the Board lacks its identity or a block lacks its own; optional parts that
    /// are malformed read as absent, as the renderer shows what it can.
    pub fn parse(board: &Value) -> Option<Self> {
        let blocks = board["blocks"]
            .as_array()?
            .iter()
            .map(|b| {
                Some(Worker {
                    id: string(&b["id"])?,
                    name: string(&b["name"])?,
                    state: string(&b["state"])?,
                    accepted: b["verdict"]["verdict"] == "accepted"
                        && b["verdict"]["stale_at"].is_null(),
                    unfinished: b["unfinished"].as_str().is_some_and(|u| !u.is_empty()),
                    reported_done: b["reported_done"].as_bool(),
                    role: string(&b["role"]),
                    since: string(&b["since"]),
                    cwd: string(&b["cwd"]),
                    ..Worker::default()
                })
            })
            .collect::<Option<Vec<_>>>()?;
        let details = board["blocks"]
            .as_array()?
            .iter()
            .filter_map(|b| {
                let text = |k: &str| string(&b[k]).unwrap_or_default();
                Some((
                    string(&b["id"])?,
                    Detail {
                        parent: string(&b["parent"]),
                        task: text("task"),
                        now: text("now"),
                        unfinished: string(&b["unfinished"]).filter(|u| !u.is_empty()),
                        harness: string(&b["harness"]).filter(|h| !h.is_empty()),
                        profile: string(&b["profile"]),
                        checkout: string(&b["checkout"]).filter(|c| !c.is_empty()),
                        branch: string(&b["branch"]),
                        checkout_role: string(&b["checkout_role"]),
                        open_pr: b["prs"]
                            .as_array()
                            .is_some_and(|prs| prs.iter().any(|pr| pr["state"] == "open")),
                        ports: b["ports"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(Value::as_u64)
                            .collect(),
                        holds: strings(&b["holds"]),
                    },
                ))
            })
            .collect();
        let item = |i: &Value| {
            Some(Need {
                id: string(&i["id"])?,
                merge: i["kind"] == "merge",
                block: string(&i["block"]),
                title: string(&i["title"]).unwrap_or_default(),
                text: string(&i["text"]).unwrap_or_default(),
                actionable: i.get("confirmed_at").is_none(),
            })
        };
        let inbox = board["inbox"].as_array().cloned().unwrap_or_default();
        let needs = ["ask", "merge"]
            .iter()
            .flat_map(|k| inbox.iter().filter(move |i| i["kind"] == *k))
            .filter_map(item)
            .collect();
        let work = board["blocks"]
            .as_array()?
            .iter()
            .filter_map(|b| Some((string(&b["id"])?, crate::work_review::Work::parse(b)?)))
            .collect();
        let reported_at = inbox
            .iter()
            .filter(|i| i["kind"] == "done")
            .filter_map(|i| string(&i["id"]).zip(string(&i["at"]).filter(|at| !at.is_empty())))
            .collect();
        let mut asks = HashSet::new();
        let mut reported = HashSet::new();
        let mut needs_you = 0;
        for item in board["inbox"].as_array().into_iter().flatten() {
            let actionable = item.get("confirmed_at").is_none();
            let block = string(&item["block"]);
            match item["kind"].as_str() {
                Some("ask" | "merge") => {
                    needs_you += usize::from(actionable);
                    asks.extend(block.filter(|_| actionable));
                }
                Some("done") => reported.extend(block),
                _ => {}
            }
        }
        Some(Self {
            host: string(&board["host"])?,
            name: string(&board["name"])?,
            engine: board.get("engine").map(string),
            blocks,
            prs: board["prs"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|p| {
                    Some(Pr {
                        url: string(&p["url"])?,
                        state: string(&p["state"])?,
                        ci: string(&p["ci"]),
                        merge_ready: p["merge_ready"] == true,
                        repo: string(&p["repo"]),
                        number: p["n"].as_u64(),
                        title: string(&p["title"]),
                        review: string(&p["review"]),
                        block: string(&p["block"]),
                        draft: p["draft"] == true,
                        linked: p["via"].as_str().is_some_and(|via| !via.is_empty()),
                    })
                })
                .collect(),
            tickets: board["tickets"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|ticket| {
                    Some(Ticket {
                        id: string(&ticket["id"])?,
                        title: string(&ticket["title"])?,
                        state: string(&ticket["state"])?,
                        parent: string(&ticket["parent"]),
                        prs: strings(&ticket["prs"]),
                    })
                })
                .collect(),
            work_sources: ["github", "linear"].map(|source| string(&board["workSources"][source])),
            checkouts: board["checkouts"]
                .as_array()
                .map(|all| all.iter().filter_map(checkout).collect()),
            asks,
            reported,
            needs_you,
            queue: board["queue"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|q| Some((string(&q["name"])?, string(&q["status"])?)))
                .collect(),
            queued_checkouts: board["queue"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|q| {
                    Some((
                        string(&q["name"])?,
                        string(&q["checkout"]).filter(|p| !p.is_empty())?,
                    ))
                })
                .collect(),
            orchestrator: string(&board["orchestrator"]),
            at: string(&board["at"]),
            prs_at: board.get("prs_at").map(string),
            observed: string(&board["revision"]["host"])
                .zip(string(&board["revision"]["observedAt"])),
            needs,
            details,
            work,
            reported_at,
        })
    }

    /// `agentRows`: the orchestrator, then every agent burst after its parent, with its depth.
    pub fn agent_rows(&self) -> Vec<(&Worker, usize)> {
        let agents: Vec<&Worker> = self
            .blocks
            .iter()
            .filter(|b| b.role.as_deref() == Some("agent"))
            .collect();
        let ids: HashSet<&str> = agents.iter().map(|b| b.id.as_str()).collect();
        // `blockHierarchy`: a parent outside the agents, or one on a cycle, makes a root.
        let parent = |id: &str| {
            self.details
                .get(id)
                .and_then(|d| d.parent.as_deref())
                .filter(|p| ids.contains(p))
        };
        let on_cycle = |id: &str| {
            let mut seen = HashSet::new();
            let mut at = Some(id);
            while let Some(x) = at {
                if !seen.insert(x) {
                    return true;
                }
                at = parent(x);
            }
            false
        };
        let root = |b: &Worker| parent(&b.id).is_none() || on_cycle(&b.id);
        let mut rows: Vec<(&Worker, usize)> = self
            .orchestrator
            .as_ref()
            .and_then(|o| self.blocks.iter().find(|b| &b.id == o))
            .map(|b| (b, 0))
            .into_iter()
            .collect();
        let mut stack: Vec<(&Worker, usize)> = agents
            .iter()
            .rev()
            .filter(|b| root(b))
            .map(|b| (*b, 0))
            .collect();
        while let Some((b, depth)) = stack.pop() {
            rows.push((b, depth));
            let children = agents
                .iter()
                .rev()
                .filter(|c| !root(c) && parent(&c.id) == Some(b.id.as_str()));
            stack.extend(children.map(|c| (*c, depth + 1)));
        }
        rows
    }

    /// The block's one status (`statusIn`), as the sidebar and Inbox show it.
    pub fn status(&self, block: &Worker) -> Status {
        Status::of(
            block,
            self.asks.contains(&block.id),
            self.reported.contains(&block.id),
        )
    }
}

fn checkout(c: &Value) -> Option<Checkout> {
    Some(Checkout {
        path: string(&c["path"])?,
        main: string(&c["main"])?,
        kind: match c["kind"].as_str()? {
            "main" => Kind::Main,
            "worktree" => Kind::Worktree,
            "jj" => Kind::Jj,
            "folder" => Kind::Folder,
            _ => return None,
        },
        branch: string(&c["branch"]),
        head: string(&c["head"]),
        base: string(&c["base"]),
        base_commit: string(&c["base_commit"]),
        parent: string(&c["parent"]),
        fork: string(&c["fork"]),
        own: c["own"] == true,
        identity_complete: ["branch", "head", "parent", "base_commit"]
            .iter()
            .all(|k| c.get(k).is_some_and(|v| v.is_null() || v.is_string()))
            && c.get("fork").is_none_or(|v| v.is_null() || v.is_string())
            && c.get("own").is_none_or(Value::is_boolean),
        made_by: string(&c["made_by"]),
        writer: string(&c["writer"]),
        helpers: strings(&c["helpers"]),
        writers: c["writers"].as_u64().unwrap_or(0) as u32,
        blocks: strings(&c["blocks"]),
        changes: c["changes"].as_u64(),
        pr: checkout_pr(&c["pr"]),
        orphan: c["orphan"] == true,
        elsewhere: c["elsewhere"]["effort"].as_str().map(|effort| {
            (
                effort.to_owned(),
                string(&c["elsewhere"]["what"]).unwrap_or_default(),
            )
        }),
        missing: c["missing"] == true,
        areas: c["areas"]
            .as_object()
            .map(|areas| areas.iter().map(|(k, v)| (k.clone(), strings(v))).collect()),
        overlap: c["overlap"] == true,
    })
}

fn checkout_pr(pr: &Value) -> Option<CheckoutPr> {
    Some(CheckoutPr {
        n: pr["n"].as_u64()?,
        state: string(&pr["state"])?,
        url: string(&pr["url"])?,
    })
}
