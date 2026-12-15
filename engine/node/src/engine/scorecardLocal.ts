import { configFiles, loadConfig, stateDir } from "./core.ts";
import { readCommandOutcomes } from "./commandMetrics.ts";
import { readWorkTiming, type WorkTimingSample } from "./workTiming.ts";
import { readWorkOutcomeEvidence } from "./workOutcomeEvidence.ts";
import { readDesktopBurstConfirmationMetrics } from "../adapters/burstConfirmationMetrics.ts";
import { readDesktopIncidents } from "../adapters/incidentStore.ts";
import { workRoundOutcomes, type LaunchEvidence, type WorkPrEvidence } from "../shared/workOutcomes.ts";
import { SCORECARD_DAY_MS, type ScorecardInput, type ScorecardObservation, type ScorecardWindow } from "./scorecard.ts";

type Unallocated = NonNullable<ScorecardInput["unallocated"]>;
type Coverage = NonNullable<ScorecardInput["coverage"]>;
type Launch = Extract<ScorecardObservation, { kind: "launch" }>;
type Pr = Extract<ScorecardObservation, { kind: "prConversion" }>;
type Recovery = Extract<ScorecardObservation, { kind: "recovery" }>;
type UiFailure = Extract<ScorecardObservation, { kind: "uiFailure" }>;
const unknownOrigin = { origin: "unknown", release: null } as const;
const desktop = { origin: "interactive" } as const;

function date(time: string | null | undefined): number | null {
  const value = time === undefined || time === null ? NaN : Date.parse(time);
  return Number.isFinite(value) ? value : null;
}

function atOrBefore(time: string | null | undefined, cutoff: number): boolean {
  const value = date(time);
  return value !== null && value <= cutoff;
}

/** Strip evidence that arrived after the cutoff rather than treating it as a fact the operator already knew. */
function evidenceThrough(launch: LaunchEvidence, asOf: number): LaunchEvidence {
  const rounds = launch.rounds.flatMap(round => {
    const verdict = atOrBefore(round.verdict?.at, asOf) ? round.verdict : undefined;
    const verification = atOrBefore(round.verification?.at, asOf) ? round.verification : undefined;
    const noPrAt = atOrBefore(round.noPrAt, asOf) ? round.noPrAt : undefined;
    const prs = round.prs?.flatMap((pr): WorkPrEvidence[] => {
      if (!atOrBefore(pr.attributedAt, asOf)) return [];
      if (atOrBefore(pr.observedAt, asOf)) return [pr];
      const receipt = atOrBefore(pr.acknowledged?.at, asOf) ? pr.acknowledged : undefined;
      return [{ ...pr, head: receipt?.head ?? null, state: null, observedAt: receipt?.at ?? pr.attributedAt, acknowledged: receipt }];
    });
    if (!verdict && !verification && !noPrAt && !prs?.length) return [];
    return [{ ...round, verdict, verification, noPrAt, prs }];
  });
  // An undated generation counter is not evidence that a round had already started.
  const active = atOrBefore(launch.currentRoundStartedAt, asOf) ? launch.currentRound : launch.initialRound;
  const currentRound = rounds.reduce((latest, round) => Math.max(latest, round.round), active ?? -1);
  if (currentRound >= 0 && !rounds.some(round => round.round === currentRound))
    return { ...launch, currentRound, rounds: [...rounds, { round: currentRound }] };
  return { ...launch, currentRound, rounds };
}

function outcomeRows(
  input: LaunchEvidence[], window: ScorecardWindow, observations: ScorecardObservation[], unallocated: Unallocated,
) {
  const missingDates = input.filter(launch => date(launch.launchedAt) === null).length;
  unallocated.completion = (unallocated.completion ?? 0) + missingDates;
  unallocated.prConversion = (unallocated.prConversion ?? 0) + missingDates;
  const dated = input.filter(launch => atOrBefore(launch.launchedAt, window.asOf)).map(launch => evidenceThrough(launch, window.asOf));
  const { rounds, launches24h } = workRoundOutcomes(dated, window.asOf, { includeUnobservedCurrent: false });
  const refsByLaunch = new Map<string, Set<string>>();
  const updateByLaunch = new Map<string, number>();
  for (const round of rounds) {
    const at = date(round.launchedAt)!;
    const observedAt = Math.max(at, date(round.observedAt) ?? at);
    const refs = refsByLaunch.get(round.launchId) ?? new Set<string>();
    for (const pr of round.pullRequests) refs.add(pr.id);
    refsByLaunch.set(round.launchId, refs);
    updateByLaunch.set(round.launchId, Math.max(updateByLaunch.get(round.launchId) ?? at, observedAt));
    observations.push({ ...unknownOrigin, kind: "completion", id: `${round.launchId}:${round.round}`,
      at, observedAt, outcome: round.verification });
  }
  for (const launch of launches24h) {
    const at = date(launch.launchedAt)!;
    const intent = launch.intent;
    const outcome: Pr["outcome"] = launch.status === "converted" ? "converted"
      : launch.status === "not_converted" ? "not-converted" : launch.status === "immature" ? "pending" : "unknown";
    observations.push({ ...unknownOrigin, kind: "prConversion", id: launch.launchId, at,
      observedAt: updateByLaunch.get(launch.launchId) ?? at, intent: intent === "local_only" ? "local-only" : intent,
      outcome, prIds: [...(refsByLaunch.get(launch.launchId) ?? [])] });
  }
}

function category(code: string): UiFailure["category"] | null {
  if (code === "ui.stale-view") return "unconfirmed-display";
  if (code === "ui.notification-failed") return "notification-failure";
  if (code === "ui.recovered") return null;
  if (code === "electron.renderer-hang") return "renderer-freeze";
  if (code.startsWith("electron.")) return "renderer-exit";
  if (code.startsWith("renderer.")) return "renderer-error";
  return "other";
}

/** Read bounded local producers. A missing source never becomes a zero-incident or success-rate denominator. */
export function readLocalScorecard(window: ScorecardWindow): ScorecardInput {
  const observations: ScorecardObservation[] = [];
  const workTiming: WorkTimingSample[] = [];
  const coverage: Coverage = {};
  const unallocated: Unallocated = {};
  const commands = readCommandOutcomes(window.from, window.to);
  observations.push(...commands.records);
  coverage.command = !commands.available ? "missing" : commands.incomplete ? "partial" : "complete";

  try {
    const confirmations = readDesktopBurstConfirmationMetrics(stateDir);
    if (confirmations.length) coverage.launch = "partial";
    for (const row of confirmations) {
      if (row.submittedAt > window.asOf) continue;
      const header = { ...desktop, id: row.id, at: row.submittedAt, observedAt: row.observedAt, release: row.build };
      if (row.observedAt > window.asOf) {
        // The desktop store retains the latest outcome. The submission itself was already known.
        observations.push({ ...header, observedAt: row.submittedAt, kind: "launch", outcome: "pending", phase: null, durationMs: null });
        continue;
      }
      const outcome: Launch["outcome"] = row.status === "confirmed" ? "observed" : row.status;
      observations.push({ ...header, kind: "launch", outcome, phase: row.phase, durationMs: row.elapsedMs });
      if (row.status !== "unconfirmed" && row.recoveredAt === null) continue;
      const recovery: Recovery = { ...header, kind: "recovery", outcome: row.recoveredAt === null ? "unresolved" : "recovered",
        durationMs: row.recoveredAt === null ? null : row.recoveredAt - row.submittedAt };
      observations.push(recovery);
      coverage.recovery = "partial";
    }
  } catch { coverage.launch = "missing"; }

  const incidents = readDesktopIncidents(stateDir);
  if (incidents) {
    coverage.uiFailure = "partial";
    unallocated.uiFailure = incidents.evictedGroups;
    for (const [index, incident] of incidents.incidents.entries()) {
      const failure = category(incident.code);
      if (!failure) continue;
      if (incident.count > incident.days.reduce((sum, day) => sum + day.count, 0)) unallocated.uiFailure++;
      for (const { day, count } of incident.days) {
        const at = day * SCORECARD_DAY_MS;
        if (at < window.from || at >= window.to || at > window.asOf) continue;
        if (at + SCORECARD_DAY_MS > window.asOf && incident.lastSeen > window.asOf) {
          // The current partial UTC day cannot be split at an arbitrary historical cutoff.
          unallocated.uiFailure++;
          continue;
        }
        observations.push({ ...desktop, kind: "uiFailure", id: `desktop-day:${index}:${day}`, at,
          observedAt: Math.min(at + SCORECARD_DAY_MS - 1, incident.lastSeen, window.asOf),
          release: incident.build === "unknown" ? null : incident.build, category: failure, count });
      }
    }
  }

  const states = new Set<string>();
  let files: string[];
  try { files = configFiles(); }
  catch { files = []; }
  for (const file of files) {
    let cfg: ReturnType<typeof loadConfig>;
    try { cfg = loadConfig(file); }
    catch { continue; }
    if (states.has(cfg.state)) continue;
    states.add(cfg.state);
    try {
      const timing = readWorkTiming(cfg, { from: window.from, to: Math.max(window.from, window.asOf) }, window.to);
      for (const sample of timing.samples) workTiming.push(sample);
      for (const [kind, rows] of [["ask", timing.asks.rows], ["queue", timing.queue.rows]] as const) {
        if (rows.length) coverage[kind] = "partial";
        for (const row of rows) observations.push({ ...unknownOrigin, kind, id: row.id, at: row.startedAt,
          observedAt: row.observedAt, outcome: row.outcome, durationMs: row.durationMs });
      }
    } catch { /* Preserve observations from readable efforts. */ }
    try {
      const launches = readWorkOutcomeEvidence(cfg);
      if (launches.length) coverage.completion = coverage.prConversion = "partial";
      outcomeRows(launches, window, observations, unallocated);
    } catch { /* A broken effort cannot hide facts from other efforts. */ }
  }
  return { observations, coverage, unallocated, workTiming, scope: "device" };
}
