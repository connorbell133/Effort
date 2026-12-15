import assert from "node:assert/strict";
import { test } from "node:test";
import { serial } from "./serial.ts";

function slowLoad() {
  let active = 0;
  const log = { runs: 0, maxActive: 0, release: [] as (() => void)[] };
  const load = () => {
    log.runs++;
    log.maxActive = Math.max(log.maxActive, ++active);
    return new Promise<void>((r) => log.release.push(() => (active--, r())));
  };
  return { log, load };
}
const tick = () => new Promise((r) => setImmediate(r));

test("changes during a load coalesce into one more load, never two at once", async () => {
  const { log, load } = slowLoad();
  const run = serial(load);
  const first = run();
  run();
  run();
  run();
  assert.equal(log.runs, 1);
  log.release.shift()!();
  await tick();
  assert.equal(log.runs, 2); // the three changes became one follow-up run
  log.release.shift()!();
  await first;
  assert.equal(log.runs, 2);
  assert.equal(log.maxActive, 1);
});

test("idle again after the follow-up: the next change starts a fresh load", async () => {
  const { log, load } = slowLoad();
  const run = serial(load);
  const a = run();
  log.release.shift()!();
  await a;
  const b = run();
  assert.equal(log.runs, 2);
  log.release.shift()!();
  await b;
});

test("a failing load does not wedge it", async () => {
  let n = 0;
  const err = console.error;
  console.error = () => {};
  const run = serial(async () => {
    if (n++ === 0) throw new Error("gh timed out");
  });
  await run();
  await run();
  console.error = err;
  assert.equal(n, 2);
});
