// Checkouts: every working directory of the repositories an effort works in, with who works in each.
// Inferred from Git's worktree list and the blocks' working directories; nothing is configured.
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { promisify } from "node:util";
import type { Bag } from "./core.ts";
import { jjOnly, repoOf, topLevel } from "./gitinfo.ts";

const execute = promisify(execFile);

export interface TreeEntry {
  path: string;
  head: string | null;
  branch: string | null; // null when detached
  bare?: boolean;
  prunable?: boolean;
}

/** `git worktree list --porcelain -z`: one record per worktree, the first being the main checkout. */
export function parseWorktrees(out: string): TreeEntry[] {
  const trees: TreeEntry[] = [];
  let cur: TreeEntry | null = null;
  for (const line of out.split("\0")) {
    if (line.startsWith("worktree ")) trees.push((cur = { path: line.slice(9), head: null, branch: null }));
    else if (!cur) continue;
    else if (line.startsWith("HEAD ")) cur.head = line.slice(5);
    else if (line.startsWith("branch ")) cur.branch = line.slice(7).replace(/^refs\/heads\//, "");
    else if (line === "bare") cur.bare = true;
    else if (line.startsWith("prunable")) cur.prunable = true;
  }
  return trees;
}

/** The number of paths `git status --porcelain -z` lists: one record per path, two for a rename. */
export function countChanges(out: string): number {
  const parts = out.split("\0");
  let n = 0;
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    n++;
    if (/^[RC]/.test(parts[i])) i++; // a rename or copy is followed by its source path
  }
  return n;
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execute("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 20_000, maxBuffer: 8 * 1024 * 1024 });
  return stdout;
}

const isDir = (path: string) => !!statSync(path, { throwIfNoEntry: false })?.isDirectory();

export interface CheckoutInput {
  /** Main checkout → its worktrees (main first). */
  trees: Map<string, TreeEntry[]>;
  /** Checkout path → uncommitted paths; absent when unknown. */
  changes: Map<string, number>;
  blocks: Bag[]; // role, name, id, cwd, top, spawn
  prs: Bag[]; // branch, repo, n, state, url
  repos: Map<string, string | null>; // main checkout → owner/name
  exists?: (path: string) => boolean;
  /** Forks by name, as `rex-effort fork` recorded them in state. */
  forks?: Bag;
  /** Every burst record in state, by block: a retired block's worktree is still one Effort made. */
  spawned?: Bag;
}

const WORKERS = new Set(["orchestrator", "agent"]);

/** Pure assembly: which blocks work in each checkout, its writer and helpers, its PR, and what is left over. */
export function assemble(input: CheckoutInput): Bag[] {
  const out: Bag[] = [];
  const seen = new Set<string>();
  const made = new Map<string, Bag>(); // checkout path → the burst record that made it
  // The burst that made the worktree (it recorded base_commit), not a later burst --dir --shared into it.
  for (const s of Object.values<Bag>(input.spawned ?? {})) if (s.dir && s.branch && s.base_commit) made.set(s.dir, s);
  for (const b of input.blocks)
    if (b.spawn?.dir && b.spawn?.branch && (b.spawn.base_commit || !made.has(b.spawn.dir)))
      made.set(b.spawn.dir, { ...b.spawn, id: b.id });
  const forks = Object.values<Bag>(input.forks ?? {});
  const forkAt = new Map<string, Bag>(); // checkout path → the fork living there
  for (const f of forks) if (f.path && !f.removed && !f.abandoned) forkAt.set(f.path, f);
  const row = (path: string, main: string, kind: string, t: TreeEntry | null): Bag => {
    seen.add(path);
    const here = input.blocks.filter((b) => b.top === path && WORKERS.has(b.role));
    // The orchestrator and any block not started as shared write; the first of them is the writer.
    const writers = here.filter((b) => b.role === "orchestrator" || !b.spawn?.shared);
    const writer = writers[0] ?? null;
    const helpers = here.filter((b) => b !== writer);
    const br = t?.branch ?? null;
    const repo = input.repos.get(main) ?? null;
    const prs = br ? input.prs.filter((p) => p.branch === br && (!repo || p.repo === repo)) : [];
    const pr = prs.find((p) => String(p.state).toUpperCase() === "OPEN") ?? prs[0] ?? null;
    const fork = forkAt.get(path);
    const rec = made.get(path) ?? (fork && { base: fork.base, base_commit: fork.base_commit, parent_checkout: fork.parent, name: fork.name });
    const merged = forks.filter((f) => f.merged && f.parent === path);
    const missing = !(input.exists ?? isDir)(path);
    return {
      path,
      main,
      kind,
      branch: br,
      head: t?.head ?? null,
      base: rec?.base ?? null,
      base_commit: rec?.base_commit ?? null,
      parent: rec?.parent_checkout ?? null,
      made_by: rec?.name ?? null,
      by_effort: !!rec, // false: a checkout made outside Effort (or the main checkout)
      fork: fork?.name ?? null,
      merged_forks: merged.map((f) => ({ name: f.name, branch: f.branch, into: f.merged.into, commit: f.merged.commit, at: f.merged.at, files: f.merged.files ?? 0 })),
      writer: writer?.name ?? null,
      helpers: helpers.map((b) => b.name),
      writers: writers.length, // more than one: helpers include a block that may write
      blocks: here.map((b) => b.id),
      changes: input.changes.has(path) ? input.changes.get(path)! : null,
      pr: pr ? { repo: pr.repo, n: pr.n, state: String(pr.state).toLowerCase(), url: pr.url } : null,
      orphan: kind === "worktree" && !here.length && !pr && !fork, // a fork waits for merge-back, not a PR
      missing,
    };
  };
  for (const [main, trees] of input.trees)
    for (const [i, t] of trees.entries()) if (!t.bare) out.push(row(t.path, main, i === 0 ? "main" : "worktree", t));
  // A block's checkout Git does not list: a jj workspace, or a folder outside the repository's worktrees.
  for (const b of input.blocks) {
    if (!WORKERS.has(b.role) || !b.top || seen.has(b.top)) continue;
    out.push(row(b.top, b.main || b.top, b.jj ? "jj" : "folder", null));
  }
  return out;
}

/** Every checkout of the repositories the given blocks work in. */
export async function checkoutsOf(blocks: Bag[], prs: Bag[], forks: Bag = {}, spawned: Bag = {}): Promise<Bag[]> {
  const mains = new Map<string, string | null>();
  for (const b of blocks) {
    if (!b.cwd) continue;
    b.top ??= topLevel(b.cwd);
    const [main, repo] = repoOf(b.cwd);
    b.main = main;
    b.jj = !!b.top && jjOnly(b.top);
    if (main) mains.set(main, repo);
  }
  // A fork nobody works in yet still shows, and so does the parent a fork merged back into.
  for (const f of Object.values<Bag>(forks))
    if (f.main && !mains.has(f.main) && isDir(f.main)) mains.set(f.main, repoOf(f.main)[1]);
  const trees = new Map<string, TreeEntry[]>();
  await Promise.all(
    [...mains.keys()].map(async (main) => {
      try {
        trees.set(main, parseWorktrees(await git(main, "worktree", "list", "--porcelain", "-z")));
      } catch {
        /* a jj-only repository, or a checkout that disappeared */
      }
    }),
  );
  const paths = new Set<string>([...[...trees.values()].flat().filter((t) => !t.bare && !t.prunable).map((t) => t.path)]);
  for (const b of blocks) if (b.top && !b.jj) paths.add(b.top);
  const changes = new Map<string, number>();
  await Promise.all(
    [...paths].map(async (path) => {
      if (!isDir(path)) return;
      try {
        changes.set(path, countChanges(await git(path, "status", "--porcelain", "-z", "--untracked-files=normal")));
      } catch {
        /* unreadable: leave unknown */
      }
    }),
  );
  return assemble({ trees, changes, blocks, prs, repos: mains, forks, spawned });
}

/** A block's checkout and its part in it, for the block chips. */
export function blockCheckout(b: Bag, checkouts: Bag[]): { checkout: string | null; checkout_role: "writer" | "helper" | null } {
  const c = checkouts.find((c) => c.blocks.includes(b.id));
  if (!c) return { checkout: b.top ?? null, checkout_role: null };
  return { checkout: c.path, checkout_role: c.writer === b.name ? "writer" : "helper" };
}

/** `rex-effort checkouts` as text: one line per checkout. */
export function checkoutLines(checkouts: Bag[], home = process.env.HOME || ""): string[] {
  const short = (p: string | null) => (p && home && p.startsWith(home + "/") ? "~" + p.slice(home.length) : p || "-");
  return checkouts.map((c) => {
    const who = [c.writer && "writer " + c.writer, c.helpers.length && "helpers " + c.helpers.join(",")].filter(Boolean).join("; ");
    const state = [
      c.missing ? "MISSING" : c.changes == null ? "?" : c.changes ? c.changes + " changed" : "clean",
      c.pr && `#${c.pr.n} ${c.pr.state}`,
      c.orphan && "orphan",
      c.kind !== "main" && !c.by_effort && "not made by Effort",
      c.fork && "fork " + c.fork,
      c.merged_forks?.length && c.merged_forks.length + " merged back",
      c.writers > 1 && "TWO WRITERS",
    ].filter(Boolean).join(", ");
    return [
      short(c.path).padEnd(48),
      c.kind.padEnd(8),
      (c.branch || "(detached)").slice(0, 32).padEnd(32),
      ("from " + (c.base || "-")).slice(0, 24).padEnd(24),
      state.padEnd(24),
      who || "-",
    ].join(" ");
  });
}
