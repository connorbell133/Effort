import assert from "node:assert/strict";
import { test } from "node:test";

import { keptValues } from "./keptValues.ts";

test("keeps the last value under each name", () => {
  const kept = keptValues();
  assert.equal(kept.has("profiles\nDemo"), false);
  kept.set("profiles\nDemo", ["a"]);
  kept.set("profiles\nDemo", ["b"]);
  assert.deepEqual(kept.get("profiles\nDemo"), ["b"]);
  assert.equal(kept.has("notes\nDemo"), false);
});

test("drops the least recently written name past the limit", () => {
  const kept = keptValues(2);
  kept.set("a", 1);
  kept.set("b", 2);
  kept.set("a", 3); // written again: now the newest
  kept.set("c", 4);
  assert.equal(kept.has("b"), false);
  assert.equal(kept.get("a"), 3);
  assert.equal(kept.get("c"), 4);
});
