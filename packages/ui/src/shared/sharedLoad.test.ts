import assert from "node:assert/strict";
import { test } from "node:test";
import { sharedLoad } from "./sharedLoad.ts";

test("a failed load keeps the bridge's error code beside its message, and a success clears both (EFT-277)", async () => {
  let fail = true;
  const store = sharedLoad(async () => {
    if (fail) throw Object.assign(new Error("The Effort engine on this host is not running."), { code: "engine_stopped" });
    return 1;
  }, 0);
  await store.refresh();
  assert.equal(store.get().error, "The Effort engine on this host is not running.");
  assert.equal(store.get().errorCode, "engine_stopped");
  fail = false;
  await store.refresh();
  assert.equal(store.get().value, 1);
  assert.equal(store.get().error, null);
  assert.equal(store.get().errorCode ?? null, null);
});
