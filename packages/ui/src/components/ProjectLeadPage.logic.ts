import type { LeadFailure } from "../shared/leadRecovery";

/** How often the page checks a Team Lead that Rex is still starting, and for how long before it shows the failure. */
export const leadStartPolling = { interval: 1500, limit: 120_000 };

/** The delay before the next check of a starting Team Lead, or null when the failure needs the person. */
export function nextLeadStartCheck(failure: LeadFailure, waitingSince: number | null, now: number) {
  if (failure.code !== "lead_starting") return null;
  if (waitingSince !== null && now - waitingSince >= leadStartPolling.limit) return null;
  return leadStartPolling.interval;
}
