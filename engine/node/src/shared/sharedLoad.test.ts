import assert from "node:assert/strict";
import { test } from "node:test";
import { keyedLoad, sharedLoad } from "./sharedLoad.ts";

const tick = () => new Promise((r) => setImmediate(r));

test("every subscriber shares one load; a later subscriber reuses a fresh value", async () => {
  let runs = 0;
  let t = 0;
  const store = sharedLoad(async () => ++runs, 60_000, () => t);
  const offs = [1, 2, 3, 4].map(() => store.subscribe(() => {}));
  await tick();
  assert.equal(runs, 1);
  assert.deepEqual(store.get(), { value: 1, error: null, loading: false });
  await store.refreshIfStale(10_000); // focus as the page opens: the value is fresh
  assert.equal(runs, 1);
  offs.forEach((off) => off());
  t = 30_000; // back within everyMs (a route change): no new load
  const off = store.subscribe(() => {});
  await tick();
  assert.equal(runs, 1);
  off();
  t = 90_000; // stale: load again
  store.subscribe(() => {})();
  await tick();
  assert.equal(runs, 2);
});

test("a resubscribe or refreshIfStale while a load runs queues no second load", async () => {
  let runs = 0;
  let release = () => {};
  const store = sharedLoad(() => new Promise<number>((r) => (runs++, (release = () => r(runs)))), 60_000);
  store.subscribe(() => {})(); // React StrictMode: subscribe, leave, and come back while the first load runs
  const off = store.subscribe(() => {});
  await store.refreshIfStale(0); // the first load is still running: no second one queued
  release();
  await tick();
  await tick();
  assert.equal(runs, 1);
  off();
});

test("a failed load keeps the last value beside its error; refresh recovers", async () => {
  let fail = false;
  const store = sharedLoad(async () => {
    if (fail) throw new Error("portfolio: rate limited");
    return "ok";
  }, 60_000);
  let notified = 0;
  const off = store.subscribe(() => notified++);
  await tick();
  fail = true;
  await store.refresh();
  assert.deepEqual(store.get(), { value: "ok", error: "portfolio: rate limited", loading: false });
  fail = false;
  await store.refresh();
  assert.deepEqual(store.get(), { value: "ok", error: null, loading: false });
  assert.equal(notified, 6);
  off();
});

test("keyedLoad: screens showing one key share one load and one reload per change; other keys are not asked", async () => {
  const runs: string[] = [];
  const reloads = new Map<string, () => void>();
  const store = keyedLoad(
    async (key) => (runs.push(key), runs.length),
    (key, reload) => (reloads.set(key, reload), () => reloads.delete(key)),
  );
  const offs = [store("A").subscribe(() => {}), store("A").subscribe(() => {}), store("A").subscribe(() => {}), store("B").subscribe(() => {})];
  await tick();
  assert.deepEqual(runs, ["A", "B"]); // sidebar, dashboard and chat: one load of A
  reloads.get("A")!(); // a change in effort A
  await tick();
  assert.deepEqual(runs, ["A", "B", "A"]);
  assert.equal(store("A").get().value, 3);
  offs[3]!();
  assert.equal(reloads.has("B"), false); // nobody shows B: its changes are not listened to
  offs.slice(0, 3).forEach((off) => off());
  const kept = store("A");
  kept.subscribe(() => {})(); // back at once (StrictMode): the same store, which loads again as any new screen does
  assert.equal(store("A"), kept);
  await new Promise((r) => setTimeout(r, 5));
  const again = store("A");
  assert.equal(again.get().value, null); // dropped: the next screen loads it afresh
  const off = again.subscribe(() => {});
  await tick();
  assert.deepEqual(runs, ["A", "B", "A", "A", "A"]);
  off();
});

test("patch changes the value in place, and loads again when it can not apply", async () => {
  let runs = 0;
  const of = keyedLoad(async () => (++runs, [1, 2]), () => () => {});
  let seen = 0;
  const off = of("k").subscribe(() => seen++);
  await tick();
  of.patch("k", (v) => [...v, 3]);
  assert.deepEqual(of("k").get().value, [1, 2, 3]);
  assert.equal(runs, 1);
  of.patch("k", () => null); // stale: a fresh load
  await tick();
  assert.equal(runs, 2);
  assert.deepEqual(of("k").get().value, [1, 2]);
  of.patch("nobody", () => assert.fail("a key nobody holds is not patched"));
  assert.ok(seen >= 2);
  off();
});

test("a patch received in flight survives the snapshot, including on the first load", async () => {
  type Board = { state: string; count: number };
  const replies: ((b: Board) => void)[] = [];
  const store = sharedLoad(() => new Promise<Board>(resolve => replies.push(resolve)), 0);
  const off = store.subscribe(() => {});
  store.patch(b => ({ ...b, state: "waiting" }));
  replies.shift()!({ state: "working", count: 1 });
  await tick();
  assert.deepEqual(store.get().value, { state: "waiting", count: 1 });

  const done = store.refresh();
  store.patch(b => ({ ...b, state: "done" }));
  replies.shift()!({ state: "waiting", count: 2 });
  await done;
  assert.deepEqual(store.get().value, { state: "done", count: 2 });
  assert.equal(replies.length, 0);
  off();
});

test("a patch retries a subscribed board after HTTP returned pending", async () => {
  let ready = false;
  const store = sharedLoad(async () => ready ? "board" : null, 0);
  const off = store.subscribe(() => {});
  await tick();
  assert.equal(store.get().value, null);
  ready = true;
  store.patch(v => v);
  await tick();
  assert.equal(store.get().value, "board");
  off();
});

test("loading notifies at both boundaries without clearing the last snapshot or error", async () => {
  let resolve!: (value: string) => void;
  let reject!: (error: Error) => void;
  const store = sharedLoad(() => new Promise<string>((yes,no) => {resolve=yes;reject=no;}),0);
  const seen: ReturnType<typeof store.get>[] = [];
  const off = store.subscribe(() => seen.push(store.get()));
  assert.deepEqual(store.get(),{value:null,error:null,loading:true});
  resolve("7/8"); await tick();
  const failed = store.refresh();
  assert.deepEqual(store.get(),{value:"7/8",error:null,loading:true});
  reject(new Error("offline")); await failed;
  const retry = store.refresh();
  assert.deepEqual(store.get(),{value:"7/8",error:"offline",loading:true});
  resolve("8/8"); await retry;
  assert.deepEqual(seen.map(s=>s.loading),[true,false,true,false,true,false]);
  assert.deepEqual(store.get(),{value:"8/8",error:null,loading:false});
  off();
});
