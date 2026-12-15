import { readLeadFailure, type LeadFailure } from "../shared/leadRecovery.ts";

/** How often the page checks a Team Lead that Rex is still starting, and for how long before it shows the failure. */
export const leadStartPolling = { interval: 1500, limit: 120_000 };

/** The delay before the next check of a starting Team Lead, or null when the failure needs the person. */
export function nextLeadStartCheck(failure: LeadFailure, waitingSince: number | null, now: number) {
  if (failure.code !== "lead_starting") return null;
  if (waitingSince !== null && now - waitingSince >= leadStartPolling.limit) return null;
  return leadStartPolling.interval;
}

/**
 * The failure the Team Lead page shows. A bridge that lacks an operation (lib/bridge.ts UnsupportedBridgeMethod) is
 * named, so the page says what this client cannot do instead of the generic failure.
 */
export function leadPageFailure(error: unknown): LeadFailure {
  const method = error instanceof Error && error.name === "UnsupportedBridgeMethod" ? (error as { method?: unknown }).method : undefined;
  if (typeof method === "string") return {
    code: "unknown",
    message: `Team Lead can't open in this client: the host's bridge does not offer ${method}. Open the project in the Effort desktop app, or update Effort on the host.`,
  };
  return readLeadFailure(error);
}
