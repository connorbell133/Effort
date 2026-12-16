import type { EffortSummary } from "../shared/effort.ts";

export interface OwnerQuestion {
  host: string;
  effort: string;
  /** The block the page shows, once known. */
  requested: string | null;
  /** The project already known from the portfolio, the Board or a recovery selection. */
  listedOwner: string | false | null | undefined;
  /** The portfolio's rows; null until it first answers. */
  portfolio: readonly Pick<EffortSummary, "name" | "host" | "isProjectLead">[] | null;
  /** The portfolio could not be read, so it cannot say what the session is. */
  portfolioFailed: boolean;
  /** This bridge offers inspectProject. */
  supported: boolean;
}

/**
 * Whether a chat page asks the engine which project owns its effort. Only a dedicated Team Lead owns one, and only the
 * portfolio says which sessions are leads, so the question waits for the portfolio: asked before it answers, every
 * cold link into a plain Rex session asked about a project it cannot have (EFT-276). A lead's own page does not wait on
 * this: the Board names its project (`leadProject`) and the portfolio does too.
 */
export function inspectsOwner(q: OwnerQuestion): boolean {
  if (!q.supported || q.host !== "local" || !q.requested || q.listedOwner) return false;
  if (q.portfolio === null) return q.portfolioFailed;
  const listed = q.portfolio.find((e) => e.name === q.effort && e.host === q.host);
  return !listed || !!listed.isProjectLead;
}
