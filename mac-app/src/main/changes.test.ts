import assert from "node:assert/strict";
import { test } from "node:test";
import type { EffortSummary } from "../shared/effort";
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
