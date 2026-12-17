//! What the effort dashboard reads from one effort's Board (`board --json`, `EffortHome`): its
//! blocks, PRs, checkouts and which blocks the inbox names. Pure; the engine's fields keep their
//! meaning and nothing is inferred from names.

use std::collections::{BTreeMap, HashSet};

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
    /// `None` for a Board without checkouts (an older owner): the map is not shown.
    pub checkouts: Option<Vec<Checkout>>,
    /// Blocks with an actionable ask or merge decision, and blocks that reported done.
    pub asks: HashSet<String>,
    pub reported: HashSet<String>,
    /// Actionable asks and merge decisions: the Needs you count.
    pub needs_you: usize,
    /// Queued bursts as (name, status): a cleanup preview reads them.
    pub queue: Vec<(String, String)>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Pr {
    pub url: String,
    pub state: String,
    pub ci: Option<String>,
    pub merge_ready: bool,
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
    pub parent: Option<String>,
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
                    role: string(&b["role"]),
                    ..Worker::default()
                })
            })
            .collect::<Option<Vec<_>>>()?;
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
                    })
                })
                .collect(),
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
        })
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
    let strings = |v: &Value| -> Vec<String> {
        v.as_array()
            .into_iter()
            .flatten()
            .filter_map(string)
            .collect()
    };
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
        parent: string(&c["parent"]),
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
