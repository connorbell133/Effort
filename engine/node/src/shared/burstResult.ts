import type { BurstCreateResult } from "./effort.ts";

/** A short summary used by the CLI and the burst dialog. */
export function burstResultLine(result: BurstCreateResult): string {
  if (result.phase === "started") return result.label;
  return result.phase === "starting"
    ? "starting " + result.name + ": " + result.afterName + " is already accepted"
    : "queued " + result.name + " after " + result.afterName + ": it starts in its checkout once rex-effort accept " + result.afterName;
}
