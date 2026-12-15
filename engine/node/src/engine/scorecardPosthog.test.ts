import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildScorecard, scorecardWindow, type ScorecardInput } from "./scorecard.ts";
import { postHogScorecardProperties, publishPostHogScorecard } from "./scorecardPosthog.ts";

const token = "phc_scorecard_fixture";
const cutoff = "2021-02-08T00:00:00Z";
const week = "2021-02-01";
const window = scorecardWindow(week, undefined, Date.parse(cutoff));
const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
const seed = "SECRET_SOURCE_/private/repo/args/branch-ID";

function temporary(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "effort-posthog-scorecard-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

type Event = { api_key: string; event: string; distinct_id: string; timestamp: string; properties: Record<string, unknown> };
async function fakePostHog(t: test.TestContext, respond: (req: IncomingMessage, res: ServerResponse, row: Event) => void) {
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", value => { body += value; });
    req.on("end", () => respond(req, res, JSON.parse(body)));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("weekly publication projects bounded scalar aggregates for each scorecard family", () => {
  const at = window.from + 1;
  const row = { id: seed, release: "0.1.3", origin: "interactive" as const, at, observedAt: at + 100 };
  const input: ScorecardInput = {
    scope: "device",
    observations: [
      { ...row, kind: "launch", phase: "started", outcome: "observed", durationMs: 50 },
      { ...row, kind: "ask", outcome: "observed", durationMs: 25 },
      { ...row, kind: "queue", outcome: "pending", durationMs: null },
      { ...row, kind: "completion", outcome: "verified" },
      { ...row, kind: "prConversion", intent: "pr", outcome: "converted", prIds: [seed] },
      { ...row, kind: "recovery", outcome: "recovered", durationMs: 75 },
      { ...row, kind: "uiFailure", category: "renderer-error", count: 2 },
      { ...row, kind: "command", command: "pr", outcome: "succeeded" },
    ],
    workTiming: [{ workingMs: 12, waitingMs: 15, unknownMs: 20, ongoing: true }],
  };
  const report = buildScorecard(input, window);
  const { properties } = postHogScorecardProperties({ ...report, sourcePath: seed } as typeof report);
  assert.deepEqual([
    properties.launch_started_p90_ms, properties.ask_mean_ms, properties.queue_pending_age_mean_ms,
    properties.completion_verified_numerator, properties.completion_verified_denominator,
    properties.pr_conversion_24h_numerator, properties.desktop_recovery_median_ms, properties.ui_renderer_error,
    properties.command_interactive_succeeded, properties.command_automation_succeeded,
    properties.work_working_mean_ms, properties.work_waiting_median_ms, properties.work_unknown_p90_ms,
    properties.work_observed_ms, properties.work_total_ms, properties.work_ongoing,
  ], [50, 25, 100, 1, 1, 1, 75, 2, 1, 0, 12, 15, 20, 27, 47, 1]);
  assert.equal(properties.coverage_launch_state, "partial");
  assert.ok(Object.values(properties).every(value => value === null || ["number", "string", "boolean"].includes(typeof value)));
  assert.doesNotMatch(JSON.stringify(properties), /SECRET_SOURCE|sourcePath|0\.1\.3|prIds/);
  assert.throws(() => postHogScorecardProperties({ ...report, scope: "input" }), /device-wide/);
  assert.throws(() => postHogScorecardProperties({ ...report, window: { ...window, asOf: window.from + 100 } }), /completed UTC week/);
  assert.throws(() => postHogScorecardProperties({
    ...report, launchToVisible: { ...report.launchToVisible, duration: { ...report.launchToVisible.duration, meanMs: Infinity } },
  }), /duration.*range/);
  assert.throws(() => postHogScorecardProperties({ ...report, uiFailures: { ...report.uiFailures, incidents: Number.MAX_SAFE_INTEGER } }), /count.*range/);
});

test("the real CLI stays offline unless opted in and then sends one acknowledged update for the same anonymous device week", async t => {
  const dir = temporary(t);
  const captured: Event[] = [];
  let acknowledged = false;
  const origin = await fakePostHog(t, (req, res, row) => {
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/i/v0/e/");
    assert.equal(req.headers["content-type"], "application/json");
    captured.push(row);
    if (acknowledged) res.end('{"status":1}');
    else res.writeHead(503).end("endpoint failure " + seed);
  });
  const set = (usage: boolean) => writeFileSync(join(dir, "telemetry-consent.json"),
    JSON.stringify({ diagnostics: true, usage, region: "local", origin }), { mode: 0o600 });
  const env = {
    PATH: process.env.PATH, HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, REX_EFFORT_POSTHOG_PROJECT_TOKEN: token,
  };
  const run = (flags: string[] = [], start = week, asOf = cutoff) => promisify(execFile)(
    process.execPath, [cli, "scorecard", "--json", "--week", start, "--as-of", asOf, ...flags], { env, timeout: 7000 },
  );
  const filename = join(dir, "telemetry-publisher.key");
  set(false);
  await assert.rejects(run(["--posthog"]), /Enable local usage consent/);
  assert.equal(existsSync(filename), false);
  set(true);
  const plain = await run();
  await assert.rejects(run(["--posthog", "--input", join(dir, "missing-fixture.json")]), /device-wide/);
  await assert.rejects(run(["--posthog", "--release", "0.1.3"]), /device-wide/);
  assert.equal(captured.length, 0);
  assert.equal(existsSync(filename), false);

  await assert.rejects(run(["--posthog"]), error => {
    const result = error as Error & { stdout: string; stderr: string; code: number };
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /did not acknowledge/);
    assert.doesNotMatch(result.stderr, /SECRET_SOURCE|phc_scorecard_fixture/);
    return true;
  });
  acknowledged = true;
  const published = await run(["--posthog"]);
  assert.equal(published.stdout, plain.stdout);
  assert.equal(published.stderr, plain.stderr);
  const [rejected, accepted] = captured;
  assert.equal(captured.length, 2);
  assert.equal(rejected?.distinct_id, accepted?.distinct_id);
  assert.equal(accepted?.api_key, token);
  assert.equal(accepted?.event, "effort_weekly_scorecard");
  assert.equal(accepted?.properties.week_start, week);
  assert.equal(accepted?.properties.$process_person_profile, false);
  assert.equal(accepted?.properties.$geoip_disable, true);
  assert.equal(accepted?.properties.command_cohort, 0);
  assert.equal(accepted?.properties.work_working_samples, 0);
  assert.equal(accepted?.properties.work_working_mean_ms, null);
  assert.equal(accepted?.properties.completion_verified_denominator, 0);
  assert.equal(statSync(filename).size, 32);
  assert.equal(statSync(filename).mode & 0o777, 0o600);

  await run(["--posthog"], "2021-01-25", cutoff);
  assert.notEqual(captured[2]?.distinct_id, accepted?.distinct_id);
  assert.deepEqual(readdirSync(dir).sort(), ["telemetry-consent.json", "telemetry-publisher.key"]);
});

test("publication aborts when consent changes before its acknowledgement", async t => {
  const dir = temporary(t);
  let enabled = true;
  let closed!: () => void;
  const disconnected = new Promise<void>(resolve => { closed = resolve; });
  const origin = await fakePostHog(t, (_req, res) => {
    enabled = false;
    res.on("close", closed);
  });
  const report = buildScorecard({ scope: "device", observations: [] }, window);
  await assert.rejects(publishPostHogScorecard(report, {
    state: dir, authorize: () => enabled ? { origin, token } : "no_consent",
  }), /consent.*changed/);
  await disconnected;
});
