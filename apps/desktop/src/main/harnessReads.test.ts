import assert from "node:assert/strict";
import test from "node:test";
import { harnessReads, profileCatalog } from "./harnessReads.ts";

test("discovery uses compatibility mode and sends only the block and usable hint", async () => {
  const calls: unknown[] = [];
  const bridge = harnessReads(async (op, params, fallback, mode) => {
    assert.equal(mode, "compatibility");
    calls.push([op, params]);
    return fallback();
  }, async (op, params) => {
    assert.deepEqual([op, params], calls.at(-1));
    return JSON.parse(op === "harness.models" ? "null" : "[]");
  });
  await bridge.commands("block:b", "claude");
  await bridge.models("block:b", "/bad/hint");
  await bridge.profileModels("codex");
  assert.deepEqual(calls, [
    ["harness.commands", { block: "block:b", harness: "claude" }],
    ["harness.models", { block: "block:b" }],
    ["harness.profileModels", { kind: "codex" }],
  ]);
});

test("a failed request does not invoke the legacy reader again", async () => {
  const bridge = harnessReads(async () => { throw Error("dispatched"); }, async () => assert.fail("retried"));
  await assert.rejects(bridge.models("block:b", null), /dispatched/);
});

test("both catalog replies supply the profile picker and only reported effort levels reach switch targets", async () => {
  const models = [{ id: "opus", label: "Opus", description: "" }];
  for (const result of [models, { models, efforts: ["high"] }]) {
    let calls = 0;
    const read: typeof import("./rexConnection.ts").viaServe = async (op, params, _fallback, mode) => {
      assert.equal(op, "harness.profileModels");
      assert.deepEqual(params, { kind: "claude" });
      assert.equal(mode, "compatibility");
      calls++;
      return JSON.parse(JSON.stringify(result));
    };
    const never = async () => assert.fail("replayed a completed read");
    assert.deepEqual(await harnessReads(read, never).profileModels("claude"), models);
    assert.deepEqual(await profileCatalog(read, never)("claude"), { models, efforts: Array.isArray(result) ? [] : ["high"] });
    assert.equal(calls, 2);
  }
});
