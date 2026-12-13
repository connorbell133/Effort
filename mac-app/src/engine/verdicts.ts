// Accept and reject: the orchestrator's verdict on a block's work, recorded in state and the action log. The judgement
// is the orchestrator's; these commands only record it, deliver a rejection to the block, and let queued bursts start.
import {
  actions,
  engineOf,
  findBlock,
  loadState,
  rawBlocks,
  record,
  sendText,
  sessionId,
  staleAcceptance,
  successor,
  updateState,
  withLock,
  workLockPath,
  workRound,
  type Bag,
} from "./core.ts";
import { fill, loadBurst } from "./burst.ts";
import { roles } from "./model.ts";
import { startStandaloneQueueWhenReady } from "./queue.ts";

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
    return { id: rid, name: r.name, role: r.role || "agent", app: "", gone: true };
  }
}

export async function verdictCommand(cfg: Bag, cmd: "accept" | "reject", spec: string, text: string) {
  if (!cfg._path) throw Error(cfg.session + " is not a configured effort");
  text = text.trim();
  if (cmd === "reject" && !text) throw Error('say what is missing: rex-effort reject BLOCK "what is missing"');
  const st = loadState(cfg);
  const b = target(cfg, st, spec, cmd === "reject");
  if (["orchestrator", "cockpit"].includes(b.role)) throw Error(b.name + " is the " + b.role + ": only an agent block's work is accepted or rejected");
  const me = process.env.REX_BLOCK ? successor(st, process.env.REX_BLOCK) : "";
  if (me && me === b.id) throw Error("a block does not judge its own work: the orchestrator runs rex-effort " + cmd);
  const kind: VerdictKind = cmd === "accept" ? "accepted" : "rejected";
  const by = process.env.REX_BLOCK || process.env.REX_EFFORT_BY || null;
  withLock(workLockPath(cfg, b.id), () => {
    const current = loadState(cfg);
    const id = successor(current, b.id);
    if (id !== b.id && cmd === "reject") throw Error(b.name + " was replaced. Check the Board and try again.");
    const round = workRound(current, id);
    if (round.number !== workRound(st, b.id).number) throw Error(b.name + " has new work. Review the current round first.");
    const done = round.number ? round.done ?? null : lastDone(actions(cfg, null), id);
    updateState(cfg, (s) => putVerdict(s, id, kind, text, done, by));
    if (cmd === "reject") {
      staleAcceptance(cfg, id);
      const texts = loadBurst(cfg).texts;
      sendText(b.id, fill(texts.rejected, { name: b.name, missing: text, done: cfg.done_marker }), b.app);
    }
    record(cfg, cmd, { block: id, name: b.name, text, ...(done?.at ? { done: done.at } : {}) });
  });
  // The engine starts what was queued after this block; with nothing acting for the effort, start it from here.
  const started = cmd === "accept" && !engineOf(cfg) ? await startStandaloneQueueWhenReady(cfg) : [];
  return kind + " " + b.name + (text ? ": " + text : "") + (cmd === "reject" ? " (sent to the block)" : "") +
    (started.length ? "; starting " + started.join(", ") : "");
}
