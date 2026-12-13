// Weekly aggregates over durable product observations. A trace is diagnostic evidence, never a product subject.
import commands from "./commands.json" with { type: "json" };
import type { WorkTimingSample } from "./workTiming.ts";
export const SCORECARD_DAY_MS = 86_400_000;
const weekMs = 7 * SCORECARD_DAY_MS;
const kinds = ["launch", "ask", "queue", "completion", "prConversion", "recovery", "uiFailure", "command"] as const;
const origins = ["interactive", "automation", "unknown"] as const;
export type ScorecardKind = (typeof kinds)[number];
export type ScorecardOrigin = (typeof origins)[number];
export type ScorecardCoverage = "complete" | "partial" | "missing";

type Header = {
  id: string;
  at: number;
  observedAt: number;
  release: string | null;
  origin: ScorecardOrigin;
};
type TimingOutcome = "observed" | "pending" | "unknown" | "excluded" | "unconfirmed";
type Timing = { outcome: TimingOutcome; durationMs: number | null };
export type CommandOutcome = Header & {
  kind: "command";
  command: string;
  outcome: "succeeded" | "failed" | "denied" | "cancelled" | "uncertain" | "unknown";
};

export type ScorecardObservation = Header & (
  | ({ kind: "launch"; phase: "started" | "queued" | null } & Timing)
  | ({ kind: "ask" } & Timing)
  | ({ kind: "queue" } & Timing)
  | { kind: "completion"; outcome: "verified" | "accepted" | "rejected" | "pending" | "unknown" }
  | { kind: "prConversion"; intent: "pr" | "local-only" | "unknown"; outcome: "converted" | "not-converted" | "pending" | "unknown"; prIds: string[] }
  | { kind: "recovery"; outcome: "recovered" | "unresolved" | "pending" | "unknown"; durationMs: number | null }
  | { kind: "uiFailure"; category: "renderer-error" | "renderer-exit" | "renderer-freeze" | "notification-failure" | "unconfirmed-display" | "other"; count: number }
) | CommandOutcome;

export interface ScorecardInput {
  observations: ScorecardObservation[];
  coverage?: Partial<Record<ScorecardKind, ScorecardCoverage>>;
  sampledRowsExcluded?: number;
  /** Local interval samples clipped to this week's reporting window. These have no release labels. */
  workTiming?: WorkTimingSample[];
  /** Observations whose date or retention loss prevents assigning them to this week's cohort. */
  unallocated?: Partial<Record<ScorecardKind, number>>;
  scope?: "device" | "input";
}

export interface ScorecardWindow {
  from: number;
  to: number;
  asOf: number;
  release?: string;
}

const validTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
const validId = (value: unknown) => typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0");
const validRelease = (value: unknown): value is string => typeof value === "string" && /^[a-z\d][a-z\d._+-]{0,63}$/i.test(value);
const validDuration = (value: unknown) => value === null || (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 8.64e15);
const oneOf = (value: unknown, options: readonly string[]) => typeof value === "string" && options.includes(value);
const object = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const timingOutcomes = ["observed", "pending", "unknown", "excluded", "unconfirmed"] as const;
const completionOutcomes = ["verified", "accepted", "rejected", "pending", "unknown"] as const;
const recoveryOutcomes = ["recovered", "unresolved", "pending", "unknown"] as const;
const uiCategories = ["renderer-error", "renderer-exit", "renderer-freeze", "notification-failure", "unconfirmed-display", "other"] as const;
const commandOutcomes = ["succeeded", "failed", "denied", "cancelled", "uncertain", "unknown"] as const;

function validObservation(value: unknown): value is ScorecardObservation {
  if (!object(value) || !validId(value.id) || !validTime(value.at) || !validTime(value.observedAt)
    || value.observedAt < value.at || !oneOf(value.origin, origins)
    || (value.release !== null && !validRelease(value.release))) return false;
  switch (value.kind) {
    case "launch":
      if (value.phase !== null && !oneOf(value.phase, ["started", "queued"])) return false;
      return oneOf(value.outcome, timingOutcomes) && validDuration(value.durationMs);
    case "ask":
    case "queue":
      return oneOf(value.outcome, timingOutcomes) && validDuration(value.durationMs);
    case "completion":
      return oneOf(value.outcome, completionOutcomes);
    case "prConversion":
      return oneOf(value.intent, ["pr", "local-only", "unknown"]) && oneOf(value.outcome, ["converted", "not-converted", "pending", "unknown"])
        && Array.isArray(value.prIds) && value.prIds.length <= 256 && value.prIds.every(validId);
    case "recovery":
      return oneOf(value.outcome, recoveryOutcomes) && validDuration(value.durationMs);
    case "uiFailure":
      return oneOf(value.category, uiCategories) && typeof value.count === "number" && Number.isSafeInteger(value.count) && value.count > 0;
    case "command":
      return typeof value.command === "string" && Object.hasOwn(commands, value.command) && oneOf(value.outcome, commandOutcomes);
    default:
      return false;
  }
}

function selectObservation(row: ScorecardObservation): ScorecardObservation {
  const { id, at, observedAt, release, origin } = row;
  const header = { id, at, observedAt, release, origin };
  switch (row.kind) {
    case "launch": return { ...header, kind: row.kind, phase: row.phase, outcome: row.outcome, durationMs: row.durationMs };
    case "ask":
    case "queue": return { ...header, kind: row.kind, outcome: row.outcome, durationMs: row.durationMs };
    case "completion": return { ...header, kind: row.kind, outcome: row.outcome };
    case "prConversion": return { ...header, kind: row.kind, intent: row.intent, outcome: row.outcome, prIds: row.prIds };
    case "recovery": return { ...header, kind: row.kind, outcome: row.outcome, durationMs: row.durationMs };
    case "uiFailure": return { ...header, kind: row.kind, category: row.category, count: row.count };
    case "command": return { ...header, kind: row.kind, command: row.command, outcome: row.outcome };
  }
}

/** Offline interchange is explicit about provenance. Malformed durable inputs cannot silently reduce a denominator. */
export function parseScorecardInput(data: unknown): ScorecardInput {
  if (!object(data) || data.version !== 1 || !Array.isArray(data.observations))
    throw Error("The scorecard input must be a version 1 observation file.");
  const observations: ScorecardObservation[] = [];
  let sampledRowsExcluded = 0;
  for (const [index, row] of data.observations.entries()) {
    if (object(row) && row.evidence === "sampled-trace") {
      sampledRowsExcluded++;
      continue;
    }
    if (!object(row) || row.evidence !== "durable" || !validObservation(row))
      throw Error("Invalid durable scorecard observation at row " + (index + 1) + ".");
    observations.push(selectObservation(row));
  }
  const coverage: ScorecardInput["coverage"] = {};
  if (data.coverage !== undefined) {
    if (!object(data.coverage)) throw Error("Invalid scorecard coverage.");
    for (const kind of kinds) {
      const value = data.coverage[kind];
      if (value === undefined) continue;
      if (value !== "complete" && value !== "partial" && value !== "missing") throw Error("Invalid scorecard source coverage.");
      coverage[kind] = value;
    }
  }
  const unallocated: ScorecardInput["unallocated"] = {};
  if (data.unallocated !== undefined) {
    if (!object(data.unallocated)) throw Error("Invalid unallocated scorecard counts.");
    for (const kind of kinds) {
      const count = data.unallocated[kind];
      if (count === undefined) continue;
      if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0)
        throw Error("Invalid unallocated scorecard count.");
      unallocated[kind] = count;
    }
  }
  return { observations, coverage, unallocated, sampledRowsExcluded, scope: "input" };
}

export function scorecardWindow(week?: string, release?: string, asOf = Date.now()): ScorecardWindow {
  if (!validTime(asOf)) throw Error("Invalid scorecard observation time.");
  if (release !== undefined && !validRelease(release)) throw Error("Invalid scorecard release.");
  const midnight = Math.floor(asOf / SCORECARD_DAY_MS) * SCORECARD_DAY_MS;
  const currentMonday = midnight - ((new Date(midnight).getUTCDay() + 6) % 7) * SCORECARD_DAY_MS;
  const from = week === undefined ? currentMonday - weekMs : Date.parse(week + "T00:00:00.000Z");
  if (!validTime(from) || !validTime(from + weekMs) || (week !== undefined && new Date(from).toISOString().slice(0, 10) !== week))
    throw Error("Use an ISO date (YYYY-MM-DD) for --week.");
  return { from, to: from + weekMs, asOf, ...(release === undefined ? {} : { release }) };
}

export function durationStats(samples: number[]) {
  const sorted = samples.toSorted((a, b) => a - b);
  const n = sorted.length;
  const middle = Math.floor(n / 2);
  return {
    n,
    meanMs: n ? sorted.reduce((sum, v) => sum + v, 0) / n : null,
    medianMs: n ? (sorted[middle]! + sorted[Math.floor((n - 1) / 2)]!) / 2 : null,
    p90Ms: n ? sorted[Math.ceil(0.9 * n) - 1]! : null,
  };
}

function tally<T extends string>(values: readonly T[], each: T[]) {
  const result = Object.fromEntries(values.map(value => [value, 0])) as Record<T, number>;
  for (const value of each) result[value]++;
  return result;
}

const ratio = (numerator: number, denominator: number) => ({
  numerator, denominator, value: denominator ? numerator / denominator : null,
});

function timing(rows: Timing[]) {
  const outcomes = tally(timingOutcomes, rows.map(row => row.outcome));
  const samples = rows.flatMap(row => row.outcome === "observed" && row.durationMs !== null ? [row.durationMs] : []);
  const eligible = rows.length - outcomes.excluded;
  return { cohort: rows.length, eligible, missing: eligible - samples.length, outcomes, duration: durationStats(samples) };
}

function workTimingSummary(samples: WorkTimingSample[], release?: string) {
  const rows = release === undefined ? samples : [];
  const known = rows.filter(row => row.workingMs + row.waitingMs > 0);
  const observed = known.map(row => row.workingMs + row.waitingMs);
  const unknown = rows.map(row => row.unknownMs);
  const observedMs = observed.reduce((sum, value) => sum + value, 0);
  const totalMs = observedMs + unknown.reduce((sum, value) => sum + value, 0);
  const state: ScorecardCoverage = rows.length ? "partial" : "missing";
  return {
    coverage: {
      state, observedMs, totalMs, ratio: totalMs ? observedMs / totalMs : null,
      bursts: rows.length, ongoing: rows.filter(row => row.ongoing).length, unknownRelease: samples.length,
    },
    working: durationStats(known.map(row => row.workingMs)),
    waiting: durationStats(known.map(row => row.waitingMs)),
    observed: durationStats(observed),
    unknown: durationStats(unknown),
  };
}

function splitByOrigin<T extends Header, R>(rows: T[], summarize: (rows: T[]) => R) {
  return {
    interactive: summarize(rows.filter(row => row.origin === "interactive")),
    automation: summarize(rows.filter(row => row.origin === "automation")),
    unknown: summarize(rows.filter(row => row.origin === "unknown")),
  };
}

function commandSummary(rows: CommandOutcome[]) {
  const outcomes = tally(commandOutcomes, rows.map(row => row.outcome));
  const missing = outcomes.uncertain + outcomes.unknown;
  return { cohort: rows.length, missing, outcomes, successRate: ratio(outcomes.succeeded, rows.length - missing) };
}

export function buildScorecard(input: ScorecardInput, window: ScorecardWindow) {
  const latest = new Map<string, ScorecardObservation>();
  for (const row of input.observations) {
    if (row.observedAt > window.asOf) continue;
    const key = JSON.stringify([row.kind, row.id]);
    const previous = latest.get(key);
    if (!previous || row.observedAt >= previous.observedAt) latest.set(key, row);
  }
  const cohort = [...latest.values()].filter(row => row.at >= window.from && row.at < window.to);
  const matched = cohort.filter(row => window.release === undefined || row.release === window.release);
  const unknownRelease = cohort.filter(row => row.release === null);
  const coverage = Object.fromEntries(kinds.map(kind => {
    const declared = input.coverage?.[kind];
    const seen = cohort.some(row => row.kind === kind);
    const unknown = unknownRelease.filter(row => row.kind === kind).length;
    const unallocated = input.unallocated?.[kind] ?? 0;
    const state = (declared === "complete" && ((window.release !== undefined && unknown > 0) || unallocated > 0))
      || (declared === "missing" && seen) ? "partial" : declared ?? (seen ? "partial" : "missing");
    return [kind, { state, cohort: matched.filter(row => row.kind === kind).length, unknownRelease: unknown, unallocated }];
  })) as Record<ScorecardKind, { state: ScorecardCoverage; cohort: number; unknownRelease: number; unallocated: number }>;

  const launch = matched.filter(row => row.kind === "launch");
  const queue = matched.filter(row => row.kind === "queue");
  const completed = matched.filter(row => row.kind === "completion");
  const pr = matched.filter(row => row.kind === "prConversion");
  const recoveries = matched.filter(row => row.kind === "recovery");
  const failures = matched.filter(row => row.kind === "uiFailure");
  const commands = matched.filter(row => row.kind === "command");
  const completion = tally(completionOutcomes, completed.map(row => row.outcome));
  const recovery = tally(recoveryOutcomes, recoveries.map(row => row.outcome));
  const intent = tally(["pr", "local-only", "unknown"] as const, pr.map(row => row.intent));
  const matured = pr.filter(row => row.intent === "pr" && row.at <= window.asOf - SCORECARD_DAY_MS);
  const converted = matured.filter(row => row.outcome === "converted").length;
  const known = converted + matured.filter(row => row.outcome === "not-converted").length;
  const failureCounts = tally(uiCategories, []);
  for (const row of failures) failureCounts[row.category] += row.count;
  const byCommand = new Map<string, CommandOutcome[]>();
  for (const row of commands) {
    const group = byCommand.get(row.command) ?? [];
    group.push(row);
    byCommand.set(row.command, group);
  }
  return {
    version: 1 as const,
    window,
    scope: input.scope ?? "input",
    coverage,
    releaseCohort: {
      matched: matched.length,
      unknownRelease: unknownRelease.length,
      otherRelease: window.release === undefined ? 0 : cohort.length - matched.length - unknownRelease.length,
    },
    sampledRowsExcluded: input.sampledRowsExcluded ?? 0,
    launchToVisible: {
      ...timing(launch),
      started: timing(launch.filter(row => row.phase === "started")),
      queued: timing(launch.filter(row => row.phase === "queued")),
      unknownPhase: launch.filter(row => row.phase === null).length,
    },
    askToResume: timing(matched.filter(row => row.kind === "ask")),
    workTiming: workTimingSummary(input.workTiming ?? [], window.release),
    queueAge: {
      ...timing(queue),
      pendingAge: durationStats(queue.flatMap(row => row.outcome === "pending" ? [row.observedAt - row.at] : [])),
    },
    verifiedCompletion: {
      cohort: completed.length, missing: completion.pending + completion.unknown, outcomes: completion,
      rate: ratio(completion.verified, completion.verified + completion.accepted + completion.rejected),
    },
    prConversion: {
      cohort: pr.length, intent, matured: matured.length, notYetMatured: intent.pr - matured.length,
      missingMatured: matured.length - known,
      distinctPrs: new Set(pr.flatMap(row => row.prIds)).size,
      rate24h: ratio(converted, known),
    },
    recovery: {
      scope: input.scope === "device" ? "desktop-display" : "supplied",
      cohort: recoveries.length, missing: recovery.pending + recovery.unknown, outcomes: recovery,
      rate: ratio(recovery.recovered, recovery.recovered + recovery.unresolved),
      duration: durationStats(recoveries.flatMap(row => row.outcome === "recovered" && row.durationMs !== null ? [row.durationMs] : [])),
    },
    uiFailures: {
      groups: failures.length, incidents: Object.values(failureCounts).reduce((sum, count) => sum + count, 0),
      categories: failureCounts,
    },
    commandOutcomes: {
      ...commandSummary(commands),
      byOrigin: splitByOrigin(commands, commandSummary),
      commands: [...byCommand].sort(([a], [b]) => a.localeCompare(b)).map(([command, rows]) => ({
        command, ...commandSummary(rows), byOrigin: splitByOrigin(rows, commandSummary),
      })),
    },
  };
}

type Scorecard = ReturnType<typeof buildScorecard>;

export function scorecardText(report: Scorecard): string {
  const day = (value: number) => new Date(value).toISOString().slice(0, 10);
  const subjects = (count: number) => count + (count === 1 ? " subject" : " subjects");
  const stats = ({ n, meanMs, medianMs, p90Ms }: ReturnType<typeof durationStats>) =>
    n ? `n=${n}, mean ${meanMs!.toFixed(1)} ms, median ${medianMs!.toFixed(1)} ms, p90 ${p90Ms!.toFixed(1)} ms` : "no measured durations";
  const rate = ({ numerator, denominator, value }: ReturnType<typeof ratio>) =>
    value === null ? "rate unavailable (0 known)" : `${numerator}/${denominator} known (${(value * 100).toFixed(1)}%)`;
  const source = (kind: ScorecardKind) => {
    const { state, cohort, unallocated, unknownRelease } = report.coverage[kind];
    const excluded = report.window.release && unknownRelease ? `, ${unknownRelease} excluded with unknown release` : "";
    return `${state} source, ${subjects(cohort)}${excluded}${unallocated ? ", " + unallocated + " records outside the measurable cohort" : ""}`;
  };
  const timingLine = (label: string, kind: ScorecardKind, data: ReturnType<typeof timing>) =>
    `${label} · ${source(kind)} · ${stats(data.duration)} · ${data.missing} missing, ${data.outcomes.excluded} excluded`;
  const { window, releaseCohort, launchToVisible, askToResume, queueAge, workTiming, verifiedCompletion, prConversion, recovery, uiFailures, commandOutcomes } = report;
  const workCoverage = workTiming.coverage;
  const excludedWork = window.release && workCoverage.unknownRelease ? ` · ${workCoverage.unknownRelease} bursts excluded with unknown release` : "";
  const covered = workCoverage.ratio === null ? "coverage unavailable"
    : `${workCoverage.observedMs}/${workCoverage.totalMs} ms observed (${(workCoverage.ratio * 100).toFixed(1)}%)`;
  const lines = [
    `Effort weekly scorecard · ${day(window.from)} through ${day(window.to - 1)} UTC`,
    `Observed through ${new Date(window.asOf).toISOString()}${window.release ? " · release " + window.release : ""}`,
    report.scope === "device" ? "Scope · this device, including desktop observations. Browser observations require explicit input." : "Scope · supplied local observations",
    `${releaseCohort.matched} records across metrics · ${releaseCohort.unknownRelease} with unknown release metadata${window.release ? ", excluded" : ""}`,
    "",
    timingLine("Launch to visible", "launch", launchToVisible),
    `  Started · ${stats(launchToVisible.started.duration)} · queued feedback · ${stats(launchToVisible.queued.duration)}`,
    timingLine("Ask to resume", "ask", askToResume),
    `Burst work timing · ${workCoverage.state} source · ${covered}${excludedWork}`,
    ...(workCoverage.bursts ? [
      `  ${workCoverage.bursts} bursts · ${workCoverage.ongoing} ongoing at cutoff`,
      `  Working · ${stats(workTiming.working)}`,
      `  Waiting · ${stats(workTiming.waiting)}`,
      `  Observed · ${stats(workTiming.observed)}`,
      `  Unknown · ${stats(workTiming.unknown)}`,
    ] : []),
    timingLine("Queue age at start", "queue", queueAge),
    `  Age at last pending observation · ${stats(queueAge.pendingAge)}`,
    `Verified completion · ${source("completion")} · ${rate(verifiedCompletion.rate)} · ${verifiedCompletion.missing} pending or unknown`,
    `PR conversion within 24h · ${source("prConversion")} · ${rate(prConversion.rate24h)} · ${prConversion.matured} matured, ${prConversion.missingMatured} unknown among matured`,
    `  ${prConversion.distinctPrs} distinct PRs · ${prConversion.notYetMatured} not yet mature · ${prConversion.intent["local-only"]} local-only, ${prConversion.intent.unknown} unknown intent`,
    `${recovery.scope === "desktop-display" ? "Desktop display recovery" : "Recovery"} · ${source("recovery")} · ${rate(recovery.rate)} · ${recovery.missing} pending or unknown · submission to recovery · ${stats(recovery.duration)}`,
    `UI failures · ${source("uiFailure")} · ${uiFailures.incidents} observed incidents`,
    ...Object.entries(uiFailures.categories).flatMap(([category, count]) => count ? [`  ${category} · ${count}`] : []),
    `CLI commands · ${source("command")} · ${rate(commandOutcomes.successRate)} · ${commandOutcomes.missing} uncertain or unknown`,
  ];
  for (const key of origins) {
    const group = commandOutcomes.byOrigin[key];
    const counts = Object.entries(group.outcomes).filter(([, count]) => count > 0).map(([outcome, count]) => `${count} ${outcome}`);
    lines.push(`  ${key} · ${subjects(group.cohort)}${counts.length ? " · " + counts.join(", ") : ""}`);
  }
  for (const command of commandOutcomes.commands) {
    const counts = Object.entries(command.outcomes).flatMap(([outcome, count]) => count ? [`${count} ${outcome}`] : []);
    lines.push(`  ${command.command} · ${counts.join(", ")}`);
  }
  if (report.sampledRowsExcluded) lines.push("", `${report.sampledRowsExcluded} sampled trace rows excluded from all calculations.`);
  return lines.join("\n");
}
