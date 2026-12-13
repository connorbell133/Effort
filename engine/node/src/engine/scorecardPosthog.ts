import { createHmac } from "node:crypto";
import { effortState } from "../adapters/effortPaths.ts";
import { readTelemetryAcknowledgement, telemetryAuthorization } from "../node/telemetryExport.ts";
import { loadTelemetryPublisherSeed } from "../node/telemetryIdentity.ts";
import { SCORECARD_DAY_MS, type buildScorecard } from "./scorecard.ts";

type Report = ReturnType<typeof buildScorecard>;
type Scalar = string | number | boolean | null;
type Durations = { n: number; meanMs: number | null; medianMs: number | null; p90Ms: number | null };
const countLimit = 1_000_000;
const durationLimit = 366 * SCORECARD_DAY_MS;
const totalTimeLimit = 10_000 * durationLimit;
const startingKinds = ["launch", "ask", "queue", "completion", "prConversion", "recovery", "uiFailure", "command"] as const;
const origins = ["interactive", "automation", "unknown"] as const;

function count(value: number, limit = countLimit) {
  if (!Number.isSafeInteger(value) || value < 0 || value > limit)
    throw Error("A weekly scorecard count is outside the supported range.");
  return value;
}

function duration(value: number | null) {
  if (value !== null && (!Number.isFinite(value) || value < 0 || value > durationLimit))
    throw Error("A weekly scorecard duration is outside the supported range.");
  return value;
}

function coverage(value: string) {
  if (value !== "complete" && value !== "partial" && value !== "missing")
    throw Error("The weekly scorecard contains an invalid coverage state.");
  return value;
}

/** No source record, collection key, or local identifier crosses this projection. */
export function postHogScorecardProperties(report: Report, now = Date.now()) {
  const { window, launchToVisible, askToResume, queueAge, workTiming, verifiedCompletion, prConversion, recovery, uiFailures, commandOutcomes } = report;
  if (report.scope !== "device" || window.release !== undefined)
    throw Error("PostHog publication requires a device-wide scorecard.");
  if (![window.from, window.to, window.asOf].every(timestamp => Number.isSafeInteger(timestamp) && timestamp >= 0 && timestamp <= now)
    || window.asOf < window.to || window.to !== window.from + 7 * SCORECARD_DAY_MS
    || window.from % SCORECARD_DAY_MS !== 0 || new Date(window.from).getUTCDay() !== 1)
    throw Error("PostHog publication requires a completed UTC week starting on Monday.");

  const weekStart = new Date(window.from).toISOString().slice(0, 10);
  const out: Record<string, Scalar> = {
    schema_version: 1,
    week_start: weekStart,
    week_end_exclusive: new Date(window.to).toISOString().slice(0, 10),
    observed_through_ms: window.asOf,
    $process_person_profile: false,
    $geoip_disable: true,
  };
  const durationGroup = (key: string, value: Durations) => {
    out[key + "_samples"] = count(value.n);
    out[key + "_mean_ms"] = duration(value.meanMs);
    out[key + "_median_ms"] = duration(value.medianMs);
    out[key + "_p90_ms"] = duration(value.p90Ms);
  };
  const timing = (key: string, value: Report["askToResume"]) => {
    out[key + "_cohort"] = count(value.cohort);
    out[key + "_eligible"] = count(value.eligible);
    out[key + "_missing"] = count(value.missing);
    out[key + "_excluded"] = count(value.outcomes.excluded);
    out[key + "_pending"] = count(value.outcomes.pending);
    out[key + "_unknown"] = count(value.outcomes.unknown);
    out[key + "_unconfirmed"] = count(value.outcomes.unconfirmed);
    durationGroup(key, value.duration);
  };
  const ratio = (key: string, value: { numerator: number; denominator: number }) => {
    const numerator = count(value.numerator);
    const denominator = count(value.denominator);
    if (numerator > denominator) throw Error("A weekly scorecard rate has an invalid cohort.");
    out[key + "_numerator"] = numerator;
    out[key + "_denominator"] = denominator;
  };

  for (const kind of startingKinds) {
    const ready = report.coverage[kind];
    const prefix = "coverage_" + kind;
    out[prefix + "_state"] = coverage(ready.state);
    out[prefix + "_cohort"] = count(ready.cohort);
    out[prefix + "_unknown_release"] = count(ready.unknownRelease);
    out[prefix + "_unallocated"] = count(ready.unallocated);
  }
  timing("launch", launchToVisible);
  timing("launch_started", launchToVisible.started);
  timing("launch_queued", launchToVisible.queued);
  out.launch_unknown_phase = count(launchToVisible.unknownPhase);
  timing("ask", askToResume);
  timing("queue", queueAge);
  durationGroup("queue_pending_age", queueAge.pendingAge);

  const work = workTiming.coverage;
  out.work_coverage_state = coverage(work.state);
  out.work_observed_ms = count(work.observedMs, totalTimeLimit);
  out.work_total_ms = count(work.totalMs, totalTimeLimit);
  out.work_bursts = count(work.bursts);
  out.work_ongoing = count(work.ongoing);
  out.work_unknown_release = count(work.unknownRelease);
  if (out.work_observed_ms > out.work_total_ms) throw Error("The weekly scorecard contains invalid work coverage.");
  durationGroup("work_working", workTiming.working);
  durationGroup("work_waiting", workTiming.waiting);
  durationGroup("work_observed", workTiming.observed);
  durationGroup("work_unknown", workTiming.unknown);

  out.completion_cohort = count(verifiedCompletion.cohort);
  out.completion_missing = count(verifiedCompletion.missing);
  out.completion_accepted = count(verifiedCompletion.outcomes.accepted);
  out.completion_rejected = count(verifiedCompletion.outcomes.rejected);
  ratio("completion_verified", verifiedCompletion.rate);
  out.pr_cohort = count(prConversion.cohort);
  out.pr_intended = count(prConversion.intent.pr);
  out.pr_local_only = count(prConversion.intent["local-only"]);
  out.pr_unknown_intent = count(prConversion.intent.unknown);
  out.pr_matured = count(prConversion.matured);
  out.pr_not_yet_matured = count(prConversion.notYetMatured);
  out.pr_missing_matured = count(prConversion.missingMatured);
  out.pr_distinct_device = count(prConversion.distinctPrs);
  ratio("pr_conversion_24h", prConversion.rate24h);
  out.desktop_recovery_cohort = count(recovery.cohort);
  out.desktop_recovery_missing = count(recovery.missing);
  ratio("desktop_recovery", recovery.rate);
  durationGroup("desktop_recovery", recovery.duration);

  out.ui_failure_groups = count(uiFailures.groups);
  out.ui_failure_incidents = count(uiFailures.incidents);
  out.ui_renderer_error = count(uiFailures.categories["renderer-error"]);
  out.ui_renderer_exit = count(uiFailures.categories["renderer-exit"]);
  out.ui_renderer_freeze = count(uiFailures.categories["renderer-freeze"]);
  out.ui_notification_failure = count(uiFailures.categories["notification-failure"]);
  out.ui_unconfirmed_display = count(uiFailures.categories["unconfirmed-display"]);
  out.ui_other_failure = count(uiFailures.categories.other);

  const commandGroup = (key: string, group: Report["commandOutcomes"]["byOrigin"]["interactive"]) => {
    out[key + "_cohort"] = count(group.cohort);
    out[key + "_succeeded"] = count(group.outcomes.succeeded);
    out[key + "_failed"] = count(group.outcomes.failed);
    out[key + "_denied"] = count(group.outcomes.denied);
    out[key + "_cancelled"] = count(group.outcomes.cancelled);
    out[key + "_uncertain"] = count(group.outcomes.uncertain);
    out[key + "_unknown"] = count(group.outcomes.unknown);
  };
  commandGroup("command", commandOutcomes);
  for (const origin of origins) commandGroup("command_" + origin, commandOutcomes.byOrigin[origin]);
  return { weekStart, properties: out };
}

const usageAuthorization = () => telemetryAuthorization("usage");

/** Publish one aggregate with acknowledgement. A repeated device/project/week publishes a newer snapshot. */
export async function publishPostHogScorecard(
  report: Report, { state = effortState(), authorize = usageAuthorization, timeoutMs = 5000 }: {
    state?: string; authorize?: typeof usageAuthorization; timeoutMs?: number;
  } = {},
) {
  const { weekStart, properties } = postHogScorecardProperties(report);
  const grant = authorize();
  if (grant === "not_configured") throw Error("Configure the PostHog project token before publishing a scorecard.");
  if (grant === "no_consent") throw Error("Enable local usage consent before publishing a scorecard.");
  let anonymous: string;
  try {
    anonymous = createHmac("sha256", loadTelemetryPublisherSeed(state))
      .update(JSON.stringify(["effort-weekly-scorecard-v1", grant.origin, grant.token, weekStart]))
      .digest().subarray(0, 16).toString("base64url");
  } catch {
    throw Error("The local scorecard publisher key is unavailable.");
  }

  const abort = new AbortController();
  let revoked = false;
  const checkConsent = () => {
    let current: ReturnType<typeof authorize>;
    try { current = authorize(); }
    catch { current = "no_consent"; }
    if (typeof current === "string" || current.origin !== grant.origin || current.token !== grant.token) {
      revoked = true;
      abort.abort();
    }
  };
  const watch = setInterval(checkConsent, 50).unref();
  const deadline = setTimeout(() => abort.abort(), timeoutMs);
  try {
    checkConsent();
    abort.signal.throwIfAborted();
    const response = await fetch(new URL("/i/v0/e/", grant.origin), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: grant.token,
        event: "effort_weekly_scorecard",
        distinct_id: "effort_week_" + anonymous,
        timestamp: new Date().toISOString(),
        properties,
      }),
      redirect: "error",
      signal: abort.signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Error("Unsuccessful ingestion response.");
    }
    const result = await readTelemetryAcknowledgement(response) as { status?: unknown } | null;
    checkConsent();
    abort.signal.throwIfAborted();
    if (result?.status !== 1) throw Error("Ingestion was not acknowledged.");
  } catch {
    throw Error(revoked ? "Usage consent or the PostHog destination changed during publication."
      : "PostHog did not acknowledge the weekly scorecard. A retry publishes the same device week.");
  } finally {
    clearInterval(watch);
    clearTimeout(deadline);
  }
}
