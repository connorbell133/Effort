// A checkout several blocks share: the file edits rex-effort sees, the commands that change who writes where
// (`writer`), list what a block changed (`changed`), and record an edit (`touched`, a Claude Code or Codex hook).
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, readdirSync, realpathSync, renameSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { CheckoutChange, CheckoutChanges, CheckoutTouch } from "../shared/engineProtocol.ts";
import { fill, loadBurst } from "./burst.ts";
import { changedPaths } from "./checkouts.ts";
import { acquireLock, findBlock, loadState, rawBlocks, record, effortSessionId, successor, updateState, withLock, type Bag } from "./core.ts";
import { blockChain } from "../shared/blockChain.ts";
import { editCheck, tell, type EditGuard } from "./guard.ts";
import { commandTimeout } from "./commandDeadline.ts";
import { jjOnly, topLevel } from "./gitinfo.ts";
import { roles } from "./model.ts";
import {
  clashes,
  describeArea,
  guardDir,
  inArea,
  installGuard,
  needsGuard,
  parseOwns,
  policyFor,
  removeGuard,
  type Policy,
} from "./ownership.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 8 << 20, ...commandTimeout(),
  });

// ---- What rex-effort sees blocks change: touches.jsonl next to the effort's state. ----

export const touchesPath = (state: string) => join(dirname(state), "touches.jsonl");

export function addTouches(state: string, rows: Bag[]) {
  if (!rows.length) return;
  const path = touchesPath(state);
  withLock(path + ".lock", () => {
    if ((statSync(path, { throwIfNoEntry: false })?.size ?? 0) >= 512 * 1024)
      renameSync(path, join(dirname(path), "touches.1.jsonl"));
    appendFileSync(path, rows.map((r) => JSON.stringify(r) + "\n").join(""), { mode: 0o600 });
  });
}

export function readTouches(state: string): Bag[] {
  const rows: Bag[] = [];
  for (const name of ["touches.1.jsonl", "touches.jsonl"]) {
    let text = "";
    try {
      text = readFileSync(join(dirname(state), name), "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n"))
      try {
        if (line) rows.push(JSON.parse(line));
      } catch {
        /* a torn line */
      }
  }
  return rows;
}

/**
 * The engine's view of a shared checkout over time: uncommitted paths whose modification time moved since the last
 * look are put down to the block there that Rex says was working, when exactly one was. Paths a harness hook
 * already recorded in the last two minutes are left to that record. Pure: returns the touches and the new snapshot.
 */
export function timeline(
  checkout: string,
  before: Record<string, number> | undefined,
  now: Record<string, number>,
  working: Bag[],
  recent: Bag[],
  at = new Date(),
): Bag[] {
  if (!before || working.length !== 1) return [];
  const w = working[0]!;
  const hooked = new Set(recent.filter((t) => t.checkout === checkout && t.via === "edit" && at.getTime() - Date.parse(t.at) < 120_000).map((t) => t.path));
  return Object.keys(now)
    .filter((p) => now[p] !== before[p] && !hooked.has(p))
    .sort()
    .map((p) => ({ at: at.toISOString(), block: w.id, name: w.name, checkout, path: p, via: "timeline" }));
}

const mtimes = (checkout: string, paths: string[]) =>
  Object.fromEntries(paths.map((p) => [p, statSync(join(checkout, p), { throwIfNoEntry: false })?.mtimeMs ?? -1]));

/**
 * After a look at the checkouts (the engine's, which may write): keep each shared checkout's policy to the blocks
 * working there now, rewrite or remove its guard to match, and add what the timeline shows.
 */
export async function keepCheckouts(cfg: Bag, rows: Bag[], blocks: Bag[], dirty: Map<string, string[]>) {
  const st = loadState(cfg);
  const saved: Record<string, Policy> = st.checkout_policy ?? {};
  if (!Object.keys(saved).length) return;
  const touches = readTouches(cfg.state);
  const found: Bag[] = [];
  const changed: Record<string, Policy | null> = {};
  const observed: Record<string, Record<string, number>> = {};
  for (const [path, old] of Object.entries(saved)) {
    const row = rows.find((r) => r.path === path);
    if (!row) {
      // The checkout itself is gone (merged back, abandoned, swept): so are its parts and its guard.
      if (!existsSync(path)) changed[path] = null;
      continue;
    }
    const here = blocks.filter((b) => row.blocks.includes(b.id));
    // A part only the policy records (`writer` for a block with no burst record, the orchestrator) stays while its
    // block is elsewhere: it would come back with its default part, a writer of the whole checkout.
    const part = (b: Bag, from?: Policy) => JSON.stringify(policyFor(from, [b])[b.id]);
    const pol = policyFor(old, blocks.filter((b) => here.includes(b) || part(b, old) !== part(b)));
    if (JSON.stringify(pol) !== JSON.stringify(old)) changed[path] = Object.keys(pol).length ? pol : null;
    if (Object.keys(pol).length > 1 && dirty.has(path)) {
      const now = mtimes(path, dirty.get(path)!);
      found.push(...timeline(path, st.observed?.[path], now, here.filter((b) => b.state === "working"), touches));
      observed[path] = now;
    }
  }
  addTouches(cfg.state, found);
  if (!Object.keys(changed).length && !Object.keys(observed).length) return;
  const applied = updateState(cfg, (s) => {
    const paths: string[] = [];
    s.checkout_policy ??= {};
    for (const [path, pol] of Object.entries(changed)) {
      // A writer may have changed the policy since the Board observed these blocks.
      if (JSON.stringify(s.checkout_policy[path]) !== JSON.stringify(saved[path])) continue;
      if (pol) s.checkout_policy[path] = pol;
      else delete s.checkout_policy[path];
      paths.push(path);
    }
    s.observed = { ...(s.observed ?? {}), ...observed };
    return paths;
  });
  for (const path of applied) await syncGuard(cfg, path);
}

/** Guard installation and close cleanup use the same lease for that effort and checkout. */
export function guardPublicationLock(state: string, directory: string, signal?: AbortSignal) {
  return acquireLock(join(dirname(state), "guard-locks", basename(directory) + ".lock"), false, signal);
}

/** Serialize guard publication without keeping the effort's state lock across Git calls. */
export async function syncGuard(cfg: Bag, path: string, {
  texts, installOnly = false, warn = console.error,
  onFailure = (error: Error) => warn("warning: " + path + ": the checkout guard could not be updated: " + error.message),
}: {
  texts?: Bag; installOnly?: boolean; warn?: (message: string) => void; onFailure?: (error: Error) => void;
} = {}) {
  const stateDir = dirname(cfg.state);
  const dir = guardDir(stateDir, path);
  let release: (() => void) | null = null;
  try {
    release = await guardPublicationLock(cfg.state, dir);
    // Read after acquiring the lock so an earlier caller cannot publish its superseded policy.
    const st = loadState(cfg);
    const pol: Policy | undefined = st.closed ? undefined : st.checkout_policy?.[path];
    if (pol && needsGuard(pol) && !jjOnly(path))
      installGuard({ stateDir, checkout: path, effort: cfg.name, state: cfg.state, texts: texts ?? loadBurst(cfg).texts, members: pol });
    else if (!installOnly) removeGuard(dir);
  } catch (e) {
    onFailure(e as Error);
  } finally {
    release?.();
  }
}

/** Every guard this effort wrote, removed: on archive, each checkout goes back to the hooks it had. */
export function removeGuards(cfg: Bag): string[] {
  const root = join(dirname(cfg.state), "guards");
  let dirs: string[] = [];
  try {
    dirs = readdirSync(root).map((d) => join(root, d));
  } catch {
    return [];
  }
  return dirs.flatMap((d) => {
    try {
      const c = removeGuard(d);
      return c ? [c] : [];
    } catch {
      return [];
    }
  });
}

// ---- Commands ----

function checkoutOf(spec: string, bl: Bag[]): string {
  try {
    const top = topLevel(realpathSync(spec));
    if (top) return top;
  } catch {
    /* not a path: a block name */
  }
  const b = findBlock(bl, spec);
  const top = topLevel(b.cwd);
  if (!top) throw Error(b.name + " does not work in a checkout");
  return top;
}

/** `rex-effort writer CHECKOUT BLOCK [--owns AREA]...`: BLOCK writes there; writers whose area overlaps become helpers. */
export async function writerCommand(
  cfg: Bag, a: Bag, host?: { path?: string; by?: string; warn: (message: string) => void; signal?: AbortSignal },
): Promise<string> {
  const sid = effortSessionId(cfg);
  const st0 = loadState(cfg);
  const bl = roles(cfg, rawBlocks(sid, cfg), st0);
  // A host caller may name a block or an existing path within the selected block's checkout. Resolve the block
  // before looking at any caller-supplied path, and never inspect Git metadata from an unrelated path.
  const localPath = host ? null : checkoutOf(a.checkout, bl);
  const b = findBlock(bl, successor(st0, a.name));
  const work = topLevel(b.cwd);
  let path = localPath;
  if (host) {
    if (host.path === undefined) {
      const named = findBlock(bl, a.checkout);
      path = topLevel(named.cwd);
      if (!path) throw Error(named.name + " does not work in a checkout");
    } else {
      const candidate = realpathSync(host.path);
      const fromWork = work ? relative(work, candidate) : "..";
      if (fromWork === ".." || fromWork.startsWith("../") || isAbsolute(fromWork))
        throw Error(b.name + " works in " + (work || b.cwd) + ", not " + candidate);
      path = topLevel(candidate);
    }
  }
  if (!path || work !== path) throw Error(b.name + " works in " + (work || b.cwd) + ", not " + path);
  const owns = parseOwns(a.owns, path);
  const here = bl.filter((x) => ["agent", "orchestrator"].includes(x.role) && topLevel(x.cwd) === path);
  const demoted: string[] = [];
  host?.signal?.throwIfAborted();
  updateState(cfg, (s) => {
    for (const x of here) x.chain = blockChain(s, x.id);
    const pol = policyFor(s.checkout_policy?.[path], here, s.spawned);
    const others = Object.fromEntries(Object.entries(pol).filter(([id]) => id !== b.id));
    for (const m of clashes(others, owns)) {
      m.role = "helper";
      demoted.push(m.name);
    }
    pol[b.id] = { name: b.name, role: "writer", owns };
    for (const [id, m] of Object.entries(pol))
      if (s.spawned[id]) Object.assign(s.spawned[id], { shared: m.role === "helper", checkout_role: m.role, owns: m.owns });
    (s.checkout_policy ??= {})[path] = pol;
  });
  await syncGuard(cfg, path, { warn: host?.warn });
  record(cfg, "writer", {
    checkout: path, block: b.id, name: b.name, owns, helpers: demoted, ...(host ? { by: host.by ?? null } : {}),
  });
  return (
    b.name + " writes " + describeArea(owns) + " in " + path + (demoted.length ? "; now helpers: " + demoted.join(", ") : "") +
    ". Tell the blocks whose part changed."
  );
}

/**
 * The paths a block changed, and how rex-effort knows: `edit` (a harness hook saw it), `timeline` (it changed while
 * this block was the only one working there), `area` (uncommitted, in the block's area), `checkout` (uncommitted, and
 * no one else works there), `commit` (committed since the block's base, in its area). Pure.
 */
export function changedRows(o: {
  ids: string[];
  owns: string[];
  alone: boolean;
  checkout: string;
  dirty: string[];
  touches: Bag[];
  commits: string[];
}): CheckoutChange[] {
  const rows = new Map<string, CheckoutChange>();
  const add = (path: string, how: string, committed = false) => {
    const r = rows.get(path) ?? { path, how: [], committed: false };
    if (!r.how.includes(how)) r.how.push(how);
    r.committed ||= committed;
    rows.set(path, r);
  };
  const open = new Set(o.dirty);
  for (const t of o.touches) if (t.checkout === o.checkout && o.ids.includes(t.block) && open.has(t.path)) add(t.path, t.via || "edit");
  if (o.owns.length) for (const p of o.dirty) if (inArea(p, o.owns)) add(p, "area");
  if (o.alone) for (const p of o.dirty) add(p, "checkout");
  for (const p of o.commits) if (inArea(p, o.owns)) add(p, "commit", true);
  return [...rows.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
}

export function changedOf(cfg: Bag, spec: string | undefined): CheckoutChanges {
  if (!spec) throw Error("give a block name, or run rex-effort changed in the block ($REX_BLOCK is not set)");
  const sid = effortSessionId(cfg);
  const st = loadState(cfg);
  const bl = roles(cfg, rawBlocks(sid, cfg), st);
  const b = findBlock(bl, successor(st, spec));
  const path = topLevel(b.cwd);
  if (!path) throw Error(b.name + " does not work in a Git checkout");
  const ids = blockChain(st, b.id);
  const here = bl.filter((x) => ["agent", "orchestrator"].includes(x.role) && topLevel(x.cwd) === path);
  for (const x of here) x.chain = blockChain(st, x.id);
  const pol = policyFor(st.checkout_policy?.[path], here, st.spawned);
  const me = pol[b.id];
  const sp = st.spawned[b.id] ?? {};
  let commits: string[] = [];
  if (me?.role !== "helper" && sp.base_commit && sp.dir && topLevel(sp.dir) === path) {
    try {
      commits = git(path, "diff", "--name-only", "-z", sp.base_commit, "HEAD").split("\0").filter(Boolean);
    } catch {
      /* the base is gone */
    }
  }
  const rows = changedRows({
    ids,
    owns: me?.owns ?? [],
    alone: here.length <= 1,
    checkout: path,
    dirty: changedPaths(git(path, "status", "--porcelain", "-z", "--untracked-files=all")),
    touches: readTouches(cfg.state),
    commits,
  });
  return { block: b.name, checkout: path, rows };
}

export function changedText({ block, checkout, rows }: CheckoutChanges, json: boolean): string {
  if (json) return JSON.stringify(rows);
  if (!rows.length) return block + ": no changes rex-effort can put down to it in " + checkout;
  return rows.map((r) => r.path.padEnd(48) + " " + (r.committed ? "committed" : "uncommitted") + " (" + r.how.join(", ") + ")").join("\n");
}

export function changedCommand(cfg: Bag, a: Bag): string {
  return changedText(changedOf(cfg, a.name || process.env.REX_BLOCK), a.json);
}

type EditClaim = { block: string; tool: string; at: number };
type EditHit = NonNullable<ReturnType<typeof editCheck>>;

const PATCH_FILE = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/;
/**
 * The files one harness edit writes: Claude's `file_path` (or a notebook's), or every file a Codex `apply_patch`
 * adds, changes, deletes or moves to. Pure.
 */
export function editedFiles(hook: Bag): string[] {
  const ti = hook.tool_input ?? {};
  const one = ti.file_path ?? ti.notebook_path ?? ti.path;
  if (typeof one === "string" && one) return [one];
  if (hook.tool_name !== "apply_patch" || typeof ti.command !== "string") return [];
  const out: string[] = [];
  for (const line of ti.command.split("\n")) {
    const path = PATCH_FILE.exec(line.trim())?.[1]?.trim();
    if (path && !out.includes(path)) out.push(path);
  }
  return out;
}

const claimKey = (hit: EditHit) => JSON.stringify([hit.reg.checkout, hit.rel]);

/** One file of an edit: before it (`check`), refuse or reserve it; after it, record it and give up the reservation. */
function judgeEdit(hit: EditHit, check: boolean, tool: string, failed: boolean): Bag | null {
  const { reg, ctx, rel } = hit;
  const key = claimKey(hit);
  return updateState({ state: reg.state, name: reg.effort }, (st) => {
    const claims: Record<string, EditClaim> = st.editClaims ??= {};
    const claim = claims[key];
    const myBlocks = new Set(blockChain(st, ctx.id));
    if (!check) {
      if (!failed) addTouches(reg.state, [
        { at: new Date().toISOString(), block: ctx.id, name: ctx.member.name, checkout: reg.checkout, path: rel, via: "edit" },
      ]);
      if (claim && myBlocks.has(claim.block) && claim.tool === tool) delete claims[key];
      return null;
    }
    const now = Date.now();
    const owner = claim && now - claim.at < 15 * 60_000 && !myBlocks.has(claim.block)
      ? blockChain(st, claim.block).at(-1)
      : undefined;
    let editing = owner ? reg.members[owner]?.name ?? null : null;
    if (!editing && ctx.others.length) {
      const dirty = git(reg.checkout, "--literal-pathspecs", "status", "--porcelain", "-z", "--untracked-files=all", "--", rel);
      if (dirty) {
        let since = 0;
        try {
          since = Number(git(reg.checkout, "--literal-pathspecs", "log", "-1", "--format=%ct", "--", rel).trim()) * 1000;
        } catch {
          // An unborn checkout can already have uncommitted edits.
        }
        const previous = readTouches(reg.state).findLast((t) =>
          t.checkout === reg.checkout && t.path === rel && Date.parse(t.at) >= since);
        if (previous && !myBlocks.has(previous.block)) editing = previous.name;
      }
    }
    if (editing) {
      const refuse = fill(reg.texts.edit_collision ?? "{name} cannot edit {path} in {checkout} while {owner} has work in that file.", {
        name: ctx.member.name, path: rel, checkout: reg.checkout, owner: editing,
      });
      return { refuse, what: "edit-collision", blocks: [ctx.member.name, editing] };
    }
    if (hit.verdict.refuse) return hit.verdict;
    // A failed or cancelled tool may never deliver a completion hook. Its reservation expires.
    for (const [other, pending] of Object.entries(claims)) {
      if (now - pending.at >= 15 * 60_000) delete claims[other];
    }
    claims[key] = { block: ctx.id, tool, at: now };
    return null;
  });
}

/** Give back what an edit reserved before one of its files was refused: the harness will not write any of them. */
function release(hits: EditHit[], tool: string) {
  for (const hit of hits)
    updateState({ state: hit.reg.state, name: hit.reg.effort }, (st) => {
      const claims: Record<string, EditClaim> = st.editClaims ?? {};
      if (claims[claimKey(hit)]?.tool === tool) delete claims[claimKey(hit)];
    });
}

/**
 * `rex-effort touched [--check]`: the PreToolUse (--check) and PostToolUse hooks for Claude Code's Edit, Write,
 * MultiEdit and NotebookEdit and Codex's apply_patch. The block is the one whose recorded conversation is the hook's
 * session, else $REX_BLOCK (a Codex daemon's hooks inherit another block's, or none). Only a checkout with a
 * guard counts. Before the edit, a file outside the block's area or with another block's work in it is refused, and
 * the whole edit with it; after it, the edit is recorded for collisions and `rex-effort changed`. Never fails the
 * harness.
 */
export function parseTouch(a: Bag, input: string): CheckoutTouch {
  const hook = JSON.parse(input || "{}");
  return {
    block: process.env.REX_BLOCK || undefined,
    session: typeof hook.session_id === "string" && hook.session_id ? hook.session_id : undefined,
    tool: typeof hook.tool_use_id === "string" ? hook.tool_use_id : "",
    check: !!a.check,
    failed: hook.hook_event_name === "PostToolUseFailure",
    files: editedFiles(hook).map(file => isAbsolute(file) ? file : resolve(hook.cwd || process.cwd(), file)),
    by: process.env.REX_BLOCK || process.env.REX_EFFORT_BY || undefined,
  };
}

export function touchedCommand(a: Bag, input: string): string {
  const touch = parseTouch(a, input);
  return runTouch(touch) ?? "";
}

export const editDenial = (message: string): string => JSON.stringify({
  hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: message },
});

/** Resolve every file before mutating a guarded edit so unsupported local installations can fall back safely. */
export function runTouch(
  { block, session, tool, failed, check, files, by }: CheckoutTouch,
  host?: { guard: EditGuard; warn: (message: string) => void },
): string | null {
  if (!block && !session) return "";
  let unsupported = false;
  const accept: EditGuard | undefined = host && ((dir, checkout) => {
    const allowed = host.guard(dir, checkout);
    if (!allowed) unsupported = true;
    return allowed;
  });
  const hits = files.map(file => editCheck(file, block, session, accept));
  if (host) commandTimeout(); // Git's lookup can return no guard after swallowing a timed-out read.
  if (unsupported) return null;
  const reserved: EditHit[] = [];
  for (const hit of hits) {
    if (!hit) continue;
    const verdict = judgeEdit(hit, check, tool, failed);
    if (!verdict?.refuse) {
      if (check) reserved.push(hit);
      continue;
    }
    release(reserved, tool);
    tell(hit.reg, hit.ctx, verdict, { blocks: verdict.blocks, path: hit.rel, by: by ?? null }, host?.warn);
    return editDenial(verdict.refuse);
  }
  if (host && check) commandTimeout();
  return "";
}
