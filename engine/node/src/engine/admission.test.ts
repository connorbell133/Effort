import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { EngineError } from "../shared/engineProtocol.ts";
import { Admission } from "./admission.ts";

const soon = () => Date.now() + 5000;

test("commands past the slots wait and start oldest first as slots free", async () => {
  const admission = new Admission("testing", 2);
  const first = await admission.acquire({ waitUntil: soon() });
  const second = await admission.acquire({ waitUntil: soon() });
  const started: number[] = [];
  const waiting = [1, 2, 3].map(n => admission.acquire({ waitUntil: soon() }).then(slot => { started.push(n); return slot; }));
  await delay(10);
  assert.deepEqual(started, []);
  assert.equal(admission.queued, 3);
  second.release();
  const third = await waiting[0];
  assert.deepEqual(started, [1]);
  first.release();
  third.release();
  await Promise.all(waiting);
  assert.deepEqual(started, [1, 2, 3]);
});

test("a freed slot goes to the oldest waiting command, never to a newcomer", async () => {
  const admission = new Admission("testing", 1);
  const held = await admission.acquire({ waitUntil: soon() });
  const waiting = admission.acquire({ waitUntil: soon() });
  assert.equal(admission.free, 0);
  held.release();
  // The slot was handed over in the release itself: a caller arriving now finds nothing free.
  assert.equal(admission.tryAcquire(), undefined);
  (await waiting).release();
  assert.equal(admission.free, 1);
});

test("releasing a slot twice frees it once", async () => {
  const admission = new Admission("testing", 2);
  const slot = await admission.acquire({ waitUntil: soon() });
  await admission.acquire({ waitUntil: soon() });
  slot.release();
  slot.release();
  assert.equal(admission.free, 1);
});

test("a command whose wait ends is refused as busy and leaves the line", async () => {
  const admission = new Admission("testing", 1);
  const held = await admission.acquire({ waitUntil: soon() });
  await assert.rejects(admission.acquire({ waitUntil: Date.now() + 20 }),
    (error: EngineError) => error.code === "busy" && !error.afterDispatch && /busy testing/.test(error.message));
  assert.equal(admission.queued, 0);
  held.release();
  assert.equal(admission.free, 1);
});

test("a full line refuses at once with busy instead of growing without bound", async () => {
  const admission = new Admission("testing", 1, 2);
  const held = await admission.acquire({ waitUntil: soon() });
  const waiting = [admission.acquire({ waitUntil: soon() }), admission.acquire({ waitUntil: soon() })];
  await assert.rejects(admission.acquire({ waitUntil: soon() }),
    (error: EngineError) => error.code === "busy" && /2 commands are already waiting/.test(error.message));
  held.release();
  (await waiting[0]).release();
  (await waiting[1]).release();
});

test("a cancelled command leaves the line without taking a slot", async () => {
  const admission = new Admission("testing", 1);
  const held = await admission.acquire({ waitUntil: soon() });
  const cancel = new AbortController();
  const waiting = admission.acquire({ waitUntil: soon(), signal: cancel.signal });
  cancel.abort();
  await assert.rejects(waiting, /cancelled before it started/);
  held.release();
  assert.equal(admission.free, 1);
});

test("closing fails every waiting command and refuses new ones", async () => {
  const admission = new Admission("testing", 1);
  let freed = 0;
  const watched = new Admission("testing", 1, undefined, () => freed++);
  const held = await admission.acquire({ waitUntil: soon() });
  const waiting = admission.acquire({ waitUntil: soon() });
  admission.close(() => Error("stopped"));
  await assert.rejects(waiting, /stopped/);
  await assert.rejects(admission.acquire({ waitUntil: soon() }), /stopped/);
  held.release();
  assert.equal(admission.free, 0);
  (await watched.acquire({ waitUntil: soon() })).release();
  assert.equal(freed, 1);
});
