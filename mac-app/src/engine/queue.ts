// Queued bursts: `burst --after BLOCK` waits in state until that block is accepted, then starts in its checkout, on its
// branch. The engine (serve, or a Board when no serve runs) starts them, as it drives nudges.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  actions,
  engineOf,
  findBlock,
  loadState,
  rawBlocks,
  record,
  root,
  run,
  sessionId,
  successor,
  updateState,
  type Bag,
} from "./core.ts";
import { expand, fill, loadBurst, nextName } from "./burst.ts";
import { parse } from "./args.ts";
import { branch, jjOnly, topLevel } from "./gitinfo.ts";
import { freePinned } from "./checkoutPolicy.ts";
import { ignoredIn } from "./forks.ts";
import { roles } from "./model.ts";
import { runtimeCommand } from "./supervisor.ts";

export type QueueStatus = "queued" | "starting" | "failed";
export interface QueueEntry {
  name: string; // the block name it will start as
  after: string; // block id of the block it waits for, or the name of a queued burst it waits for
  after_name: string;
  args: Bag; // the burst's own arguments: prompt, profile, brief, agent, model, level, until, skill, without_skill, holds
  at: string;
  by: string | null;
  status: QueueStatus;
  error?: string;
  started_at?: string;
  deferredFrom?: { block: string; checkout: string };
}

export const queueOf = (st: Bag): QueueEntry[] => (st.queue ??= []);
const records = (st: Bag): [string, Bag][] =>
  Object.entries<Bag>({ ...st.archived, ...st.spawned }).sort(([, a], [, b]) => String(a.at ?? a.closed_at ?? "").localeCompare(String(b.at ?? b.closed_at ?? "")));

/** The block id an entry waits for: its own id (across switches and reopens), or the block a queued name became. */
export function afterId(st: Bag, after: string): string | null {
  if (st.spawned[after] || st.archived[after] || st.verdicts?.[after]) return successor(st, after);
  if (/^block:/.test(after)) return successor(st, after);
  // A queued burst is the block made under its name since it was queued, not an older, closed block of that name
  // (`queue defer` queues a burst under the name of the block it closed).
  const queued = queueOf(st).find((e) => e.name === after);
  const made = records(st)
    .filter(([, r]) => r.name === after && (!queued || String(r.at ?? r.closed_at ?? "") > queued.at))
    .at(-1);
  return made ? successor(st, made[0]) : null;
}

/** Entries due to start: queued, the block they wait for accepted, and first in line among those waiting for it. An
 * acceptance stops counting once the block is sent new work or says DONE again after it (read from the action log).
 * A burst whose block is `working` waits until it is not: it still writes in the checkout. */
export function dueQueued(st: Bag, readLog: () => Bag[] = () => [], working: string[] = []): QueueEntry[] {
  const out: QueueEntry[] = [];
  const lined = new Set<string>();
  let log: Bag[] | undefined;
  for (const e of queueOf(st)) {
    const id = afterId(st, e.after);
    const key = id ?? "name:" + e.after;
    if (lined.has(key)) continue;
    lined.add(key);
    if (e.status !== "queued" || !id || working.includes(id) || (e.deferredFrom && !st.archived?.[e.deferredFrom.block])) continue;
    const v = st.verdicts?.[id];
    if (v?.verdict !== "accepted") continue;
    const since = Date.parse(v.at);
    if (!(log ??= readLog()).some((a) => Date.parse(a.at) > since && ((a.action === "send" && successor(st, a.block) === id) || (a.action === "done" && successor(st, a.by) === id))))
      out.push(e);
  }
  return out;
}

// A burst still `starting` after this long lost the process that was starting it.
const STARTING_MS = 10 * 60_000;
const stuck = (e: QueueEntry) => e.status === "starting" && Date.now() - Date.parse(e.started_at ?? "") > STARTING_MS;

export function cancelQueued(st: Bag, name: string): QueueEntry {
  const q = queueOf(st),
    i = q.findIndex((e) => e.name.toLowerCase() === name.toLowerCase());
  if (i < 0) throw Error("no queued burst named " + name + (q.length ? ": " + q.map((e) => e.name).join(", ") : ""));
  const [gone] = q.splice(i, 1);
  // Whatever waited for it now waits for what it waited for.
  for (const e of q) if (e.after === gone!.name) Object.assign(e, { after: gone!.after, after_name: gone!.after_name });
  return gone!;
}

export function moveQueued(st: Bag, name: string, position: number): QueueEntry[] {
  const q = queueOf(st),
    i = q.findIndex((e) => e.name.toLowerCase() === name.toLowerCase());
  if (i < 0) throw Error("no queued burst named " + name);
  if (!Number.isInteger(position) || position < 1) throw Error("a position is 1 or more");
  const [e] = q.splice(i, 1);
  q.splice(Math.min(position, q.length + 1) - 1, 0, e!);
  return q;
}

/** Queue rows with the checkout each one will start in: its block's checkout, through any queued burst it follows. */
export function queueRows(st: Bag, blocks: Bag[]): Bag[] {
  const q = queueOf(st);
  const checkout = (e: QueueEntry, seen = new Set<string>()): string | null => {
    const prior = q.find((o) => o.name === e.after);
    if (prior && !seen.has(prior.name)) return checkout(prior, seen.add(e.name));
    const id = afterId(st, e.after);
    const b = id && blocks.find((x) => x.id === id);
    return (b && (b.checkout || b.top || b.cwd)) || (id && (st.spawned[id]?.dir || st.archived[id]?.cwd)) || null;
  };
  return q.map((e, i) => ({
    position: i + 1,
    name: e.name,
    after: afterId(st, e.after) ?? e.after,
    after_name: e.after_name,
    status: stuck(e) ? "failed" : e.status,
    error: e.error ?? (stuck(e) ? "did not start within 10 minutes: rex-effort queue start " + e.name : null),
    task: e.args.prompt || e.args.task || "",
    profile: e.args.profile ?? null,
    checkout: checkout(e),
    at: e.at,
  }));
}

/** Put each queued burst on the row of the checkout it will start in (`checkouts --json`'s `queued`). */
export function attachQueued(checkouts: Bag[], rows: Bag[]) {
  for (const c of checkouts) c.queued = rows.filter((r) => r.checkout === c.path).map((r) => r.name);
}

export function queueLines(rows: Bag[]): string[] {
  return rows.map((r) =>
    [
      String(r.position).padStart(2),
      r.name.padEnd(22),
      r.status.padEnd(9),
      ("after " + r.after_name).padEnd(28),
      (r.checkout || "-").padEnd(40),
      r.error ? "!! " + r.error : r.task.slice(0, 60),
    ].join(" "),
  );
}

/** Live blocks of the effort, with their roles. */
const liveBlocks = (cfg: Bag, st: Bag) => roles(cfg, rawBlocks(sessionId(cfg.session), cfg), st);

/** What `--after SPEC` waits for: a queued burst (by name) or a block (its id). A block that already handed its checkout
 * over to a burst queued after it is followed to that burst: that one writes in the checkout now. */
export function resolveAfter(st: Bag, blocks: Bag[], spec: string): [string, string] {
  if (!spec) throw Error("--after needs a block");
  const queued = queueOf(st).find((e) => e.name.toLowerCase() === String(spec).toLowerCase());
  if (queued) return [queued.name, queued.name];
  let b: Bag | undefined;
  try {
    b = findBlock(blocks.filter((x) => x.role === "agent"), successor(st, spec));
  } catch (e) {
    const id = afterId(st, spec);
    if (!id) throw e;
    b = { id, name: (st.spawned[id] ?? st.archived[id])?.name ?? spec };
  }
  let [after, afterName] = [b.id as string, b.name as string];
  for (const seen = new Set<string>(); st.spawned[after]?.handed_to && !seen.has(after); ) {
    seen.add(after);
    const next: string = st.spawned[after].handed_to,
      id = afterId(st, next);
    if (!id) return [next, next];
    [after, afterName] = [id, next];
  }
  return [after, afterName];
}

/** `burst --after BLOCK`: add a queued burst. Its name is fixed now, so later bursts can queue after it. */
export function queueBurst(cfg: Bag, a: Bag, ticket: string | null, replacing?: Bag, briefText?: string, deferredFrom?: QueueEntry["deferredFrom"]): QueueEntry {
  if (!cfg._path) throw Error(cfg.session + " is not a configured effort");
  for (const [k, flag] of [["dir", "--dir"], ["repo", "--repo"], ["in", "--in"], ["fork", "--fork"], ["replace", "--replace"], ["branch", "--branch"], ["from_orchestrator", "--from-orchestrator"], ["shared", "--shared"]] as const)
    if (a[k]) throw Error(flag + " does not go with --after: a queued burst starts in that block's checkout, on its branch");
  // It takes the checkout over as its writer; --owns keeps it to an area there.
  if (a.as === "helper") throw Error("--as helper does not go with --after: a queued burst takes that block's checkout over as its writer");
  if (a.base && a.base !== "HEAD") throw Error("--base does not go with --after: a queued burst starts on that block's branch");
  const st = loadState(cfg),
    blocks = liveBlocks(cfg, st);
  const [after, afterName] = resolveAfter(st, blocks, a.after);
  const taken = new Set([...blocks.map((b) => b.name), ...queueOf(st).map((e) => e.name)]);
  if (replacing) taken.delete(replacing.name);
  const parent = successor(st, a.parent || process.env.REX_BLOCK || "");
  return updateState(cfg, (s) => {
    const name = a.name || ticket || nextName(s, taken);
    if (name.includes("/")) throw Error("a block name can't contain '/' (it is the folder separator)");
    if (taken.has(name)) throw Error("a block or queued burst named " + name + " already exists");
    if (queueOf(s).some((entry) => entry.name === name)) throw Error("a queued burst named " + name + " already exists");
    const args: Bag = {};
    for (const k of ["prompt", "task", "profile", "brief", "agent", "model", "level", "until", "skill", "without_skill", "holds", "owns", "approved"])
      if (a[k] != null && a[k] !== "" && a[k] !== false && !(Array.isArray(a[k]) && !a[k].length)) args[k] = a[k];
    if (briefText !== undefined) {
      // --brief -: stdin is gone by the time the burst starts.
      args.brief = join(dirname(cfg.state), "briefs", name + ".queued.md");
      mkdirSync(dirname(args.brief), { recursive: true });
      writeFileSync(args.brief, briefText);
    } else if (args.brief) args.brief = resolve(expand(args.brief));
    if (parent && blocks.some((b) => b.id === parent && b.role === "agent")) args.parent = parent;
    const entry: QueueEntry = { name, after, after_name: afterName, args, at: new Date().toISOString(), by: process.env.REX_BLOCK || null, status: "queued" };
    if (deferredFrom) entry.deferredFrom = deferredFrom;
    // `queue defer`: what waited for the closed block now waits for the burst queued in its place.
    if (replacing && !deferredFrom) for (const o of queueOf(s)) if (afterId(s, o.after) === replacing.id) Object.assign(o, { after: name, after_name: name });
    queueOf(s).push(entry);
    return entry;
  });
}

const cli = join(root, "bin/rex-effort");
/** The engine's part: mark due entries as starting and start each in a process of its own (a burst waits for its
 * harness to settle, which the engine must not). */
export function autoQueue(cfg: Bag, start = startDetached, working: string[] = []): string[] {
  if (!cfg._path) return [];
  const names = updateState(cfg, (st) => {
    const due = dueQueued(st, () => actions(cfg, null), working);
    for (const e of due) Object.assign(e, { status: "starting", started_at: new Date().toISOString() });
    return due.map((e) => e.name);
  });
  for (const name of names) {
    try {
      start(cfg, name);
    } catch (error) {
      failQueued(cfg, name, String(error));
    }
  }
  return names;
}
function startDetached(cfg: Bag, name: string) {
  const [cmd, ...args] = runtimeCommand(cli, "-e", cfg._path, "queue", "start", name);
  const env: NodeJS.ProcessEnv = { ...process.env, REX_EFFORT_BY: "engine" };
  delete env.REX_BLOCK;
  spawn(cmd!, args, { detached: true, stdio: "ignore", env }).unref();
}
function failQueued(cfg: Bag, name: string, error: string) {
  updateState(cfg, (st) => {
    const e = queueOf(st).find((x) => x.name === name);
    if (e) Object.assign(e, { status: "failed", error: error.replace(/^Error: /, "").slice(0, 300) });
  });
  record(cfg, "queue_failed", { name, text: error.slice(0, 300) });
}

/** Start a queued burst now, in its block's checkout: `queue start NAME` (the engine runs this once it is due). */
export async function startQueued(cfg: Bag, name: string): Promise<string> {
  const st = loadState(cfg),
    e = queueOf(st).find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (!e) throw Error("no queued burst named " + name);
  if (e.deferredFrom && !st.archived?.[e.deferredFrom.block])
    throw Error(e.name + " is waiting for the original block to be archived. Retire it first or cancel this queue entry.");
  const prior = queueOf(st).find((o) => o.name === e.after);
  if (prior) throw Error(e.name + " waits for " + prior.name + ", which has not started yet");
  // The engine marks an entry starting before its own process runs this; anyone else claims it here, so one burst
  // never starts twice.
  if (process.env.REX_EFFORT_BY !== "engine")
    updateState(cfg, (s) => {
      const q = queueOf(s).find((x) => x.name === e.name);
      if (q?.status === "starting" && !stuck(q)) throw Error(e.name + " is starting (since " + q.started_at + ")");
      if (q) Object.assign(q, { status: "starting", started_at: new Date().toISOString() });
    });
  let busy = false;
  try {
    const id = afterId(st, e.after);
    if (!id) throw Error("no block " + e.after_name + " to start after");
    const blocks = liveBlocks(cfg, st);
    const live = blocks.find((b) => b.id === id);
    // New work typed in from the app or the Board is not in the action log, and a block may still be finishing the turn
    // it said DONE in: a working block still writes in its checkout. The burst stays queued, not failed.
    if ((busy = live?.state === "working"))
      throw Error(live!.name + " is working: " + e.name + " stays queued. The engine starts it once " + live!.name + " stops; with no engine, accept " + live!.name + " again then, or rex-effort queue start " + e.name);
    const dir: string = live?.cwd || st.spawned[id]?.dir || st.archived[id]?.cwd || "";
    const checkout = dir && existsSync(dir) ? topLevel(dir) || dir : null;
    if (!checkout) throw Error("the checkout of " + e.after_name + " (" + (dir || "unknown") + ") is gone");
    const rec = st.spawned[id] ?? st.archived[id] ?? {};
    const a: Bag = {
      ...parse("burst", []),
      ...e.args,
      name: e.name,
      dir: checkout,
      takeover: blocks.filter((b) => b.id === id).map((b) => b.id),
      deferredFrom: e.deferredFrom,
      follows: { after: e.after_name, checkout, branch: branch(checkout) || rec.branch || "-", report: rec.report || "-" },
    };
    if (a.parent && !blocks.some((b) => b.id === a.parent)) delete a.parent;
    const { launchCommand } = await import("./launch.ts");
    const made = await launchCommand("burst", a, cfg, true);
    updateState(cfg, (s) => {
      const q = queueOf(s),
        i = q.findIndex((x) => x.name === e.name);
      if (i >= 0) q.splice(i, 1);
      // The accepted block hands its checkout over: the new burst writes there now.
      if (s.spawned[id]) s.spawned[id].handed_to = e.name;
      // The next burst waiting for the same block now waits for this one.
      for (const o of q) if (afterId(s, o.after) === id) Object.assign(o, { after: e.name, after_name: e.name });
    });
    record(cfg, "queue_start", { name: e.name, block: (made as Bag | undefined)?.bid ?? null, after: id, dir: checkout });
    return "started " + e.name + " after " + e.after_name + " in " + checkout;
  } catch (error) {
    if (busy)
      updateState(cfg, (s) => {
        const q = queueOf(s).find((x) => x.name === e.name);
        if (q) Object.assign(q, { status: "queued", error: undefined, started_at: undefined });
      });
    else failQueued(cfg, e.name, (error as Error).message);
    throw error;
  }
}

/** Turn a burst that has not started its work into a queued one: close its block, drop its untouched worktree, and
 * queue the same brief after another block. Refused once it has commits or changes of its own. */
/** Does an untouched worktree hold ignored files of the block's own, beyond what its bootstrap copied in? */
export function deferKeeps(ignored: string[], bootstrap?: Bag | null): boolean {
  // A setup command writes what nobody listed (node_modules): then any ignored file may be the block's.
  if (bootstrap?.setup) return ignored.length > 0;
  const copies = new Set<string>(bootstrap?.copied ?? []);
  return ignored.some((p) => !copies.has(p));
}
export async function deferBurst(cfg: Bag, spec: string, after: string, preserve = false): Promise<string> {
  if (!after) throw Error("rex-effort queue defer BLOCK --after OTHER");
  const st = loadState(cfg),
    blocks = liveBlocks(cfg, st),
    b = findBlock(blocks.filter((x) => x.role === "agent"), successor(st, spec)),
    sp = st.spawned[b.id];
  if (!sp) throw Error(b.name + " was not started by rex-effort burst");
  // Resolve what it will wait for before closing anything, so a wrong OTHER loses no burst.
  const [waitFor, waitName] = resolveAfter(st, blocks, after);
  // Follow the queued bursts it would wait for: one that waits for this block would wait forever.
  for (let w = waitFor, seen = new Set<string>(); ; ) {
    if (w === b.id || w.toLowerCase() === b.name.toLowerCase() || afterId(st, w) === b.id)
      throw Error(b.name + " cannot wait for " + (w === waitFor ? "itself" : waitName + ": " + waitName + " waits for " + b.name));
    const q = queueOf(st).find((e) => e.name === w);
    if (!q || seen.has(w)) break;
    seen.add(w);
    w = q.after;
  }
  const dir: string = sp.dir || b.cwd;
  if (b.id === successor(st, process.env.REX_BLOCK || "")) throw Error("A block cannot defer itself. Run queue defer from another block.");
  if (preserve && (!dir || !existsSync(dir))) throw Error(b.name + " has no available checkout to preserve.");
  const made = !!sp.base_commit && !jjOnly(dir);
  if (made && !preserve) {
    if (run("git", "-C", dir, "rev-parse", "HEAD").trim() !== sp.base_commit)
      throw Error(b.name + " has commits of its own: it has started; send it what to do instead");
  }
  if (!preserve && dir && !jjOnly(dir) && run("git", "-C", dir, "status", "--porcelain").trim())
    throw Error(b.name + "'s checkout " + dir + " has uncommitted changes: it has started; send it what to do instead");
  // The brief without the footer burst added: the queued burst gets a new one for its own checkout.
  let brief: string | undefined;
  let preservedBrief: string | undefined;
  if (preserve) {
    const prior = sp.brief && existsSync(sp.brief) ? readFileSync(sp.brief, "utf8").split("\n---\n## rex-effort conventions (added by burst)")[0]!.trimEnd() : "";
    preservedBrief = [prior || "# Task\n\n" + (sp.task || b.name), fill(loadBurst(cfg).texts.defer_checkout_brief, {
      checkout: dir, branch: branch(dir) || "(detached)", report: sp.report || "(none)",
    })].join("\n\n");
  } else if (sp.brief && existsSync(sp.brief)) {
    const text = readFileSync(sp.brief, "utf8").split("\n---\n## rex-effort conventions (added by burst)")[0]!.trimEnd();
    // A one-line burst's brief is only its task: queue the task itself.
    if (text !== "# Task\n\n" + sp.task) {
      brief = join(dirname(sp.brief), b.name + ".deferred.md");
      mkdirSync(dirname(brief), { recursive: true });
      writeFileSync(brief, text + "\n");
    }
  }
  const { retireBlock, inside } = await import("./upkeep.ts");
  // Preserve a checkout still in use, and ignored work beyond bootstrap copies.
  const users = blocks.filter((x) => x.id !== b.id && x.cwd && inside(dir, x.cwd)).map((x) => x.name);
  const kept = made && !preserve && (users.length ? users.join(", ") + " still works in it" : !sp.pinned && deferKeeps(ignoredIn(dir), sp.bootstrap) ? "it has ignored files" : "");
  const args: Bag = {
    after, name: b.name, profile: sp.profile || undefined, agent: sp.agent,
    model: sp.model_source === "override" ? sp.model : undefined, until: sp.until, brief,
    prompt: brief || preserve ? undefined : sp.task, task: sp.task,
    skill: sp.skills_extra, without_skill: sp.skills_without, level: sp.level,
    holds: preserve ? undefined : (st.holds[b.id] || []).join(","), base: "HEAD",
  };
  // Save the handoff first. The queue waits for the archive record before it can start the successor.
  const reserved = preserve ? queueBurst(cfg, args, null, b, preservedBrief, { block: b.id, checkout: dir }) : null;
  try {
    retireBlock(cfg, b, sessionId(cfg.session));
  } catch (error) {
    if (reserved) updateState(cfg, (s) => {
      s.queue = queueOf(s).filter((e) => e.at !== reserved.at || e.name !== reserved.name);
    });
    throw error;
  }
  if (reserved) updateState(cfg, (s) => {
    for (const o of queueOf(s)) if (afterId(s, o.after) === b.id) Object.assign(o, { after: reserved.name, after_name: reserved.name });
  });
  if (made && !kept && !preserve) {
    try {
      const [main] = (await import("./gitinfo.ts")).repoOf(dir);
      // A pinned checkout (Checkout policy) is never removed: it is freed for the next burst.
      if (sp.pinned) freePinned(dir, sp.branch, sp.base_commit);
      else {
        run("git", "-C", main!, "worktree", "remove", dir);
        // A burst --fork: its fork is gone with the worktree, so the record goes too and the name is free again.
        if (sp.fork) updateState(cfg, (s) => void (s.forks?.[sp.fork]?.path === dir && delete s.forks[sp.fork]));
        if (sp.branch) run("git", "-C", main!, "update-ref", "-d", "refs/heads/" + sp.branch, sp.base_commit);
      }
    } catch {
      /* Git keeps a worktree or branch it will not remove; sweep reports it. */
    }
  }
  const entry = reserved ?? queueBurst(cfg, args, null, b);
  record(cfg, "defer", { block: b.id, name: b.name, after: entry.after, text: "queued after " + entry.after_name });
  return "closed " + b.name + " and queued it after " + entry.after_name + (preserve ? "; preserved its checkout at " + dir
    : kept ? "; kept its worktree " + dir + " and branch " + sp.branch + ": " + kept : "");
}

export async function queueCommand(cfg: Bag, a: Bag): Promise<string> {
  if (!cfg._path) throw Error(cfg.session + " is not a configured effort");
  if (a.op === "start") return startQueued(cfg, need(a.name));
  if (a.op === "defer") return deferBurst(cfg, need(a.name), a.after, a.preserve_work);
  if (a.op === "cancel") {
    const gone = updateState(cfg, (st) => cancelQueued(st, need(a.name)));
    record(cfg, "queue_cancel", { name: gone.name });
    return "cancelled " + gone.name;
  }
  if (a.op === "move") {
    if (a.position == null) throw Error("rex-effort queue move NAME POSITION");
    updateState(cfg, (st) => moveQueued(st, need(a.name), Number(a.position)));
    record(cfg, "queue_move", { name: a.name, position: Number(a.position) });
  }
  const st = loadState(cfg);
  let blocks: Bag[] = [];
  try {
    blocks = liveBlocks(cfg, st);
  } catch {
    /* Offline: checkouts come from the recorded bursts. */
  }
  const rows = queueRows(st, blocks.map((b) => ({ ...b, top: topLevel(b.cwd) })));
  if (a.json) return JSON.stringify(rows);
  const lines = queueLines(rows);
  if (!rows.length) lines.push("nothing queued");
  else if (!engineOf(cfg)) lines.push("nothing acts for this effort (no serve, no Board): queued bursts start once one runs, or with rex-effort queue start NAME");
  return lines.join("\n");
}
const need = (name?: string) => {
  if (!name) throw Error("name the queued burst");
  return name;
};
