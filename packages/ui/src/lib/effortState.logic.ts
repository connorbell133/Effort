// One state for an effort, the same in the sidebar, the project dashboard and the effort's page. Pure.
import type { EffortSummary } from "../shared/effort.ts";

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

/**
 * What a listed row is: "effort" (it has an effort config) or "session" (a plain Rex session Effort doesn't manage), from
 * the engine's one answer on the portfolio row (`effort`). null while the row is not known, so a view offers neither the
 * effort actions nor Make this an effort until it is. Every view asks this, never `effort` itself.
 */
export type SessionKind = "effort" | "session";
export const sessionKind = (row: Pick<EffortSummary, "effort"> | null | undefined): SessionKind | null =>
  row ? (row.effort ? "effort" : "session") : null;
/** An effort: listed, with an effort config. */
export const isEffort = (row: Pick<EffortSummary, "effort"> | null | undefined): boolean => sessionKind(row) === "effort";
/** A plain Rex session: listed, and not an effort. */
export const plainSession = (row: Pick<EffortSummary, "effort"> | null | undefined): boolean => sessionKind(row) === "session";

/** Why a plain Rex session's blocks have no effort around them: `init` (Make this an effort) adopts it. */
export const UNMANAGED_SESSION_NOTE = "Not an effort: Effort doesn't manage this Rex session.";

/**
 * The header over a block page with no block to show: the session it was opened in, and a note when that session is
 * not an effort. "No active effort" only while the session isn't listed at all.
 */
export function blockPageHeader(listed: Pick<EffortSummary, "session" | "effort"> | null | undefined): { title: string; note: string | null } {
  if (!listed) return { title: "No active effort", note: null };
  return { title: listed.session, note: plainSession(listed) ? UNMANAGED_SESSION_NOTE : null };
}
