// One status per block, for every view: the sidebar, the effort dashboard's Blocks table and counts, the checkout map,
// the right panel's Bursts tab and the handoff. Each view used to read Rex's state, the inbox and `unfinished` in its own
// order, so one burst could be "Unfinished" in one place and "done" in another. Pure: no DOM, no Node.
import type { Block, InboxItem, Verdict } from "./effort.ts";

/**
 * - needs-you: an open ask or merge decision for it is in the inbox.
 * - working: Rex says it is working.
 * - accepted: the orchestrator accepted its work, and nothing new has happened since.
 * - unfinished: it stopped with checks of its finish mode unmet.
 * - done: it reported done (Rex's state, or the owner's current completed report; older owners use the inbox).
 * - exited: its process ended.
 * - idle: anything else.
 */
export type BlockStatus = "needs-you" | "working" | "accepted" | "unfinished" | "done" | "exited" | "idle";

export type StatusBlock = Pick<Block, "id" | "state"> & Partial<Pick<Block, "unfinished" | "verdict" | "reported_done">>;

/** An acceptance that still stands: new work for the block (a send, its next DONE) makes it stale. */
export const accepted = (verdict: (Verdict & { stale_at?: string | null }) | null | undefined): boolean =>
  verdict?.verdict === "accepted" && !verdict.stale_at;

/** What the block's inbox items say about it: an actionable ask or merge decision, and a DONE report. */
export function inboxFlags(inbox: readonly InboxItem[] | null | undefined, id: string): { asks: boolean; reported: boolean } {
  let asks = false,
    reported = false;
  for (const i of inbox ?? []) {
    if (i.block !== id) continue;
    if (i.kind === "done") reported = true;
    // A merge decision whose readiness can't be refreshed still shows, but is not counted (notifications.logic).
    else if (i.confirmed_at === undefined) asks = true;
  }
  return { asks, reported };
}

/**
 * The block's status. The inbox is the only source of Needs you: Rex's "blocked" state becomes an ask in the engine
 * unless that question was answered, so a blocked block with no ask is not shown as needing you.
 */
export function blockStatus(b: StatusBlock, flags: { asks: boolean; reported?: boolean }): BlockStatus {
  if (flags.asks) return "needs-you";
  if (b.state === "working") return "working";
  if (accepted(b.verdict)) return "accepted";
  if (b.unfinished) return "unfinished";
  if (b.state === "done" || (b.reported_done ?? flags.reported)) return "done";
  if (b.state === "exited") return "exited";
  return "idle";
}

/** blockStatus with the flags read from an inbox. */
export const statusIn = (b: StatusBlock, inbox: readonly InboxItem[] | null | undefined): BlockStatus =>
  blockStatus(b, inboxFlags(inbox, b.id));

/** Nothing left running and nothing left to do: accepted, exited, or done with no open PR. */
export const settledStatus = (status: BlockStatus, b: { prs?: readonly { state: string }[] }): boolean =>
  status === "accepted" || status === "exited" || (status === "done" && !(b.prs ?? []).some((p) => p.state === "open"));

/** Finished work: what the Done count counts. */
export const doneStatus = (status: BlockStatus): boolean => status === "done" || status === "accepted";

/** A burst still live: what "Live bursts" counts. */
export const liveStatus = (status: BlockStatus): boolean => !doneStatus(status) && status !== "exited";

/** The label every view shows for a status; idle shows none. */
export const STATUS_LABEL: Record<BlockStatus, string> = {
  "needs-you": "Needs you",
  working: "Working",
  accepted: "Accepted",
  unfinished: "Unfinished",
  done: "Done",
  exited: "Exited",
  idle: "Idle",
};

/**
 * What a block row says it is doing, consistent with its status: what is left when Unfinished, and never Rex's
 * "waiting for approval" line for a block that is not waiting on you.
 */
export function statusLine(b: Pick<Block, "state" | "now" | "task"> & Partial<Pick<Block, "unfinished">>, status: BlockStatus): string {
  if (status === "unfinished" && b.unfinished) return `Unfinished: ${b.unfinished}`;
  if (b.state === "blocked" && status !== "needs-you") return b.task;
  return b.now || b.task;
}
