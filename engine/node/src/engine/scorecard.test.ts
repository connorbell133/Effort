import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { advanceWork, type Bag } from "./core.ts";
import { buildScorecard, durationStats, parseScorecardInput, scorecardText, scorecardWindow } from "./scorecard.ts";
import { rememberWorkLaunch } from "./workOutcomeEvidence.ts";

const fixturePath = fileURLToPath(new URL("../../../../tests/fixtures/weekly-scorecard.json", import.meta.url));
const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
const asOf = "2026-12-14T00:00:00Z";
const week = "2026-12-07";
const window = scorecardWindow(week, "0.3.0", Date.parse(asOf));

test("weekly scorecard reconciles labelled durable cohorts, observations and rates", () => {
  const report = buildScorecard(parseScorecardInput(fixture), window);
  assert.deepEqual(report.launchToVisible.duration, { n: 2, meanMs: 100, medianMs: 100, p90Ms: 120 });
  assert.equal(report.launchToVisible.cohort, 4);
  assert.equal(report.launchToVisible.missing, 1);
  assert.equal(report.launchToVisible.outcomes.excluded, 1);
  assert.equal(report.launchToVisible.started.duration.medianMs, 120);
  assert.equal(report.launchToVisible.queued.duration.medianMs, 80);
  assert.equal(report.askToResume.duration.meanMs, 30);
  assert.equal(report.askToResume.missing, 1);
  assert.equal(report.queueAge.duration.medianMs, 55);
  assert.equal(report.queueAge.pendingAge.medianMs, 120);
  assert.deepEqual(report.verifiedCompletion.rate, { numerator: 1, denominator: 3, value: 1 / 3 });
  assert.equal(report.verifiedCompletion.missing, 1);
  assert.equal(report.prConversion.matured, 4);
  assert.equal(report.prConversion.notYetMatured, 1);
  assert.equal(report.prConversion.missingMatured, 1);
  assert.equal(report.prConversion.distinctPrs, 2, "multiple links count once each across shared contributions");
  assert.deepEqual(report.prConversion.rate24h, { numerator: 2, denominator: 3, value: 2 / 3 });
  assert.deepEqual(report.recovery.rate, { numerator: 1, denominator: 2, value: 0.5 });
  assert.equal(report.recovery.duration.meanMs, 200);
  assert.equal(report.uiFailures.incidents, 4);
  assert.equal(report.uiFailures.categories["renderer-error"], 3);
  assert.equal(report.commandOutcomes.cohort, 4);
  assert.deepEqual(report.commandOutcomes.successRate, { numerator: 2, denominator: 3, value: 2 / 3 });
  assert.equal(report.commandOutcomes.byOrigin.interactive.outcomes.succeeded, 1);
  assert.equal(report.commandOutcomes.byOrigin.interactive.outcomes.uncertain, 1);
  assert.equal(report.commandOutcomes.byOrigin.automation.outcomes.denied, 1);
  assert.equal(report.commandOutcomes.byOrigin.unknown.outcomes.succeeded, 1);
  assert.equal(report.coverage.command.state, "partial", "unknown release metadata lowers filtered coverage");
  assert.equal(report.releaseCohort.otherRelease, 1);
  assert.equal(report.releaseCohort.unknownRelease, 2);
  const json = JSON.stringify(report);
  assert.doesNotMatch(json, /first-contribution|same-private-pr|interactive-attempt|sampled success/);
  assert.match(scorecardText(report), /Launch to visible.*n=2/);
  assert.match(scorecardText(report), /interactive · 2 subjects.*1 uncertain/);
});

test("sampled traces cannot add timings, incidents or denominators even when a source is absent", () => {
  const durable = fixture.observations.filter((row: { evidence: string }) => row.evidence === "durable");
  const sampled = fixture.observations.filter((row: { evidence: string }) => row.evidence === "sampled-trace");
  const mixed = buildScorecard(parseScorecardInput(fixture), window);
  const without = buildScorecard(parseScorecardInput({ ...fixture, observations: durable }), window);
  assert.equal(mixed.sampledRowsExcluded, 2);
  assert.deepEqual({ ...mixed, sampledRowsExcluded: 0 }, without);
  const tracesOnly = buildScorecard(parseScorecardInput({ version: 1, observations: sampled }), window);
  assert.equal(tracesOnly.coverage.command.state, "missing");
  assert.deepEqual(tracesOnly.commandOutcomes.successRate, { numerator: 0, denominator: 0, value: null });
  assert.equal(tracesOnly.launchToVisible.duration.n, 0);
  assert.equal(tracesOnly.uiFailures.incidents, 0);
  assert.match(scorecardText(tracesOnly), /UI failures · missing source/);
  assert.throws(() => parseScorecardInput({ version: 1, observations: [{ kind: "command", evidence: "durable" }] }),
    /Invalid durable scorecard observation at row 1/);
  const labeledCommand = durable.find((row: { kind: string }) => row.kind === "command");
  assert.throws(() => parseScorecardInput({ version: 1, observations: [{ ...labeledCommand, command: "unexpected_content" }] }),
    /^Error: Invalid durable scorecard observation at row 1\.$/);
  assert.throws(() => parseScorecardInput({ version: 1, observations: [], unallocated: { recovery: -1 } }), /Invalid unallocated scorecard count/);
});

test("weekly scorecard uses the last completed UTC week by default and reproducible intervals", () => {
  const selected = scorecardWindow(undefined, undefined, Date.parse("2026-12-12T14:00:00Z"));
  assert.equal(new Date(selected.from).toISOString(), "2026-11-30T00:00:00.000Z");
  assert.equal(new Date(selected.to).toISOString(), "2026-12-07T00:00:00.000Z");
  assert.throws(() => scorecardWindow("2026-02-30", undefined, selected.asOf), /ISO date/);
  assert.deepEqual(durationStats([99, 1, 12, 20]), { n: 4, meanMs: 33, medianMs: 16, p90Ms: 99 });
});

test("scorecard CLI reads a labelled input offline and prints only aggregates", t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-scorecard-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const marker = join(dir, "rex-ran");
  writeFileSync(join(dir, "rex"), `#!/bin/sh\n: > "${marker}"\nexit 1\n`, { mode: 0o700 });
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: dir + ":/usr/bin:/bin" };
  const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const run = (...args: string[]) => execFileSync(process.execPath, [cli, "scorecard", ...args], { cwd: dir, env, encoding: "utf8" });
  const fromFile = run("--week", week, "--as-of", asOf, "--release", "0.3.0", "--input", fixturePath, "--json");
  assert.deepEqual(JSON.parse(fromFile), buildScorecard(parseScorecardInput(fixture), window));
  assert.equal(existsSync(marker), false);
});

test("local scorecard reads producers without Rex or rewriting their records", t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-local-scorecard-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const marker = join(dir, "rex-ran");
  writeFileSync(join(dir, "rex"), `#!/bin/sh\n: > "${marker}"\nexit 1\n`, { mode: 0o700 });
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: dir + ":/usr/bin:/bin" };
  const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const start = scorecardWindow().from;
  const at = start + 60_000;
  const seed = `
    import { randomUUID } from "node:crypto";
    import { mkdirSync, writeFileSync } from "node:fs";
    import { join } from "node:path";
    import { recordCommandOutcome } from ${JSON.stringify(new URL("./commandMetrics.ts", import.meta.url).href)};
    import { WorkTimingRecorder } from ${JSON.stringify(new URL("./workTiming.ts", import.meta.url).href)};
    import { recordDesktopBurstConfirmation } from ${JSON.stringify(new URL("../adapters/burstConfirmationMetrics.ts", import.meta.url).href)};
    import { desktopIncidentStore } from ${JSON.stringify(new URL("../adapters/incidentStore.ts", import.meta.url).href)};
    const dir = ${JSON.stringify(dir)}, at = ${at};
    const state = join(dir, "state.json"), iso = value => new Date(value).toISOString();
    const born = iso(at), verified = iso(at + 1000), stage = iso(at + 1400);
    const pr = { id: "private-shared-pr", head: null, source: "receipt", state: "merged", action: "created", observedAt: stage, attributedAt: stage };
    const finish = { version: 1, intent: "pr", checks: ["proof"], custom: {} };
    mkdirSync(join(dir, "efforts"));
    writeFileSync(join(dir, "efforts", "fixture.json"), JSON.stringify({ session: "Fixture", state }));
    writeFileSync(state, JSON.stringify({
      work_outcomes: { "private-launch": { id: "private-launch", launchedAt: born, finish, currentRound: 0, rounds: [
        { round: 0, verification: { status: "verified", at: verified }, prs: [pr] },
      ] } },
    }));
    const timing = new WorkTimingRecorder({ state });
    timing.queue({ queue: [] }, [{ action: "queue_start", request_id: "private-queue", queued_at: born, started_at: iso(at + 55) }], at + 60);
    timing.flush();
    const id = "incident-" + randomUUID();
    const presentation = { id, submittedAt: at, source: "desktop", build: "0.3.0" };
    recordDesktopBurstConfirmation(dir, { ...presentation, observedAt: at, phase: null, status: "pending", elapsedMs: null, recoveredAt: null });
    recordDesktopBurstConfirmation(dir, { ...presentation, observedAt: at + 5000, phase: "started", status: "unconfirmed", elapsedMs: null, recoveredAt: null });
    recordDesktopBurstConfirmation(dir, { ...presentation, observedAt: at + 5240, phase: "started", status: "confirmed", elapsedMs: 5240, recoveredAt: at + 5240 });
    const incidents = desktopIncidentStore(dir, "0.3.0", () => at + 100);
    await incidents.record({ code: "renderer.boundary", frame: "renderer.dashboard" });
    recordCommandOutcome("board", at, "succeeded");
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", seed], { cwd: dir, env, encoding: "utf8" });
  const day = new Date(start).toISOString().slice(0, 10);
  const confirmations = join(dir, "burst-confirmation-metrics");
  const sources = [join(dir, "state.json"), join(dir, "state.json.work-timing.json"), join(dir, "desktop-incidents.json"),
    join(dir, "command-outcomes", day + ".jsonl"), ...readdirSync(confirmations).map(name => join(confirmations, name))];
  const recorded = sources.map(path => readFileSync(path, "utf8"));
  const run = (...args: string[]) => execFileSync(process.execPath, [cli, "scorecard", "--week", day, "--json", ...args], { cwd: dir, env, encoding: "utf8" });
  const historical = JSON.parse(run("--as-of", new Date(at + 100).toISOString(), "--release", "0.3.0"));
  assert.equal(historical.launchToVisible.cohort, 1);
  assert.equal(historical.launchToVisible.outcomes.pending, 1);
  assert.equal(historical.launchToVisible.missing, 1);
  assert.equal(historical.launchToVisible.unknownPhase, 1);
  assert.equal(historical.launchToVisible.duration.n, 0);
  assert.equal(historical.recovery.cohort, 0);
  assert.equal(historical.coverage.recovery.state, "missing");
  const rendered = run();
  const report = JSON.parse(rendered);
  assert.equal(existsSync(marker), false);
  assert.equal(report.scope, "device");
  assert.equal(report.launchToVisible.cohort, 1);
  assert.equal(report.launchToVisible.started.outcomes.observed, 1);
  assert.equal(report.launchToVisible.duration.medianMs, 5240);
  assert.equal(report.recovery.scope, "desktop-display");
  assert.equal(report.recovery.outcomes.recovered, 1);
  assert.equal(report.recovery.duration.medianMs, 5240);
  assert.equal(report.uiFailures.incidents, 1);
  assert.equal(report.queueAge.duration.medianMs, 55);
  assert.equal(report.verifiedCompletion.outcomes.verified, 1);
  assert.equal(report.prConversion.rate24h.numerator, 1);
  assert.equal(report.prConversion.distinctPrs, 1);
  assert.equal(report.commandOutcomes.outcomes.succeeded, 1);
  assert.equal(report.coverage.ask.state, "missing");
  assert.deepEqual(sources.map(path => readFileSync(path, "utf8")), recorded);
  assert.doesNotMatch(rendered, /private-|renderer\.dashboard|command-outcomes/);
});

test("historical scorecards keep the verified heads and work rounds known at the cutoff", t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-scorecard-history-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: dir + ":/usr/bin:/bin" };
  const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const start = scorecardWindow().from;
  const iso = (offset: number) => new Date(start + offset).toISOString();
  const path = join(dir, "state.json");
  mkdirSync(join(dir, "efforts"));
  writeFileSync(join(dir, "efforts", "fixture.json"), JSON.stringify({ session: "Fixture", state: path }));
  const st: Bag = { spawned: {}, work_rounds: { inherited: { number: 7 } }, work_outcomes: {} };
  const context = { finish: { version: 1 as const, intent: "pr" as const, checks: ["pr"], custom: {} },
    repository: "fixture/repo", branch: "fixture", initialHead: "0".repeat(40) };
  for (const id of ["receipt", "receipt-changed", "exact", "inherited"]) {
    st.spawned[id] = { outcome_id: id };
    rememberWorkLaunch(st, id, iso(1000), context);
  }
  st.work_outcomes.legacy = { id: "legacy", launchedAt: iso(1000), finish: context.finish, currentRound: 13, rounds: [] };
  const head = "a".repeat(40);
  for (const id of ["receipt", "receipt-changed", "exact"]) {
    const proofHead = id === "receipt-changed" ? "c".repeat(40) : head;
    const proof = { id, head: proofHead, state: "open", observedAt: iso(2000), attributedAt: iso(2000) };
    const pr = id === "exact" ? { ...proof, source: "exact_head" } : { ...proof, source: "receipt", action: "created",
      acknowledged: { head: proofHead, at: iso(2000), action: "created" } };
    st.work_outcomes[id].rounds.push({ round: 0, verification: { status: "verified", at: iso(2000), head, prId: id }, prs: [pr] });
  }
  const run = (cutoff: number) => {
    writeFileSync(path, JSON.stringify(st));
    return JSON.parse(execFileSync(process.execPath, [cli, "scorecard", "--week", iso(0).slice(0, 10), "--as-of", iso(cutoff), "--json"],
      { cwd: dir, env, encoding: "utf8" }));
  };
  const before = run(3000);
  for (const id of ["receipt", "receipt-changed", "exact"]) {
    Object.assign(st.work_outcomes[id].rounds[0].prs[0], { head: "b".repeat(40), observedAt: iso(4000), state: "closed" });
  }
  advanceWork(st, "receipt", iso(4000));
  advanceWork(st, "inherited", iso(4000));
  st.work_outcomes.receipt.rounds.push({ round: 1, verification: { at: iso(4500), status: "pending" } });
  const historical = run(3000);
  assert.deepEqual(historical.verifiedCompletion, before.verifiedCompletion);
  assert.equal(historical.verifiedCompletion.cohort, 4);
  assert.equal(historical.verifiedCompletion.outcomes.verified, 2);
  assert.equal(historical.verifiedCompletion.outcomes.unknown, 2);
  assert.equal(historical.prConversion.cohort, 5, "a launch without a known numeric generation still belongs to the PR launch cohort");
  const advanced = run(4200);
  assert.equal(advanced.verifiedCompletion.cohort, 5);
  assert.equal(advanced.verifiedCompletion.outcomes.unknown, 5);
  const latest = run(5000);
  assert.equal(latest.verifiedCompletion.cohort, 5);
  assert.equal(latest.verifiedCompletion.outcomes.verified, 0);
  assert.equal(latest.verifiedCompletion.outcomes.pending, 1);
  assert.equal(latest.verifiedCompletion.outcomes.unknown, 4);
});

test("scorecard pools burst timing across efforts, clips it to the week and excludes unknown releases", t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-scorecard-work-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: dir + ":/usr/bin:/bin" };
  const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const { from, to } = scorecardWindow(undefined, undefined, Date.now() - 86400_000);
  const seed = `
    import { mkdirSync, writeFileSync } from "node:fs";
    import { join } from "node:path";
    import { WorkTimingRecorder } from ${JSON.stringify(new URL("./workTiming.ts", import.meta.url).href)};
    const dir = ${JSON.stringify(dir)}, start = ${from} + 1000, end = ${to};
    mkdirSync(join(dir, "efforts"));
    function effort(name) {
      const state = join(dir, name + ".json");
      writeFileSync(join(dir, "efforts", name + ".json"), JSON.stringify({ session: name, state }));
      return new WorkTimingRecorder({ state });
    }
    function activity(recorder, id, first, states) {
      const st = { spawned: { [id]: { at: new Date(first).toISOString() } } };
      for (const [offset, state] of states) recorder.snapshot([{ id, state }], st, first + offset, false);
    }
    const sunrise = effort("private-sunrise"), dusk = effort("private-dusk");
    activity(sunrise, "private-a", start, [[0,"working"],[100,"idle"],[300,"idle"],[400,"exited"]]);
    activity(sunrise, "private-b", start, [[0,"working"],[300,"working"],[350,"exited"]]);
    activity(dusk, "private-c", start, [[0,"working"],[900,"idle"],[1000,"idle"],[1020,"exited"]]);
    activity(dusk, "private-d", end - 100, [[0,"working"],[200,"working"],[400,"exited"]]);
    activity(dusk, "private-e", start, [[0,""],[700,"exited"]]);
    sunrise.flush();
    dusk.flush();
    writeFileSync(join(dir, "efforts", "alias.json"),
      JSON.stringify({ session: "Alias", state: join(dir, "private-dusk.json") }));
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", seed], { cwd: dir, env });
  const args = ["scorecard", "--week", new Date(from).toISOString().slice(0, 10), "--as-of", new Date(to + 2000).toISOString()];
  const run = (...more: string[]) =>
    execFileSync(process.execPath, [cli, ...args, ...more], { cwd: dir, env, encoding: "utf8" });
  const json = run("--json");
  const { workTiming } = JSON.parse(json);
  assert.deepEqual(workTiming.coverage, {
    state: "partial", observedMs: 1700, totalMs: 2570, ratio: 1700 / 2570, bursts: 5, ongoing: 1, unknownRelease: 5,
  });
  assert.deepEqual(workTiming.working, { n: 4, meanMs: 350, medianMs: 200, p90Ms: 900 });
  assert.deepEqual(workTiming.waiting, { n: 4, meanMs: 75, medianMs: 50, p90Ms: 200 });
  assert.deepEqual(workTiming.observed, { n: 4, meanMs: 425, medianMs: 300, p90Ms: 1000 });
  assert.deepEqual(workTiming.unknown, { n: 5, meanMs: 174, medianMs: 50, p90Ms: 700 });
  assert.doesNotMatch(json, /private-/);
  const text = run();
  assert.match(text, /Burst work timing · partial source · 1700\/2570 ms observed \(66\.1%\)/);
  assert.match(text, /Working · n=4, mean 350\.0 ms, median 200\.0 ms, p90 900\.0 ms/);

  const filtered = JSON.parse(run("--release", "0.3.0", "--json")).workTiming;
  assert.deepEqual(filtered.coverage, {
    state: "missing", observedMs: 0, totalMs: 0, ratio: null, bursts: 0, ongoing: 0, unknownRelease: 5,
  });
  assert.deepEqual(filtered.working, { n: 0, meanMs: null, medianMs: null, p90Ms: null });
  assert.match(run("--release", "0.3.0"), /Burst work timing · missing source · coverage unavailable · 5 bursts excluded with unknown release/);
});
