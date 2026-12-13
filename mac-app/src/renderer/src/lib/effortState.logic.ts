// One state for an effort, the same in the sidebar, the project dashboard and the effort's page. Pure.
import type { EffortSummary } from "../../../../../engine/node/src/shared/effort.ts";

/** live: its Rex session exists. archived: `archive` ended it. gone: its session is gone but it was never archived. */
export type EffortState = "live" | "gone" | "archived";

export const effortState = (e: Pick<EffortSummary, "live" | "archived">): EffortState =>
  e.archived ? "archived" : e.live ? "live" : "gone";

/** What every view calls each state. */
export const EFFORT_STATE_LABEL: Record<EffortState, string> = { live: "Live", gone: "Session gone", archived: "Archived" };

/** Why a gone effort is gone, in words: its problem when doctor says one, else the plain fact. */
export function goneReason(e: Pick<EffortSummary, "session" | "problems">): string {
  const said = e.problems.find((p) => p.includes("no Rex session")) ?? e.problems[0];
  return said ? `Session gone: ${said}` : `Session gone: no Rex session named '${e.session}' is running.`;
}

/** An effort that counts as active: live and not archived. A gone effort is not active. */
export const activeEffort = (e: Pick<EffortSummary, "live" | "archived">): boolean => effortState(e) === "live";

/** The sidebar's line for an effort with no blocks to list: its state, and whether any chats were recorded. */
export function emptyEffortLine(e: Pick<EffortSummary, "live" | "archived">, chats: readonly unknown[] | null | undefined): string {
  const state = effortState(e);
  if (state === "live") return "No blocks";
  return chats ? `${EFFORT_STATE_LABEL[state]} · no chats were recorded` : EFFORT_STATE_LABEL[state];
}
