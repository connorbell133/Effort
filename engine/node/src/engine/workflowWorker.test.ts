import assert from "node:assert/strict";
import { test } from "node:test";
import { runWorkflowInWorker, stopWorkflowWorkers } from "./workflowWorker.ts";

test("a worker that replies but leaves a handle open still frees its pool slot", async () => {
  const entry = new URL("./configReads.ts", import.meta.url);
  const workerEntry = new URL("data:text/javascript," + encodeURIComponent(`
    import { parentPort } from "node:worker_threads";
    setInterval(() => {}, 60_000);
    parentPort.postMessage({ result: { ok: true } });
  `));
  // More sequential operations than the configuration pool holds: each leaked worker would keep a slot. The next test
  // drains the host, which only succeeds once the host has ended these workers.
  for (let run = 0; run < 6; run++) {
    assert.deepEqual(await runWorkflowInWorker(entry, "poll", {}, { pool: "configuration", workerEntry }), { ok: true });
  }
});

test("a workflow keeps daemon credentials private and the host drains work before releasing the lease", async t => {
  const canary = "EFFORT_TEST_WORKER_PRIVATE_ENV";
  const before = process.env[canary];
  const claudeConfig = process.env.CLAUDE_CONFIG_DIR;
  process.env[canary] = "fixture-only";
  process.env.CLAUDE_CONFIG_DIR = "fixture-claude-config";
  t.after(() => {
    if (before === undefined) delete process.env[canary];
    else process.env[canary] = before;
    if (claudeConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = claudeConfig;
  });
  const entry = new URL("./configReads.ts", import.meta.url);
  const workerEntry = new URL("data:text/javascript," + encodeURIComponent(`
    import { parentPort, workerData } from "node:worker_threads";
    if (!parentPort || workerData.op !== "poll") throw Error("expected a worker");
    if (process.env[${JSON.stringify(canary)}]) throw Error("daemon environment reached the worker");
    if (!process.env.HOME) throw Error("worker lost the user's tool configuration path");
    if (process.env.CLAUDE_CONFIG_DIR !== "fixture-claude-config") throw Error("worker lost the configured Claude skill directory");
    if (workerData.params.effort === "wait") await new Promise(resolve => parentPort.once("message", resolve));
    parentPort.postMessage({ result: { ok: true } });
  `));
  await assert.rejects(runWorkflowInWorker(workerEntry, "poll", {}), /Unknown workflow worker entry/);
  assert.deepEqual(await runWorkflowInWorker(entry, "poll", {}, { workerEntry }), { ok: true });
  const waiting = runWorkflowInWorker(entry, "poll", { effort: "wait" }, { pool: "wait", workerEntry });
  assert.equal(await stopWorkflowWorkers(), true);
  assert.deepEqual(await waiting, { ok: true });
  await assert.rejects(runWorkflowInWorker(entry, "poll", {}, { workerEntry }), /stopped before starting/);
});
