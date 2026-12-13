// Accept and reject: the orchestrator's verdict on a block's work, recorded in state and the action log. The judgement
// is the orchestrator's; these commands only record it, deliver a rejection to the block, and let queued bursts start.
import {
  acquireLock,
  actions,
  advanceWork,
  findBlock,
  loadState,
  rawBlocks,
  record,
  sendText,
  sessionId,
  successor,
  updateState,
  workLockPath,
  workRound,
  type Bag,
} from "./core.ts";
import { fill, loadBurst } from "./burst.ts";
import { roles } from "./model.ts";
import { startStandaloneQueueWhenReady, type QueueScheduler } from "./queue.ts";
import type { ReviewCaller, VerdictExpectation } from "../shared/reviewActions.ts";
import { validateWorkExpectation, workCheckout } from "./workExpectation.ts";

export type VerdictKind = "accepted" | "rejected";
export interface Verdict {
  verdict: VerdictKind;
  text: string; // accept: an optional note; reject: what is missing
  at: string;
  round: number;
  stale_at?: string;
  done: string | null; // the DONE it judged (its signal time), when there was one
  by: string | null;
}

/** The latest DONE signal a block recorded, from the action log. */
export function lastDone(log: Bag[], id: string): Bag | null {
  return log.findLast((a) => a.action === "done" && a.by === id) ?? null;
}

/** Record a verdict in state. Accepting marks the block's DONE as seen, so it leaves the inbox; rejecting clears its
 * nudge count, so the engine nudges it again if it stops short. */
export function putVerdict(st: Bag, id: string, kind: VerdictKind, text: string, done: Bag | null, by: string | null, at = new Date().toISOString()): Verdict {
  st.verdicts ??= {};
  const v: Verdict = { verdict: kind, text, at, round: workRound(st, id).number, done: done?.at ?? null, by };
  st.verdicts[id] = v;
  if (kind === "accepted" && done?.at) st.done_seen[id] = done.at;
  if (kind === "rejected") delete st.nudged[id];
  return v;
}

/** What the block list shows for a verdict: ACC / REJ while it is the latest word, else nothing (a DONE after a
 * rejection is new work to judge). */
export function verdictMark(b: Bag): string {
  const v: Verdict | null = b.verdict ?? null;
  if (!v || v.stale_at) return "";
  if (b.signal?.action === "done" && Date.parse(b.signal.at) > Date.parse(v.at)) return "";
  return v.verdict === "accepted" ? "ACC" : "REJ";
}

/** A block the verdict can name: a live one, else one this effort started and recorded (it may be retired). */
function target(cfg: Bag, st: Bag, spec: string, live: boolean): Bag {
  let blocks: Bag[] = [];
  try {
    blocks = roles(cfg, rawBlocks(sessionId(cfg.session), cfg), st);
  } catch (e) {
    if (live) throw e;
  }
  const id = successor(st, spec);
  try {
    return findBlock(blocks.filter((b) => b.role !== "cockpit"), id);
  } catch (e) {
    if (live) throw e;
    const records = Object.entries<Bag>({ ...st.archived, ...st.spawned }).filter(
      ([k, r]) => k === id || r.name?.toLowerCase() === spec.toLowerCase(),
    );
    if (records.length !== 1) throw e;
    const [rid, r] = records[0]!;
    return { id: rid, name: r.name, role: r.role || "agent", app: "", cwd: r.dir ?? r.cwd, gone: true };
  }
}

export function localReviewCaller(): ReviewCaller {
  const callerBlock = process.env.REX_BLOCK;
  return { callerBlock, by: callerBlock || process.env.REX_EFFORT_BY };
}

export function verdictExpectation(cfg: Bag, cmd: "accept" | "reject", spec: string, text: string) {
  if (!cfg._path) throw Error(cfg.session + " is not a configured effort");
  if (cmd === "reject" && !text.trim()) throw Error('say what is missing: rex-effort reject BLOCK "what is missing"');
  const st = loadState(cfg);
  const b = target(cfg, st, spec, cmd === "reject");
  return {
    block: b.id as string,
    expectedRound: workRound(st, b.id).number,
    expectedCheckout: workCheckout(b.cwd || st.spawned[b.id]?.dir || st.archived[b.id]?.cwd),
  };
}

export async function verdictCommand(
  cfg: Bag, cmd: "accept" | "reject", spec: string, text: string,
  caller: ReviewCaller = localReviewCaller(), expected: VerdictExpectation = {},
  schedule: QueueScheduler = startStandaloneQueueWhenReady, signal?: AbortSignal,
) {
  if (!cfg._path) throw Error(cfg.session + " is not a configured effort");
  text = text.trim();
  if (cmd === "reject" && !text) throw Error('say what is missing: rex-effort reject BLOCK "what is missing"');
  const st = loadState(cfg);
  const b = target(cfg, st, spec, cmd === "reject");
  if (expected.expectedRound !== undefined && spec.startsWith("block:") && b.id !== spec)
    throw Error(b.name + " was replaced. Check the Board and try again.");
  const checkout = workCheckout(b.cwd || st.spawned[b.id]?.dir || st.archived[b.id]?.cwd);
  validateWorkExpectation(st, b, checkout, expected);
  const kind: VerdictKind = cmd === "accept" ? "accepted" : "rejected";
  const by = caller.callerBlock || caller.by || null;
  const release = (await acquireLock(workLockPath(cfg, b.id), false, signal))!;
  try {
    const current = loadState(cfg);
    const active = target(cfg, current, b.id, cmd === "reject");
    if (b.id !== active.id) throw Error(b.name + " was replaced. Check the Board and try again.");
    if (["orchestrator", "cockpit"].includes(active.role))
      throw Error(active.name + " is the " + active.role + ": only an agent block's work is accepted or rejected");
    if (caller.callerBlock && successor(current, caller.callerBlock) === active.id)
      throw Error("a block does not judge its own work: the orchestrator runs rex-effort " + cmd);
    const currentCheckout = workCheckout(active.cwd || current.spawned[active.id]?.dir || current.archived[active.id]?.cwd);
    const expectedRound = expected.expectedRound ?? workRound(st, b.id).number;
    validateWorkExpectation(current, active, currentCheckout, { expectedRound, expectedCheckout: checkout });
    const id = active.id as string;
    const recorded = updateState(cfg, (s) => {
      if (successor(s, id) !== id) throw Error(b.name + " was replaced. Check the Board and try again.");
      const round = workRound(s, id);
      if (round.number !== expectedRound) throw Error(b.name + " has new work. Review the current round first.");
      const done = round.number ? round.done ?? null : lastDone(actions(cfg, null), id);
      if (expected.expectedDone !== undefined && expected.expectedDone !== done?.at)
        throw Error(b.name + "'s report changed. Review the current report first.");
      const previous = s.verdicts?.[id] as Verdict | undefined;
      if (previous && previous.round === round.number && !previous.stale_at) {
        // Identical acceptance can still ask the engine to look at the queue.
        if (kind === "accepted" && previous.verdict === kind && previous.text === text) return null;
        throw Error(b.name + " already has a verdict for this work round.");
      }
      if (kind === "rejected" && previous?.verdict === "rejected" && previous.round === round.number - 1)
        throw Error(b.name + " already has a rejection. Review its next work before rejecting again.");
      const verdict = putVerdict(s, id, kind, text, done, by);
      if (cmd === "reject") advanceWork(s, id, verdict.at);
      return verdict;
    });
    if (recorded) {
      if (cmd === "reject") {
        const texts = loadBurst(cfg).texts;
        sendText(id, fill(texts.rejected, { name: active.name, missing: text, done: cfg.done_marker }), active.app);
      }
      record(cfg, cmd, { block: id, name: active.name, text, by, ...(recorded.done ? { done: recorded.done } : {}) });
    }
  } finally {
    release();
  }
  const started = cmd === "accept" ? await schedule(cfg) : [];
  return kind + " " + b.name + (text ? ": " + text : "") + (cmd === "reject" ? " (sent to the block)" : "") +
    (started.length ? "; starting " + started.join(", ") : "");
}
