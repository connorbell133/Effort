// Queued bursts: `burst --after BLOCK` waits in state until that block is accepted, then starts in its checkout, on its
// branch. The engine (serve, or a Board when no serve runs) starts them, as it drives nudges.
import { audience, withAudience } from "./audience.ts";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  requireEffort,
  acquireLock,
  configFiles,
  engineExecutable,
  engineOf,
  findBlock,
  loadConfig,
  DamagedFileError,
  loadState,
  rawBlocks,
  record,
  run,
  serveLockPath,
  serveSocketPath,
  effortSessionId,
  sessions,
  successor,
  tryAcquireLock,
  tryUpdateState,
  updateState,
  updateStateWhenUnlocked,
  workLockPath,
  workRound,
  type Bag,
} from "./core.ts";
import { expand, fill, loadBurst, nextName } from "./burst.ts";
import { parse } from "./args.ts";
import { branch, jjOnly, repoOf, topLevel } from "./gitinfo.ts";
import { freePinned } from "./checkoutPolicy.ts";
import { roles } from "./model.ts";
import { runtimeCommand } from "./supervisor.ts";
import { claimCheckout } from "./checkoutRuntime.ts";
import type { DeferExpectation, DeferSelection, QueueExpectation, ReviewCaller } from "../shared/reviewActions.ts";
import { validateWorkExpectation, workCheckout } from "./workExpectation.ts";

export type QueueStatus = "queued" | "starting" | "failed";
export type QueueScheduler = (cfg: Bag, working?: string[]) => string[] | Promise<string[]>;
export interface QueueOwner {
  scope: string;
  epoch: string;
}
interface QueueClaim {
  token: string;
  predecessor: string;
  round: number | null;
  running?: boolean;
  dispatching?: boolean;
  owner?: QueueOwner;
  resources?: { session: string; checkout: string; block?: string };
}
export interface QueueEntry {
  request_id?: string; // stable identity across the wait and the launch
  name: string; // the block name it will start as
  after: string; // block id of the block it waits for, or the name of a queued burst it waits for
  after_name: string;
  args: Bag; // the burst's own arguments: prompt, profile, brief, agent, model, level, until, skill, without_skill, holds
  at: string;
  by: string | null;
  status: QueueStatus;
  error?: string;
  started_at?: string;
  claim?: QueueClaim;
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

const acceptedRound = (st: Bag, id: string): number | null => {
  const round = workRound(st, id).number;
  const verdict = st.verdicts?.[id];
  return verdict?.verdict === "accepted" && !verdict.stale_at && verdict.round === round ? round : null;
};

/** Entries due to start: queued, the block they wait for accepted, and first in line among those waiting for it. An
 * acceptance must match the current work round stored for that block.
 * A burst whose block is `working` waits until it is not: it still writes in the checkout. */
export function dueQueued(st: Bag, working: string[] = []): QueueEntry[] {
  const out: QueueEntry[] = [];
  const lined = new Set<string>();
  const claimed = new Set(queueOf(st).map(entry => activeClaimPredecessor(st, entry)));
  for (const e of queueOf(st)) {
    const id = afterId(st, e.after);
    const key = id ?? "name:" + e.after;
    if (lined.has(key)) continue;
    lined.add(key);
    if (e.status !== "queued" || !id || claimed.has(id) || working.includes(id) || (e.deferredFrom && !st.archived?.[e.deferredFrom.block])) continue;
    if (acceptedRound(st, id) !== null) out.push(e);
  }
  return out;
}

// A burst still `starting` after this long lost the process that was starting it.
const STARTING_MS = 10 * 60_000;
const stuck = (e: QueueEntry) => e.status === "starting" && Date.now() - Date.parse(e.started_at ?? "") > STARTING_MS;

// Old starting entries never recorded whether Rex was called.
const legacyStart = (entry: QueueEntry) => entry.status === "starting" && !entry.claim;
const mayHaveStarted = (entry: QueueEntry) => Boolean(entry.claim?.dispatching) || legacyStart(entry);

// A dispatched claim can still own the handoff even if its worker stopped or the entry was reordered.
function activeClaimPredecessor(st: Bag, entry: QueueEntry): string | null {
  const claim = entry.claim;
  if (!claim) return legacyStart(entry) ? afterId(st, entry.after) : null;
  if (!claim.dispatching && !(claim.running && entry.status === "starting" && !stuck(entry))) return null;
  return successor(st, claim.predecessor);
}

const firstAfter = (st: Bag, id: string) => queueOf(st).find(entry => afterId(st, entry.after) === id);
const blockingClaim = (st: Bag, id: string, entry: QueueEntry) =>
  queueOf(st).find(other => other !== entry && activeClaimPredecessor(st, other) === id);

export function cancelQueued(st: Bag, name: string): QueueEntry {
  const q = queueOf(st),
    i = q.findIndex((e) => e.name.toLowerCase() === name.toLowerCase());
  if (i < 0) throw Error("no queued burst named " + name + (q.length ? ": " + q.map((e) => e.name).join(", ") : ""));
  const entry = q[i]!;
  if (entry.status === "starting" && entry.claim?.running && !stuck(entry))
    throw Error(entry.name + " is already starting. Wait for the result before cancelling.");
  if (mayHaveStarted(entry)) {
    // Cancelling an ambiguous start does not authorize a different successor.
    const id = activeClaimPredecessor(st, entry);
    const verdict = id && st.verdicts?.[id];
    if (verdict?.verdict === "accepted") verdict.stale_at ??= new Date().toISOString();
  }
  const [gone] = q.splice(i, 1);
  // Whatever waited for it now waits for what it waited for.
  const original = gone?.deferredFrom && !st.archived?.[gone.deferredFrom.block] ? gone.deferredFrom.block : null;
  for (const e of q) if (e.after === gone!.name)
    Object.assign(e, { after: original ?? gone!.after, after_name: original ? gone!.name : gone!.after_name });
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
export function queueRows(st: Bag, blocks: Bag[], includeIdentity = false): Bag[] {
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
    error: mayHaveStarted(e) && (legacyStart(e) || stuck(e) || e.status === "failed")
      ? "Launch outcome unknown. Check the Board and Rex before cancelling."
      : e.error ?? (stuck(e) ? "did not start within 10 minutes: rex-effort queue start " + e.name
        : e.deferredFrom && !st.archived?.[e.deferredFrom.block] ? "Waiting for the original block to be archived. Check the Board and Rex." : null),
    task: e.args.prompt || e.args.task || "",
    profile: e.args.profile ?? null,
    checkout: checkout(e),
    at: e.at,
    ...(includeIdentity ? { identity: queueIdentity(e) } : {}),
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
const liveBlocks = (cfg: Bag, st: Bag) => roles(cfg, rawBlocks(effortSessionId(cfg), cfg), st);

/** What `--after SPEC` waits for: a queued burst (by name) or a block (its id). A block that already handed its checkout
 * over to a burst queued after it is followed to that burst: that one writes in the checkout now. */
/**
 * The block a burst queued after `after` (a block id or a queued burst's name) takes the checkout over from when the
 * queue reaches it: the block at the head of its chain of queued bursts. Each burst in the chain hands over to the next.
 */
export function takenOver(st: Bag, after: string): string[] {
  const q = queueOf(st);
  const seen = new Set<string>();
  for (let e = q.find((o) => o.name === after); e && !seen.has(e.name); ) {
    seen.add(e.name);
    const prior = q.find((o) => o.name === e!.after);
    if (!prior) {
      const id = afterId(st, e.after);
      return id ? [id] : [];
    }
    e = prior;
  }
  return [after];
}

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
  for (const seen = new Set<string>(); !seen.has(after); ) {
    seen.add(after);
    const record = st.spawned[after] ?? st.archived[after];
    const next: string | undefined = record?.handed_to;
    if (!next) break;
    const id = record.handed_to_block ? successor(st, record.handed_to_block) : afterId(st, next);
    if (!id) return [next, next];
    [after, afterName] = [id, next];
  }
  return [after, afterName];
}

/** `burst --after BLOCK`: add a queued burst. Its name is fixed now, so later bursts can queue after it. */
export function queueBurst(
  cfg: Bag, a: Bag, ticket: string | null, replacing?: Bag, briefText?: string, deferredFrom?: QueueEntry["deferredFrom"],
  context?: { requestId?: string; cwd?: string; callerBlock?: string; expectedRound?: number; predecessor?: DeferExpectation },
): QueueEntry {
  requireEffort(cfg);
  for (const [k, flag] of [["dir", "--dir"], ["repo", "--repo"], ["in", "--in"], ["fork", "--fork"], ["replace", "--replace"], ["branch", "--branch"], ["from_orchestrator", "--from-orchestrator"], ["shared", "--shared"]] as const)
    if (a[k]) throw Error(flag + " does not go with --after: a queued burst starts in that block's checkout, on its branch");
  // It takes the checkout over as its writer; --owns keeps it to an area there.
  if (a.as === "helper") throw Error("--as helper does not go with --after: a queued burst takes that block's checkout over as its writer");
  if (a.base && a.base !== "HEAD") throw Error("--base does not go with --after: a queued burst starts on that block's branch");
  const st = loadState(cfg),
    blocks = liveBlocks(cfg, st);
  const taken = new Set([...blocks.map((b) => b.name), ...queueOf(st).map((e) => e.name)]);
  if (replacing) taken.delete(replacing.name);
  const caller = context ? context.callerBlock : process.env.REX_BLOCK;
  const parent = successor(st, a.parent || caller || "");
  return updateState(cfg, (s) => {
    if (replacing && deferredFrom) {
      if (successor(s, replacing.id) !== replacing.id || !blocks.some((block) => block.id === replacing.id) || s.archived[replacing.id])
        throw Error(replacing.name + " was replaced or closed. Check the Board and try again.");
      if (context?.expectedRound !== workRound(s, replacing.id).number)
        throw Error(replacing.name + " has new work. Review the current round first.");
    }
    // The Rex snapshot can overlap completion of the predecessor’s handoff.
    const [after, afterName] = resolveAfter(s, blocks, a.after);
    if (context?.predecessor) checkDeferPredecessor(s, after, context.predecessor);
    const name = a.name || ticket || nextName(s, taken);
    if (name.includes("/")) throw Error("a block name can't contain '/' (it is the folder separator)");
    if (taken.has(name)) throw Error("a block or queued burst named " + name + " already exists");
    if (queueOf(s).some((entry) => entry.name === name)) throw Error("a queued burst named " + name + " already exists");
    const args: Bag = {};
    for (const k of ["prompt", "task", "profile", "brief", "agent", "model", "level", "until", "skill", "without_skill", "holds", "owns", "approved"])
      if (a[k] != null && a[k] !== "" && a[k] !== false && !(Array.isArray(a[k]) && !a[k].length)) args[k] = a[k];
    // A burst queued from the app is answered in the app's words when it starts, as it would have been now.
    if (audience() === "app") args.audience = "app";
    if (briefText !== undefined) {
      // --brief -: stdin is gone by the time the burst starts.
      args.brief = join(dirname(cfg.state), "briefs", name + ".queued.md");
      mkdirSync(dirname(args.brief), { recursive: true });
      writeFileSync(args.brief, briefText);
    } else if (args.brief) args.brief = resolve(context?.cwd ?? process.cwd(), expand(args.brief));
    if (parent && blocks.some((b) => b.id === parent && b.role === "agent")) args.parent = parent;
    const entry: QueueEntry = { name, after, after_name: afterName, args, at: new Date().toISOString(), by: caller || null, status: "queued" };
    if (context?.requestId) entry.request_id = context.requestId;
    if (deferredFrom) entry.deferredFrom = deferredFrom;
    // `queue defer`: what waited for the closed block now waits for the burst queued in its place.
    if (replacing) for (const o of queueOf(s)) if (afterId(s, o.after) === replacing.id) Object.assign(o, { after: name, after_name: name });
    queueOf(s).push(entry);
    return entry;
  });
}

/** Claim an eligible batch without waiting on standalone state writers. The worker waits for the harness. */
export function autoQueue(cfg: Bag, start = startDetached, working: string[] = [], owner?: QueueOwner, limit?: number): string[] {
  return tryStartQueue(cfg, start, working, owner, limit) ?? [];
}
function tryStartQueue(cfg: Bag, start: typeof startDetached, working?: string[], owner?: QueueOwner, limit?: number) {
  if (!cfg._path) return [];
  const due = tryUpdateState(cfg, (st) => {
    if (owner) recoverPriorOwner(st, owner);
    return dueQueued(st, working).slice(0, limit).map((entry) => {
      const predecessor = afterId(st, entry.after)!;
      entry.claim = { token: randomUUID(), predecessor, round: acceptedRound(st, predecessor), ...(owner ? { owner } : {}) };
      entry.status = "starting";
      entry.started_at = new Date().toISOString();
      return { name: entry.name, token: entry.claim.token };
    });
  });
  if (!due) return;
  for (const { name, token } of due) {
    try {
      start(cfg, name, token);
    } catch (error) {
      failQueued(cfg, name, token, String(error));
    }
  }
  return due.map((entry) => entry.name);
}
/** Standalone automation may publish claims only while it can hold the daemon's own lease. */
function tryStandaloneQueue(cfg: Bag, working?: string[]) {
  const release = tryAcquireLock(serveLockPath);
  if (!release) return;
  try { return tryStartQueue(cfg, startDetached, working); }
  finally { release(); }
}
export const startStandaloneQueue: QueueScheduler = (cfg, working) => tryStandaloneQueue(cfg, working) ?? [];

/** A held serve.lock may be another standalone command publishing claims. */
function serveListening(): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(serveSocketPath);
    const finish = (listening: boolean) => { socket.destroy(); resolve(listening); };
    socket.once("connect", () => finish(true));
    socket.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") finish(false);
      else { socket.destroy(); reject(error); }
    });
    socket.setTimeout(250, () => finish(false));
  });
}

/** Unlike the Board, a one-shot command has no next tick to see the eligible queue. */
export async function startStandaloneQueueWhenReady(cfg: Bag, working?: string[], signal?: AbortSignal): Promise<string[]> {
  for (;;) {
    signal?.throwIfAborted();
    const started = tryStandaloneQueue(cfg, working);
    if (started) return started;
    if (await serveListening()) return [];
    await delay(50, undefined, { signal });
  }
}

const claimEnv = "REX_EFFORT_QUEUE_CLAIM";
function startDetached(cfg: Bag, name: string, token: string) {
  const [cmd, ...args] = runtimeCommand(engineExecutable, "queue-worker", cfg._path, name);
  const env: NodeJS.ProcessEnv = { ...process.env, REX_EFFORT_BY: "engine", [claimEnv]: token };
  delete env.REX_BLOCK;
  const child = spawn(cmd!, args, { detached: true, stdio: "ignore", env });
  child.once("error", (error) => {
    try { failQueued(cfg, name, token, error.message); } catch { /* The queue remains recoverable as a stale claim. */ }
  });
  child.unref();
}
function takeQueueClaim() {
  const token = process.env[claimEnv];
  delete process.env[claimEnv];
  return token;
}

export async function runQueueWorker(configPath: string, name: string) {
  const token = takeQueueClaim();
  if (!token) throw Error("The private queue worker requires an existing claim.");
  const cfg = loadConfig(configPath);
  requireEffort(cfg);
  return startQueued(cfg, name, token);
}

const findQueued = (st: Bag, name: string) => queueOf(st).find((e) => e.name.toLowerCase() === name.toLowerCase());
const queueIdentity = (entry: QueueEntry) => entry.request_id ?? entry.at;
export function queuedExpectation(cfg: Bag, name: string): QueueExpectation {
  const st = loadState(cfg);
  const entry = findQueued(st, name);
  return entry ? { expectedQueueId: queueIdentity(entry), expectedAfter: afterId(st, entry.after) ?? entry.after } : {};
}
function validateQueueExpectation(st: Bag, entry: QueueEntry, expected: QueueExpectation) {
  if (expected.expectedQueueId !== undefined && expected.expectedQueueId !== queueIdentity(entry))
    throw Error(entry.name + " is a different queued burst. Check the queue and try again.");
  if (expected.expectedAfter !== undefined && expected.expectedAfter !== (afterId(st, entry.after) ?? entry.after))
    throw Error(entry.name + " has a different predecessor. Check the queue and try again.");
}
function failQueued(cfg: Bag, name: string, token: string, error: string) {
  const changed = updateState(cfg, (st) => {
    const entry = findQueued(st, name);
    if (entry?.claim?.token !== token) return false;
    Object.assign(entry, { status: "failed", error: error.replace(/^Error: /, "").slice(0, 300) });
    return true;
  });
  if (changed) record(cfg, "queue_failed", { name, text: error.slice(0, 300) });
}
function recoverPriorOwner(st: Bag, owner: QueueOwner) {
  for (const entry of queueOf(st)) {
    const prior = entry.claim?.owner;
    if (entry.status === "starting" && prior?.scope === owner.scope && prior.epoch !== owner.epoch)
      recoverQueueClaim(entry, "The engine stopped before the queue start was confirmed.");
  }
}

/** Recover lost daemon claims even before the Rex link reconnects. */
export async function recoverHostQueue(cfg: Bag, owner: QueueOwner, signal?: AbortSignal) {
  if (existsSync(cfg.state)) await updateStateWhenUnlocked(cfg, (st) => recoverPriorOwner(st, owner), signal);
}

function recoverQueueClaim(entry: QueueEntry, message: string) {
  if (entry.claim?.dispatching || (entry.claim?.owner && entry.claim.round === null)) Object.assign(entry, { status: "failed", error: message });
  else requeue(entry);
}

/** Only the daemon's exact in-progress claim may be recovered when its worker exits. */
export async function finishHostQueueClaim(
  cfg: Bag, name: string, token: string, interrupted: boolean, error?: string, signal?: AbortSignal,
) {
  await updateStateWhenUnlocked(cfg, (st) => {
    const entry = findQueued(st, name);
    if (entry?.status !== "starting" || entry.claim?.token !== token || !entry.claim.owner) return;
    const message = error || "The launch worker stopped before the queue start was confirmed.";
    if (interrupted) recoverQueueClaim(entry, message);
    else Object.assign(entry, { status: "failed", error: message.slice(0, 300) });
  }, signal);
}

function requeue(entry: QueueEntry) {
  entry.status = "queued";
  delete entry.claim;
  delete entry.started_at;
  delete entry.error;
}

function takenClaim(st: Bag, name: string, token: string) {
  const entry = findQueued(st, name);
  if (entry?.status !== "starting" || entry.claim?.token !== token || !entry.claim.running)
    throw Error(name + " no longer has this queue claim.");
  return entry.claim;
}

export function checkQueueStart(cfg: Bag, name: string, automaticToken?: string, expected: QueueExpectation = {}) {
  const initial = loadState(cfg);
  const candidate = findQueued(initial, name);
  if (!candidate) throw Error("no queued burst named " + name);
  validateQueueExpectation(initial, candidate, expected);
  if (!automaticToken && candidate.status === "starting" && !stuck(candidate))
    throw Error(candidate.name + " is starting (since " + candidate.started_at + ")");
  if (mayHaveStarted(candidate)) throw Error(candidate.name + " may have started in Rex. Check the Board and Rex before cancelling its queue entry.");
  if (candidate.deferredFrom && !initial.archived?.[candidate.deferredFrom.block])
    throw Error(candidate.name + " is waiting for the original block to be archived. Retire it first or cancel this queue entry.");
  const waitingFor = findQueued(initial, candidate.after);
  if (waitingFor) throw Error(candidate.name + " waits for " + waitingFor.name + ", which has not started yet");
  const predecessor = afterId(initial, candidate.after);
  if (!predecessor) throw Error("no block " + candidate.after_name + " to start after");
  return { candidate, predecessor };
}

/** Manual queue start still overrides acceptance. A detached automatic worker must prove its exact claim. */
export async function startQueued(
  cfg: Bag, name: string, automaticToken?: string, signal?: AbortSignal,
  options: QueueExpectation & ReviewCaller & { owner?: QueueOwner; claimToken?: string } = {},
): Promise<string> {
  const { candidate, predecessor } = checkQueueStart(cfg, name, automaticToken, options);
  const release = (await acquireLock(workLockPath(cfg, predecessor), false, signal))!;
  const token = automaticToken ?? options.claimToken ?? randomUUID();
  const owned = (st: Bag) => takenClaim(st, candidate.name, token);
  try {
    const claimed = updateState(cfg, (st) => {
      const entry = findQueued(st, name);
      if (!entry) throw Error("no queued burst named " + name);
      validateQueueExpectation(st, entry, { ...options, expectedQueueId: queueIdentity(candidate) });
      if (entry.deferredFrom && !st.archived?.[entry.deferredFrom.block])
        throw Error(entry.name + " is waiting for the original block to be archived. Retire it first or cancel this queue entry.");
      const prior = findQueued(st, entry.after);
      if (prior) throw Error(entry.name + " waits for " + prior.name + ", which has not started yet");
      const id = afterId(st, entry.after);
      if (automaticToken) {
        const claim = entry.claim;
        if (entry.status !== "starting" || claim?.token !== token || claim.running || stuck(entry))
          throw Error(entry.name + " no longer has this queue claim.");
        if (id !== predecessor || claim.predecessor !== id || claim.round !== acceptedRound(st, id)
          || firstAfter(st, id) !== entry || blockingClaim(st, id, entry)) {
          requeue(entry);
          return null;
        }
      } else {
        if (entry.status === "starting" && !stuck(entry)) throw Error(entry.name + " is starting (since " + entry.started_at + ")");
        if (mayHaveStarted(entry)) throw Error(entry.name + " may have started in Rex. Check the Board and Rex before cancelling its queue entry.");
        if (id !== predecessor) throw Error(entry.name + " has a different predecessor. Check the queue and try again.");
        const blocker = blockingClaim(st, id, entry);
        if (blocker) throw Error(blocker.name + " is starting or may already have started in Rex. Check the Board before starting " + entry.name + ".");
        entry.claim = { token, predecessor, round: null, ...(options.owner ? { owner: options.owner } : {}) };
        entry.status = "starting";
        entry.started_at = new Date().toISOString();
      }
      entry.claim!.running = true;
      return entry;
    });
    if (!claimed) throw Error(candidate.name + " stays queued until its current predecessor and work round are accepted.");
    const e = claimed;
    const id = predecessor;
    let wait = false;
    try {
      const st = loadState(cfg);
      const blocks = liveBlocks(cfg, st);
      const live = blocks.find((b) => b.id === id);
      if ((wait = live?.state === "working"))
        throw Error(live!.name + " is working: " + e.name + " stays queued. The engine starts it once " + live!.name + " stops; with no engine, accept " + live!.name + " again then, or rex-effort queue start " + e.name);
      const checkoutOf = (state: Bag, active?: Bag) => {
        const dir: string = active?.cwd || state.spawned[id]?.dir || state.archived[id]?.cwd || "";
        return dir && existsSync(dir) ? topLevel(dir) || dir : null;
      };
      const checkout = checkoutOf(st, live);
      if (!checkout) throw Error("the checkout of " + e.after_name + " (" + (live?.cwd || st.spawned[id]?.dir || st.archived[id]?.cwd || "unknown") + ") is gone");
      const checkoutId = workCheckout(checkout);
      if (options.expectedCheckout !== undefined && workCheckout(options.expectedCheckout) !== checkoutId) {
        wait = true;
        throw Error(e.name + " stays queued because its predecessor's checkout changed.");
      }
      const rec = st.spawned[id] ?? st.archived[id] ?? {};
      const currentBranch = branch(checkout);
      // Who queued it is how its refusals are worded, not a launch option.
      const { audience: queuedBy, ...queuedArgs } = e.args;
      const a: Bag = {
        ...parse("burst", []),
        ...queuedArgs,
        request_id: e.request_id,
        name: e.name,
        dir: checkout,
        takeover: live ? [id] : [],
        deferredFrom: e.deferredFrom,
        follows: { after: e.after_name, checkout, branch: currentBranch || rec.branch || "-", report: rec.report || "-" },
      };
      if (a.parent && !blocks.some((b) => b.id === a.parent)) delete a.parent;
      const { launchCommand } = await import("./launch.ts");
      const made = await withAudience(queuedBy, () => launchCommand("burst", a, cfg, true, {
        signal,
        beforeCreate: (resources) => {
          const current = loadState(cfg);
          const active = liveBlocks(cfg, current).find(b => b.id === id);
          const changed = active?.state === "working" || Boolean(active) !== Boolean(live)
            || workCheckout(checkoutOf(current, active)) !== checkoutId || workCheckout(resources.checkout) !== checkoutId
            || branch(checkout) !== currentBranch;
          updateState(cfg, (s) => {
            const claim = owned(s);
            const entry = findQueued(s, e.name)!;
            if (changed || afterId(s, entry.after) !== id || blockingClaim(s, id, entry)
              || (claim.round !== null && (claim.round !== acceptedRound(s, id) || firstAfter(s, id) !== entry))) {
              wait = true;
              throw Error(e.name + " stays queued because its predecessor, work round or place in line changed.");
            }
            claim.dispatching = true;
            claim.resources = resources;
          });
        },
        created: (block) => updateState(cfg, (s) => {
          const claim = owned(s);
          if (claim.resources) claim.resources.block = block;
        }),
        removed: () => updateState(cfg, (s) => {
          const claim = owned(s);
          delete claim.dispatching;
          if (claim.resources) delete claim.resources.block;
        }),
        complete: (s, block) => {
          owned(s);
          const queue = queueOf(s);
          queue.splice(queue.findIndex(entry => entry.name === e.name), 1);
          const predecessor = s.spawned[id] ?? s.archived[id];
          if (predecessor) Object.assign(predecessor, { handed_to: e.name, handed_to_block: block });
          for (const entry of queue)
            if (entry.after === e.name || afterId(s, entry.after) === id)
              Object.assign(entry, { after: block, after_name: e.name });
        },
      }));
      record(cfg, "queue_start", {
        name: e.name, block: (made as Bag | undefined)?.bid ?? null, after: id, dir: checkout,
        request_id: e.request_id, queued_at: e.at, started_at: (made as Bag | undefined)?.saved?.at,
        ...(options.callerBlock || options.by ? { by: options.callerBlock || options.by } : {}),
      });
      return "started " + e.name + " after " + e.after_name + " in " + checkout;
    } catch (error) {
      if (wait) updateState(cfg, (s) => {
        const entry = findQueued(s, e.name);
        if (entry?.claim?.token === token) requeue(entry);
      });
      else if (!signal?.aborted) failQueued(cfg, e.name, token, (error as Error).message);
      throw error;
    }
  } finally {
    release();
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

/** Capture the exact checkout and ignored leaf files without reading their contents. */
function deferFiles(dir: string) {
  const git = (...args: string[]) => run("git", "--no-optional-locks", "-C", dir, ...args);
  const stat = (path: string) => lstatSync(path, { bigint: true });
  const inode = (path: string) => {
    const info = stat(path);
    return [String(info.dev), String(info.ino)];
  };
  const head = git("rev-parse", "HEAD").trim();
  const changes = git("status", "--porcelain", "-z");
  const ignored = git("ls-files", "--others", "--ignored", "--exclude-standard", "-z").split("\0").filter(Boolean).sort();
  const fingerprint = JSON.stringify([
    inode(dir), inode(git("rev-parse", "--absolute-git-dir").trim()), head, branch(dir), changes,
    ignored.map(path => {
      const info = stat(join(dir, path));
      return [path, info.dev, info.ino, info.mode, info.mtimeNs, info.ctimeNs, info.size].map(String);
    }),
  ]);
  return { head, changes, ignored, fingerprint };
}
function observeDefer(cfg: Bag, spec: string) {
  const st = loadState(cfg);
  const blocks = liveBlocks(cfg, st);
  const b = findBlock(blocks.filter((x) => x.role === "agent"), successor(st, spec));
  const sp = st.spawned[b.id];
  if (!sp) throw Error(b.name + " was not started by rex-effort burst");
  return { st, blocks, b, sp, checkout: workCheckout(sp.dir || b.cwd) };
}

export function deferExpectation(cfg: Bag, spec: string) {
  const { st, b, checkout } = observeDefer(cfg, spec);
  return { block: b.id as string, expectedRound: workRound(st, b.id).number, expectedCheckout: checkout };
}

function predecessorQueueId(st: Bag, after: string) {
  const entry = findQueued(st, after);
  return entry ? queueIdentity(entry) : null;
}

export function selectDefer(cfg: Bag, spec: string, after: string): DeferSelection {
  requireEffort(cfg);
  const { st, blocks, b, checkout } = observeDefer(cfg, spec);
  const [predecessor] = resolveAfter(st, blocks, after);
  return {
    block: b.id, expectedRound: workRound(st, b.id).number, expectedCheckout: checkout,
    expectedPredecessor: predecessor, expectedPredecessorQueueId: predecessorQueueId(st, predecessor),
  };
}

function checkDeferPredecessor(st: Bag, after: string, expected: DeferExpectation) {
  if ((expected.expectedPredecessor !== undefined && expected.expectedPredecessor !== after)
    || (expected.expectedPredecessorQueueId !== undefined && expected.expectedPredecessorQueueId !== predecessorQueueId(st, after)))
    throw Error("The predecessor changed. Check the queue and try again.");
}

export async function deferBurst(
  cfg: Bag, spec: string, after: string, preserve = false,
  options: DeferExpectation & ReviewCaller = { callerBlock: process.env.REX_BLOCK, by: process.env.REX_EFFORT_BY },
  signal?: AbortSignal,
): Promise<string> {
  if (!after) throw Error("rex-effort queue defer BLOCK --after OTHER");
  const expected = observeDefer(cfg, spec);
  if (options.expectedRound !== undefined && spec.startsWith("block:") && expected.b.id !== spec)
    throw Error(expected.b.name + " was replaced. Check the Board and try again.");
  validateWorkExpectation(expected.st, expected.b, expected.checkout, options);
  const unlockWork = (await acquireLock(workLockPath(cfg, expected.b.id), false, signal))!;
  let unlockCheckout: (() => void) | undefined;
  try {
    if (expected.checkout && existsSync(expected.checkout)) unlockCheckout = await claimCheckout(expected.checkout);
    const current = observeDefer(cfg, expected.b.id);
    if (current.b.id !== expected.b.id) throw Error(expected.b.name + " was replaced. Check the Board and try again.");
    validateWorkExpectation(current.st, current.b, current.checkout, {
      expectedRound: options.expectedRound ?? workRound(expected.st, expected.b.id).number,
      expectedCheckout: expected.checkout,
    });
    if (current.b.cwd && current.sp.dir && workCheckout(current.b.cwd) !== current.checkout)
      throw Error(current.b.name + "'s checkout changed. Check the Board and try again.");
    signal?.throwIfAborted();
    return await deferClaimed(cfg, current, after, preserve, options);
  } finally {
    unlockCheckout?.();
    unlockWork();
  }
}

async function deferClaimed(cfg: Bag, current: ReturnType<typeof observeDefer>, after: string, preserve: boolean, caller: ReviewCaller & DeferExpectation) {
  const { st, b, sp, blocks } = current;
  // Resolve what it will wait for before closing anything, so a wrong OTHER loses no burst.
  const [waitFor, waitName] = resolveAfter(st, blocks, after);
  checkDeferPredecessor(st, waitFor, caller);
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
  if (caller.callerBlock && b.id === successor(st, caller.callerBlock))
    throw Error("A block cannot defer itself. Run queue defer from another block.");
  if (preserve && (!dir || !existsSync(dir))) throw Error(b.name + " has no available checkout to preserve.");
  const inspectGit = !preserve && !!dir && !jjOnly(dir);
  const snapshot = inspectGit && sp.base_commit ? deferFiles(dir) : null;
  if (snapshot && snapshot.head !== sp.base_commit)
    throw Error(b.name + " has commits of its own: it has started; send it what to do instead");
  if (inspectGit && (snapshot?.changes ?? run("git", "--no-optional-locks", "-C", dir, "status", "--porcelain")).trim())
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
  let kept = snapshot && users.length ? users.join(", ") + " still works in it"
    : snapshot && !sp.pinned && deferKeeps(snapshot.ignored, sp.bootstrap) ? "it has ignored files" : "";
  const files = !kept ? snapshot?.fingerprint : undefined;
  const args: Bag = {
    after, name: b.name, profile: sp.profile || undefined, agent: sp.agent,
    model: sp.model_source === "override" ? sp.model : undefined, until: sp.until, brief,
    prompt: brief || preserve ? undefined : sp.task, task: sp.task,
    skill: sp.skills_extra, without_skill: sp.skills_without, level: sp.level,
    holds: preserve ? undefined : (st.holds[b.id] || []).join(","), base: "HEAD",
  };
  // Save the handoff first. The queue waits for the archive record before it can start the successor.
  const reserved = queueBurst(cfg, args, null, b, preservedBrief, { block: b.id, checkout: dir }, {
    requestId: randomUUID(), callerBlock: caller.callerBlock, predecessor: caller, expectedRound: workRound(st, b.id).number,
  });
  const sid = effortSessionId(cfg);
  try {
    retireBlock(cfg, b, sid);
  } catch (error) {
    // The close may have reached Rex. Keep the reserved handoff and require archive evidence before it can start.
    const detail = error instanceof Error ? error.message : String(error);
    throw Error(b.name + " was queued, but Rex did not confirm its close. Check the Board and Rex. " + detail);
  }
  if (files !== undefined) {
    try {
      const otherSessions = sessions().filter(session => session.session_id !== sid);
      const currentBlocks = [...rawBlocks(sid, cfg), ...otherSessions.flatMap(session => rawBlocks(session.session_id))];
      const inCheckout = (cwd?: string) => !!cwd && !!current.checkout && inside(current.checkout, workCheckout(cwd) || cwd);
      const occupants = currentBlocks.filter(block => inCheckout(block.cwd)).map(block => block.name);
      const occupied = [cfg, ...configFiles().map(path => loadConfig(path))].some(config => {
        const state = loadState(config);
        return queueOf(state).some(({ claim }) => (claim?.running || claim?.dispatching)
          && inCheckout(claim.resources?.checkout || state.spawned[claim.predecessor]?.dir || state.archived[claim.predecessor]?.cwd));
      });
      kept = occupants.length ? occupants.join(", ") + " still works in it" : occupied ? "a queue launch uses it"
        : deferFiles(dir).fingerprint !== files ? "its checkout or files changed during defer" : "";
    } catch (e) {
      kept = "its checkout or live usage could not be rechecked" + (e instanceof DamagedFileError ? ": " + e.message : "");
    }
  }
  if (files !== undefined && !kept) {
    try {
      const [main] = repoOf(dir);
      // A pinned checkout (Checkout policy) is never removed: it is freed for the next burst.
      if (sp.pinned) freePinned(dir, sp.branch, sp.base_commit);
      else {
        run("git", "-C", main!, "worktree", "remove", dir);
        // A burst --fork: its fork is gone with the worktree, so the record goes too and the name is free again.
        if (sp.fork) updateState(cfg, (s) => void (s.forks?.[sp.fork]?.path === dir && delete s.forks[sp.fork]));
        if (sp.branch) run("git", "-C", main!, "update-ref", "-d", "refs/heads/" + sp.branch, sp.base_commit);
      }
    } catch (error) {
      if (existsSync(dir)) kept = error instanceof Error ? error.message : String(error);
    }
  }
  record(cfg, "defer", {
    block: b.id, name: b.name, after: reserved.after, text: "queued after " + reserved.after_name,
    request_id: reserved.request_id, queued_at: reserved.at,
    by: caller.callerBlock || caller.by || null,
  });
  return "closed " + b.name + " and queued it after " + reserved.after_name + (preserve ? "; preserved its checkout at " + dir
    : kept ? "; kept its worktree " + dir + " and branch " + sp.branch + ": " + kept : "");
}

type QueueCommandOptions = DeferExpectation & QueueExpectation & ReviewCaller & { signal?: AbortSignal };

export async function queueCommand(cfg: Bag, a: Bag, options?: QueueCommandOptions): Promise<string> {
  requireEffort(cfg);
  if (a.op === "start") {
    if (options) return startQueued(cfg, need(a.name), undefined, options.signal, options);
    return startQueued(cfg, need(a.name), takeQueueClaim());
  }
  if (a.op === "defer") return deferBurst(cfg, need(a.name), a.after, a.preserve_work, options, options?.signal);
  const by = options?.callerBlock || options?.by || (!options ? process.env.REX_BLOCK || process.env.REX_EFFORT_BY : null) || null;
  if (a.op === "cancel") {
    const name = need(a.name);
    const candidate = findQueued(loadState(cfg), name);
    const release = candidate?.deferredFrom
      ? await acquireLock(workLockPath(cfg, candidate.deferredFrom.block), false, options?.signal) : null;
    try {
      const gone = updateState(cfg, (st) => {
        const entry = findQueued(st, name);
        if (!candidate && entry) throw Error(entry.name + " is a different queued burst. Check the queue and try again.");
        if (entry) validateQueueExpectation(st, entry, { ...options, expectedQueueId: options?.expectedQueueId ?? (candidate && queueIdentity(candidate)) });
        return cancelQueued(st, name);
      });
      record(cfg, "queue_cancel", { name: gone.name, request_id: gone.request_id, queued_at: gone.at, by });
      return "cancelled " + gone.name;
    } finally { release?.(); }
  }
  if (a.op === "move") {
    if (a.position == null) throw Error("rex-effort queue move NAME POSITION");
    updateState(cfg, (st) => {
      const entry = findQueued(st, need(a.name));
      if (entry && options) validateQueueExpectation(st, entry, options);
      moveQueued(st, need(a.name), Number(a.position));
    });
    record(cfg, "queue_move", { name: a.name, position: Number(a.position), by });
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
