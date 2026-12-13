import assert from "node:assert/strict";
import { test } from "node:test";

import { EMPTY, keepOnly, rangeTo, toggle } from "./blockSelection.logic.ts";

const ids = (s: { ids: ReadonlySet<string> }) => [...s.ids].sort().join(",");
const order = ["a", "b", "c", "d"];

test("cmd-click toggles, starting from the open block", () => {
  let s = toggle(EMPTY, "E", "c", "a");
  assert.equal(ids(s), "a,c");
  s = toggle(s, "E", "a");
  assert.equal(ids(s), "c");
  assert.equal(ids(toggle(s, "Other", "x")), "x"); // another effort starts over
});

test("shift-click selects the range from the anchor, or from the open block", () => {
  assert.equal(ids(rangeTo(EMPTY, "E", "c", order, "a")), "a,b,c");
  const s = toggle(EMPTY, "E", "d");
  assert.equal(ids(rangeTo(s, "E", "b", order)), "b,c,d");
  assert.equal(ids(rangeTo(EMPTY, "E", "b", order)), "b"); // no anchor: just the row
});

test("closed blocks leave the selection", () => {
  const s = rangeTo(EMPTY, "E", "c", order, "a");
  assert.equal(ids(keepOnly(s, new Set(["a", "b"]))), "a,b");
  assert.equal(keepOnly(s, new Set(order)), s); // nothing gone: the same object, no re-render
});
