import assert from "node:assert/strict";
import { test } from "node:test";

import { localOnlyFrom } from "./httpBridge.ts";

test("/bridge/info's localOnly is read as method names, and absent from a bridge that does not say", () => {
  assert.deepEqual(localOnlyFrom(["setupStatus", 3, "newEffort"]), ["setupStatus", "newEffort"]);
  assert.equal(localOnlyFrom(undefined), undefined);
  assert.equal(localOnlyFrom("setupStatus"), undefined);
});
