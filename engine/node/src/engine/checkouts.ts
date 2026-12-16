// Checkouts: every working directory of the repositories an effort works in, with who works in each.
// Inferred from Git's worktree list, Jujutsu's workspace list and the blocks' working directories.
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Bag } from "./core.ts";
import { jjOnly, repoOf, topLevel } from "./gitinfo.ts";
import { jjWorkspaces } from "./jjCheckouts.ts";
import { inArea, overlaps, policyFor, type Policy } from "./ownership.ts";
import { sharedByArea } from "../shared/checkoutMap.ts";
import { markElsewhere, type Claim } from "./checkoutClaims.ts";

const execute = promisify(execFile);

export interface TreeEntry {
  path: string;
  head: string | null;
  branch: string | null; // null when detached
  bare?: boolean;
  prunable?: boolean;
  workspace?: string;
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

/** The paths `git status --porcelain -z` lists: one record per path, two for a rename (the new path counts). */
export function changedPaths(out: string): string[] {
  const parts = out.split("\0");
  const paths: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    paths.push(parts[i]!.slice(3));
    if (/^[RC]/.test(parts[i]!)) i++; // a rename or copy is followed by its source path
  }
  return paths;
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
  /** Checkout path → the uncommitted paths themselves, where known. */
  dirty?: Map<string, string[]>;
  /** The effort's checkout policy: checkout path → block id → its part. */
  policy?: Record<string, Policy>;
  /** File edits rex-effort saw (touches.jsonl): block, checkout, path, at. */
  touches?: Bag[];
  /** "checkout\0path" → when that path was last committed (ms), for the paths two blocks touched. */
  committed?: Map<string, number>;
  blocks: Bag[]; // role, name, id, cwd, top, spawn
  prs: Bag[]; // branch, repo, n, state, url
  repos: Map<string, string | null>; // main checkout → owner/name
  exists?: (path: string) => boolean;
  /** Forks by name, as `rex-effort fork` recorded them in state. */
  forks?: Bag;
  /** Checkouts made other than by a burst: the effort's own (its config's own_checkout), made for its orchestrator
   * (ownCheckoutRecords). */
  made?: Bag[];
  spawned?: Bag;
  /** This effort's closed blocks (state.archived): a burst forgotten by sweep, or closed by archive, still made its worktree. */
  archived?: Bag;
}

const WORKERS = new Set(["orchestrator", "agent"]);

/** Pure assembly: which blocks work in each checkout, its writer and helpers, its PR, and what is left over. */
/**
 * The effort's own checkout, made for its orchestrator, as a made record. While the effort lives no burst's name removes
 * it. Once Archive has closed the effort its orchestrator is gone for good (a closed effort never starts again), so it is
 * a worktree the effort made, removed like a closed burst's (EFT-335); as history, other efforts' records win over it.
 */
export function ownCheckoutRecords(cfg: Bag, st: Bag | null | undefined): Bag[] {
  if (!cfg.own_checkout?.path) return [];
  return [{ ...cfg.own_checkout, name: cfg.orchestrator || "orchestrator", ...(st?.closed ? { closed: true } : {}) }];
}

export function assemble(input: CheckoutInput): Bag[] {
  const out: Bag[] = [];
  const seen = new Set<string>();
  const made = new Map<string, Bag>(); // checkout path → the burst record that made it
  for (const sp of Object.values<Bag>(input.spawned ?? {}))
    if (sp.dir && sp.branch && sp.base_commit) made.set(sp.dir, sp);
  for (const b of input.blocks) {
    const sp = b.spawn;
    // Only the burst that made the worktree records base_commit; a --dir burst into one only works there.
    if (!sp?.dir || sp.base_commit == null) continue;
    made.set(sp.dir, { ...sp, id: b.id });
  }
  // A closed burst's record: its worktree and branch. It names a checkout only while that checkout is still on the burst's
  // branch: once the worktree is gone, another effort can make a new one at the same path (see row below). Older records
  // kept only the folder the block worked in, so they prove nothing (inferred).
  const closed = new Map<string, Bag[]>();
  for (const a of Object.values<Bag>(input.archived ?? {})) {
    const dir = a.dir || a.cwd;
    if (!dir || !a.branch || made.has(dir)) continue;
    closed.set(dir, [...(closed.get(dir) ?? []), a]);
  }
  // Of the closed entries at a path, those on the checkout's branch now (a burst name and path can be used again on another
  // branch). The burst that made it (its entry names dir) wins over a --dir burst that only worked there, whatever the
  // order; among the makers the latest closed.
  const closedOn = (path: string, branch: string | null | undefined): Bag | undefined =>
    (closed.get(path) ?? []).filter((a) => a.branch === branch)
      .sort((a, b) => Number(!!b.dir) - Number(!!a.dir) || String(b.closed_at ?? "").localeCompare(String(a.closed_at ?? "")))[0];
  const own = new Set<string>(); // the effort's own checkout: no burst made it, so no burst's name removes it
  for (const m of input.made ?? [])
    if (m.path && !made.has(m.path)) {
      // An archived effort's is history like a closed burst's: it names the checkout only while that is still on its
      // branch (closedOn), since the path can be used again once the worktree is gone (ownCheckoutRecords).
      if (m.closed) {
        if (m.branch) closed.set(m.path, [...(closed.get(m.path) ?? []), { ...m, dir: m.path }]);
        continue;
      }
      made.set(m.path, { ...m, dir: m.path });
      own.add(m.path);
    }
  const forks = Object.values<Bag>(input.forks ?? {});
  const forkAt = new Map<string, Bag>(); // checkout path → the fork living there
  for (const f of forks) if (f.path && !f.removed && !f.abandoned) forkAt.set(f.path, f);
  const row = (path: string, main: string, kind: string, t: TreeEntry | null): Bag => {
    seen.add(path);
    const here = input.blocks.filter((b) => b.top === path && WORKERS.has(b.role));
    // The checkout policy says who writes and in which area; without one, the orchestrator and any block not started
    // as shared write, and the first of them is the writer. A block that handed its checkout to the burst queued
    // after it no longer writes there (policyFor).
    const pol = policyFor(input.policy?.[path], here);
    const named = !!input.policy?.[path];
    const writers = here.filter((b) => pol[b.id]!.role === "writer");
    const writer = writers[0] ?? null;
    const helpers = here.filter((b) => (named ? pol[b.id]!.role === "helper" : b !== writer));
    const areas: Record<string, string[]> = {};
    for (const b of named ? writers : writer ? [writer] : []) areas[b.name] = pol[b.id]!.owns;
    const ws = Object.values(areas);
    const overlap = ws.some((a, i) => ws.slice(i + 1).some((b) => overlaps(a, b)));
    const { collisions, outside } = clashesIn(path, here, pol, input);
    const br = t?.branch ?? null;
    const repo = input.repos.get(main) ?? null;
    const prs = br ? input.prs.filter((p) => p.branch === br && (!repo || p.repo === repo)) : [];
    const pr = prs.find((p) => String(p.state).toUpperCase() === "OPEN") ?? prs[0] ?? null;
    const fork = forkAt.get(path);
    const shut = closedOn(path, t?.branch);
    const rec = made.get(path) ?? (fork && { base: fork.base, base_commit: fork.base_commit, parent_checkout: fork.parent, name: fork.name })
      ?? (shut ? { ...shut, parent_checkout: shut.parent_checkout ?? null, inferred: !shut.dir, closed: !!shut.dir } : undefined);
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
      // Only an older closed record's folder and branch say this effort made it: no proof, so another effort's claim wins.
      // A closed burst's record is history: whatever any effort's records name now wins over it.
      ...(rec?.closed ? { closed: true } : {}),
      ...(rec?.inferred ? { inferred: true } : {}),
      fork: fork?.name ?? null,
      ...(own.has(path) ? { own: true } : {}),
      merged_forks: merged.map((f) => ({ name: f.name, branch: f.branch, into: f.merged.into, commit: f.merged.commit, at: f.merged.at, files: f.merged.files ?? 0 })),
      writer: writer?.name ?? null,
      helpers: helpers.map((b) => b.name),
      writers: writers.length, // more than one: helpers include a block that may write
      areas,
      overlap: named ? overlap : writers.length > 1,
      collisions,
      outside,
      blocks: here.map((b) => b.id),
      changes: input.changes.has(path) ? input.changes.get(path)! : null,
      pr: pr ? { repo: pr.repo, n: pr.n, state: String(pr.state).toLowerCase(), url: pr.url } : null,
      // No block at all works there: not a worker, nor a burst of plain commands or a service still running in it.
      orphan: (kind === "worktree" || (kind === "jj" && path !== main)) && !input.blocks.some((b) => b.top === path && b.role !== "cockpit") && !pr && !fork,
      missing,
    };
  };
  for (const [main, trees] of input.trees)
    for (const [i, t] of trees.entries()) if (!t.bare) out.push(row(t.path, main, t.workspace ? "jj" : i === 0 ? "main" : "worktree", t));
  // A block's checkout Git does not list: a jj workspace, or a folder outside the repository's worktrees.
  for (const b of input.blocks) {
    if (!WORKERS.has(b.role) || !b.top || seen.has(b.top)) continue;
    out.push(row(b.top, b.main || b.top, b.jj ? "jj" : "folder", null));
  }
  return out;
}

/**
 * Uncommitted paths that two blocks changed (collisions), and edits a block with an area made outside it. Only what
 * rex-effort saw counts: edits by a harness hook and changes the engine timed to one working block; a touch older
 * than the path's last commit no longer counts.
 */
export function clashesIn(path: string, here: Bag[], pol: Policy, input: CheckoutInput) {
  const collisions: { path: string; blocks: string[] }[] = [];
  const outside: { path: string; block: string; owns: string[] }[] = [];
  const dirty = input.dirty?.get(path);
  if (!dirty?.length || !input.touches?.length) return { collisions, outside };
  const nameOf = new Map<string, string>();
  for (const b of here) for (const id of b.chain?.length ? b.chain : [b.id]) nameOf.set(id, b.name);
  const by = new Map<string, Set<string>>();
  const open = new Set(dirty);
  for (const t of input.touches) {
    if (t.checkout !== path || !open.has(t.path) || !t.block) continue;
    if (Date.parse(t.at) < (input.committed?.get(path + "\0" + t.path) ?? 0)) continue;
    const name = nameOf.get(t.block) ?? t.name;
    if (!name) continue;
    if (!by.has(t.path)) by.set(t.path, new Set());
    by.get(t.path)!.add(name);
  }
  const owns = new Map(here.map((b) => [b.name, pol[b.id]?.owns ?? []]));
  for (const [p, names] of [...by].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (names.size > 1) collisions.push({ path: p, blocks: [...names].sort() });
    for (const n of names) {
      const area = owns.get(n) ?? [];
      if (area.length && !inArea(p, area)) outside.push({ path: p, block: n, owns: area });
    }
  }
  return { collisions, outside };
}

/** The paths two or more blocks touched in a checkout, still uncommitted: candidates for a collision. */
export function touchedTwice(touches: Bag[], dirty: Map<string, string[]>): [string, string][] {
  const seen = new Map<string, Set<string>>();
  for (const t of touches) {
    if (!t.block || !dirty.get(t.checkout)?.includes(t.path)) continue;
    const k = t.checkout + "\0" + t.path;
    if (!seen.has(k)) seen.set(k, new Set());
    seen.get(k)!.add(t.block);
  }
  return [...seen].filter(([, s]) => s.size > 1).map(([k]) => k.split("\0") as [string, string]);
}

/** Every checkout of the repositories the given blocks work in. */
export async function checkoutsOf(
  blocks: Bag[],
  prs: Bag[],
  extra: {
    forks?: Bag; made?: Bag[]; spawned?: Bag; archived?: Bag; policy?: Record<string, Policy>; touches?: Bag[]; dirty?: Map<string, string[]>;
    /**
     * Other efforts' claims and other Rex sessions' blocks. Without them nothing is called an orphan: an effort sees every
     * worktree of a repository, and only these tell its own leftovers from another effort's live checkouts.
     */
    elsewhere?: { claims: () => Claim[]; blocks: () => Bag[] };
  } = {},
): Promise<Bag[]> {
  const forks = extra.forks ?? {};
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
  // The repositories this effort's records name, so its checkouts still show with no block live: after Archive, or
  // with its Rex session gone, they are still its own to list and to abandon.
  const recorded = [
    ...Object.values<Bag>(extra.spawned ?? {}).map((sp) => sp.dir),
    ...Object.values<Bag>(extra.archived ?? {}).filter((a) => a.branch).map((a) => a.dir || a.cwd),
    ...(extra.made ?? []).map((m) => m.path),
  ];
  const known = new Set(blocks.map((b) => b.cwd));
  for (const dir of new Set(recorded)) {
    if (typeof dir !== "string" || !dir || known.has(dir) || !isDir(dir)) continue;
    try {
      const [main, repo] = repoOf(dir);
      if (main && !mains.has(main)) mains.set(main, repo);
    } catch {
      /* not a repository any more */
    }
  }
  const trees = new Map<string, TreeEntry[]>();
  await Promise.all(
    [...mains.keys()].map(async (main) => {
      const native = jjOnly(main);
      const entries = native
        ? []
        : await git(main, "worktree", "list", "--porcelain", "-z").then(parseWorktrees, () => []);
      try {
        if (native || isDir(join(main, ".jj", "repo"))) {
          // Git's entries carry the branch and HEAD of each colocated checkout. Add only workspaces it did not list.
          const listed = new Set(entries.map((t) => t.path));
          for (const w of jjWorkspaces(main)) {
            if (!w.path || listed.has(w.path)) continue;
            entries.push({ path: w.path, workspace: w.name, head: w.head, branch: null });
            listed.add(w.path);
          }
        }
      } catch {
        /* jj is unavailable or the repository disappeared. Keep any Git entries. */
      }
      trees.set(main, entries);
    }),
  );
  const paths = new Set<string>([...[...trees.values()].flat().filter((t) => !t.bare && !t.prunable && !t.workspace).map((t) => t.path)]);
  for (const b of blocks) if (b.top && !b.jj) paths.add(b.top);
  const changes = new Map<string, number>();
  const dirty = extra.dirty ?? new Map<string, string[]>();
  await Promise.all(
    [...paths].map(async (path) => {
      if (!isDir(path)) return;
      try {
        // Status can refresh the index. These snapshots run alongside merges and must not take its lock.
        const status = (untracked: string) => git(path, "--no-optional-locks", "status", "--porcelain", "-z", "--untracked-files=" + untracked);
        const list = changedPaths(await status("normal")); // an untracked folder counts once
        changes.set(path, list.length);
        // Collisions and the timeline need each file, but only where a policy shares the checkout.
        dirty.set(path, extra.policy?.[path] ? changedPaths(await status("all")) : list);
      } catch {
        /* unreadable: leave unknown */
      }
    }),
  );
  const committed = new Map<string, number>();
  await Promise.all(
    touchedTwice(extra.touches ?? [], dirty).map(async ([checkout, path]) => {
      try {
        const at = Number((await git(checkout, "log", "-1", "--format=%ct", "--", path)).trim());
        if (at) committed.set(checkout + "\0" + path, at * 1000);
      } catch {
        /* never committed */
      }
    }),
  );
  const rows = assemble({ trees, changes, dirty, blocks, prs, repos: mains, forks, spawned: extra.spawned, archived: extra.archived, made: extra.made, policy: extra.policy, touches: extra.touches, committed });
  return markElsewhere(rows, extra.elsewhere ?? { claims: () => { throw Error("not read"); }, blocks: () => [] });
}

/** A block's checkout and its part in it, for the block chips. */
export function blockCheckout(b: Bag, checkouts: Bag[]): { checkout: string | null; checkout_role: "writer" | "helper" | null; owns?: string[] } {
  const c = checkouts.find((c) => c.blocks.includes(b.id));
  if (!c) return { checkout: b.top ?? null, checkout_role: null };
  const role = c.writer === b.name || (c.areas && Object.hasOwn(c.areas, b.name)) ? "writer" : "helper";
  const owns = c.areas?.[b.name];
  return { checkout: c.path, checkout_role: role, ...(owns?.length ? { owns } : {}) };
}

/** `rex-effort checkouts` as text: one line per checkout. */
export function checkoutLines(checkouts: Bag[], home = process.env.HOME || ""): string[] {
  const short = (p: string | null) => (p && home && p.startsWith(home + "/") ? "~" + p.slice(home.length) : p || "-");
  return checkouts.map((c) => {
    const writers = Object.keys(c.areas ?? {}).length ? Object.entries<string[]>(c.areas).map(([n, a]) => (a.length ? n + " (" + a.join(",") + ")" : n)) : c.writer ? [c.writer] : [];
    const who = [writers.length && (writers.length > 1 ? "writers " : "writer ") + writers.join(", "), c.helpers.length && "helpers " + c.helpers.join(",")].filter(Boolean).join("; ");
    const state = [
      c.missing ? "MISSING" : c.changes == null ? "?" : c.changes ? c.changes + " changed" : "clean",
      c.pr && `#${c.pr.n} ${c.pr.state}`,
      c.orphan && "orphan",
      c.elsewhere ? (/^Rex session/.test(c.elsewhere.effort) ? c.elsewhere.effort : "effort " + c.elsewhere.effort) + "'s: " + c.elsewhere.what
        : c.kind !== "main" && !c.by_effort && "not made by Effort",
      c.fork && "fork " + c.fork,
      c.merged_forks?.length && c.merged_forks.length + " merged back",
      (c.overlap || (c.writers > 1 && !sharedByArea(c as any))) && "TWO WRITERS",
      c.collisions?.length && c.collisions.length + " changed twice",
      c.outside?.length && c.outside.length + " outside an area",
      c.queued?.length && "queued " + c.queued.join(","),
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
