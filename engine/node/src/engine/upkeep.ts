import { requestLocalOperation } from "./operationClient.ts";
import { worded } from "./audience.ts";
import { hasCallerGitEnvironment } from "./workflowEnvironment.ts";
import type { UpkeepAction } from "../shared/upkeep.ts";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import {
  effortSession, acquireLock,
  api,
  configFiles,
  loadConfig,
  rawBlocks,
  DamagedStateError,
  loadState,
  record,
  rex,
  run,
  sessions,
  sessionRef,
  stateDir,
  successor,
  updateState,
  workLockPath,
  type Bag,
} from "./core.ts";
import { loadBurst } from "./burst.ts";
import { checkoutLines } from "./checkouts.ts";
import { mapLanes, mapLines } from "../shared/checkoutMap.ts";
import { canonicalCheckoutPath, claimCheckout } from "./checkoutRuntime.ts";
import { elsewhereOf, elsewhereText, otherEffortClaims } from "./checkoutClaims.ts";
import { freePinned, policyOf } from "./checkoutPolicy.ts";
import { guardDir, readRegistry, removeGuard } from "./ownership.ts";
import { guardPublicationLock } from "./sharedCheckouts.ts";
import { branch, checkoutOf, fetchPrs, jjOnly, repoOf, worktrees } from "./gitinfo.ts";
import { board, collect, doctor, handoff, handoffText, held, inbox, mapSource, patchBlocks, portfolio, roles, statusOf, ticketRows } from "./model.ts";
import { autoAct, detachMemo, holdEngine, startDue } from "./acting.ts";
import { queueOf, startStandaloneQueueWhenReady } from "./queue.ts";
import { verdictMark } from "./verdicts.ts";
import { ignoredNote, sweepPlannedForks } from "./forks.ts";
import { archiveLeftovers, doneLine, leftoverLine } from "./archiveLeftovers.ts";
import { checkoutChanges, ownChanges } from "./checkoutStart.ts";
import { recallShown, rememberShown } from "./upkeepShown.ts";
import { doneStatus, settledStatus } from "../shared/blockStatus.ts";
import { gitCleanupState, observedGitHead, StaleUpkeep, upkeepFingerprint, upkeepMessage, UpkeepPlan } from "./upkeepPlan.ts";

function currentUpkeepSession(cfg: Bag, expected: string | null): Bag[] {
  const sid = effortSession(cfg, sessions())?.session_id ?? null;
  if (sid !== expected) throw new StaleUpkeep("its Rex session changed since the preview");
  return sid ? roles(cfg, rawBlocks(sid, cfg), loadState(cfg)) : [];
}

function cleanupBlockIdentity(b: Bag): unknown[] {
  return [b.id, b.role, b.name, b.cwd, b.app, b.pid, b.state, b.since];
}

function queueBlocks(st: Bag, id: string): boolean {
  return queueOf(st).some(entry => (entry.claim?.running || entry.claim?.dispatching)
    && [entry.claim.predecessor, entry.claim.resources?.block].includes(id));
}

function checkoutUse(cfg: Bag, sid: string | null, path: string, retired = new Set<string>()) {
  const live = currentUpkeepSession(cfg, sid).filter(b => !retired.has(b.id));
  for (const session of sessions()) {
    if (session.session_id !== sid) live.push(...rawBlocks(session.session_id));
  }
  const top = canonicalCheckoutPath(path);
  const inCheckout = (cwd?: string) => !!cwd && inside(top, canonicalCheckoutPath(cwd));
  const blocks = live.filter(b => inCheckout(b.cwd)).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const queued = [cfg, ...configFiles().map(path => loadConfig(path))].some(config => {
    let state: Bag;
    try {
      state = loadState(config);
    } catch (e) {
      // Unknown is not unused: the checkout is kept, and the reason names the file to repair (EFT-313).
      if (e instanceof DamagedStateError) throw Error("cannot tell whether a queue launch uses it: " + e.message);
      throw e;
    }
    return queueOf(state).some(({ claim }) => (claim?.running || claim?.dispatching)
      && inCheckout(claim.resources?.checkout || state.spawned[claim.predecessor]?.dir));
  });
  return { blocks, queued };
}

function checkoutUsers({ blocks, queued }: ReturnType<typeof checkoutUse>): string[] {
  return [...blocks.map(b => b.name), ...(queued ? ["an active queue launch"] : [])];
}
function checkoutPolicyForCleanup(cfg: Bag, path: string): "owned" | "pinned" | "ordinary" {
  const real = canonicalCheckoutPath(path);
  // The main checkout of each effort belongs to that effort even when its Rex session is offline.
  const configs = [cfg, ...configFiles().map(path => loadConfig(path))];
  if (configs.some(config => config.own_checkout?.path && canonicalCheckoutPath(config.own_checkout.path) === real)) return "owned";
  if (configs.some(config => policyOf(loadBurst(config)).pinned.some(p => inside(real, canonicalCheckoutPath(p)))))
    return "pinned";
  return "ordinary";
}

export async function retirePlanned(
  cfg: Bag, sid: string, b: Bag, plan: UpkeepPlan, explicit = false, action = false,
): Promise<boolean> {
  const key = "block:" + b.id;
  if (b.role === "orchestrator")
    throw Error(worded({
      cli: b.name + " is the orchestrator: rex-effort close ends the whole effort",
      app: b.name + " is the orchestrator. Archive effort ends the whole effort.",
    }));
  const identity = (block: Bag) => cleanupBlockIdentity(block).slice(0, explicit ? 6 : undefined);
  const before = identity(b);
  const blocked = () => queueBlocks(loadState(cfg), b.id);
  if (blocked()) {
    plan.keep(key, b.name, "an active queue launch uses it");
    return false;
  }
  return plan.offer(key, b.name, before, "would retire " + b.name, async () => {
    const release = await acquireLock(workLockPath(cfg, b.id), true);
    if (!release) throw new StaleUpkeep("another operation is using its block");
    try {
      const verify = () => {
        const current = currentUpkeepSession(cfg, sid).find(block => block.id === b.id);
        if (!current || blocked() || upkeepFingerprint(identity(current)) !== upkeepFingerprint(before)
          || (!explicit && current.state === "working"))
          throw new StaleUpkeep("its block or queue claim changed during retirement");
        return current;
      };
      const screen = retire(cfg, verify(), sid, verify);
      if (!action) record(cfg, "retire", { block: b.id, name: b.name, screen, ...plan.attribution });
      return (action ? "retire " : "retired ") + b.name + " → " + (screen || "no screen saved");
    } finally { release(); }
  }, b.name);
}

/** The current exact owner view, with a fresh PR poll followed by another local Rex/state read. */
async function finishedRetirement(cfg: Bag, sid: string, id: string): Promise<{ block: Bag; identity: unknown[] }> {
  let d: Bag;
  try { d = await collect(cfg, { sid, forcePoll: true }); }
  catch { throw new StaleUpkeep("the current Finished status or PRs could not be verified"); }
  if (!["ready", "unconfigured"].includes(d.workSources.github))
    throw new StaleUpkeep("the current Finished status or PRs could not be verified");
  const before = d.blocks.find((b: Bag) => b.id === id);
  const rows = currentUpkeepSession(cfg, sid);
  const current = rows.find(b => b.id === id);
  if (successor(loadState(cfg), id) !== id) throw new StaleUpkeep("the exact block was replaced");
  if (!before || !current || upkeepFingerprint(cleanupBlockIdentity(before)) !== upkeepFingerprint(cleanupBlockIdentity(current)))
    throw new StaleUpkeep("its exact block or state changed while checking Finished");
  patchBlocks(cfg, d, rows);
  const block = d.blocks.find((b: Bag) => b.id === id);
  const status = statusOf(d)(block);
  // Retain every PR the Board associated with this exact block. Also retain plausible
  // matches when labels, tickets or checkouts are shared so a different namesake cannot
  // acquire apparent eligibility merely because the Board attached its PR to the first one.
  const prs: Bag[] = d.prs.filter((p: Bag) => p.block?.id === id || p.from === id
    || (p.worktree && p.worktree === block.cwd)
    || p.tickets.some((ticket: string) => block.name.toUpperCase().includes(ticket))
    || new RegExp("(#|--pr )" + Number(p.n) + "\\b").test(block.screen || ""));
  const resolvedPRs = prs.map(p => ({ state: String(p.state).toLowerCase() }));
  if (block.role !== "agent" || !doneStatus(status) || !settledStatus(status, { prs: resolvedPRs }))
    throw new StaleUpkeep("the exact agent is no longer Finished");
  if (queueBlocks(loadState(cfg), id)) throw new StaleUpkeep("an active queue launch uses it");
  const prIdentity = prs.map(p => [p.url, p.state, p.head ?? null, p.updated ?? null, p.block?.id ?? null, p.from ?? null])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return { block, identity: [cleanupBlockIdentity(block), status, block.work_round, block.conversation,
    block.verdict, block.unfinished || null, block.done || null, prIdentity] };
}

/** Review and retire only the exact finished agent, under the same block/work and cleanup locks as other upkeep. */
export async function retireFinishedPlanned(cfg: Bag, sid: string, id: string, plan: UpkeepPlan): Promise<boolean> {
  const key = "block:" + id;
  let before: Awaited<ReturnType<typeof finishedRetirement>>;
  try { before = await finishedRetirement(cfg, sid, id); }
  catch (error) {
    if (!(error instanceof StaleUpkeep)) throw error;
    plan.keep(key, id, upkeepMessage(error));
    return false;
  }
  return plan.offer(key, before.block.name, before.identity, "would retire finished " + before.block.name, async () => {
    const release = await acquireLock(workLockPath(cfg, id), true);
    if (!release) throw new StaleUpkeep("another operation is using its block");
    try {
      const verify = async () => {
        plan.signal?.throwIfAborted();
        const now = await finishedRetirement(cfg, sid, id);
        if (upkeepFingerprint(now.identity) !== upkeepFingerprint(before.identity))
          throw new StaleUpkeep("its identity, Finished status or PRs changed during retirement");
        return now.block;
      };
      const screen = saveScreen(cfg, await verify());
      let current: Bag;
      try { current = await verify(); }
      catch (error) {
        // No close was attempted; discard only the screen this operation just saved.
        if (screen) unlinkSync(screen);
        throw error;
      }
      // Close only the exact reviewed block. Rex exposes no atomic status/PR compare-and-close;
      // a process outside this owner can still change after this last observation.
      rex("block", "close", "-s", sid, id);
      archive(cfg, current, screen);
      record(cfg, "retire", { block: id, name: current.name, screen, ...plan.attribution });
      return "retired " + current.name + " → " + (screen || "no screen saved");
    } finally { release(); }
  }, before.block.name);
}

export function saveScreen(cfg: Bag, b: Bag): string | null {
  mkdirSync(cfg.archive, { recursive: true });
  const date = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  const stem = join(cfg.archive, b.name.replace(/[^A-Za-z0-9_.-]+/g, "-") + "-" + stamp);
  let text: string;
  try {
    text = rex("capture", "-b", b.id, "--trim", "--unwrap");
  } catch {
    return null;
  }
  for (let i = 0; ; i++) {
    const path = stem + (i ? "-" + i : "") + ".txt";
    try {
      writeFileSync(path, text, { flag: "wx", mode: 0o600 });
      return path;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
}
export function archiveEntry(b: Bag, st: Bag, screen: string | null = null, at?: string): Bag {
  const sp = st.spawned[b.id] || b.spawn || {},
    tr = st.transcripts[b.id] || {},
    predecessor = st.predecessors?.[b.id];
  return {
    ...(predecessor ? { predecessor } : {}),
    // Who started it, so its closed chat still names its parent; null for the orchestrator's own bursts.
    ...(sp.parent ? { parent: sp.parent } : {}),
    ...(sp.handed_to ? { handed_to: sp.handed_to, handed_to_block: sp.handed_to_block } : {}),
    ...Object.fromEntries(["switch_at", "switch_model"].filter((k) => k in tr).map((k) => [k, tr[k]])),
    name: b.name || sp.name || b.id.slice(-8),
    role: b.role || "agent",
    profile: sp.profile ?? null,
    task: sp.task || b.task || "",
    cwd: b.cwd || sp.dir || "",
    transcript: tr.transcript_path ?? null,
    screen,
    kind: tr.kind ?? null,
    ...(tr.previous?.length ? { previous: tr.previous } : {}),
    report: sp.report && existsSync(sp.report) ? sp.report : null,
    prs: (b.prs || []).map((p: Bag) => ({ repo: p.repo, n: p.n, url: p.url, state: p.state.toLowerCase() })),
    branch: sp.branch ?? null,
    // The worktree its burst made: once forgotten or archived, the effort still knows it made it and can abandon it.
    ...(sp.dir && sp.branch && sp.base_commit
      ? { dir: sp.dir, base: sp.base ?? null, base_commit: sp.base_commit, parent_checkout: sp.parent_checkout ?? null }
      : {}),
    ...(sp.request_id ? { request_id: sp.request_id, label: sp.label } : {}),
    closed_at: at || new Date().toISOString(),
  };
}
export function archived(cfg: Bag, liveIds?: Set<string>): Bag[] {
  const st = loadState(cfg),
    prior = new Set(Object.values(st.predecessors));
  const out: Bag[] = Object.keys(st.archived)
    .filter((k) => !prior.has(k))
    .map((id) => ({ id, ...st.archived[id] }));
  if (cfg.project_lead) {
    // Older releases identified an orchestrator by program status. A sign-in screen could be archived as a service.
    const recorded = out.filter(b => b.role === "service" && b.name === cfg.orchestrator && !st.spawned[b.id] &&
      b.transcript && b.transcript === st.transcripts[b.id]?.transcript_path);
    const lead = st.project_lead ? recorded.find(b => b.id === st.project_lead.block) : recorded.length === 1 ? recorded[0] : undefined;
    if (lead) lead.role = "orchestrator";
  }
  if (liveIds) {
    // A lost Rex session never ran archive. Its orchestrator (a dedicated lead, or any effort's once its session is
    // gone) can have a transcript without a spawn record.
    const ids = new Set(Object.keys(st.spawned));
    const gone = !liveIds.size;
    const unspawned: string[] = [];
    if (cfg.project_lead || gone) {
      for (const [id, tr] of Object.entries<Bag>(st.transcripts))
        if ((tr.transcript_path || tr.previous?.length) && !ids.has(id)) {
          ids.add(id);
          // A switched burst's old block and an archived chat are not orchestrator candidates.
          if (!prior.has(id) && !(id in st.archived)) unspawned.push(id);
        }
    }
    // With the session gone, the one recorded conversation no burst started is its orchestrator's.
    const orchestrator = !cfg.project_lead && gone && cfg.orchestrator && unspawned.length === 1
      && !out.some((b) => b.role === "orchestrator") ? unspawned[0] : null;
    for (const id of ids) {
      if (liveIds.has(id) || id in st.archived || prior.has(id)) continue;
      const t = st.transcripts[id]?.transcript_path,
        at = t && statSync(t, { throwIfNoEntry: false })?.mtime.toISOString();
      const block = st.project_lead?.block === id
        ? { id, name: cfg.orchestrator, role: "orchestrator", cwd: cfg.project?.root }
        : id === orchestrator
          ? { id, name: cfg.orchestrator, role: "orchestrator" }
          : { id };
      const activity = at || st.spawned[id]?.at || st.closed || statSync(cfg.state).mtime.toISOString();
      out.push({ id, ...archiveEntry(block, st, null, activity) });
    }
  }
  return out.sort((a, b) => Date.parse(b.closed_at) - Date.parse(a.closed_at));
}
function archive(cfg: Bag, b: Bag, screen: string | null) {
  updateState(cfg, (st) => {
    st.archived[b.id] = archiveEntry(b, st, screen);
    // A closed block holds nothing: its leased ports and claimed items are free for the next block.
    delete st.holds[b.id];
  });
}
export { retire as retireBlock };
function retire(cfg: Bag, b: Bag, sid: string, verify?: () => Bag): string | null {
  const screen = saveScreen(cfg, b);
  b = verify?.() ?? b;
  let window: string | null = null;
  if (b.placed && b.nblocks === 1 && b.window) {
    const view = JSON.parse(rex("session", "inspect", sid, "--json"));
    const current = view.windows?.find((w: Bag) => w.window_id === b.window);
    const blocks: Bag[] = current?.layers?.flatMap((layer: Bag) => layer.blocks || []) || [];
    if (blocks.length === 1 && blocks[0].block_id === b.id) window = b.window;
  }
  if (window) rex("window", "close", "-s", sid, window);
  else rex("block", "close", "-s", sid, b.id);
  archive(cfg, b, screen);
  return screen;
}
/**
 * Each burst's uncommitted changes that are its own: not those already in its checkout when it started. A burst can
 * work in a checkout the person and other blocks share (its main checkout), and their files are not the burst's.
 */
function ownUncommitted(st: Bag): Array<{ name: string; dir: string; code: string; path: string }> {
  const rows: Array<{ name: string; dir: string; code: string; path: string }> = [];
  const seen = new Set<string>();
  const status = new Map<string, ReturnType<typeof checkoutChanges>>();
  for (const sp of Object.values(st.spawned) as Bag[]) {
    if (!sp.dir) continue;
    if (!status.has(sp.dir)) status.set(sp.dir, checkoutChanges(sp.dir));
    for (const entry of ownChanges(sp, status.get(sp.dir) ?? [])) {
      const key = sp.dir + "\0" + entry.path;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ name: sp.name, dir: sp.dir, ...entry });
    }
  }
  return rows;
}
/** A changed file's size and times, without reading it: the burst's own work moving on after the preview shows here. */
function fileIdentity(path: string): string[] | null {
  const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return info ? [String(info.size), String(info.mtimeNs), String(info.ctimeNs)] : null;
}
/** What Archive acts on (see closePlanned): sorted ids and fingerprints, so a record of it reads back unchanged. */
export interface ArchiveView {
  configuredSession: string;
  session: string | null;
  fixed: string;
  blocks: string[];
  bursts: string[];
  uncommitted: string[];
}

function validArchiveSession(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && value.length > 0);
}

/** Whether archiving now does nothing the person was not shown: the same configured binding and
 * session (or one since gone), the same guards and queue, and no new block, burst or file change.
 * Missing legacy identity cannot prove which session the person saw. */
export function archiveCovers(shown: ArchiveView, now: ArchiveView): boolean {
  if (typeof shown.configuredSession !== "string" || !shown.configuredSession || shown.configuredSession !== now.configuredSession
    || !validArchiveSession(shown.session) || !validArchiveSession(now.session)) return false;
  const sameSessionOrGone = shown.session === now.session || now.session === null;
  const within = (a: string[], b: string[]) => a.every(item => b.includes(item));
  return sameSessionOrGone && shown.fixed === now.fixed && within(now.blocks, shown.blocks)
    && within(now.bursts, shown.bursts) && within(now.uncommitted, shown.uncommitted);
}
function closePreviewLines(cfg: Bag, d: Bag): string[] {
  const st = loadState(cfg),
    did = "would ",
    keep: Bag[] = d.blocks.filter((b: Bag) => b.role !== "cockpit");
  const out: string[] = [];
  const warned = new Set<string>();
  const warnJj = (dir: string, name: string) => {
    const [top, gitDir] = checkoutOf(dir);
    if (!top || gitDir) return false;
    if (!warned.has(top)) out.push(`Live changes unchecked in jj workspace ${name} (${top}).`);
    warned.add(top);
    return true;
  };
  for (const b of keep) warnJj(b.cwd, b.name);
  for (const sp of Object.values(st.spawned) as Bag[]) if (sp.dir) warnJj(sp.dir, sp.name);
  for (const row of ownUncommitted(st)) out.push(`uncommitted in ${row.name} (${row.dir}): ${row.code.trim()} ${row.path}`);
  const ids = new Set(keep.map((b) => b.id)),
    gone = Object.keys(st.spawned).filter((k) => !ids.has(k) && !st.archived[k]);
  out.push(...keep.map((b) => `${did}close ${b.name} (${b.role})`));
  if (gone.length)
    out.push(
      `${did}file ${gone.length} burst${gone.length === 1 ? "" : "s"} whose block is already gone: ${gone.map((k) => st.spawned[k].name || k.slice(-8)).join(", ")}`,
    );
  const guarded = Object.keys(st.checkout_policy ?? {});
  if (guarded.length) out.push(did + "put back the Git hooks of " + guarded.join(", ") + " (its checkout guard)");
  if (d.sid) out.push(did + "write the final handoff", did + "kill the Rex session " + cfg.session);
  else out.push(did + "mark it archived (its Rex session is already gone)");
  out.push(...archiveLeftovers(cfg, st).map(leftoverLine));
  return out;
}
export async function closePlanned(
  cfg: Bag, d: Bag, plan: UpkeepPlan, readSession = currentUpkeepSession,
): Promise<void> {
  const configuredSession = sessionRef(cfg);
  if (typeof configuredSession !== "string" || !configuredSession || !validArchiveSession(d.sid))
    throw new StaleUpkeep("its Rex session identity could not be read");
  const st = loadState(cfg);
  const guardRoot = join(dirname(cfg.state), "guards");
  const guards = () => (existsSync(guardRoot) ? readdirSync(guardRoot).sort() : []).flatMap(entry => {
    const dir = join(guardRoot, entry);
    const registry = readRegistry(dir);
    return registry && registry.state === cfg.state && registry.effort === cfg.name ? [{ dir, registry }] : [];
  });
  const policyGuards = (state: Bag): Array<[string, string]> => Object.keys(state.checkout_policy ?? {})
    .sort().map(checkout => [guardDir(dirname(cfg.state), checkout), checkout]);
  // A publisher can already own a lease before it creates its guard directory.
  const guardRecords = new Map(policyGuards(st));
  for (const { dir, registry } of guards()) guardRecords.set(dir, registry.checkout);
  const pending = (state: Bag) => queueOf(state).some(entry => entry.claim?.running || entry.claim?.dispatching);
  // What Archive acts on, as the preview shows it: the blocks it closes, the bursts it files, each burst's own
  // uncommitted files (with their sizes and times, so work still being written shows), the checkout guards it puts
  // back and whether a queue launch is running. A block's state, a burst's verdict and what Archive leaves on disk are
  // not in it: none of them changes what Archive does.
  const observe = (state: Bag, blocks: Bag[]): ArchiveView => ({
    configuredSession,
    session: d.sid,
    fixed: upkeepFingerprint([state.checkout_policy ?? null, pending(state), guards()]),
    blocks: blocks.map(b => String(b.id)).sort(),
    bursts: Object.keys(state.spawned).sort(),
    uncommitted: ownUncommitted(state)
      .map(row => upkeepFingerprint([row.dir, row.code, row.path, fileIdentity(join(row.dir, row.path))])).sort(),
  });
  const now = observe(st, d.blocks);
  // Apply holds to what the person was shown. The shown session and its blocks may have gone since;
  // a newly live or replaced session, or anything new or changed, needs a new preview.
  const shown = plan.dry ? now
    : recallShown<ArchiveView>(cfg, plan.confirmed("close"), view => plan.fingerprintOf("close", view) === plan.confirmed("close"));
  const expected = shown && archiveCovers(shown, now) ? shown : now;
  if (plan.dry) rememberShown(cfg, plan.fingerprintOf("close", now), now);
  const lines = closePreviewLines(cfg, d);
  if (plan.dry) plan.lines.push(...lines.filter(line => !st.closed || d.sid || !line.startsWith("would mark it archived")));
  const label = cfg.session + " effort";
  let closedAt: string | undefined = st.closed;
  const closed = !!closedAt && !d.sid;
  if (pending(st)) {
    plan.keep("close", label, "a queue launch is still active");
    return;
  }
  const ids = new Set(d.blocks.map((b: Bag) => b.id));
  const archivedBlocks = (d.blocks as Bag[]).filter(b => b.role !== "cockpit");
  const complete = closed || await plan.offer("close", label, expected, null, async () => {
    const release = await acquireLock(cfg.state + ".burst.lock", true);
    if (!release) throw new StaleUpkeep("a burst launch is still active");
    try {
      const verify = () => {
        const current = readSession(cfg, d.sid);
        const state = loadState(cfg);
        if (pending(state) || !archiveCovers(expected, observe(state, current)))
          throw new StaleUpkeep("its Rex blocks, claims, or checkout files changed");
      };
      verify();
      if (d.sid) await handoffText(cfg, d);
      const capture = archivedBlocks.map(b => [b, st.archived[b.id]?.screen || saveScreen(cfg, b)] as const);
      verify();
      // Keep history before the Rex call, but leave active holds intact until Rex confirms the session's exit.
      updateState(cfg, state => {
        if (pending(state)) throw new StaleUpkeep("a queue launch started");
        for (const [b, screen] of capture) state.archived[b.id] ??= archiveEntry(b, state, screen);
      });
      verify();
      if (d.sid) rex("session", "kill", d.sid);
      closedAt = updateState(cfg, state => {
        for (const [dir, checkout] of policyGuards(state)) guardRecords.set(dir, checkout);
        for (const b of archivedBlocks) delete state.holds[b.id];
        for (const id of Object.keys(st.spawned)) {
          if (ids.has(id) || !state.spawned[id]) continue;
          state.archived[id] ??= archiveEntry({ id }, state);
        }
        delete state.checkout_policy;
        state.closed ??= new Date().toISOString();
        return state.closed as string;
      });
      record(cfg, "archive", { session: cfg.session, closed: archivedBlocks.map(b => ({ block: b.id, name: b.name })), ...plan.attribution });
      return lines.filter(line => !line.startsWith("would put back the Git hooks")).map(doneLine);
    } finally { release(); }
  });
  if (!complete) return;
  for (const [dir, checkout] of guardRecords) {
    await plan.offer("guard:" + dir, checkout, [checkout, st.closed, st.checkout_policy?.[checkout]], null, async () => {
      const checkoutRelease = await claimCheckout(checkout);
      try {
        const release = await guardPublicationLock(cfg.state, dir, plan.signal);
        try {
          readSession(cfg, null);
          const removed = updateState(cfg, state => {
            if (!closedAt || state.closed !== closedAt) throw new StaleUpkeep("this effort was reopened");
            const current = readRegistry(dir);
            if (!current) {
              if (existsSync(dir)) throw Error("its checkout guard registration could not be read");
              return null;
            }
            if (current.state !== cfg.state || current.effort !== cfg.name || current.checkout !== checkout)
              throw new StaleUpkeep("its checkout guard ownership changed");
            const removed = removeGuard(dir);
            if (state.checkout_policy) {
              delete state.checkout_policy[checkout];
              if (!Object.keys(state.checkout_policy).length) delete state.checkout_policy;
            }
            return removed;
          });
          return removed ? "put back the Git hooks of " + checkout + " (its checkout guard)" : null;
        } finally { release?.(); }
      } finally { checkoutRelease(); }
    });
  }
}
/** Whether `cwd` is `path` or a folder in it. */
export function inside(path: string, cwd: string) {
  const rel = relative(path, cwd);
  return rel !== ".." && !rel.startsWith("../") && !rel.startsWith("/");
}
/** What `sweep --skip` takes to leave the holds of gone blocks alone: Sweep shows them as one row. */
export const GONE_HOLDS = "holds of gone blocks";

function checkoutTop(cwd?: string): string | null {
  try {
    const top = checkoutOf(cwd)[0];
    return top ? canonicalCheckoutPath(top) : null;
  } catch { return null; }
}

/**
 * Why Sweep must leave a main checkout alone although this effort works in it: another effort owns it, or a block
 * outside this effort works in that checkout itself (not in a worktree under its folder).
 */
export function mainUpdateRefusal(cfg: Bag, main: string, others: Bag[]): string | null {
  const top = canonicalCheckoutPath(main);
  const owner = configFiles().map(path => loadConfig(path)).find(config => config.state !== cfg.state
    && config.own_checkout?.path && canonicalCheckoutPath(config.own_checkout.path) === top);
  if (owner) return "it is the effort " + (owner.name || owner.session) + "'s own checkout";
  const users = others.filter(b => checkoutTop(b.cwd) === top).map(b => b.name);
  return users.length ? [...new Set(users)].join(", ") + " of another effort works in it" : null;
}

export function sweepable(inPr: boolean, dirty: string, users: string[]): string | null {
  if (users.length) return [...new Set(users)].join(", ") + " still works in it";
  if (dirty) return "it has uncommitted changes";
  return inPr ? null : "its branch has commits that are not in the merged PR";
}
function within(path: string, tip: string, head: string) {
  if (tip === head) return true;
  try {
    run("git", "-C", path, "merge-base", "--is-ancestor", tip, head);
    return true;
  } catch {
    return false;
  }
}
export async function sweep(
  cfg: Bag, d: Bag, plan: UpkeepPlan, skip = new Set<string>(), got: Bag = {},
  readSession = currentUpkeepSession, readCheckoutUse = checkoutUse,
): Promise<string[]> {
  const out = plan.lines, dry = plan.dry,
    did = dry ? "would " : "";
  Object.assign(got, { retired: [], removed: [], kept: [], forgotten: [] });
  // A supplied Board snapshot can already contain independently derived retirement candidates.
  // The owner's collect always supplies a source status, including explicitly unavailable or stale PRs.
  const githubStatus = d.workSources?.github;
  const githubReady = githubStatus === undefined || ["ready", "unconfigured"].includes(githubStatus);
  const githubProblem = "GitHub PR status could not be verified; check GitHub connectivity and retry Sweep";
  const retiring: Bag[] = d.retire.filter((b: Bag) => !skip.has(b.name));
  if (!githubReady && (retiring.length || d.blocks.some((b: Bag) => b.role === "agent" && b.state !== "working" && !skip.has(b.name))))
    plan.keep("pr-status", "live workers", githubProblem);
  const gone = new Set<string>();
  for (const b of githubReady ? retiring : []) {
    if (!(await retirePlanned(cfg, d.sid, b, plan, false, true))) continue;
    gone.add(b.id);
    got.retired.push({ block: b.id, name: b.name });
  }
  const live: Bag[] = d.blocks.filter((b: Bag) => !gone.has(b.id)),
    st = loadState(cfg);
  const dirs = [...d.blocks.map((b: Bag) => b.cwd), ...(Object.values(st.spawned) as Bag[]).map((s) => s.dir)];
  const mains = new Set(dirs.filter((cwd) => !jjOnly(cwd)).map((cwd) => repoOf(cwd)[0]).filter((main): main is string => !!main));
  // Sweep updates a main checkout only when this effort works in it, not when it only works in one of its worktrees.
  const tops = new Set(dirs.map(checkoutTop).filter((top): top is string => !!top));
  const ownBlocks = new Set(d.blocks.map((b: Bag) => b.id));
  const pc = { dir: join(stateDir, ".pr-cache"), ttl: cfg.pr_poll_seconds };
  // A worktree this effort's records made. Any other one may be another effort's: its records decide (EFT-309).
  const madeHere = (path: string) => {
    const top = canonicalCheckoutPath(path), cur = loadState(cfg);
    const same = (p: unknown) => typeof p === "string" && !!p && canonicalCheckoutPath(p) === top;
    return same(cfg.own_checkout?.path) || Object.values<Bag>(cur.spawned ?? {}).some(sp => sp.base_commit && same(sp.dir))
      || Object.values<Bag>(cur.forks ?? {}).some(f => !f.removed && !f.abandoned && same(f.path));
  };
  for (const main of [...mains].sort()) {
    if (jjOnly(main)) continue;
    const [, repo] = repoOf(main),
      trees = worktrees(main);
    const repoIdentity = () => {
      const [top, common] = checkoutOf(main);
      if (top !== main || !common) throw new StaleUpkeep("its checkout identity changed");
      const stat = statSync(main, { bigint: true });
      const head = observedGitHead(main);
      const remotes = run("git", "-C", main, "remote", "-v");
      return [main, common, String(stat.dev), String(stat.ino), branch(main), head, remotes];
    };
    const fetch = () => { run("git", "-C", main, "fetch", "-q", "--prune"); return null; };
    const fetchKey = "fetch:" + main;
    let identity: ReturnType<typeof repoIdentity>;
    try { identity = repoIdentity(); }
    catch (error) {
      plan.keep(fetchKey, main, upkeepMessage(error));
      continue;
    }
    // A main checkout update and locally merged forks do not depend on GitHub PR discovery.
    const prTrees = new Set(Object.values(trees).filter(path => resolve(path) !== resolve(main) && !skip.has(path)
      && !Object.values<Bag>(st.forks ?? {}).some(f => f.path === path && f.merged && !f.removed && !f.abandoned)));
    let prs: Bag[] = [];
    if (repo && prTrees.size) {
      const cache: Bag = { ...pc };
      try {
        prs = await fetchPrs(new Set([repo]), cfg.ticket, cfg.since_days, null, new Set(Object.keys(trees)), cache);
        if (cache.stale) throw Error(githubProblem);
      } catch {
        // The unavailable PR proof is specific to the secondary worktrees, not the main checkout.
        prs = [];
        for (const path of prTrees) {
          plan.keep("checkout:" + path, path, githubProblem);
          got.kept.push({ path, reason: githubProblem });
        }
      }
    }
    const fetched = await plan.offer(fetchKey, main, identity, null, fetch);
    const merged = prs.filter((p) => p.state === "MERGED");
    for (const br of new Set(merged.map((p) => p.branch))) {
      const path = trees[br],
        group = merged.filter((p) => p.branch === br).sort((a, b) => b.n - a.n),
        pr = group[0];
      if (!path || !prTrees.has(path)) continue;
      if (statSync(join(path, ".jj"), { throwIfNoEntry: false })?.isDirectory() || jjOnly(path)) {
        const reason = "it belongs to a jj workspace";
        plan.keep("checkout:" + path, path, reason);
        got.kept.push({ path, reason });
        continue;
      }
      const key = "checkout:" + path;
      try {
        const users = checkoutUsers(readCheckoutUse(cfg, d.sid, path, gone));
        const real = (p: string) => (existsSync(p) ? realpathSync(p) : resolve(p));
        const checkout = gitCleanupState(real(path));
        const tip = checkout.head;
        const policy = checkoutPolicyForCleanup(cfg, path);
        const theirs = madeHere(path) ? null : elsewhereText(elsewhereOf(path, otherEffortClaims(cfg), []));
        const why = theirs ?? (policy === "owned" ? "it is an effort's own checkout" : branch(path) !== br || !tip
          ? "its branch changed during sweep"
          : sweepable(group.some((p) => within(path, tip, p.head)), checkout.dirty, users));
        if (why) {
          plan.keep(key, path, why);
          got.kept.push({ path, reason: why });
          continue;
        }
        const pinned = policy === "pinned";
        const reason = `pinned: ${did}detach it at the base and delete branch ${br} (#${pr.n} merged)`;
        const ignored = checkout.ignored;
        const line = `remove ${path} and branch ${br} (#${pr.n} merged)` + ignoredNote(ignored);
        const remove = () => {
          if (pinned) {
            freePinned(path, br, tip);
            return "kept " + path + ": " + reason;
          }
          run("git", "-C", main, "worktree", "remove", "--", path);
          // The expected old value protects commits added after the checks.
          try {
            if (worktrees(main)[br]) throw Error("another checkout now uses it");
            run("git", "-C", main, "update-ref", "-d", "refs/heads/" + br, tip);
          } catch (error) { throw Error("checkout removed; branch retained: " + upkeepMessage(error)); }
          return line;
        };
        const applied = await plan.offer(key, path, [checkout.fingerprint, br, main, pinned, pr.n, pr.head],
          pinned ? "kept " + path + ": " + reason : "would " + line, async () => {
            const release = await claimCheckout(path);
            try {
              const users = checkoutUsers(readCheckoutUse(cfg, d.sid, path));
              const current = gitCleanupState(real(path));
              if (users.length) throw new StaleUpkeep(users.join(", ") + " still works in it");
              const theirs = madeHere(path) ? null : elsewhereText(elsewhereOf(path, otherEffortClaims(cfg), []));
              if (theirs) throw new StaleUpkeep(theirs);
              if (checkoutPolicyForCleanup(cfg, path) !== policy || worktrees(main)[br] !== path
                || current.fingerprint !== checkout.fingerprint || !group.some(p => within(path, current.head, p.head)))
                throw new StaleUpkeep("its identity, branch, uncommitted or ignored files changed");
              return remove();
            } finally { release(); }
          }, path);
        if (!applied) continue;
        if (pinned) got.kept.push({ path, reason });
        else got.removed.push({ path, branch: br, pr: pr.n, ...(ignored.length ? { ignored } : {}) });
      } catch (error) {
        const why = upkeepMessage(error);
        plan.keep(key, path, why);
        got.kept.push({ path, reason: why });
      }
    }
    let head = "";
    try {
      head = run("git", "-C", main, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")
        .trim().replace(/^origin\//, "");
    } catch { /* no default branch */ }
    if (!head || branch(main) !== head) {
      if (!dry && fetched) out.push(main + ": on " + (branch(main) || "no branch") + ", fetched only");
      continue;
    }
    if (skip.has(main) || !tops.has(canonicalCheckoutPath(main))) continue;
    const update = () => {
      // `git pull` does not accept --no-overwrite-ignore. The fetch above and this guarded merge perform its FF-only update.
      run("env", "-u", "REX_BLOCK", "git", "-C", main, "merge", "-q", "--ff-only", "--no-overwrite-ignore", "@{upstream}");
      return main + ": " + head + " is up to date";
    };
    const key = "pull:" + main;
    try {
      const snapshot = () => {
        const { blocks, queued } = readCheckoutUse(cfg, d.sid, main, gone);
        if (queued) throw new StaleUpkeep("an active queue launch uses this checkout");
        const why = mainUpdateRefusal(cfg, main, blocks.filter(b => !ownBlocks.has(b.id)));
        if (why) throw new StaleUpkeep(why);
        const files = gitCleanupState(realpathSync(main));
        if (files.dirty) throw new StaleUpkeep("it has uncommitted changes");
        return upkeepFingerprint([
          repoIdentity(), head, run("git", "-C", main, "rev-parse", "--symbolic-full-name", "@{upstream}").trim(),
          files.fingerprint, blocks.map(cleanupBlockIdentity),
        ]);
      };
      const confirmed = snapshot();
      await plan.offer(key, main, confirmed, "would update " + main + " (" + head + ")", async () => {
        if (!fetched) throw Error("fetch did not finish for this checkout");
        const release = await claimCheckout(main);
        try {
          if (snapshot() !== confirmed) throw new StaleUpkeep("its checkout identity, files, or active blocks changed");
          return update();
        } finally { release(); }
      }, main);
    } catch (error) { plan.keep(key, main, upkeepMessage(error)); }
  }
  // Forks merged back whose worktree stayed (a block still worked there): removed once nothing would be lost.
  await sweepPlannedForks(cfg, live, skip, got, plan, (path) => checkoutUsers(readCheckoutUse(cfg, d.sid, path)),
    (path) => checkoutPolicyForCleanup(cfg, path));
  for (const row of (d.checkouts ?? []) as Bag[]) {
    if (!row.orphan || row.missing || row.own || skip.has(row.path)) continue;
    const head = row.head ? row.head.slice(0, 9) : "unknown";
    const work = row.changes == null ? "uncommitted files unknown" : `${row.changes} uncommitted paths`;
    const path = "'" + String(row.path).replaceAll("'", "'\"'\"'") + "'";
    const reason = `orphan ${row.kind}, ${row.branch ? row.branch + " at " : ""}${head}, ${work}; keep or run rex-effort abandon ${path}`;
    plan.keep("orphan:" + row.path, row.path, reason);
    got.kept.push({ path: row.path, reason });
  }
  const ids = new Set(live.map((b) => b.id)),
    stale = Object.keys(st.spawned).filter((k) => !ids.has(k) && !skip.has(st.spawned[k].name)),
    // Holds of a block that is neither live nor a burst: an ad hoc holder that closed, or a killed service start.
    orphans = skip.has(GONE_HOLDS) ? [] : Object.keys(st.holds).filter((k) => !ids.has(k) && !st.spawned[k]);
  function forget(cur: Bag, id: string) {
    if (!cur.spawned[id]) return;
    cur.archived[id] ??= archiveEntry({ id }, cur);
    for (const key of ["spawned", "holds", "nudged", "transcripts"]) delete cur[key][id];
  }
  const change = (id: string, label: string, spawned: boolean) => {
    const snapshot = upkeepFingerprint([st.spawned[id], gone.has(id) ? null : st.holds[id], st.transcripts[id]]);
    return plan.offer((spawned ? "saved:" : "hold:") + id, label, snapshot, null, async () => {
      const current = readSession(cfg, d.sid);
      if (current.some(b => b.id === id)) throw new StaleUpkeep("its block is live");
      const service = id.startsWith("service:");
      const release = service ? await acquireLock(cfg.state + ".burst.lock", true) : null;
      if (service && !release) throw new StaleUpkeep("a service launch is still active");
      try {
        updateState(cfg, cur => {
          if (queueBlocks(cur, id)
            || upkeepFingerprint([cur.spawned[id], gone.has(id) ? null : cur.holds[id], cur.transcripts[id]]) !== snapshot)
            throw new StaleUpkeep("its saved records or claims changed");
          if (spawned) forget(cur, id);
          else delete cur.holds[id];
        });
      } finally { release?.(); }
      return null;
    }, spawned ? label : GONE_HOLDS);
  };
  const forgotten: string[] = [], freed: string[] = [];
  for (const id of stale)
    if (await change(id, st.spawned[id].name || id.slice(-8), true)) forgotten.push(id);
  for (const id of orphans)
    if (await change(id, id, false)) freed.push(id);
  got.forgotten = forgotten.map((block) => ({ block, name: st.spawned[block].name || block.slice(-8) }));
  if (forgotten.length)
    out.push(
      `${did}forget ${forgotten.length} finished burst${forgotten.length === 1 ? "" : "s"}: ${got.forgotten.map((s: Bag) => s.name).join(", ")}`,
    );
  if (freed.length)
    out.push(`${did}free the holds of ${freed.length} block${freed.length === 1 ? "" : "s"} that ${freed.length === 1 ? "is" : "are"} gone`);
  return out;
}

/** Colour only for a terminal that wants it: never into a pipe or a file, never with NO_COLOR set (no-color.org). */
export const wantsColor = (stream: { isTTY?: boolean }, env: NodeJS.ProcessEnv = process.env) => !!stream.isTTY && !env.NO_COLOR;

/** The plain-text board; `colored` adds terminal colour codes, so only a caller writing to a terminal passes it. */
/** A fixed-width column: cut with an ellipsis when too long, padded when short. Columns are joined with a space. */
const cell = (text: string, width: number) => (text.length > width ? text.slice(0, width - 1) + "…" : text.padEnd(width));

export function boardText(d: Bag, colored = false) {
  const status = statusOf(d);
  const color = (s: string, c: string) => (c && colored ? `\x1b[${c}m${s}\x1b[0m` : s);
  const title = (s: string, c: string) => "\n" + color("▌ " + s, "1;" + c);
  const out = [
    color(" " + d.session + " ", "1;97;45") + " " + color(new Date(d.at).toTimeString().slice(0, 8), "2"),
    title(`INBOX (${d.merge.length + d.asks.length})`, "93"),
  ];
  for (const p of d.merge) out.push("  " + color("MERGE  ", "1;32") + p.url + "  " + p.tickets.join(","));
  for (const b of d.asks)
    out.push(
      "  " + color("ASK    ", "1;33") + color(cell(b.name, 20), "1") + " " + b.question.slice(0, 100),
    );
  out.push(title("PROGRESS", "94"));
  for (const p of d.progress)
    out.push(
      `  ${cell(p.id, 10)} ${p.children.filter((c: Bag) => c.stage === "done").length}/${p.children.length}  ${p.title.slice(0, 60)}`,
    );
  out.push(title("BLOCKS", "96"));
  for (const b of d.agent_blocks) {
    const min = Math.floor((Date.now() - Date.parse(b.since)) / 60_000);
    const age = !Number.isFinite(min)
      ? "-"
      : min < 60
        ? min + "m"
        : min < 1440
          ? Math.floor(min / 60) + "h" + String(min % 60).padStart(2, "0")
          : Math.floor(min / 1440) + "d";
    const shown = status(b).replace("-", " ");
    out.push("  " + [color(cell(b.folder, 12), "2"), color(cell(b.name, 22), "1"),
      color(cell(shown, 10), shown === "working" ? "1;38;2;255;79;216" : ""),
      color(age.padStart(5), !Number.isFinite(min) || min < 15 ? "2" : min < 120 ? "33" : "31")].join(" "));
  }
  if (d.checkouts?.length) {
    out.push(title("CHECKOUTS", "92"));
    for (const line of mapLines(mapLanes([mapSource(d)]))) out.push("  " + line);
  }
  return out.join("\n");
}
const asJson = (v: unknown) => console.log(JSON.stringify(v));
/** A failed Rex inventory cannot establish that a recorded block has closed. */
export function archivedForDesktop(cfg: Bag) {
  const sid = effortSession(cfg, sessions())?.session_id;
  const ids = sid ? (api(sid, "session.list_blocks").blocks || []).map((b: Bag) => b.block_id) : [];
  return archived(cfg, new Set(ids));
}

export async function modelCommand(cmd: string, _args: string[], cfg: Bag, values: Bag): Promise<void> {
  const json = !!values.json,
    dry = !values.yes;
  if (cmd === "portfolio") {
    if (json) return asJson(await portfolio());
    for (const s of sessions()) {
      try {
        const counts: Record<string, number> = {};
        for (const b of api(s.session_id, "session.list_blocks").blocks || []) {
          let records: Bag[];
          try {
            records =
              JSON.parse(rex("block", "call", "-s", s.session_id, "-b", b.block_id, "program_status", "{}")).records ||
              [];
          } catch {
            continue;
          }
          if (!records.length) continue;
          const state = records.some((r) => r.state === "blocked") ? "blocked" : records[0].state || "";
          counts[state] = (counts[state] || 0) + 1;
        }
        console.log(
          s.label +
            ": " +
            Object.keys(counts)
              .sort()
              .map((k) => k + " " + counts[k])
              .join(" "),
        );
      } catch {
        /* a session may close while iterating */
      }
    }
    return;
  }
  if (cmd === "doctor") {
    const problems = doctor(cfg);
    if (json) return asJson({ problems });
    console.log(problems.join("\n") || cfg.session + ": nothing broken");
    if (problems.length) process.exitCode = 1;
    return;
  }
  if (cmd === "handoff") {
    const { requestLocalOperation } = await import("./operationClient.ts");
    const hosted = await requestLocalOperation(cfg, "handoff", { effort: cfg.name });
    if (json) return asJson(hosted?.result ?? await handoff(cfg));
    process.stdout.write(hosted && !hosted.result.final ? hosted.result.text : await handoffText(cfg));
    return;
  }
  if (cmd === "archived") {
    const list = archivedForDesktop(cfg);
    if (json) return asJson(list);
    for (const x of list)
      console.log(
        `${x.closed_at.slice(0, 16)} ${x.name.padEnd(22)} ${x.role.padEnd(12)} ${x.transcript || x.screen || "-"}`,
      );
    if (!list.length) console.log("nothing archived");
    return;
  }
  if (cmd === "archive" || cmd === "close" || cmd === "sweep" || cmd === "retire") {
    const action: UpkeepAction = cmd === "archive" ? "close" : cmd;
    const params = { effort: cfg.name, action, block: values.block, skip: values.skip };
    const { applyUpkeep, previewUpkeep, UPKEEP_TIMEOUT_MS } = await import("./upkeepOperation.ts");
    const previewing = dry && !(cmd === "retire" && values.block);
    const options = { timeoutMs: UPKEEP_TIMEOUT_MS + 2000 };
    const actor = process.env.REX_BLOCK || process.env.REX_EFFORT_BY || null;
    const useCallerEnvironment = action === "sweep" && hasCallerGitEnvironment();
    const hosted = useCallerEnvironment ? undefined : previewing
      ? await requestLocalOperation(cfg, "upkeep.preview", params, undefined, options)
      : await requestLocalOperation(cfg, "upkeep.apply", { ...params, actor }, undefined, options);
    const result = hosted?.result ?? (previewing ? await previewUpkeep(cfg, params) : await applyUpkeep(cfg, params));
    if (!previewing && "resources" in result && result.resources.some(item => "status" in item && item.status === "failed"))
      process.exitCode = 1;
    if (json) return asJson(result.lines);
    const suffix = previewing && (action === "close" || (action === "sweep" && result.lines.length))
      ? [`rex-effort ${action === "close" ? "archive" : action} --yes does it`] : [];
    console.log([...result.lines, ...suffix].join("\n") || "nothing to " + action);
    return;
  }
  if (cmd === "board") {
    if (json) return asJson(await board(cfg));
    const release = values.dry_run ? null : await holdEngine(cfg, "board");
    try {
      const d = await collect(cfg, { writeSignals: !!release });
      if (release) await autoAct(cfg, d, detachMemo(), true, startStandaloneQueueWhenReady);
      else if (!values.dry_run) await startDue(cfg, d.blocks, startStandaloneQueueWhenReady);
      console.log(boardText(d, wantsColor(process.stdout)));
    } finally {
      release?.();
    }
    return;
  }
  if (cmd === "checkouts") {
    const rows = await (await import("./checkoutOperations.ts")).listCheckouts(cfg);
    if (json) return asJson(rows);
    for (const line of checkoutLines(rows)) console.log(line);
    return;
  }
  const d = await collect(cfg);
  if (cmd === "inbox")
    return asJson(
      inbox(d).map((row) => ({
        id: row.kind === "merge" ? row.id : row.block,
        title: row.title,
        subtitle: row.kind === "merge" ? row.text : (row.verdict ? `${row.text} (${row.verdict.verdict} before: ${row.verdict.text || "-"})` : row.text).slice(0, 160),
      })),
    );
  if (cmd === "tickets") {
    const { ticketLines, ticketTable } = await import("./blockControl.ts");
    const rows = ticketTable(await ticketRows(d), d.blocks, values.parent);
    if (json) return asJson(rows);
    console.log(ticketLines(rows).join("\n") || (values.parent ? "no subtickets of " + values.parent : "no tickets"));
    return;
  }
  if (cmd === "blocks") {
    const asks = new Set(d.asks.map((b: Bag) => b.id)),
      done = new Set(d.done.map((b: Bag) => b.id));
    for (const b of d.blocks.filter((b: Bag) => b.role !== "cockpit")) {
      const p = b.prs[0],
        judged = verdictMark(b),
        mark = asks.has(b.id) ? "ASK" : done.has(b.id) && !judged ? "DONE" : judged || (b.unfinished ? "LEFT" : "-");
      const what = b.tickets.join(",") || b.task || "-",
        extra = [held(b), b.shared.length ? "shared" : ""].filter(Boolean).join(" ") || "-";
      const pr = p ? p.repo.split("/")[1] + "#" + p.n : "-";
      console.log(
        [
          b.name.padEnd(22),
          b.role.padEnd(12),
          (b.state || "-").padEnd(8),
          mark.padEnd(5),
          what.slice(0, 28).padEnd(28),
          pr.padEnd(14),
          extra.slice(0, 30).padEnd(30),
          (mark === "DONE" ? b.done : mark === "LEFT" ? b.unfinished : judged ? b.verdict.text || b.done || b.now : b.now).slice(0, 90),
        ].join(" "),
      );
    }
    return;
  }
  throw Error("unknown command " + cmd);
}
