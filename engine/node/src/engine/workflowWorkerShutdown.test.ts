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
  // A worker blocked in a synchronous call cannot be ended until the call returns.
  const blockedEntry = new URL("data:text/javascript," + encodeURIComponent(`
    import { spawnSync } from "node:child_process";
    import { parentPort } from "node:worker_threads";
    parentPort.on("message", () => {});
    setTimeout(() => spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 4000)"]), 50);
  `));
  const stuck = runWorkflowInWorker(entry, "poll", {}, { pool: "configuration", workerEntry });
  const blocked = runWorkflowInWorker(entry, "poll", {}, { pool: "configuration", workerEntry: blockedEntry });
  blocked.catch(() => {});
  const ended = assert.rejects(stuck, /lost the command worker/);
  await new Promise(resolve => setTimeout(resolve, 200));
  const started = Date.now();
  assert.equal(await stopWorkflowWorkers(50), false);
  assert.ok(Date.now() - started < 2500, "the host waited for a blocked worker to end");
  await ended;
});
