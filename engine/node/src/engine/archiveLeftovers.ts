import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import { loadConfig, loadState, type Bag } from "./core.ts";

/** One thing archive leaves on disk: Sweep, or the person, removes it later. */
export interface Leftover {
  kind: "worktree" | "local branch" | "remote branch" | "effort config";
  name: string;
  path?: string;
}

function git(dir: string, ...args: string[]): string | null {
  const p = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", timeout: 10_000 });
  return p.status === 0 ? p.stdout : null;
}

/**
 * What archiving this effort keeps: the worktrees made for it (its own, each burst's and each fork's) still on disk,
 * their local branches, each remote branch of the same name, and the effort's config file. Archive removes none of
 * them, so its preview and result name each one.
 */
export function archiveLeftovers(cfg: Bag, st: Bag): Leftover[] {
  const made: Array<{ name: string; dir?: string; branch?: string; repo?: string }> = [];
  if (cfg.own_checkout?.path)
    made.push({ name: cfg.orchestrator || "orchestrator", dir: st.own_checkout_abandoned ? undefined : cfg.own_checkout.path, branch: cfg.own_checkout.branch, repo: cfg.own_checkout.parent_checkout });
  for (const sp of Object.values<Bag>(st.spawned ?? {}))
    // A burst made its own worktree when it recorded a base commit; a pinned one worked in a checkout it did not make.
    if (sp.dir && sp.base_commit && !sp.pinned) made.push({ name: sp.name || sp.dir, dir: sp.dir, branch: sp.branch, repo: sp.parent_checkout });
  // A checkout made with `rex-effort fork` and no burst in it is recorded in forks, not spawned. A Jujutsu fork has no branch.
  for (const f of Object.values<Bag>(st.forks ?? {}))
    if (f.path) made.push({ name: f.name || f.path, dir: f.path, ...(f.backend !== "jj" && { branch: f.branch }), repo: f.main ?? f.parent });
  const out: Leftover[] = [];
  const seen = new Set<string>();
  const add = (item: Leftover) => {
    const key = item.kind + "\0" + (item.path ?? item.name);
    if (!seen.has(key)) out.push(item), seen.add(key);
  };
  for (const m of made) if (m.dir && existsSync(m.dir)) add({ kind: "worktree", name: m.name, path: m.dir });
  for (const m of made) {
    if (!m.branch || m.branch === "HEAD") continue;
    const repo = [m.dir, m.repo].find((d): d is string => !!d && existsSync(d));
    if (!repo) continue;
    if (git(repo, "show-ref", "--verify", "--quiet", "refs/heads/" + m.branch) !== null) add({ kind: "local branch", name: m.branch });
    const remotes = git(repo, "for-each-ref", "--format=%(refname:short)", "refs/remotes/*/" + m.branch) ?? "";
    for (const r of remotes.split("\n").map((s) => s.trim()).filter(Boolean)) add({ kind: "remote branch", name: r });
  }
  if (cfg._path && existsSync(cfg._path)) add({ kind: "effort config", name: cfg._path, path: cfg._path });
  return out;
}

/** A preview line: `would keep worktree qa-n (/path)`. The result says `kept …` instead. */
export function leftoverLine(item: Leftover): string {
  if (item.kind === "effort config") return `would keep the effort config ${item.name}`;
  return `would keep ${item.kind} ${item.name}${item.path ? ` (${item.path})` : ""}`;
}

/** Turns a preview line into what was done: `would close x` → `close x`, `would keep x` → `kept x`. */
export function doneLine(line: string): string {
  return line.startsWith("would keep ") ? "kept " + line.slice("would keep ".length) : line.replace(/^would /, "");
}

/**
 * Why a new effort can't take a name its config file `owner` already has. An archived effort keeps its name: say so,
 * and what freeing it removes, since there is no unarchive.
 */
export function effortNameTaken(name: string, owner: string): string {
  let cfg: Bag | null = null, closed = false;
  try {
    cfg = loadConfig(owner);
    closed = !!loadState(cfg).closed;
  } catch {
    /* unreadable: still taken */
  }
  const existing = String(cfg?.session || basename(owner, ".json"));
  // EFT-343: "QA-S3-A" beside "qa-s3-a" is the same effort (one config file on a Mac disk), so name the one that exists.
  const same = existing === name ? "" : ` (${name} differs from it only in case, spaces or punctuation, so it would share its config, state and branch)`;
  if (!cfg || !closed) return "an effort named " + existing + " exists" + same;
  return `${existing} belongs to an archived effort${same}. Choose another name, or free it by removing its config ${owner} and its state folder ${dirname(cfg.state)} (this deletes its archived chats).`;
}
