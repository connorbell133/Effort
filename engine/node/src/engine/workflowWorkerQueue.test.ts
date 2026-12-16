import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { EngineError } from "../shared/engineProtocol.ts";
import { runWorkflowInWorker, stopWorkflowWorkers } from "./workflowWorker.ts";

// Its own file: the last test stops the host, which is final for the process's worker module.
const entry = new URL("./configEdits.ts", import.meta.url);
// Holds its slot for params.holdMs, then appends params.value to params.file when it names one.
const workerEntry = new URL("data:text/javascript," + encodeURIComponent(`
  import { appendFileSync } from "node:fs";
  import { parentPort, workerData } from "node:worker_threads";
  const { holdMs = 0, file, value } = workerData.params;
  await new Promise(resolve => setTimeout(resolve, holdMs));
  if (file) appendFileSync(file, value + "\\n");
  parentPort.postMessage({ result: { value } });
`));
const capacity = 4;

test("configuration commands wait for a slot when the pool is full instead of failing as busy", async () => {
  const holders = Array.from({ length: capacity }, (_, n) =>
    runWorkflowInWorker(entry, "settings.set", { holdMs: 300, value: "held " + n } as never, { pool: "configuration", workerEntry }));
  const queued = Array.from({ length: 3 }, (_, n) =>
    runWorkflowInWorker(entry, "settings.set", { value: "queued " + n } as never, { pool: "configuration", workerEntry }));
  assert.deepEqual((await Promise.all([...holders, ...queued])).map(reply => (reply as unknown as { value: string }).value),
    ["held 0", "held 1", "held 2", "held 3", "queued 0", "queued 1", "queued 2"]);
});

test("every pool queues: more commands than its slots all complete, in the order they arrived", async () => {
  const pools = { workflow: 4, fork: 4, delivery: 2, wait: 8, hook: 8, configuration: 4, provisioning: 2 };
  await Promise.all(Object.entries(pools).map(async ([pool, slots]) => {
    // Three times the pool's slots, all at once, as when agents archive many efforts side by side.
    const replies = await Promise.all(Array.from({ length: slots * 3 }, (_, n) =>
      runWorkflowInWorker(entry, "settings.set", { holdMs: 60, value: pool + " " + n } as never,
        { pool: pool as "workflow", workerEntry })));
    assert.deepEqual(replies.map(reply => (reply as unknown as { value: string }).value),
      Array.from({ length: slots * 3 }, (_, n) => pool + " " + n));
  }));
});

test("a command that waits out its share of the deadline is refused as busy, and never runs", async t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-busy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "ran");
  const holders = Array.from({ length: 2 }, () =>
    runWorkflowInWorker(entry, "settings.set", { holdMs: 400 } as never, { pool: "delivery", workerEntry }));
  // A 300 ms deadline may spend 150 ms waiting; the slots free only at 400 ms.
  await assert.rejects(
    runWorkflowInWorker(entry, "settings.set", { file, value: "late" } as never, { pool: "delivery", workerEntry, timeoutMs: 300 }),
    (error: EngineError) => error.code === "busy" && !error.afterDispatch && /did not start/.test(error.message));
  await Promise.all(holders);
  assert.equal(existsSync(file), false);
});

test("a hook that finds its pool full answers at once instead of waiting", async () => {
  const holders = Array.from({ length: 8 }, () =>
    runWorkflowInWorker(entry, "settings.set", { holdMs: 200 } as never, { pool: "hook", workerEntry }));
  assert.deepEqual(await runWorkflowInWorker(entry, "settings.set", {} as never,
    { pool: "hook", workerEntry, onBusy: () => ({ status: "use-local" }) as never }), { status: "use-local" });
  await Promise.all(holders);
});

test("a queued command that gets no slot before its deadline fails as busy", async () => {
  const holders = Array.from({ length: capacity }, () =>
    runWorkflowInWorker(entry, "settings.set", { holdMs: 400 } as never, { pool: "configuration", workerEntry }));
  await assert.rejects(runWorkflowInWorker(entry, "settings.set", {} as never, { pool: "configuration", workerEntry, timeoutMs: 50 }),
    (error: EngineError) => error.code === "busy" && /engine is busy running commands/.test(error.message));
  await Promise.all(holders);
});

test("quick saves in one lane all land, in the order they were made", async t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-lane-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "saved");
  // The earlier saves take longer, so saves running side by side would finish out of order.
  const saves = [6, 5, 4, 3, 2, 1].map(n => runWorkflowInWorker(entry, "settings.set",
    { holdMs: n * 30, file, value: String(n) } as never, { pool: "configuration", workerEntry, lane: "configuration-edits" }));
  // A read outside the lane still runs beside the saves.
  const read = runWorkflowInWorker(entry, "settings.set", { value: "read" } as never, { pool: "configuration", workerEntry });
  assert.deepEqual(await read, { value: "read" });
  await Promise.all(saves);
  assert.deepEqual(readFileSync(file, "utf8").trim().split("\n"), ["6", "5", "4", "3", "2", "1"]);
});

test("a lane keeps going after a save fails", async () => {
  const failing = new URL("data:text/javascript," + encodeURIComponent(`
    import { parentPort } from "node:worker_threads";
    parentPort.postMessage({ error: "Invalid setting value." });
  `));
  const first = runWorkflowInWorker(entry, "settings.set", {} as never, { pool: "configuration", workerEntry: failing, lane: "edits" });
  const second = runWorkflowInWorker(entry, "settings.set", { value: "kept" } as never, { pool: "configuration", workerEntry, lane: "edits" });
  await assert.rejects(first, /Invalid setting value/);
  assert.deepEqual(await second, { value: "kept" });
});

test("a save that waits in its lane past its deadline fails instead of landing late", async t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-lane-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "saved");
  const first = runWorkflowInWorker(entry, "settings.set", { holdMs: 300, file, value: "first" } as never,
    { pool: "configuration", workerEntry, lane: "late" });
  const late = runWorkflowInWorker(entry, "settings.set", { file, value: "late" } as never,
    { pool: "configuration", workerEntry, lane: "late", timeoutMs: 30 });
  await assert.rejects(late, /engine is busy running commands/);
  await first;
  assert.deepEqual(readFileSync(file, "utf8").trim().split("\n"), ["first"]);
});

test("a command that waited for a slot runs with only the time left before its deadline", async () => {
  // Replies with the time it was given, from the deadline it received.
  const deadlineEntry = new URL("data:text/javascript," + encodeURIComponent(`
    import { parentPort, workerData } from "node:worker_threads";
    parentPort.postMessage({ result: { left: workerData.deadline - Date.now() } });
  `));
  const holders = Array.from({ length: capacity }, () =>
    runWorkflowInWorker(entry, "settings.set", { holdMs: 300 } as never, { pool: "configuration", workerEntry }));
  const queued = runWorkflowInWorker(entry, "settings.set", {} as never,
    { pool: "configuration", workerEntry: deadlineEntry, timeoutMs: 1000 });
  await Promise.all(holders);
  const { left } = await queued as unknown as { left: number };
  assert.ok(left <= 750, "the queued command got " + left + " ms of a 1000 ms budget after a 300 ms wait");
});

test("stopping the host fails queued commands instead of starting them", async () => {
  const holders = Array.from({ length: capacity }, () =>
    runWorkflowInWorker(entry, "settings.set", { holdMs: 200 } as never, { pool: "configuration", workerEntry }));
  const queued = assert.rejects(runWorkflowInWorker(entry, "settings.set", {} as never, { pool: "configuration", workerEntry }),
    /stopped before starting/);
  assert.equal(await stopWorkflowWorkers(), true);
  await queued;
  await Promise.all(holders);
});
