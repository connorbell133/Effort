import assert from "node:assert/strict";
import { test } from "node:test";
import { staleWhileReading } from "./staleRead.ts";

const deferred = <T>() => {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

test("the first read waits; later reads answer from the last result and read again once", async () => {
  const cached = staleWhileReading<string>();
  const reads: ReturnType<typeof deferred<string>>[] = [];
  const read = () => { const d = deferred<string>(); reads.push(d); return d.promise; };

  const first = cached("Effort App", read);
  const joined = cached("Effort App", read);
  assert.equal(reads.length, 1, "a read in flight is shared");
  reads[0].resolve("v1");
  assert.equal(await first, "v1");
  assert.equal(await joined, "v1");

  assert.equal(await cached("Effort App", read), "v1", "answered before the second read finishes");
  assert.equal(await cached("Effort App", read), "v1");
  assert.equal(reads.length, 2, "one shared read again, not one per caller");
  reads[1].resolve("v2");
  await reads[1].promise;
  await new Promise((r) => setImmediate(r));
  assert.equal(await cached("Effort App", read), "v2");
  assert.equal(reads.length, 3);
});

test("keys are separate, and a failed read forgets its key so the next caller sees the error", async () => {
  const cached = staleWhileReading<string>();
  let fail = false;
  const read = (v: string) => () => (fail ? Promise.reject(Error("no Rex session named gone")) : Promise.resolve(v));

  assert.equal(await cached("a", read("a1")), "a1");
  assert.equal(await cached("b", read("b1")), "b1");
  fail = true;
  assert.equal(await cached("a", read("a2")), "a1", "the background read fails unseen");
  await new Promise((r) => setImmediate(r));
  await assert.rejects(cached("a", read("a3")), /no Rex session named gone/);
  fail = false;
  assert.equal(await cached("a", read("a4")), "a4");
  assert.equal(await cached("b", read("b2")), "b1");
});
