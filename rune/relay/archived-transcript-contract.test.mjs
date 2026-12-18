import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import test from "node:test";

// Use the workspace's built SDK, or the identical SDK build supplied by the caller.
const sdk = process.env.ARCHIVED_CHAT_CLIENT_DIST
  ? pathToFileURL(process.env.ARCHIVED_CHAT_CLIENT_DIST).href
  : new URL("../../packages/client-ts/dist/index.js", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    return specifier === "@effort/client-ts"
      ? { url: sdk, shortCircuit: true }
      : next(specifier, context);
  },
});
const { browserCall } = await import("../../packages/gateway/src/browserRoutes.ts");
const { browserSdkHandlers } = await import("../../packages/gateway/src/browserOperations.ts");
const { archives } = JSON.parse(await readFile(new URL("../../tests/fixtures/rune/archived-chat/namesakes.json", import.meta.url), "utf8"));
const hosts = ["studio"];
const query = { limit: 100 };
const qualify = (id, host) => host === "local" ? id : `${id}@${host}`;

function owner(host, failure) {
  const calls = [];
  const client = {
    async requestEngine(op, params) {
      calls.push({ op, params });
      if (op === "portfolio") return archives.filter(row => row.host === host).map(row => ({ name: row.effort }));
      assert.equal(op, "terminal.history", "only the scoped recorded-history read is allowed");
      if (failure) throw failure;
      const row = archives.find(row => row.host === host && row.effort === params.effort && row.block === params.block);
      assert.ok(row, "the exact owner must exist");
      assert.equal(row.content, "transcript");
      return { log: "fixture", rev: 1, total: row.messages.length, start: 0, messages: row.messages, changed: [] };
    },
  };
  const { handlers } = browserSdkHandlers(client, () => assert.fail("a read must not notify a mutation"));
  return { handlers, calls };
}

function browserTarget(row) {
  return { effort: qualify(row.effort, row.host), block: qualify(row.block, row.host) };
}

for (const row of archives.filter(row => row.content === "transcript")) {
  test(`scoped history reaches ${row.host}/${row.effort}/${row.block}`, async () => {
    const owners = { local: owner("local"), studio: owner("studio") };
    const { host, args } = browserCall("transcriptSlice", [browserTarget(row), query], hosts);
    assert.equal(host, row.host);
    // These are also the bare object arguments produced by the standalone native request token.
    assert.deepEqual(args, [{ effort: row.effort, block: row.block }, query]);
    const slice = await owners[host].handlers.transcriptSlice(...args);
    assert.deepEqual(slice.messages, row.messages);
    assert.deepEqual(owners[host].calls, [{ op: "terminal.history", params: { effort: row.effort, block: row.block, query } }]);
    assert.deepEqual(owners[host === "local" ? "studio" : "local"].calls, []);
  });
}

test("contradictory and unavailable host identities fail before dispatch", () => {
  assert.throws(() => browserCall("transcriptSlice", [{ effort: "Atlas", block: "block:helper@studio" }, query], hosts), /more than one host/);
  assert.throws(() => browserCall("transcriptSlice", [{ effort: "Atlas@studio", block: "block:helper" }, query], hosts), /more than one host/);
  assert.throws(() => browserCall("transcriptSlice", [{ effort: "Atlas@missing", block: "block:helper@missing" }, query], hosts), /No connection named missing/);
  assert.throws(() => browserCall("transcriptSlice", [{ block: "block:helper" }, query], hosts));
});

test("a failed scoped read never tries a block lookup, capture or shell", async () => {
  const target = { effort: "Atlas", block: "block:helper" };
  const failure = new Error("fixture: scoped history unsupported");
  const { handlers, calls } = owner("studio", failure);
  await assert.rejects(handlers.transcriptSlice(target, query), error => error === failure);
  // Only missing-effort error classification may read the selected host's portfolio.
  assert.deepEqual(calls, [
    { op: "terminal.history", params: { ...target, query } },
    { op: "portfolio", params: {} },
  ]);
});
