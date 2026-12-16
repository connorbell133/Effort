import assert from "node:assert/strict";
import { test } from "node:test";
import { wireArgs } from "./httpBridge.ts";

test("left-out optional arguments are not sent as null (a jj toggle sends no setup revision)", () => {
  assert.equal(JSON.stringify(wireArgs(["Demo", { jj_enabled: "true" }, "local", undefined])), '["Demo",{"jj_enabled":"true"},"local"]');
  assert.deepEqual(wireArgs([undefined, undefined]), []);
  assert.deepEqual(wireArgs(["a", undefined, "c"]), ["a", undefined, "c"]);
  assert.deepEqual(wireArgs(["a", null]), ["a", null], "an explicit null is a value");
});
