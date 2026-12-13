import assert from "node:assert/strict";
import { test } from "node:test";
import { runWorkflowInWorker, stopWorkflowWorkers } from "./workflowWorker.ts";

test("a workflow runs outside the host thread and the host drains work before releasing the lease", async () => {
  const entry = new URL("data:text/javascript," + encodeURIComponent(`
    import { isMainThread } from "node:worker_threads";
    export async function runWorkflowOperation(op, params, signal) {
      if (isMainThread || op !== "poll") throw Error("expected a worker");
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
