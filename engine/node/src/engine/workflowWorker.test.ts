import assert from "node:assert/strict";
import { test } from "node:test";
import { runWorkflowInWorker, stopWorkflowWorkers } from "./workflowWorker.ts";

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
  const entry = new URL("data:text/javascript," + encodeURIComponent(`
    import { isMainThread } from "node:worker_threads";
    export async function runWorkflowOperation(op, params, signal) {
      if (isMainThread || op !== "poll") throw Error("expected a worker");
      if (process.env[${JSON.stringify(canary)}]) throw Error("daemon environment reached the worker");
      if (!process.env.HOME) throw Error("worker lost the user's tool configuration path");
      if (process.env.CLAUDE_CONFIG_DIR !== "fixture-claude-config") throw Error("worker lost the configured Claude skill directory");
      if (params.effort === "wait" && !signal.aborted) {
        await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
      }
      return { ok: true };
    }
  `));
  assert.deepEqual(await runWorkflowInWorker(entry, "poll", {}), { ok: true });
  const waiting = runWorkflowInWorker(entry, "poll", { effort: "wait" }, { pool: "wait" });
  assert.equal(await stopWorkflowWorkers(), true);
  assert.deepEqual(await waiting, { ok: true });
  await assert.rejects(runWorkflowInWorker(entry, "poll", {}), /stopped before starting/);
});
