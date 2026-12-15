import assert from "node:assert/strict";
import { test } from "node:test";
import { staleWhileReading } from "./staleRead.ts";

const deferred = <T>() => {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const settle = () => new Promise((r) => setImmediate(r));

test("the first read waits; a later read answers from the last result and reads again once", async () => {
  const cached = staleWhileReading<string>(() => 0);
  const reads: ReturnType<typeof deferred<string>>[] = [];
  const read = () => { const d = deferred<string>(); reads.push(d); return d.promise; };

  const first = cached("Effort App", read, 45_000);
  const joined = cached("Effort App", read, 45_000);
  assert.equal(reads.length, 1, "a read in flight is shared");
  reads[0].resolve("v1");
  assert.equal(await first, "v1");
  assert.equal(await joined, "v1");

  assert.equal(await cached("Effort App", read, 45_000), "v1", "answered before the second read finishes");
  assert.equal(await cached("Effort App", read, 45_000), "v1");
  assert.equal(reads.length, 2, "one shared read again, not one per caller");
  reads[1].resolve("v2");
  await settle();
  assert.equal(await cached("Effort App", read, 45_000), "v2");
  assert.equal(reads.length, 3);
});

test("a result older than maxAgeMs is not served: the caller waits for the fresh read", async () => {
  let clock = 0;
  const cached = staleWhileReading<string>(() => clock);
  let n = 0;
  const read = () => Promise.resolve(`v${++n}`);

  assert.equal(await cached("a", read, 45_000), "v1");
  clock = 45_000;
  assert.equal(await cached("a", read, 45_000), "v1", "at the limit: still served, read again behind it");
  await settle();
  clock = 45_000 + 45_001;
  assert.equal(await cached("a", read, 45_000), "v3", "past the limit: the fresh read");
});

test("keys are separate, and a failed read forgets its key so the next caller sees the error", async () => {
  const cached = staleWhileReading<string>(() => 0);
  let fail = false;
  const read = (v: string) => () => (fail ? Promise.reject(Error("no Rex session named gone")) : Promise.resolve(v));

  assert.equal(await cached("a", read("a1"), 45_000), "a1");
  assert.equal(await cached("b", read("b1"), 45_000), "b1");
  fail = true;
  assert.equal(await cached("a", read("a2"), 45_000), "a1", "the background read fails unseen");
  await settle();
  await assert.rejects(cached("a", read("a3"), 45_000), /no Rex session named gone/);
  fail = false;
  assert.equal(await cached("a", read("a4"), 45_000), "a4");
  assert.equal(await cached("b", read("b2"), 45_000), "b1");
});
