import assert from "node:assert/strict";
import { test } from "node:test";

import { stepSidebarResult } from "./sidebarResults.ts";

test("EFT-322: from the search field, ArrowDown goes to the first result and nothing else moves", () => {
  assert.equal(stepSidebarResult(3, -1, "ArrowDown"), 0);
  assert.equal(stepSidebarResult(3, -1, "ArrowUp"), "field");
  assert.equal(stepSidebarResult(3, -1, "Home"), null);
  assert.equal(stepSidebarResult(0, -1, "ArrowDown"), null, "no results: focus stays in the field");
});

test("between results, the arrows step and stop at the ends; ArrowUp from the first returns to the field", () => {
  assert.equal(stepSidebarResult(3, 0, "ArrowDown"), 1);
  assert.equal(stepSidebarResult(3, 2, "ArrowDown"), 2);
  assert.equal(stepSidebarResult(3, 2, "ArrowUp"), 1);
  assert.equal(stepSidebarResult(3, 0, "ArrowUp"), "field");
  assert.equal(stepSidebarResult(3, 1, "Home"), 0);
  assert.equal(stepSidebarResult(3, 1, "End"), 2);
  assert.equal(stepSidebarResult(3, 1, "Enter"), null, "Enter is the row's own");
});
