// Forks: a checkout made from another one (its parent) at a known commit, and merged back into the parent's branch
// locally. Also the checkpoint, catch-up and abandon commands for Git and native Jujutsu workspaces.
import { worded } from "./audience.ts";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmdirSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expand, fill, loadBurst } from "./burst.ts";
import { bootstrapCheckout, bootstrapLine, bootstrapNewWorktree, claimCheckout, withCheckoutSignals, withGitWorktreeAdd, type Bootstrap } from "./checkoutRuntime.ts";
import { commandTimeout, withCommandDeadline } from "./commandDeadline.ts";
import { advancedWorkflowTimeout, forkWorkerTimeout, type CheckoutCaller, type CheckoutCommand, type CheckoutIdentity, type CheckoutResult } from "../shared/advancedWorkflow.ts";
import { checkoutActionRequest } from "../shared/checkoutActions.ts";
import { burstSlug, type Checkout } from "../shared/effort.ts";
import { requestLocalOperation } from "./operationClient.ts";
import { checkoutsOf } from "./checkouts.ts";
import { elsewhereReaders, elsewhereText, proofOf, refusalElsewhere, type ElsewhereReaders, type Proof } from "./checkoutClaims.ts";
import { policyOf } from "./checkoutPolicy.ts";
import { inArea } from "./ownership.ts";
import { bootstrapSettings } from "./projectConfig.ts";
import { acquireLock, effortSessionId, loadState, requireEffort, rawBlocks, record, run, sendWork, updateState, withLock, type Bag } from "./core.ts";
import { branch, jjOnly, repoOf, topLevel, worktrees } from "./gitinfo.ts";
import { jj, jjApply, jjChangePaths, jjExactFile, jjPaths, refreshJjWorkspace, revision, revisions, snapshot, workspaceName } from "./jjCheckouts.ts";

import { cleanupFiles, gitCleanupState, StaleUpkeep, upkeepFingerprint, upkeepMessage, type UpkeepPlan } from "./upkeepPlan.ts";

const isDir = (p: string) => !!statSync(p, { throwIfNoEntry: false })?.isDirectory();
const short = (sha: string) => (sha || "").slice(0, 9);
const git = (path: string, ...args: string[]) => run("git", "-C", path, ...args).trim();
function tryGit(path: string, ...args: string[]) {
  const p = spawnSync("git", ["-C", path, ...args], { encoding: "utf8", maxBuffer: 64 << 20, ...commandTimeout() });
  if (p.error) throw p.error;
  return { status: p.status ?? -1, out: (p.stdout || "").trim(), err: (p.stderr || "").trim() };
}
/** A fork's branch and worktree suffix: the same slug a burst gets (shared/effort.ts burstSlug). */
export const slugOf = burstSlug;

/** Colocated workspaces keep their existing Git behavior. Native Jujutsu workspaces use jj. */
export function backendOf(path: string): "git" | "jj" {
  return jjOnly(path) ? "jj" : "git";
}
function requireGit(path: string) {
  if (backendOf(path) !== "git")
    throw Error(path + " is a Jujutsu workspace: name it directly with --from or use it as the current checkout");
}

/** The paths `git status --porcelain -z` lists, a rename by its new path. */
export function statusPaths(out: string): string[] {
  const parts = out.split("\0"),
    paths: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const s = parts[i]!;
    if (!s) continue;
    paths.push(s.slice(3));
    if (/^[RC]/.test(s)) i++; // the source path of a rename or copy follows
  }
  return paths;
}
export const uncommitted = (path: string) =>
  statusPaths(run("git", "-C", path, "status", "--porcelain", "-z", "--untracked-files=all"));

/** The paths a merge of `theirs` into `ours` would leave in conflict, read without touching any checkout. */
export function mergeConflicts(repo: string, ours: string, theirs: string): string[] {
  const p = tryGit(repo, "merge-tree", "--write-tree", "--name-only", "--no-messages", ours, theirs);
  if (p.status === 0) return [];
  if (p.status === 1) return p.out.split("\n").slice(1).filter(Boolean);
  throw Error("git merge-tree: " + (p.err || "exit " + p.status));
}
/** A merge, or any conflict, left to resolve: committing everything now would commit the conflict markers. */
function refuseMidMerge(path: string) {
  if (tryGit(path, "rev-parse", "-q", "--verify", "MERGE_HEAD").status === 0 || tryGit(path, "ls-files", "-u").out)
    throw Error(path + ": a merge is in progress: resolve and commit it first");
}
/** Ignored files and folders: `git worktree remove` deletes them and no branch keeps them. */
export const ignoredIn = (path: string) =>
  run("git", "-C", path, "status", "--porcelain", "-z", "--ignored").split("\0").filter((s) => s.startsWith("!! ")).map((s) => s.slice(3));
const ancestor = (repo: string, a: string, b: string) => tryGit(repo, "merge-base", "--is-ancestor", a, b).status === 0;
const changedBetween = (repo: string, a: string, b: string) =>
  a === b ? [] : git(repo, "diff", "--name-only", a, b).split("\n").filter(Boolean);
const count = (repo: string, range: string) => Number(git(repo, "rev-list", "--count", range)) || 0;
const inside = (dir: string, cwd: string) => {
  if (!cwd) return false;
  const rel = relative(dir, cwd);
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !rel.startsWith("/"));
};
/**
 * Remove a fork's worktree, then its branch, once every commit on either is in `into`. Checks the branch's own tip as
 * well as the worktree's HEAD (they differ when HEAD was detached or moved). Returns why it kept them, or null.
 */
export function dropFork(f: Bag, into: string, dry = false): string | null {
  const head = tryGit(f.path, "rev-parse", "HEAD").out,
    tip = tryGit(f.main, "rev-parse", "-q", "--verify", "refs/heads/" + f.branch);
  if (!head) return "its HEAD is unreadable";
  if (!ancestor(f.main, head, into) || (tip.status === 0 && !ancestor(f.main, tip.out, into)))
    return "its branch has commits not merged back";
  if (dry) return null;
  const rm = tryGit(f.main, "worktree", "remove", f.path);
  if (rm.status !== 0) return keptBecause(rm.err, f.name);
  // With its old value, so a branch that moved meanwhile is kept.
  if (tip.status === 0) {
    if (worktrees(f.main)[f.branch]) return "its worktree was removed; another checkout now uses its branch";
    const deleted = tryGit(f.main, "update-ref", "-d", "refs/heads/" + f.branch, tip.out);
    if (deleted.status !== 0) return "its worktree was removed; its branch was retained: " + deleted.err.split("\n")[0];
  }
  return null;
}
/** Why Git kept a worktree. One with submodules only goes with --force, which deletes what lives only inside them. */
const keptBecause = (err: string, name: string) =>
  "git kept the worktree: " + err.split("\n")[0] +
  (/submodule/.test(err) ? worded({
    cli: `; rex-effort abandon ${name} --force removes it and keeps its branch (push commits made inside its submodules first: they go with it)`,
    // The app has no force: removing what lives only inside the submodules stays a deliberate terminal step.
    app: `. It has submodules, so the app leaves it in place. Push commits made inside its submodules, then remove it with rex-effort abandon ${name} --force in a terminal (its branch is kept)`,
  }) : "");
/** Commit everything. Changes inside a submodule are not ours to commit: with nothing else, say so. */
function commitAll(path: string, dirty: string[], ...args: string[]) {
  git(path, "add", "-A");
  if (tryGit(path, "diff", "--cached", "--quiet").status === 0)
    throw Error(`${path}: only submodule changes (${listPaths(dirty, 5)}): commit inside the submodule first`);
  git(path, "commit", "-q", ...args);
}
/** Fetch `origin/X` so it is what the remote has now. */
const fetched = (path: string, ref: string) => {
  if (ref.startsWith("origin/")) tryGit(path, "fetch", "-q", "origin", ref.slice(7));
  return ref;
};
const activeChildren = (s: Bag, f: Bag) =>
  Object.values<Bag>(s.forks ?? {}).filter((c) => c.parent === f.path && !c.removed && !c.abandoned);

/** Forks made from a fork that merged back and is gone now follow where it went. */
function adopt(s: Bag, f: Bag, into: string) {
  for (const c of activeChildren(s, f)) Object.assign(c, { parent: f.parent, base: into });
}

function jjAdoptionBase(s: Bag, f: Bag): string | null {
  if (!activeChildren(s, f).length) return null;
  if (!f.parent || !isDir(f.parent) || backendOf(f.parent) !== "jj" || repoOf(f.parent)[0] !== f.main)
    throw Error("its child forks have no surviving parent workspace");
  return workspaceName(f.parent) + "@";
}
/** A full or abbreviated commit id, not a branch name. */
const isSha = (ref: string) => /^[0-9a-f]{7,64}$/.test(ref || "");
/** After a failed `git merge`: a merge left to resolve, or an error (Git refused to start it and changed nothing). */
function mergeStarted(path: string, m: { err: string; out: string }, expected: boolean) {
  if (tryGit(path, "rev-parse", "-q", "--verify", "MERGE_HEAD").status !== 0)
    throw Error("git merge in " + path + " did not start: " + (m.err || m.out).split("\n").slice(0, 3).join(" "));
  if (!expected) {
    // Git stopped for a reason merge-tree did not foresee (a hook): put the checkout back as it was.
    tryGit(path, "merge", "--abort");
    throw Error("git merge in " + path + " stopped (" + (m.err || m.out).split("\n")[0] + "); it was aborted and nothing changed");
  }
}
/** What a removal says of the ignored files Git deletes with a worktree: no branch keeps them. "" when there are none. */
export const ignoredNote = (ignored: string[]) => (ignored.length ? `; ignored files go with it: ${listPaths(ignored, 10)}` : "");
/** Git for upkeep (abandon's own commit): not the calling block's change, so a shared checkout's guard lets it by. */
const upkeepGit = (path: string, ...args: string[]) => run("env", "-u", "REX_BLOCK", "git", "-C", path, ...args).trim();
export function listPaths(paths: string[], n = 20) {
  return paths.length <= n ? paths.join(", ") : paths.slice(0, n).join(", ") + ` and ${paths.length - n} more`;
}

/**
 * How a fork from a checkout starts. Clean: from its last commit, now. Uncommitted changes: ask its working writer to
 * checkpoint and wait; refuse when the writer is idle or gone (or is the caller, who can checkpoint first). The flags
 * force one behaviour for one fork.
 */
export function forkPlan(o: {
  dirty: number;
  writer: { state?: string } | null;
  callerIsWriter?: boolean;
  fromLastCommit?: boolean;
  askWriter?: boolean;
}): "now" | "last-commit" | "ask" | "refuse" {
  if (!o.dirty) return "now";
  if (o.fromLastCommit) return "last-commit";
  if (o.callerIsWriter || !o.writer) return "refuse";
  if (o.askWriter) return "ask";
  return o.writer.state === "working" ? "ask" : "refuse";
}

export interface Context {
  st: Bag;
  forks: Bag;
  blocks: Bag[];
  rows: Bag[];
  conf: Bag;
  /** What lies outside this effort: other efforts' records and other Rex sessions' blocks, read when asked. */
  elsewhere: ElsewhereReaders;
}
/** State, the effort's live blocks and every checkout. Outside Rex there are no blocks: nobody writes anywhere. */
export async function context(cfg: Bag, conf?: Bag, blocks?: Bag[], elsewhere = elsewhereReaders(cfg)): Promise<Context> {
  requireEffort(cfg);
  const st = loadState(cfg),
    forks = (st.forks ??= {});
  if (!blocks) {
    blocks = [];
    if (cfg.session)
      try {
        const { roles } = await import("./model.ts");
        blocks = roles(cfg, rawBlocks(effortSessionId(cfg), cfg));
      } catch {
        /* not in Rex: no live blocks */
      }
  }
  for (const b of blocks) b.spawn ??= st.spawned[b.id] || {};
  const made = cfg.own_checkout && !st.own_checkout_abandoned ? [{ ...cfg.own_checkout, name: cfg.orchestrator || "orchestrator" }] : [];
  const rows = await checkoutsOf(blocks, [], { forks, policy: st.checkout_policy, spawned: st.spawned, archived: st.archived, made, elsewhere });
  return { st, forks, blocks, rows, conf: conf ?? loadBurst(cfg), elsewhere };
}
type ForkCaller = CheckoutCaller;
export const currentCheckoutCaller = (): ForkCaller => ({ cwd: process.cwd(), block: process.env.REX_BLOCK || undefined, actor: process.env.REX_EFFORT_BY });
const currentCaller = currentCheckoutCaller;
function callerCheckout(ctx: Context, caller = currentCaller()): string | null {
  const b = ctx.blocks.find((b) => b.id === caller.block);
  return topLevel(b?.cwd || caller.cwd);
}
/** A checkout named by its path, a fork's name, or a block working in it. */
export function checkoutSpec(spec: string, ctx: Pick<Context, "blocks" | "forks">, cwd = process.cwd()): string {
  const dir = resolve(cwd, expand(spec));
  if (isDir(dir)) {
    const top = topLevel(resolve(dir));
    if (!top) throw Error(spec + " is not a checkout");
    return top;
  }
  if (ctx.forks[spec]?.path) return ctx.forks[spec].path;
  const b = ctx.blocks.find((b) => b.name === spec || b.id === spec || (spec.length >= 6 && b.id?.endsWith(spec)));
  const top = b?.cwd && topLevel(b.cwd);
  if (top) return top;
  throw Error("no checkout " + spec + ": give a path, a fork's name or a block working in it");
}
const rowOf = (ctx: Context, path: string) => ctx.rows.find((r) => r.path === path) ?? null;
const blockNamed = (ctx: Context, name: string | null) => (name ? ctx.blocks.find((b) => b.name === name) ?? null : null);
/** Type one line into each given block but the caller, and log it like `send`. */
function tell(cfg: Bag, blocks: Bag[], text: string, caller = currentCaller()): string[] {
  const told: string[] = [];
  for (const b of blocks) {
    if (!b || b.id === caller.block) continue;
    try {
      sendWork(cfg, b.id, text, b.app, { kind: "effort", purpose: "notice" });
      record(cfg, "send", { effort: cfg.name, block: b.id, name: b.name, text, by: caller.block || caller.actor || null }, true);
      told.push(b.name);
    } catch {
      /* a block that closed meanwhile */
    }
  }
  return told;
}
function forkNamed(ctx: Context, name: string): Bag {
  const f = ctx.forks[name];
  if (!f) {
    const known = Object.keys(ctx.forks);
    throw Error("no fork " + name + (known.length ? "; forks: " + known.join(", ") : ": rex-effort fork makes one"));
  }
  return f;
}

export interface ForkOptions {
  name: string;
  from?: string;
  base?: string;
  branch?: string;
  fromLastCommit?: boolean;
  askWriter?: boolean;
  pollMs?: number;
  caller?: ForkCaller;
  expectedParent?: CheckoutIdentity;
  hosted?: boolean;
  signal?: AbortSignal;
  /** A burst owns the destination claim from preparation through launch and cleanup. */
  claimDestination?: (path: string) => Promise<void>;
  /** The checkout bootstrap to run in the fork; default the project's own (projectConfig bootstrapSettings). */
  bootstrap?: Bootstrap | null;
}

function saveFork(cfg: Bag, ctx: Context, f: Bag, gone: string | undefined, caller: ForkCaller) {
  const put = (all: Bag) => {
    if (gone && all[f.name]) all[f.name + "/" + gone] = all[f.name];
    all[f.name] = f;
  };
  updateState(cfg, (s) => put((s.forks ??= {})));
  put(ctx.forks);
  record(cfg, "fork", { name: f.name, path: f.path, branch: f.branch, backend: f.backend, parent: f.parent, base: f.base, base_commit: f.base_commit, how: f.how, left_out: f.left_out.length, by: caller.block || caller.actor || null });
}

async function makeJjFork(
  cfg: Bag, o: ForkOptions, ctx: Context, source: string, slug: string, gone: string | undefined, caller: ForkCaller,
): Promise<Bag> {
  if (o.branch || o.askWriter) throw Error("Jujutsu forks create workspaces. Drop --branch and --ask-writer, or use a Git checkout.");
  const main = repoOf(source)[0]!;
  const path = join(expand(ctx.conf.worktrees || "~/worktrees"), basename(main) + "-" + slug);
  await o.claimDestination?.(path);
  if (statSync(path, { throwIfNoEntry: false })) throw Error(path + " exists");
  const base = o.base ?? (o.fromLastCommit ? "@-" : "@");
  const base_commit = revision(source, base);
  const recovered = Object.values<Bag>(ctx.forks).find((f) => f.backend === "jj" && f.main === main && o.base && f.abandoned?.branch === o.base);
  const parent = recovered?.parent ?? source;
  const left_out = o.fromLastCommit ? jjPaths(source, base_commit, snapshot(source)) : [];
  const settings = o.bootstrap !== undefined ? o.bootstrap : bootstrapSettings(main);
  o.signal?.throwIfAborted();
  mkdirSync(dirname(path), { recursive: true });
  jj(source, "workspace", "add", "--name", slug, `--revision=${base_commit}`, "--", path);
  const boot = await withCheckoutSignals(async (signal) => {
    try {
      signal.throwIfAborted();
      const boot = await bootstrapCheckout(isDir(parent) ? parent : source, path, settings, undefined, signal);
      signal.throwIfAborted();
      return boot;
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      try {
        const forget = () => jj(source, "--ignore-working-copy", "workspace", "forget", "--", slug);
        if (o.signal) withCommandDeadline(Date.now() + 10_000, forget);
        else forget();
      } catch {
        throw Error(`checkout bootstrap failed: ${reason}. Could not unregister the workspace at ${path}.`);
      }
      throw Error(`checkout bootstrap failed: ${reason}. The workspace was unregistered and its files remain at ${path}.`);
    }
  }, o.signal);
  const f = {
    name: o.name, backend: "jj", path: realpathSync(path), main, branch: slug, workspace: slug,
    parent, base, base_commit, how: "snapshot", left_out,
    ...(recovered ? { integration_base: jjIntegrationBase(recovered) } : {}),
    ...(boot ? { bootstrap: boot } : {}),
    at: new Date().toISOString(), by: caller.block || null,
  };
  saveFork(cfg, ctx, f, gone, caller);
  return f;
}

/** The ancestor excluded from merge-back and catch-up; a recovery bookmark is only the workspace seed. */
const jjIntegrationBase = (f: Bag) => f.caught_up?.commit ?? f.integration_base ?? f.base_commit;

/** Make a fork: a new worktree and branch from a known commit, recorded with its parent, base and base_commit. */
export async function makeFork(cfg: Bag, o: ForkOptions, ctx?: Context): Promise<Bag> {
  ctx ??= await context(cfg);
  const { name } = o,
    slug = slugOf(name);
  if (!slug || name.includes("/")) throw Error("a fork needs a name of letters and digits ('/' is the folder separator)");
  // Names belong to an effort, even when two worktrees and their branches belong to different repositories.
  const key = createHash("sha256").update(name).digest("hex");
  const admission = o.hosted ? AbortSignal.timeout(advancedWorkflowTimeout("checkout.run").workerMs) : undefined;
  const admissionSignal = admission && o.signal ? AbortSignal.any([o.signal, admission]) : o.signal ?? admission;
  const release = await acquireLock(join(dirname(cfg.state), "fork-locks", key + ".lock"), false, admissionSignal);
  try {
    if (o.expectedParent) {
      Object.assign(ctx, await context(cfg, undefined, undefined, ctx.elsewhere));
      checkoutActionRequest("fork", o.from, ctx.rows as Checkout[], ["fork"], name, o.expectedParent);
    } else ctx.forks = loadState(cfg).forks ?? {};
    o.signal?.throwIfAborted();
    if (!o.hosted) return await createFork(cfg, o, ctx, name, slug);
    const timeout = forkWorkerTimeout(ctx.conf.fork_checkpoint_seconds);
    const deadline = AbortSignal.timeout(timeout);
    const signal = o.signal ? AbortSignal.any([o.signal, deadline]) : deadline;
    return await withCommandDeadline(Date.now() + timeout, () => createFork(cfg, { ...o, signal }, ctx, name, slug));
  } finally { release?.(); }
}

async function createFork(cfg: Bag, o: ForkOptions, ctx: Context, name: string, slug: string): Promise<Bag> {
  const caller = o.caller ?? currentCaller();
  const old = ctx.forks[name],
    gone = old?.removed || old?.abandoned?.at; // merged back and removed, or abandoned: the name is free again
  if (old && !gone) throw Error("there is already a fork named " + name + ": choose another name");
  if (o.from && o.base) throw Error("give --from or --base, not both");
  const source = o.from ? checkoutSpec(o.from, ctx, caller.cwd) : callerCheckout(ctx, caller);
  if (source && backendOf(source) === "jj") return makeJjFork(cfg, o, ctx, source, slug, gone, caller);
  let parent: string | null,
    src: string | null = null,
    commit: string,
    base: string,
    how: string,
    leftOut: string[] = [];
  if (o.base) {
    src = callerCheckout(ctx, caller) || caller.cwd;
    requireGit(src);
    commit = git(src, "rev-parse", "--verify", "--end-of-options", o.base + "^{commit}");
    base = o.base.replace(/^refs\/heads\//, "");
    const [main] = repoOf(src);
    // An abandoned fork's branch (in this repository) is that fork's work brought back: it merges back where that fork would have.
    const left = Object.values<Bag>(ctx.forks).find((f) => f.abandoned?.branch === base && f.parent && f.main === main);
    if (left) base = left.base;
    // A branch checked out somewhere is that checkout's: merge-back goes there.
    parent = left?.parent ?? ctx.rows.find((r) => r.branch === base && r.main === main && r.kind !== "jj")?.path ?? null;
    if (!parent) parent = main && branch(main) === base ? main : null;
    how = "base";
  } else {
    parent = o.from ? checkoutSpec(o.from, ctx, caller.cwd) : callerCheckout(ctx, caller);
    if (!parent) throw Error("not in a checkout: give --from CHECKOUT or --base REF");
    requireGit(parent);
    base = branch(parent) || git(parent, "rev-parse", "HEAD");
    const head = git(parent, "rev-parse", "HEAD"),
      dirty = uncommitted(parent),
      row = rowOf(ctx, parent),
      writer = blockNamed(ctx, row?.writer ?? null);
    const plan = forkPlan({
      dirty: dirty.length,
      writer,
      callerIsWriter: !!writer && writer.id === caller.block,
      fromLastCommit: o.fromLastCommit,
      askWriter: o.askWriter,
    });
    commit = head;
    how = plan;
    if (plan === "last-commit") leftOut = dirty;
    else if (plan === "refuse") {
      const who = !writer
        ? "no block writes there to checkpoint them"
        : writer.id === caller.block
          ? "you are its writer"
          : `its writer ${writer.name} is ${writer.state || "idle"}`;
      const files = `${parent} has ${dirty.length} uncommitted file${dirty.length === 1 ? "" : "s"} (${listPaths(dirty, 5)})`;
      throw Error(worded({
        cli: `${parent} has ${dirty.length} uncommitted file${dirty.length === 1 ? "" : "s"} and ${who}. Choose: ` +
          `run rex-effort checkpoint "what this state is" in it first, then fork again; ` +
          `--from-last-commit to fork from ${short(head)} and leave ${listPaths(dirty, 5)} out` +
          (writer && writer.id !== caller.block ? `; or --ask-writer to ask ${writer.name} to checkpoint and wait` : ""),
        app: writer && writer.id !== caller.block
          ? `${files}. Ask ${writer.name} to checkpoint them, then fork again. Nothing was changed.`
          : `${files} and no block writes there to checkpoint them. Commit them in that checkout, then fork again. Nothing was changed.`,
      }));
    } else if (plan === "ask") {
      const seconds = Number(ctx.conf.fork_checkpoint_seconds ?? 90),
        asked = new Date().toISOString();
      tell(cfg, [writer!], fill(ctx.conf.texts.fork_checkpoint_request, { fork: name, checkout: parent, seconds }), caller);
      const until = Date.now() + seconds * 1000;
      let landed = "";
      while (!landed && Date.now() < until) {
        await delay(o.pollMs ?? 2000, undefined, { signal: o.signal });
        const cp = loadState(cfg).checkpoints?.[parent];
        if (cp && cp.at >= asked) landed = cp.commit;
        else if (git(parent, "rev-parse", "HEAD") !== head && !uncommitted(parent).length)
          landed = git(parent, "rev-parse", "HEAD");
      }
      if (landed) {
        commit = landed;
        how = "checkpoint";
      } else {
        commit = git(parent, "rev-parse", "HEAD");
        leftOut = uncommitted(parent);
        how = "timeout";
      }
    }
  }
  const [main] = repoOf(parent || src!);
  if (!main) throw Error((parent || src) + " is not a git checkout");
  const path = join(expand(ctx.conf.worktrees || "~/worktrees"), basename(main) + "-" + slug),
    br = o.branch || slug;
  if (br.startsWith("-")) throw Error("a branch name can't start with '-': " + br);
  await o.claimDestination?.(path);
  if (statSync(path, { throwIfNoEntry: false })) throw Error(path + " exists");
  if (tryGit(main, "rev-parse", "--verify", "--quiet", "refs/heads/" + br).status === 0)
    throw Error(worded({
      cli: "branch " + br + " exists: give --branch for another",
      app: "A branch named " + br + " already exists. Fork again with another name.",
    }));
  o.signal?.throwIfAborted();
  await withGitWorktreeAdd(main, () => git(main, "worktree", "add", "-q", "-b", br, path, commit), o.signal);
  // The project's bootstrap, as every new checkout gets: ignored files copied from the parent, then its setup.
  const { boot } = await bootstrapNewWorktree(main, parent || topLevel(src!) || main, path, br, commit,
    o.bootstrap !== undefined ? o.bootstrap : bootstrapSettings(main), o.signal);
  const real = realpathSync(path);
  const f: Bag = {
    name,
    backend: "git",
    path: real,
    main,
    branch: br,
    parent,
    base,
    base_commit: commit,
    how,
    left_out: leftOut,
    ...(boot ? { bootstrap: boot } : {}),
    at: new Date().toISOString(),
    by: caller.block || null,
  };
  // The old record keeps its merge for the parent's merged_forks, under a key no name can have.
  saveFork(cfg, ctx, f, gone, caller);
  const row = parent ? rowOf(ctx, parent) : null;
  if (row?.helpers.length)
    tell(
      cfg,
      row.helpers.map((n: string) => blockNamed(ctx!, n)).filter(Boolean) as Bag[],
      fill(ctx.conf.texts.fork_helper_note, { fork: name, checkout: parent, commit: short(commit), path: real }),
      caller,
    );
  return f;
}
/** Remove a fork nobody worked in yet (a burst that failed to start): only while it is untouched. */
export function undoFork(cfg: Bag, f: Bag) {
  if (f.backend === "jj") {
    // A failed agent launch must not delete files from a now active workspace.
    // Keep the registered fork so it can be opened or deliberately abandoned.
    return;
  }
  try {
    if (git(f.path, "rev-parse", "HEAD") === f.base_commit && !uncommitted(f.path).length) {
      git(f.main, "worktree", "remove", f.path);
      git(f.main, "update-ref", "-d", "refs/heads/" + f.branch, f.base_commit);
    }
  } catch {
    /* Git keeps a worktree or branch that changed meanwhile. */
  }
  updateState(cfg, (s) => {
    if (s.forks?.[f.name]?.at === f.at) delete s.forks[f.name];
  });
}
/** The lines a fork burst's brief gains: where it came from and what was left out. */
export function forkBrief(conf: Bag, f: Bag): string {
  const lines = [
    fill(conf.texts.fork_brief, {
      name: f.name,
      path: f.path,
      parent: f.parent || f.base,
      base: f.base,
      commit: short(f.base_commit),
    }),
  ];
  if (f.left_out?.length)
    lines.push(fill(conf.texts.fork_left_out, { parent: f.parent, commit: short(f.base_commit), files: f.left_out.join(", ") }));
  return lines.join("\n");
}

/** `checkpoint`: commit everything in the caller's checkout as a safe point others can fork from. */
export async function checkpoint(cfg: Bag, what: string, ctx?: Context, caller = currentCaller()): Promise<Bag> {
  ctx ??= await context(cfg);
  if (!what.trim()) throw Error('say what this state is: rex-effort checkpoint "what this state is"');
  const path = callerCheckout(ctx, caller);
  if (!path) throw Error("not in a checkout");
  const row = rowOf(ctx, path),
    me = ctx.blocks.find((b) => b.id === caller.block);
  if (me && row?.helpers.includes(me.name))
    throw Error(`you are a helper in ${path}: only its writer${row.writer ? " " + row.writer : ""} commits there`);
  // A writer of one area of a shared checkout commits its area only: the rest is another writer's, left as it is.
  const area: string[] = (me && row?.areas?.[me.name]) || [];
  if (backendOf(path) === "jj") {
    const all = jjChangePaths(path, snapshot(path));
    const dirty = area.length ? all.filter((p) => inArea(p, area)) : all;
    const left = all.filter((p) => !dirty.includes(p));
    const whatTrimmed = what.trim();
    if (area.length && !dirty.length)
      return { path, backend: "jj", commit: null, what: whatTrimmed, files: 0, left };
    const paths = area.length ? ["--", ...dirty.map(jjExactFile)] : [];
    jj(path, "commit", "--message", fill(ctx.conf.texts.checkpoint_commit, { what: whatTrimmed }), ...paths);
    const cp = { commit: revision(path, "@-"), what: whatTrimmed, at: new Date().toISOString(), by: caller.block || null, files: dirty.length, ...(left.length ? { left } : {}) };
    updateState(cfg, (s) => (s.checkpoints ??= {})[path] = cp);
    record(cfg, "checkpoint", { path, backend: "jj", ...cp });
    return { path, backend: "jj", ...cp };
  }
  refuseMidMerge(path);
  const all = uncommitted(path),
    dirty = area.length ? all.filter((p) => inArea(p, area)) : all,
    left = all.filter((p) => !dirty.includes(p));
  if (dirty.length) {
    const msg = fill(ctx.conf.texts.checkpoint_commit, { what: what.trim() });
    if (area.length) {
      git(path, "add", "-A", "--", ...dirty.map((p) => ":(literal)" + p));
      git(path, "commit", "-q", "-m", msg, "--", ...dirty.map((p) => ":(literal)" + p));
    } else {
      commitAll(path, dirty, "-m", msg);
    }
  }
  const commit = git(path, "rev-parse", "HEAD");
  const cp = { commit, what: what.trim(), at: new Date().toISOString(), by: caller.block || null, files: dirty.length, ...(left.length ? { left } : {}) };
  updateState(cfg, (s) => {
    (s.checkpoints ??= {})[path] = cp;
  });
  record(cfg, "checkpoint", { path, ...cp });
  return { path, backend: "git", ...cp };
}

export interface MergeBackOptions {
  resolve?: "parent" | "fork";
  expectedPath?: string;
  expected?: CheckoutIdentity;
  signal?: AbortSignal;
}
/** `merge-back`: merge a fork's branch into its parent's branch locally. Never a PR. */
export async function mergeBack(cfg: Bag, name: string, o: MergeBackOptions = {}, ctx?: Context, caller = currentCaller()): Promise<Bag> {
  const c = ctx ?? (await context(cfg));
  // One merge at a time in a repository: a second rex-effort waits, then merges onto the first one's result. By
  // repository, not parent: a fork's parent changes when its parent fork merges back while this one waits.
  const key = createHash("sha1").update(String(forkNamed(c, name).main)).digest("hex").slice(0, 12);
  const release = await acquireLock(join(dirname(cfg.state), "merge-" + key + ".lock"), false, o.signal);
  try {
    // An earlier merge could have changed the selected branch, tip or parent while this call waited.
    if (o.expected) {
      Object.assign(c, await context(cfg, undefined, undefined, c.elsewhere));
      checkoutActionRequest("merge-back", o.expectedPath, c.rows as Checkout[], ["merge-back"], undefined, o.expected);
    } else c.forks = loadState(cfg).forks ?? {};
    o.signal?.throwIfAborted();
    return await merge(cfg, name, o, c, caller);
  } finally { release?.(); }
}
async function merge(cfg: Bag, name: string, o: MergeBackOptions, ctx: Context, caller: ForkCaller): Promise<Bag> {
  const f = forkNamed(ctx, name);
  if (o.expectedPath && f.path !== o.expectedPath) throw Error(`${name} has moved to another checkout. Reload the Board before retrying.`);
  if (f.abandoned) throw Error(worded({
    cli: `${name} was abandoned; its branch ${f.branch} keeps the work: rex-effort fork NAME --base ${f.branch}`,
    app: `${name} was abandoned, so there is nothing to merge back. Its branch ${f.branch} keeps the work.`,
  }));
  if (f.removed) throw Error(`${name} already merged back into ${f.merged?.into ?? f.base} and its worktree is gone`);
  const parent: string | null = f.parent;
  if (!parent || !isDir(parent))
    throw Error(`${name} has no parent checkout to merge back into (it was forked from ${f.base}); its branch ${f.branch} goes up as a PR instead`);
  // The merge is a commit in the parent (or, with --resolve fork, in the fork): a helper there never makes one.
  const me = ctx.blocks.find((b) => b.id === caller.block);
  for (const path of [parent, ...(o.resolve === "fork" ? [f.path] : [])]) {
    const row = rowOf(ctx, path);
    if (me && row?.helpers.includes(me.name))
      throw Error(`you are a helper in ${path}: only its writer${row.writer ? " " + row.writer : ""} merges ${name} back there. Nothing was changed`);
  }
  if (f.backend === "jj") return mergeJjFork(cfg, f, parent, o, ctx, caller);
  requireGit(parent);
  const into = branch(parent);
  if (!into) throw Error(parent + " has no branch checked out: merge-back needs one to merge into");
  // The parent's branch, the one the fork was made from: never whatever the parent has switched to since.
  if (f.base && into !== f.base && tryGit(parent, "rev-parse", "-q", "--verify", "refs/heads/" + f.base).status === 0)
    throw Error(`${parent} is on ${into} now, but ${name} was forked from ${f.base}: nothing was changed; merge-back merges into ${f.base} once ${parent} is on it again`);
  const out: Bag = { name, backend: "git", into, parent, branch: f.branch, conflicts: [], paths: [], removed: false, kept: null, ignored: [], told: [] };
  const live = isDir(f.path);
  if (live) {
    const dirty = uncommitted(f.path);
    if (dirty.length)
      throw Error(worded({
        cli: `${name} has uncommitted changes (${listPaths(dirty, 10)}): its writer runs rex-effort checkpoint first`,
        app: `${name} has uncommitted changes (${listPaths(dirty, 10)}). Ask its writer to checkpoint them, then merge back again. Nothing was changed.`,
      }));
  }
  refuseMidMerge(parent);
  const tip = git(parent, "rev-parse", "--verify", "refs/heads/" + f.branch),
    head = git(parent, "rev-parse", "HEAD"),
    already = ancestor(parent, tip, head);
  if (o.expected && o.expected.branch === f.branch && o.expected.head && o.expected.head !== tip)
    throw Error(`${f.path} changed since the Board showed it. Reload the Board before retrying.`);
  if (!already) {
    const mb = git(parent, "merge-base", head, tip),
      theirs = changedBetween(parent, mb, tip),
      clash = uncommitted(parent).filter((p) => theirs.includes(p));
    if (clash.length)
      throw Error(`${parent} has uncommitted changes to files ${name} changed (${listPaths(clash, 10)}): its writer checkpoints first. Nothing was changed`);
    out.conflicts = mergeConflicts(parent, head, tip);
    if (out.conflicts.length && !o.resolve) {
      out.state = "conflicts";
      return out;
    }
    const msg = fill(ctx.conf.texts.merge_back_commit, { name, branch: f.branch, into });
    if (out.conflicts.length && o.resolve === "fork") {
      if (!live) throw Error(f.path + " is gone: resolve in the parent instead (--resolve parent)");
      const fm = tryGit(f.path, "merge", "--no-edit", "refs/heads/" + into);
      if (fm.status !== 0) mergeStarted(f.path, fm, true);
      out.state = fm.status === 0 ? "merged into the fork without conflicts: run merge-back again" : "resolving in fork";
      const here = ctx.blocks.filter((b) => inside(f.path, b.cwd) && ["agent", "orchestrator"].includes(b.role));
      out.told = tell(cfg, here, fill(ctx.conf.texts.merge_back_resolve, { name, into, files: listPaths(out.conflicts) }));
      record(cfg, "merge-back", { name, state: out.state, conflicts: out.conflicts.length });
      return out;
    }
    const m = tryGit(parent, "merge", "--no-ff", "-m", msg, "refs/heads/" + f.branch);
    if (m.status !== 0) {
      mergeStarted(parent, m, out.conflicts.length > 0);
      updateState(cfg, (s) => {
        if (s.forks?.[name]) s.forks[name].merging = { at: new Date().toISOString() };
      });
      out.state = "resolving in parent";
      const writer = blockNamed(ctx, rowOf(ctx, parent)?.writer ?? null);
      if (writer)
        out.told = tell(cfg, [writer], fill(ctx.conf.texts.merge_back_resolve_here, { name, into, files: listPaths(out.conflicts) }));
      record(cfg, "merge-back", { name, state: out.state, conflicts: out.conflicts.length });
      return out;
    }
  }
  // Merged before and nothing new since (a rerun to remove a kept worktree): keep the record of that merge, tell nobody.
  const again = already && !!f.merged && !f.merging;
  const after = git(parent, "rev-parse", "HEAD"),
    // A merge the parent's writer committed (--resolve parent): the fork's paths start at its first parent.
    from = already && tryGit(parent, "rev-parse", "-q", "--verify", after + "^2").out === tip ? git(parent, "rev-parse", after + "^1") : head;
  out.paths = again ? f.merged.paths : changedBetween(parent, from, after);
  out.commit = again ? f.merged.commit : after;
  // Remove the worktree and branch once nothing would be lost: no block there, nothing uncommitted, every commit merged.
  if (live) {
    const users = ctx.blocks.filter((b) => inside(f.path, b.cwd) && b.state !== "exited").map((b) => b.name);
    if (users.length) out.kept = users.join(", ") + " still works there; sweep removes it later";
    else if (uncommitted(f.path).length) out.kept = "it has uncommitted changes";
    else {
      // Another Rex session's block can work in a fork too: its folder must not vanish under it. The merge is done
      // already, so a launch holding the checkout only keeps the worktree; the merge is still recorded below.
      let release: (() => void) | null = null;
      try {
        release = await claimCheckout(f.path);
      } catch (e) {
        out.kept = (e as Error).message + "; sweep removes it later";
      }
      if (release) try {
        let elsewhere: string | null;
        try {
          elsewhere = refusalElsewhere(f.path, ctx.elsewhere, "made");
        } catch (e) {
          elsewhere = (e as Error).message;
        }
        if (elsewhere) out.kept = elsewhere + "; sweep removes it later";
        else {
          const ignored = ignoredIn(f.path);
          out.kept = dropFork(f, after);
          out.removed = !out.kept;
          if (out.removed) out.ignored = ignored;
        }
      } finally {
        release();
      }
    }
  } else if (tryGit(parent, "rev-parse", "-q", "--verify", "refs/heads/" + f.branch).status === 0 && ancestor(parent, tip, after)) {
    git(f.main, "update-ref", "-d", "refs/heads/" + f.branch, tip);
    out.removed = true;
  }
  const merged = again ? f.merged : { at: new Date().toISOString(), into, commit: after, paths: out.paths.slice(0, 200), files: out.paths.length };
  updateState(cfg, (s) => {
    const cur = (s.forks ??= {})[name];
    if (!cur) return;
    cur.merged = merged;
    delete cur.merging;
    if (!out.removed) return;
    cur.removed = new Date().toISOString();
    adopt(s, f, into);
  });
  out.state = "merged";
  if (again) return out;
  record(cfg, "merge-back", { name, state: "merged", into, commit: after, files: out.paths.length, removed: out.removed });
  const here = ctx.blocks.filter((b) => b.top === parent && ["agent", "orchestrator"].includes(b.role));
  out.told = tell(
    cfg,
    here,
    fill(ctx.conf.texts.merged_back, { name, into, commit: short(after), paths: out.paths.length ? listPaths(out.paths) : "none" }),
  );
  return out;
}

function mergeJjFork(cfg: Bag, f: Bag, parent: string, o: MergeBackOptions, ctx: Context, caller: ForkCaller): Bag {
  if (backendOf(parent) !== "jj" || repoOf(parent)[0] !== repoOf(f.path)[0]) {
    throw Error("Choose a parent workspace in the same Jujutsu repository.");
  }
  if (ctx.blocks.some((b) => inside(f.path, b.cwd) && b.id !== caller.block && b.state === "working") ||
      ctx.blocks.some((b) => inside(parent, b.cwd) && b.id !== caller.block && b.state === "working")) {
    throw Error("A block is still working in the parent or fork. Wait for it to stop before merging back.");
  }
  refreshJjWorkspace(f.path);
  const before = refreshJjWorkspace(parent);
  const head = refreshJjWorkspace(f.path);
  const range = `${jjIntegrationBase(f)}..${head} & ~::${before}`;
  const into = workspaceName(parent);
  const out: Bag = { backend: "jj", parent, into, branch: f.workspace, paths: [], conflicts: [], told: [], ignored: [], removed: false };
  if (revisions(f.path, range, "--ignore-working-copy").length) {
    if (o.resolve === "fork") {
      const applied = jjApply(f.path, ["rebase", `--revisions=${range}`, `--onto=${before}`], true);
      updateState(cfg, (s) => s.forks[f.name].caught_up = { at: new Date().toISOString(), commit: before });
      return { ...out, state: applied.conflicts.length ? "resolving in fork" : "caught up in fork", conflicts: applied.conflicts };
    }
    const applied = jjApply(parent, ["squash", `--from=${range}`, `--into=${before}`, "--use-destination-message"], o.resolve === "parent");
    if (!applied.applied) return { ...out, state: "conflicts", conflicts: applied.conflicts };
    if (applied.conflicts.length) return { ...out, state: "resolving in parent", conflicts: applied.conflicts };
  }
  const commit = snapshot(parent);
  if (revisions(parent, "@ & conflicts()", "--ignore-working-copy").length)
    throw Error("Resolve the conflicts in the parent with jj resolve before finishing merge-back.");
  const paths = jjPaths(parent, before, commit);
  const merged = { at: new Date().toISOString(), into, commit, paths, files: paths.length };
  updateState(cfg, (s) => s.forks[f.name].merged = merged);
  record(cfg, "merge-back", { name: f.name, path: f.path, parent, backend: "jj", ...merged });
  const told = tell(cfg, ctx.blocks.filter((b) => inside(parent, b.cwd)), fill(ctx.conf.texts.merged_back, {
    name: f.name, fork: f.name, parent, into, paths: paths.join(", "), commit: short(commit),
  }));
  return { ...out, state: "merged", paths, commit, told, kept: "its workspace is still registered" };
}

/** What a checkout catches up with: its fork parent's branch, else what its burst was made from, else its upstream. */
/** `closed`: the checkout's row, when a closed burst's record names it (sweep forgot the burst, or Archive closed it). */
export function baseOf(path: string, forks: Bag, spawned: Bag, closed?: Bag | null): { ref: string; since: string | null } | null {
  const f = Object.values<Bag>(forks).find((f) => f.path === path && !f.removed && !f.abandoned);
  if (f) {
    // The branch it was forked from; a fork of a detached parent follows the parent's branch now.
    const ref = !isSha(f.base) ? f.base : (f.parent && isDir(f.parent) && branch(f.parent)) || f.base;
    return { ref: fetched(path, ref), since: f.caught_up?.commit ?? f.base_commit };
  }
  const sp = Object.values<Bag>(spawned).find((s) => s.dir === path && s.base) ??
    (closed?.closed && closed.by_effort && closed.base ? { base: closed.base, base_commit: closed.base_commit, parent_checkout: closed.parent } : undefined);
  // A burst made from HEAD came from its parent checkout's branch (records before launch kept that branch).
  let ref: string | null = !sp ? null : sp.base !== "HEAD" ? sp.base : (isDir(sp.parent_checkout || "") && branch(sp.parent_checkout)) || null;
  if (ref && !ref.startsWith("origin/") && tryGit(path, "rev-parse", "-q", "--verify", "refs/remotes/origin/" + ref).status === 0)
    ref = "origin/" + ref;
  if (ref) fetched(path, ref);
  if (!ref) {
    const up = tryGit(path, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}");
    if (up.status === 0 && up.out) {
      tryGit(path, "fetch", "-q");
      ref = up.out;
    }
  }
  if (!ref) {
    const head = tryGit(path, "symbolic-ref", "--short", "refs/remotes/origin/HEAD");
    if (head.status === 0 && head.out) {
      tryGit(path, "fetch", "-q", "origin");
      ref = head.out;
    }
  }
  return ref ? { ref, since: sp?.base_commit ?? null } : null;
}
/** `catch-up`: merge what the checkout's base gained into it. */
export async function catchUp(cfg: Bag, spec: string | undefined, o: { allowConflicts?: boolean } = {}, ctx?: Context, caller = currentCaller()): Promise<Bag> {
  ctx ??= await context(cfg);
  const path = spec ? checkoutSpec(spec, ctx, caller.cwd) : callerCheckout(ctx, caller);
  if (!path) throw Error("not in a checkout: name one");
  const me = ctx.blocks.find((b) => b.id === caller.block),
    row = rowOf(ctx, path);
  if (me && row?.helpers.includes(me.name)) throw Error(`you are a helper in ${path}: its writer ${row.writer} catches it up`);
  if (backendOf(path) === "jj") {
    const f = Object.values<Bag>(ctx.forks).find((f) => f.path === path && !f.removed && !f.abandoned);
    if (!f?.parent || repoOf(f.parent)[0] !== repoOf(path)[0])
      throw Error("This Jujutsu workspace has no known base. Use rex-effort fork to record its parent.");
    refreshJjWorkspace(path);
    const target = refreshJjWorkspace(f.parent);
    const head = refreshJjWorkspace(path);
    const behind = revisions(path, `${head}..${target}`, "--ignore-working-copy").length;
    const out: Bag = { path, backend: "jj", base: f.parent, behind, moved: null, paths: [], conflicts: [] };
    if (!behind) return { ...out, state: "up to date" };
    const range = `${jjIntegrationBase(f)}..${head} & ~::${target}`;
    const result = jjApply(path, ["rebase", `--revisions=${range}`, `--onto=${target}`], !!o.allowConflicts);
    if (!result.applied) return { ...out, state: "conflicts", conflicts: result.conflicts };
    updateState(cfg, (s) => s.forks[f.name].caught_up = { at: new Date().toISOString(), commit: target });
    record(cfg, "catch-up", { path, backend: "jj", base: f.parent, behind });
    return { ...out, state: result.conflicts.length ? "resolving" : "caught up", paths: jjPaths(path, head, snapshot(path)), conflicts: result.conflicts };
  }
  const base = baseOf(path, ctx.forks, ctx.st.spawned, row);
  if (!base) throw Error(path + " has no known base: it was not made by Effort and has no upstream");
  const target = git(path, "rev-parse", "--verify", base.ref + "^{commit}"),
    head = git(path, "rev-parse", "HEAD");
  const out: Bag = {
    path,
    backend: "git",
    base: base.ref,
    moved: base.since ? count(path, base.since + ".." + target) : null,
    behind: count(path, "HEAD.." + target),
    ahead: count(path, target + "..HEAD"),
    conflicts: [],
    paths: [],
  };
  if (!out.behind) return { ...out, state: "up to date" };
  const dirty = uncommitted(path);
  if (dirty.length) throw Error(`${path} has uncommitted changes (${listPaths(dirty, 10)}): rex-effort checkpoint first`);
  out.conflicts = mergeConflicts(path, head, target);
  if (out.conflicts.length && !o.allowConflicts) return { ...out, state: "conflicts" };
  const m = tryGit(path, "merge", "--no-edit", target);
  if (m.status !== 0) {
    mergeStarted(path, m, out.conflicts.length > 0);
    record(cfg, "catch-up", { path, base: base.ref, state: "conflicts left to resolve", conflicts: out.conflicts.length });
    return { ...out, state: "resolving" };
  }
  const after = git(path, "rev-parse", "HEAD");
  out.paths = changedBetween(path, head, after);
  updateState(cfg, (s) => {
    const f = Object.values<Bag>(s.forks ?? {}).find((f) => f.path === path && !f.removed);
    if (f) f.caught_up = { at: new Date().toISOString(), commit: target };
  });
  record(cfg, "catch-up", { path, base: base.ref, behind: out.behind, files: out.paths.length });
  return { ...out, state: "caught up" };
}

/** Save the current Jujutsu change and park the whole folder, including ignored files. */
function archiveJjWorkspace(f: Bag): Bag {
  const path = realpathSync(f.path);
  const workspace = workspaceName(path);
  if (f.workspace && f.workspace !== workspace) throw Error("Its workspace name changed. Review it before retrying.");
  const commit = snapshot(path);
  const branch = `effort-abandoned/${slugOf(f.name) || "workspace"}-${short(commit)}`;
  const [saved] = revisions(path, `bookmarks(exact:"${branch}")`, "--ignore-working-copy");
  if (saved && saved !== commit) throw Error(`Recovery bookmark ${branch} already points to another change.`);
  if (!saved) jj(path, "bookmark", "create", `--revision=${commit}`, "--", branch);
  const folder = mkdtempSync(join(dirname(path), ".effort-recovery-"));
  let recoveryPath = join(folder, basename(path));
  try {
    jj(f.main, "--ignore-working-copy", "workspace", "forget", "--", workspace);
  } catch (e) {
    rmdirSync(folder);
    throw e;
  }
  try {
    renameSync(path, recoveryPath);
  } catch {
    // The workspace was forgotten. Its files and bookmark are still recoverable.
    recoveryPath = path;
    rmdirSync(folder);
  }
  return { at: new Date().toISOString(), branch, commit, recoveryPath, saved: 0 };
}

/** `abandon`: remove a fork's worktree and keep its branch (uncommitted work committed to it first). */
export async function abandon(cfg: Bag, name: string, o: { force?: boolean; expectedPath?: string } = {}, ctx?: Context): Promise<Bag> {
  ctx ??= await context(cfg);
  const real = (p: string) => (isDir(p) ? realpathSync(p) : resolve(p));
  let f: Bag | undefined = ctx.forks[name];
  if (!f) {
    // A worktree a burst made is abandoned the same way.
    const sp = Object.values<Bag>(ctx.st.spawned).find((s) => s.name === name && s.dir && s.branch && s.base_commit);
    if (sp) {
      const [main] = repoOf(sp.dir);
      f = { name, path: sp.dir, branch: sp.branch, main, burst: true };
    } else {
      // A burst that sweep forgot or Archive closed: its row says this effort made the worktree (EFT-335, EFT-336).
      const row = ctx.rows.find((r) => r.made_by === name && r.by_effort && !r.own && !r.fork && r.path !== r.main);
      if (row) f = { name, path: row.path, branch: row.branch, main: row.main, burst: true, proof: proofOf(row) };
    }
  }
  // How far this effort's records prove it made it (checkoutClaims Proof). A checkout named by path that they did not make
  // may be another effort's; one only a closed burst made, another effort may have made again since.
  let proof: Proof = f ? (f.proof ?? "made") : "none";
  if (!f && isAbsolute(name)) {
    const target = real(name);
    const row = ctx.rows.find((r) => r.path === target && r.path !== r.main);
    if (!row?.orphan || (row.own && !ctx.st.closed)) {
      const why = row?.elsewhere ? elsewhereText(row.elsewhere) : null;
      throw Error(`${name} is not an orphan checkout of this effort` + (why ? ": " + why + ". Nothing was changed" : ""));
    }
    f = { name: basename(name), path: row.path, main: row.main, backend: row.kind === "jj" ? "jj" : "git" };
    proof = proofOf(row);
  }
  if (!f) forkNamed(ctx, name);
  f = f!;
  if (o.expectedPath && f.path !== o.expectedPath) throw Error(`${name} has moved to another checkout. Reload the Board before retrying.`);
  if (f.abandoned || f.removed || !isDir(f.path)) throw Error(name + "'s worktree is already gone" + (f.branch ? "; its branch is " + f.branch : ""));
  if (resolve(f.path) === resolve(f.main)) throw Error(f.path + " is the repository's main checkout: never abandoned");
  const own = cfg.own_checkout;
  const ownCheckout = own?.path && real(own.path) === real(f.path);
  if (ownCheckout && (!isAbsolute(name) || !ctx.st.closed || ctx.blocks.some(b => inside(f!.path, b.cwd) && b.state !== "exited")))
    throw Error(f.path + " is the effort's own checkout: archive the effort first, then abandon the checkout by its absolute path");
  // A pinned checkout (Checkout policy) is never removed: sweep frees it for the next burst once its PR merged.
  if (policyOf(ctx.conf).pinned.some((p) => inside(real(f!.path), real(expand(p)))))
    throw Error(f.path + " is a pinned checkout: it is never removed. Sweep frees it for the next burst once its PR merged");
  const users = ctx.blocks.filter((b) => inside(f!.path, b.cwd) && b.state !== "exited").map((b) => b.name);
  if (users.length && !o.force) throw Error(`${users.join(", ")} still works in ${f.path}: retire it first, or --force`);
  // A launch claims its checkout while it prepares it; hold that claim so none starts there while this removes it.
  const release = await claimCheckout(f.path);
  try {
    // Read now, not from the rows: another effort can have started a block there since. --force never overrides it.
    // An archived effort's own checkout is historical evidence. Another claim takes precedence,
    // and a different branch or repository at the same path does not belong to the archived effort.
    if (ownCheckout) {
      const main = repoOf(f.path)[0];
      const original = own.main ?? (own.parent_checkout && repoOf(own.parent_checkout)[0]);
      const current = loadState(cfg);
      if (!main || !original || real(main) !== real(original) || branch(f.path) !== own.branch
        || !current.closed || current.own_checkout_abandoned)
        throw Error(f.path + ": the archived checkout identity changed. Nothing was changed");
      f.own = true;
    }
    const elsewhere = refusalElsewhere(f.path, ctx.elsewhere, ownCheckout ? "closed" : proof);
    if (elsewhere) throw Error(`${f.path}: ${elsewhere}. This effort never removes it. Nothing was changed`);
    return await removeAbandoned(cfg, name, f, users, o, ctx);
  } finally {
    release();
  }
}

async function removeAbandoned(cfg: Bag, name: string, f: Bag, users: string[], o: { force?: boolean }, ctx: Context): Promise<Bag> {
  if (f.backend === "jj") {
    const abandoned = archiveJjWorkspace(f);
    updateState(cfg, (s) => {
      const cur = s.forks?.[f!.name];
      if (cur?.path === f!.path) cur.abandoned = abandoned;
    });
    record(cfg, "abandon", { name: f.name, path: f.path, backend: "jj", ...abandoned });
    return { name: f.name, path: f.path, backend: "jj", ...abandoned, ignored: [] };
  }
  requireGit(f.path);
  refuseMidMerge(f.path);
  let br = branch(f.path);
  if (!br) {
    br = "abandoned/" + (slugOf(f.name) || "checkout") + (isAbsolute(name) ? "-" + short(git(f.path, "rev-parse", "HEAD")) : "");
    upkeepGit(f.path, "switch", "-q", "-c", br);
  }
  const dirty = uncommitted(f.path);
  if (dirty.length) {
    // Everyone's work there is saved, whoever asks: a guard would refuse a helper's commit and leave it staged.
    upkeepGit(f.path, "add", "-A");
    if (tryGit(f.path, "diff", "--cached", "--quiet").status === 0)
      throw Error(`${f.path}: only submodule changes (${listPaths(dirty, 5)}): commit inside the submodule first`);
    upkeepGit(f.path, "commit", "-q", "--no-verify", "-m", fill(ctx.conf.texts.abandon_commit, { name }));
  }
  const commit = git(f.path, "rev-parse", "HEAD"),
    ignored = ignoredIn(f.path);
  const rm = tryGit(f.main, "worktree", "remove", ...(o.force ? ["--force"] : []), f.path);
  if (rm.status !== 0) throw Error(keptBecause(rm.err, name));
  const abandoned = { at: new Date().toISOString(), branch: br, commit, saved: dirty.length };
  updateState(cfg, (s) => {
    const cur = s.forks?.[name];
    if (cur) cur.abandoned = abandoned;
    if (f.own) s.own_checkout_abandoned = abandoned;
  });
  record(cfg, "abandon", { name, path: f.path, ...abandoned, forced: !!o.force && !!users.length });
  return { name, backend: "git", path: f.path, ...abandoned, ignored };
}

/** `sweep` for forks: remove merged-back forks' worktrees and branches left behind once nothing would be lost. */
export function sweepForks(cfg: Bag, live: Bag[], dry: boolean, skip: Set<string>, got: Bag, only?: string): string[] {
  const st = loadState(cfg),
    out: string[] = [],
    did = dry ? "would " : "";
  let pins: string[] | undefined;
  got.forks = [];
  for (const f of Object.values<Bag>(st.forks ?? {})) {
    if ((only !== undefined && f.name !== only) || !f.merged || f.removed || f.abandoned || skip.has(f.name) || skip.has(f.path)) continue;
    if (!isDir(f.path)) continue;
    const users = live.filter((b) => inside(f.path, b.cwd)).map((b) => b.name);
    if (f.backend === "jj") {
      try {
        pins ??= policyOf(loadBurst(cfg)).pinned.map((p) => expand(p)).map((p) => isDir(p) ? realpathSync(p) : resolve(p));
        if (users.length) throw Error(`${users.join(", ")} still works in it`);
        if (pins.some((p) => inside(realpathSync(f.path), p))) throw Error("it is pinned");
        if (realpathSync(f.path) === realpathSync(f.main)) throw Error("it is the main checkout");
        const workspace = workspaceName(f.path);
        if (workspace !== f.workspace) throw Error("its workspace name changed");
        if (dry) {
          jjAdoptionBase(st, f);
          out.push(`would archive fork ${f.name} (${f.path}) with its files and a recovery bookmark`);
          got.forks.push({ name: f.name, path: f.path, backend: "jj" });
          continue;
        }
        const recovery = updateState(cfg, (s) => {
          const cur = s.forks?.[f.name];
          if (cur?.path !== f.path || !cur.merged || cur.removed || cur.abandoned)
            throw Error("its fork record changed during sweep");
          const into = jjAdoptionBase(s, cur);
          const saved = archiveJjWorkspace(cur);
          // The historical base commit still marks the boundary of each child's work.
          if (into) adopt(s, cur, into);
          cur.removed = saved.at;
          cur.abandoned = saved;
          return saved;
        });
        record(cfg, "sweep-fork", { name: f.name, path: f.path, backend: "jj", ...recovery });
        out.push(`forgot fork ${f.name} (${f.path}); files at ${recovery.recoveryPath}, change at bookmark ${recovery.branch}`);
        got.forks.push({ name: f.name, path: f.path, backend: "jj", ...recovery });
      } catch (e) {
        out.push(`kept fork ${f.name} (${f.path}): ${(e as Error).message}`);
      }
      continue;
    }
    let why: string | null = users.length ? users.join(", ") + " still works in it" : null,
      ignored: string[] = [];
    const into = "refs/heads/" + f.merged.into;
    if (!why) {
      try {
        if (uncommitted(f.path).length) why = "it has uncommitted changes";
        else if (tryGit(f.main, "rev-parse", "-q", "--verify", into).status !== 0) why = f.merged.into + " is gone";
        else {
          ignored = ignoredIn(f.path);
          why = dropFork(f, into, dry);
        }
      } catch (e) {
        why = String((e as Error).message).slice(0, 120);
      }
    }
    if (why) {
      out.push(`kept fork ${f.name} (${f.path}): ${why}`);
      continue;
    }
    if (!dry) {
      updateState(cfg, (s) => {
        if (s.forks?.[f.name]) s.forks[f.name].removed = new Date().toISOString();
        adopt(s, f, f.merged.into);
      });
    }
    out.push(
      `${did}remove fork ${f.name}: ${f.path} and branch ${f.branch} (merged back into ${f.merged.into})` +
        ignoredNote(ignored),
    );
    got.forks.push({ name: f.name, path: f.path, branch: f.branch });
  }
  return out;
}

/** Keep the existing fork cleanup rules, with a confirmation and a checkout lease around each actual deletion. */
export async function sweepPlannedForks(
  cfg: Bag, live: Bag[], skip: Set<string>, got: Bag, plan: UpkeepPlan,
  liveUsers: (path: string) => string[], checkoutPolicy: (path: string) => string,
) {
  got.forks = [];
  for (const f of Object.values<Bag>(loadState(cfg).forks ?? {})) {
    if (!f.merged || f.removed || f.abandoned || skip.has(f.name) || skip.has(f.path) || !isDir(f.path)) continue;
    const key = "fork:" + f.name, label = `fork ${f.name} (${f.path})`;
    try {
      const snapshot = (current: Bag) => {
        const path = realpathSync(current.path);
        const policy = checkoutPolicy(path);
        if (policy !== "ordinary") throw new StaleUpkeep("it is an effort's " + policy + " checkout");
        if (path === realpathSync(current.main) || repoOf(path)[0] !== realpathSync(current.main))
          throw new StaleUpkeep("its checkout identity changed");
        const tree = current.backend === "jj" ? [workspaceName(path), cleanupFiles(path)] : gitCleanupState(path).fingerprint;
        return upkeepFingerprint([current, path, tree]);
      };
      const next: Bag = {};
      const lines = sweepForks(cfg, live, true, skip, next, f.name);
      if (!next.forks.length) {
        if (lines.length) plan.keep(key, label, lines[0]!.split(": ").slice(1).join(": ") || lines[0]!, lines[0]);
        continue;
      }
      const expected = snapshot(f);
      await plan.offer(key, label, expected, lines[0]!, async () => {
        const release = await claimCheckout(f.path);
        try {
          const current = loadState(cfg).forks?.[f.name];
          const users = liveUsers(f.path);
          if (!current || users.length || snapshot(current) !== expected)
            throw new StaleUpkeep(users.length ? users.join(", ") + " still works in it" : "its fork, uncommitted or ignored files changed");
          const saved: Bag = {};
          const result = sweepForks(cfg, [], false, skip, saved, f.name);
          if (!saved.forks.length) throw Error(result[0] ?? "its fork is no longer eligible");
          got.forks.push(...saved.forks);
          return result;
        } finally { release(); }
      }, f.name);
    } catch (error) {
      plan.keep(key, label, upkeepMessage(error));
    }
  }
}

/** What `fork` (and `burst --fork`) prints: where the fork is, what it started from, what it left out. */
export function forkLines(f: Bag): string[] {
  return [
    `forked ${f.name} (${f.backend}): ${f.path} on ${f.branch}, from ${short(f.base_commit)} of ${f.parent || f.base}` +
      (f.how === "checkpoint" ? " (the checkpoint its writer made)" : ""),
    ...(f.left_out.length
      ? [`left out, uncommitted in ${f.parent}${f.how === "timeout" ? " (no checkpoint in time)" : ""}: ${f.left_out.join(", ")}`]
      : []),
    ...(f.bootstrap ? [bootstrapLine(f.bootstrap)] : []),
  ];
}
function checkoutText(request: CheckoutCommand, r: Bag): string {
  const cmd = request.command;
  if (cmd === "fork") return forkLines(r).join("\n");
  if (cmd === "checkpoint") {
    if (r.backend === "jj") {
      const result = r.commit ? `checkpoint (jj) ${short(r.commit)} in ${r.path}: ${r.what}` : `no changes in your area in ${r.path}`;
      return result + (r.left?.length ? `; left outside your area: ${listPaths(r.left)}` : "");
    }
    return `checkpoint ${short(r.commit)} in ${r.path}: ${r.what}` + (r.files ? ` (${r.files} files committed)` : " (nothing new to commit)");
  }
  if (cmd === "merge-back") {
    const { name } = request;
    if (r.backend === "jj") {
      return r.state === "conflicts"
        ? `${name} (jj) would conflict. Run rex-effort merge-back ${name} --resolve fork (or --resolve parent), then jj resolve there.`
        : `${name} (jj): ${r.state} in ${r.parent}`;
    }
    if (r.state === "conflicts") {
      return [
        `${name} would conflict with ${r.into} in: ${r.conflicts.join(", ")}`,
        "Nothing was changed. Choose who resolves:",
        `  rex-effort merge-back ${name} --resolve fork     # merge ${r.into} into the fork; its agent resolves, then merge-back again`,
        `  rex-effort merge-back ${name} --resolve parent   # start the merge in ${r.parent}; its writer resolves and commits, then merge-back again`,
      ].join("\n");
    }
    if (r.state !== "merged") return `${name}: ${r.state} (${r.conflicts.join(", ")})` + (r.told.length ? "; told " + r.told.join(", ") : "");
    return [
      `merged ${name} (${r.branch}) into ${r.into} in ${r.parent}: ${r.paths.length} files changed`,
      r.removed ? `removed its worktree and branch` : r.kept ? `kept its worktree: ${r.kept}` : "",
      r.ignored.length ? `ignored files are not kept, deleted with the worktree: ${listPaths(r.ignored, 10)}` : "",
      r.told.length ? "told " + r.told.join(", ") : "",
    ].filter(Boolean).join("\n");
  }
  if (cmd === "catch-up") {
    if (r.backend === "jj") {
      return `${r.path} (jj): ${r.state}` + (r.state === "conflicts" ? ". Retry with --allow-conflicts to resolve them in the workspace." : "");
    }
    const moved = r.moved == null ? "" : `${r.base} moved ${r.moved} commit${r.moved === 1 ? "" : "s"} since this checkout was made; `;
    if (r.state === "conflicts") return `${moved}catching up would conflict in: ${r.conflicts.join(", ")}\nNothing was changed. --allow-conflicts starts the merge for you to resolve and commit.`;
    return r.state === "up to date"
      ? `${moved}${r.path} is up to date with ${r.base}`
      : `${moved}${r.state}: ${r.behind} commit${r.behind === 1 ? "" : "s"} of ${r.base} merged into ${r.path}` +
          (r.paths.length ? ` (${r.paths.length} files)` : "") + (r.state === "resolving" ? `; resolve ${r.conflicts.join(", ")} and commit` : "");
  }
  if (r.backend === "jj") return `forgot ${r.path} (jj); bookmark ${r.branch} keeps ${short(r.commit)}. Files saved at ${r.recoveryPath}.`;
  return `removed ${r.path}; branch ${r.branch} keeps the work at ${short(r.commit)}` +
    (r.saved ? ` (${r.saved} uncommitted files committed to it)` : "") +
    `. Bring it back: rex-effort fork NAME --base ${r.branch}` +
    (r.ignored.length ? `\nignored files are not kept, deleted with the worktree: ${listPaths(r.ignored, 10)}` : "");
}

export async function runCheckoutCommand(cfg: Bag, request: CheckoutCommand, ctx: Context, caller: CheckoutCaller, options: {
  expectedPath?: string;
  expected?: CheckoutIdentity;
  signal?: AbortSignal;
  hosted?: boolean;
} = {}): Promise<CheckoutResult> {
  const { command } = request;
  const { expectedPath, signal } = options;
  signal?.throwIfAborted();
  let output: Bag;
  switch (command) {
    case "fork": output = await makeFork(cfg, { ...request, caller, expectedParent: options.expected, hosted: options.hosted, signal }, ctx); break;
    case "checkpoint": output = await checkpoint(cfg, request.what, ctx, caller); break;
    case "merge-back": output = await mergeBack(cfg, request.name, { resolve: request.resolve, expectedPath, expected: options.expected, signal }, ctx, caller); break;
    case "catch-up": output = await catchUp(cfg, request.checkout, { allowConflicts: request.allowConflicts }, ctx, caller); break;
    case "abandon": output = await abandon(cfg, request.name, { force: request.force, expectedPath }, ctx); break;
  }
  const fork = command === "merge-back" ? ctx.forks[request.name] : null;
  return {
    command, path: output.path ?? fork?.path ?? null, parent: output.parent ?? null,
    branch: output.branch ?? null, commit: output.commit ?? output.base_commit ?? null,
    state: output.state ?? null, conflicts: output.conflicts ?? [], output,
    text: checkoutText(request, output), exitCode: output.state === "conflicts" ? 1 : 0,
  };
}

export function cliCheckoutCommand(cmd: string, a: Bag): CheckoutCommand {
  switch (cmd) {
    case "fork": return { command: cmd, name: a.name, from: a.from, base: a.base, branch: a.branch, fromLastCommit: a.from_last_commit, askWriter: a.ask_writer };
    case "checkpoint": return { command: cmd, what: a.text.join(" ") };
    case "merge-back": return { command: cmd, name: a.name, resolve: a.resolve };
    case "catch-up": return { command: cmd, checkout: a.checkout, allowConflicts: a.allow_conflicts };
    case "abandon": return { command: cmd, name: a.name, force: a.force };
    default: throw Error("unknown command " + cmd);
  }
}

export async function forkCommand(cmd: string, a: Bag, cfg: Bag) {
  const request = cliCheckoutCommand(cmd, a);
  const caller = currentCaller();
  const hosted = await requestLocalOperation(cfg, "checkout.run", { effort: cfg.name, request, caller }, undefined,
    advancedWorkflowTimeout("checkout.run", request.command));
  const result = hosted?.result ?? await runCheckoutCommand(cfg, request, await context(cfg), caller);
  if (a.json) return console.log(JSON.stringify(result.output));
  if (result.exitCode) process.exitCode = result.exitCode;
  console.log(result.text);
}
