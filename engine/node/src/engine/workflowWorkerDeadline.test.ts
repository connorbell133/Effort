import assert from "node:assert/strict";
import { test } from "node:test";
import { runWorkflowInWorker, stopWorkflowWorkers } from "./workflowWorker.ts";

// Its own file: the test ends by stopping the host, which is final for the process's worker module.
test("a worker that misses its deadline frees its pool slot and is ended", async () => {
  const entry = new URL("./configReads.ts", import.meta.url);
  // Never replies and ignores stop, like an operation waiting on a lock without the abort signal.
  const workerEntry = new URL("data:text/javascript," + encodeURIComponent(`
    import { parentPort } from "node:worker_threads";
    parentPort.on("message", () => {});
    setInterval(() => {}, 60_000);
  `));
  // More missed deadlines than the provisioning pool holds: each would otherwise keep its slot until shutdown.
  for (let run = 0; run < 3; run++) {
    await assert.rejects(runWorkflowInWorker(entry, "poll", {}, { pool: "provisioning", timeoutMs: 10, workerEntry }),
      /did not confirm the command before its deadline/);
  }
  // They no longer count against the pool while they get their cleanup grace before the host ends them.
  assert.equal(await stopWorkflowWorkers(50), false);
});
