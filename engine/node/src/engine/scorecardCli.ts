import { readFileSync } from "node:fs";
import type { Bag } from "./core.ts";
import { buildScorecard, parseScorecardInput, scorecardText, scorecardWindow } from "./scorecard.ts";

export async function scorecardCommand(args: Bag, effort: string) {
  if (effort) throw Error("The scorecard covers this device's local observations. Use --release to filter a release.");
  if (args.posthog && (args.input !== undefined || args.release !== undefined))
    throw Error("PostHog publication requires a device-wide scorecard. Use --input and --release for local reports.");
  const asOf = args.as_of === undefined ? Date.now() : Date.parse(args.as_of);
  if (args.as_of !== undefined && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(args.as_of)
    || !Number.isFinite(asOf) || new Date(asOf).toISOString().slice(0, 19) !== args.as_of.slice(0, 19)))
    throw Error("Use an ISO UTC timestamp for --as-of.");
  const window = scorecardWindow(args.week, args.release, asOf);
  const serialized = args.input === undefined ? undefined : readFileSync(args.input === "-" ? 0 : args.input, "utf8");
  let raw: unknown;
  if (serialized !== undefined) {
    try { raw = JSON.parse(serialized); }
    catch { throw Error("The scorecard input is not valid JSON."); }
  }
  const input = serialized === undefined
    ? (await import("./scorecardLocal.ts")).readLocalScorecard(window)
    : parseScorecardInput(raw);
  const report = buildScorecard(input, window);
  if (args.posthog) await (await import("./scorecardPosthog.ts")).publishPostHogScorecard(report);
  console.log(args.json ? JSON.stringify(report) : scorecardText(report));
}
