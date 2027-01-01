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
  deliverText,
  effortSessionId,
  successor,
  updateState,
  workLockPath,
  workRound,
  type Bag,
} from "./core.ts";
import { fill, loadBurst } from "./burst.ts";
import { roles } from "./model.ts";
import { startStandaloneQueueWhenReady, type QueueScheduler } from "./queue.ts";
import type { ReviewCaller, ReviewSelection, VerdictExpectation } from "../shared/reviewActions.ts";
import { refused, validateWorkExpectation, workCheckout } from "./workExpectation.ts";
import { rememberWorkVerdict } from "./workOutcomeEvidence.ts";

export type VerdictKind = "accepted" | "rejected";
export interface Verdict {
  verdict: VerdictKind;
  text: string; // accept: an optional note; reject: what is missing
  at: string;
  round: number;
  stale_at?: string;
  done: string | null; // the DONE it judged (its signal time), when there was one
  by: string | null;
  delivery?: "sending" | "not_sent" | "unknown" | "sent";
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
  rememberWorkVerdict(st, id, v);
  if (kind === "accepted" && done?.at) st.done_seen[id] = done.at;
  if (kind === "rejected") delete st.nudged[id];
  return v;
}

/** What the block list shows for a verdict: ACC / REJ while it is the latest word, else nothing (a DONE after a
 * rejection is new work to judge). */
export function verdictMark(b: Bag): "" | "ACC" | "REJ" {
  const v: Verdict | null = b.verdict ?? null;
  if (!v || v.stale_at) return "";
  if (b.signal?.action === "done" && Date.parse(b.signal.at) > Date.parse(v.at)) return "";
  return v.verdict === "accepted" ? "ACC" : "REJ";
}

/** A block the verdict can name: a live one, else one this effort started and recorded (it may be retired). */
function target(cfg: Bag, st: Bag, spec: string, live: boolean): Bag {
  let blocks: Bag[] = [];
  try {
    blocks = roles(cfg, rawBlocks(effortSessionId(cfg), cfg), st);
  } catch (e) {
    if (live) throw e;
  }
  const id = successor(st, spec);
  try {
    return findBlock(blocks.filter((b) => b.role !== "cockpit"), id);
  } catch (e) {
    if (live) throw refused((e as Error).message);
    const records = Object.entries<Bag>({ ...st.archived, ...st.spawned }).filter(
      ([k, r]) => k === id || r.name?.toLowerCase() === spec.toLowerCase(),
    );
    if (records.length !== 1) throw refused((e as Error).message);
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
  const { block, expectedRound, expectedCheckout } = selectVerdict(cfg, cmd, spec, text);
  return { block, expectedRound, expectedCheckout };
}

export function selectVerdict(cfg: Bag, cmd: "accept" | "reject", spec: string, text: string): ReviewSelection {
  if (!cfg._path) throw Error(cfg.session + " is not a configured effort");
  const st = loadState(cfg);
  const b = target(cfg, st, spec, cmd === "reject");
  const round = workRound(st, b.id);
  const done = round.number ? round.done : lastDone(actions(cfg, null), b.id);
  const retry = retryableRejection(st, b.id, cmd === "reject" ? "rejected" : "accepted", text.trim(), {});
  return {
    block: b.id as string,
    expectedRound: round.number,
    expectedDone: retry ? retry.done : done?.at ?? null,
    expectedAvailability: b.gone ? "recorded" : "live",
    expectedCheckout: workCheckout(b.cwd || st.spawned[b.id]?.dir || st.archived[b.id]?.cwd),
  };
}

function retryableRejection(st: Bag, id: string, kind: VerdictKind, text: string, expected: VerdictExpectation) {
  const previous = st.verdicts?.[id] as Verdict | undefined;
  const round = workRound(st, id).number;
  return kind === "rejected" && previous?.verdict === kind && previous.text === text && previous.delivery === "not_sent"
    && round === previous.round + 1 && (expected.expectedDone === undefined || expected.expectedDone === previous.done) ? previous : null;
}

function setDelivery(cfg: Bag, id: string, verdict: Verdict, delivery: Verdict["delivery"]) {
  updateState(cfg, st => {
    const current = st.verdicts[successor(st, id)] as Verdict | undefined;
    if (current?.verdict === "rejected" && current.at === verdict.at && current.round === verdict.round
      && current.delivery === "sending") current.delivery = delivery;
  });
}

function sendRejection(cfg: Bag, b: Bag, verdict: Verdict, message: string, signal?: AbortSignal) {
  let attempted = false;
  let typed = false;
  try {
    signal?.throwIfAborted();
    attempted = true;
    deliverText(cfg, b.id, message, b.app, { kind: "effort", purpose: "review" }, () => { typed = true; });
  } catch (error) {
    const failure = error as NodeJS.ErrnoException;
    const beforeDelivery = !attempted || (!typed && failure?.syscall === "spawnSync rex"
      && ["ENOENT", "EACCES", "ENOTDIR"].includes(failure.code ?? ""));
    setDelivery(cfg, b.id, verdict, beforeDelivery ? "not_sent" : "unknown");
    throw Error(beforeDelivery
      ? "The rejection was recorded but never sent. Retry the same rejection after Rex is available."
      : "Rex did not confirm the rejection. Check the block before sending further instructions.", { cause: error });
  }
  setDelivery(cfg, b.id, verdict, "sent");
}

export async function verdictCommand(
  cfg: Bag, cmd: "accept" | "reject", spec: string, text: string,
  caller: ReviewCaller = localReviewCaller(), expected: VerdictExpectation = {},
  schedule: QueueScheduler = startStandaloneQueueWhenReady, signal?: AbortSignal,
) {
  if (!cfg._path) throw refused(cfg.session + " is not a configured effort");
  text = text.trim();
  if (cmd === "reject" && !text) throw refused('say what is missing: rex-effort reject BLOCK "what is missing"');
  const st = loadState(cfg);
  const b = target(cfg, st, spec, cmd === "reject");
  if (expected.expectedRound !== undefined && spec.startsWith("block:") && b.id !== spec)
    throw refused(b.name + " was replaced. Check the Board and try again.");
  const checkout = workCheckout(b.cwd || st.spawned[b.id]?.dir || st.archived[b.id]?.cwd);
  const kind: VerdictKind = cmd === "accept" ? "accepted" : "rejected";
  const observedRound = workRound(st, b.id).number;
  const retrying = retryableRejection(st, b.id, kind, text, expected);
  validateWorkExpectation(st, b, checkout, {
    ...expected,
    expectedRound: retrying && expected.expectedRound === retrying.round ? observedRound : expected.expectedRound,
  });
  const by = caller.callerBlock || caller.by || null;
  const release = (await acquireLock(workLockPath(cfg, b.id), false, signal))!;
  try {
    const current = loadState(cfg);
    const active = target(cfg, current, b.id, cmd === "reject");
    if (b.id !== active.id) throw refused(b.name + " was replaced. Check the Board and try again.");
    if (expected.expectedAvailability && expected.expectedAvailability !== (active.gone ? "recorded" : "live"))
      throw refused(active.name + "'s availability changed. Check the Board and try again.");
    if (["orchestrator", "cockpit"].includes(active.role))
      throw refused(active.name + " is the " + active.role + ": only an agent block's work is accepted or rejected");
    if (caller.callerBlock && successor(current, caller.callerBlock) === active.id)
      throw refused("a block does not judge its own work: the orchestrator runs rex-effort " + cmd);
    const currentCheckout = workCheckout(active.cwd || current.spawned[active.id]?.dir || current.archived[active.id]?.cwd);
    validateWorkExpectation(current, active, currentCheckout, { expectedRound: observedRound, expectedCheckout: checkout });
    const id = active.id as string;
    const message = cmd === "reject"
      ? fill(loadBurst(cfg).texts.rejected, { name: active.name, missing: text, done: cfg.done_marker }) : undefined;
    signal?.throwIfAborted();
    const recorded = updateState(cfg, (s) => {
      if (successor(s, id) !== id) throw refused(b.name + " was replaced. Check the Board and try again.");
      const round = workRound(s, id);
      if (round.number !== observedRound) throw refused(b.name + " has new work. Review the current round first.");
      const retry = retryableRejection(s, id, kind, text, expected);
      if (retry) {
        retry.delivery = "sending";
        return retry;
      }
      const done = round.number ? round.done ?? null : lastDone(actions(cfg, null), id);
      if (expected.expectedDone !== undefined && expected.expectedDone !== (done?.at ?? null))
        throw refused(b.name + "'s report changed. Review the current report first.");
      const previous = s.verdicts?.[id] as Verdict | undefined;
      if (previous && previous.round === round.number && !previous.stale_at) {
        // Identical acceptance can still ask the engine to look at the queue.
        if (kind === "accepted" && previous.verdict === kind && previous.text === text) return null;
        throw refused(b.name + " already has a verdict for this work round.");
      }
      if (kind === "rejected" && previous?.verdict === "rejected" && previous.round === round.number - 1) {
        if (previous.delivery === "unknown" || previous.delivery === "sending")
          throw refused("Rex did not confirm the previous rejection. Check the block before sending further instructions.");
        throw refused(b.name + " already has a rejection. Review its next work before rejecting again.");
      }
      const verdict = putVerdict(s, id, kind, text, done, by);
      if (cmd === "reject") {
        verdict.delivery = "sending";
        advanceWork(s, id, verdict.at);
      }
      return verdict;
    });
    if (recorded) {
      if (message !== undefined) sendRejection(cfg, active, recorded, message, signal);
      record(cfg, cmd, { block: id, name: active.name, text, by: recorded.by, ...(recorded.done ? { done: recorded.done } : {}) });
    }
  } finally {
    release();
  }
  const started = cmd === "accept" ? await schedule(cfg) : [];
  return kind + " " + b.name + (text ? ": " + text : "") + (cmd === "reject" ? " (sent to the block)" : "") +
    (started.length ? "; starting " + started.join(", ") : "");
}
