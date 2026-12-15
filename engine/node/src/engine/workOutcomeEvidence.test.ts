import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CONVERSION_WINDOW_MS, workRoundOutcomes } from "../shared/workOutcomes.ts";
import { advanceWork, updateState } from "./core.ts";
import { finishChecks } from "./model.ts";
import {
  captureCurrentWork, checkoutEvidence, freezeFinishContract, observeBoardWork, readWorkOutcomeEvidence,
  rememberCompletedWork, rememberPrReceipt, rememberWorkCheck, rememberWorkLaunch, rememberWorkVerdict,
} from "./workOutcomeEvidence.ts";

const launchedAt = "2026-01-01T10:00:00.000Z";
const deliveredAt = "2026-01-01T12:00:00.000Z";
const afterWindow = "2026-01-02T11:00:00.000Z";

test("work rounds distinguish a shared PR from its confirmed creator, stale heads, and later rejection", t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-work-outcomes-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = { name: "fixture", state: join(dir, "state.json") };
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-qb", "topic");
  const commit = (message: string) => {
    git("-c", "user.name=Fixture", "-c", "user.email=f@example.invalid", "-c", "commit.gpgSign=false", "commit", "--allow-empty", "-qm", message);
    return git("rev-parse", "HEAD");
  };
  const oldHead = commit("initial");
  git("remote", "add", "origin", "https://github.com/fixture/work.git");
  const report = join(dir, "report.md");
  writeFileSync(report, "Evidence for the task");
  const creator = "block:first", helper = "block:shared", later = "block:later", legacy = "block:legacy", waiting = "block:waiting";
  const context = freezeFinishContract(["pr", "green", "proof", "report"], {}, dir, "topic");
  assert.equal(context.finish.intent, "pr");
  updateState(cfg, state => {
    for (const block of [creator, helper, later, waiting]) {
      state.spawned[block] = { outcome_id: block, dir, report, finish_contract: context.finish };
      rememberWorkLaunch(state, block, block === waiting ? afterWindow : launchedAt, context);
      if (block !== waiting) advanceWork(state, block, deliveredAt, report);
    }
    state.spawned[legacy] = { at: launchedAt, until: "pr", checks: ["pr"], branch: "topic" };
  });
  const head = commit("work");
  const checkout = checkoutEvidence(dir);
  const pr = { repo: "fixture/work", branch: "topic", n: 17, state: "OPEN", head, ci: "SUCCESS", rec: { sha: head } };
  const check = { at: deliveredAt, checkout, report, commands: {}, left: [], exactLookup: true };
  rememberPrReceipt(cfg, captureCurrentWork(cfg, creator), pr, "created", deliveredAt);
  rememberWorkCheck(cfg, captureCurrentWork(cfg, helper), { ...check, pr });
  rememberWorkCheck(cfg, captureCurrentWork(cfg, later), { ...check, pr: { ...pr, head: oldHead } });
  assert.equal(readWorkOutcomeEvidence(cfg).find(row => row.id === later)?.rounds[0]?.prs, undefined);

  updateState(cfg, state => {
    const nextHead = commit("additional work");
    assert.notEqual(nextHead, head);
    const now = "2026-01-02T01:00:00.000Z";
    advanceWork(state, helper, now);
    rememberWorkVerdict(state, helper, { round: 2, at: now, verdict: "rejected" });
  });
  observeBoardWork(cfg, { work_outcomes: { [creator]: true } }, [], [], [{ ...pr, state: "MERGED" }], {}, afterWindow);
  // A subsequent host poll still carrying an old list row cannot replace the last direct observation.
  observeBoardWork(cfg, { work_outcomes: { [creator]: true } }, [], [],
    [{ ...pr, state: "CLOSED", observedAt: Date.parse(deliveredAt) / 1000 }], {}, "2026-01-02T12:00:00.000Z");
  const result = workRoundOutcomes(readWorkOutcomeEvidence(cfg), Date.parse(afterWindow));
  assert.equal(result.distinctPrs, 1);
  assert.deepEqual(result.conversion24h, { converted: 2, notConverted: 0, immature: 1, unknown: 2, localOnly: 0, knownMatured: 2, unknownMatured: 1 });
  const first = result.rounds.find(row => row.launchId === creator && row.current)!;
  const shared = result.rounds.find(row => row.launchId === helper && row.round === 1)!;
  assert.deepEqual([first.association, shared.association, shared.verification], ["new", "shared", "verified"]);
  assert.equal(first.pullRequests[0]?.id, shared.pullRequests[0]?.id);
  assert.equal(shared.pullRequests[0]?.state, "merged");
  assert.equal(shared.pullRequests[0]?.observedAt, afterWindow);
  assert.equal(result.rounds.find(row => row.launchId === helper && row.current)?.verification, "rejected");
  assert.equal(result.rounds.find(row => row.launchId === later && row.current)?.verification, "unknown");
  assert.equal(result.rounds.find(row => row.launchId === `legacy:${legacy}`)?.incomplete, true);
});

test("frozen local and report-only checks survive remote changes and verify the recorded done round", t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-local-outcomes-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  git("init", "-qb", "topic");
  const local = freezeFinishContract(["pr", "green", "report"], {}, dir, "topic");
  assert.equal(local.finish.intent, "local_only");
  assert.deepEqual(local.finish.checks, ["report"]);
  git("remote", "add", "origin", "https://github.com/fixture/work.git");
  assert.deepEqual(finishChecks({ dir, finish_contract: local.finish, checks: ["pr", "green", "report"] }), ["report"]);
  const cfg = { name: "fixture", state: join(dir, "state.json") };
  const report = join(dir, "report.md"), block = "block:report";
  writeFileSync(report, "completed local work");
  const reportOnly = freezeFinishContract(["report"], {}, dir, "topic");
  updateState(cfg, state => {
    state.spawned[block] = { outcome_id: block, dir, report };
    rememberWorkLaunch(state, block, launchedAt, reportOnly);
  });
  const start = captureCurrentWork(cfg, block)!;
  updateState(cfg, state => advanceWork(state, block, deliveredAt, report));
  rememberCompletedWork(cfg, start, report, {
    checkout: checkoutEvidence(dir), report, at: deliveredAt, commands: {}, left: [], pr: null,
  });
  const result = workRoundOutcomes(readWorkOutcomeEvidence(cfg), Date.parse(launchedAt) + CONVERSION_WINDOW_MS);
  assert.deepEqual(result.rounds.map(row => [row.round, row.verification, row.intent]), [[1, "verified", "local_only"]]);
  assert.equal(result.conversion24h.localOnly, 1);
  assert.equal(result.conversion24h.knownMatured, 0);
});
