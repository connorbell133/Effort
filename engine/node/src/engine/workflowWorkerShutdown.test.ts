import assert from "node:assert/strict";
import { test } from "node:test";
import { runWorkflowInWorker, stopWorkflowWorkers } from "./workflowWorker.ts";

// Its own file: stopping the host is final for the process's worker module.
test("a host that cannot drain a worker still ends it so the process can exit", async () => {
  const entry = new URL("./configReads.ts", import.meta.url);
  const workerEntry = new URL("data:text/javascript," + encodeURIComponent(`
    import { parentPort } from "node:worker_threads";
    parentPort.on("message", () => {});
    setInterval(() => {}, 60_000);
  `));
  const stuck = runWorkflowInWorker(entry, "poll", {}, { pool: "configuration", workerEntry });
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(await stopWorkflowWorkers(50), false);
  await assert.rejects(stuck, /lost the command worker/);
});
