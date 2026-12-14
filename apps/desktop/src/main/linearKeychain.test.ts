import assert from "node:assert/strict";
import { test } from "node:test";
import { keychainStore, retryLinearCredentialAccess } from "./linearKeychain.ts";

test("native credential changes send secrets through stdin and require exact readback", async () => {
  let saved: string | undefined;
  const key = "synthetic-key";
  const store = keychainStore("test.keychain", "synthetic-account", "darwin", async (args, input) => {
    assert.ok(!args.join(" ").includes(key));
    if (args[0] === "-i") {
      assert.ok(input?.includes(Buffer.from(key).toString("hex")));
      saved = key;
      return { code: 0, out: "" };
    }
    if (args[0] === "delete-generic-password") saved = undefined;
    return saved ? { code: 0, out: saved + "\n" } : { code: 44, out: "" };
  });
  await store.write(key);
  assert.deepEqual(await store.read(), { state: "saved", key });
  await store.remove();
  assert.deepEqual(await store.read(), { state: "absent" });
});

test("a denied keychain read only retries after explicit refresh", async () => {
  let reads = 0;
  const store = keychainStore(undefined, "denied-test-account", "darwin", async () => {
    reads++;
    return { code: 51, out: "" };
  });
  assert.deepEqual(await store.read(), { state: "unavailable" });
  assert.deepEqual(await store.read(), { state: "unavailable" });
  assert.equal(reads, 1);
  retryLinearCredentialAccess();
  assert.deepEqual(await store.read(), { state: "unavailable" });
  assert.equal(reads, 2);
});
