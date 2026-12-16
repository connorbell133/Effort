import assert from "node:assert/strict";
import { test } from "node:test";
import type { EffortSummary } from "../../../../engine/node/src/shared/effort";
import { coalesce, effortOf } from "./changes.ts";

test("effortOf: a session's label maps to its effort's name; a plain session is its label", () => {
  const pf = [{ name: "Mac-app", session: "Mac app" }] as EffortSummary[];
  assert.equal(effortOf("Mac app", pf), "Mac-app");
  assert.equal(effortOf("mp-scratch", pf), "mp-scratch");
  assert.equal(effortOf("Mac app", undefined), "Mac app");
});

test("coalesce: one block of one effort stays whole, repeats collapse", () => {
  const c = { effort: "A", block: "b1" };
  assert.deepEqual(coalesce([c, c, c]), [c]);
});

test("coalesce: a transcript write ({block}) names no effort, so no board reloads", () => {
  assert.deepEqual(coalesce([{ block: "b1" }, { block: "b1" }]), [{ block: "b1" }]);
  // Covered by the effort's own change for that block.
  assert.deepEqual(coalesce([{ block: "b1" }, { effort: "A", block: "b1" }]), [{ effort: "A", block: "b1" }]);
});

test("coalesce: each effort reloads once; several blocks of one effort keep their block changes", () => {
  assert.deepEqual(coalesce([{ effort: "A", block: "b1" }, { effort: "B", block: "b9" }, { effort: "A", block: "b2" }, { block: "t" }]), [
    { effort: "A" },
    { effort: "B", block: "b9" },
    { block: "t" },
    { block: "b1" },
    { block: "b2" },
  ]);
  assert.deepEqual(coalesce([{ effort: "A" }, { effort: "A", block: "b1" }]), [{ effort: "A" }, { block: "b1" }]);
});

test("coalesce: {} (refetch everything) swallows the rest; portfolio passes through", () => {
  assert.deepEqual(coalesce([{ effort: "A", block: "b1" }, {}]), [{}]);
  assert.deepEqual(coalesce([{ portfolio: true }, { effort: "A" }]), [{ portfolio: true }, { effort: "A" }]);
});

test("coalesce preserves setup invalidation for disconnect/config signals, including a broad refresh", async () => {
  const { sharedLoad } = await import("../../../../engine/node/src/shared/sharedLoad.ts");
  for (const changes of [
    [{ setup: true }], // Rex disconnect or config change
    [{ setup: true }, {}],
    [{}, { setup: true }],
    [{ setup: true }, { portfolio: true }, { effort: "A" }],
  ]) {
    let connected = true;
    const snapshot = sharedLoad(async () => ({ ready: connected }), 0, () => 1000);
    await snapshot.refresh();
    assert.equal(snapshot.get().value?.ready, true);
    connected = false;
    // The Setup consumer must bypass its 30-second age gate for an explicit invalidation.
    for (const event of coalesce(changes)) {
      if (event.setup) await snapshot.refresh();
      else await snapshot.refreshIfStale(30_000);
    }
    assert.equal(snapshot.get().value?.ready, false, JSON.stringify(changes));
    assert.deepEqual(coalesce(changes), [{ setup: true }]);
  }
});

test("coalesce preserves a dictation model change with other refreshes", () => {
  const dictation = { dictation: true };
  assert.deepEqual(coalesce([dictation, dictation, { effort: "A" }]), [dictation, { effort: "A" }]);
  assert.deepEqual(coalesce([dictation, { setup: true }]), [dictation, { setup: true }]);
  assert.deepEqual(coalesce([dictation, {}]), [dictation, {}]);
});

test("coalesce: a config save survives with other changes so Settings and Project setup read again (EFT-307)", () => {
  assert.deepEqual(coalesce([{ config: true }, { config: true }]), [{ config: true }]);
  assert.deepEqual(coalesce([{ effort: "e", block: "b" }, { config: true }]), [{ config: true }, { effort: "e", block: "b" }]);
  // {} (a Rex event) does not reload config views, so the config save is kept beside it.
  assert.deepEqual(coalesce([{}, { config: true }]), [{ config: true }, {}]);
});
