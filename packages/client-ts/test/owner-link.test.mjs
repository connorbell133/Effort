import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient, legacyOperations } from "../dist/index.js";

const diagnostics = ["diagnostics.trace.begin", "diagnostics.trace.end"];
const transcript = { event: "transcript.changed", effort: "Saved", block: "block:worker" };
const full = { version: 1, operations: [...diagnostics, "transcript.slice"] };

function clientFixture(t, protocol) {
  const links = [];
  const client = createClient({
    retryMs: 1,
    connect(receiver) {
      const link = {
        requests: [], receiver,
        push(message) { receiver.line(JSON.stringify({ version: 1, ...message })); },
      };
      links.push(link);
      queueMicrotask(() => link.push({ engine: "typescript", link: "down" }));
      return {
        write(line) {
          const request = JSON.parse(line);
          link.requests.push(request);
          queueMicrotask(() => {
            if (request.op === "ping") receiver.line(JSON.stringify({ id: request.id, result: {
              runtime: "typescript", ...(protocol && { protocol }),
            } }));
            else link.push({ id: request.id, result: null });
          });
        },
        close() {},
      };
    },
  });
  client.start();
  t.after(() => client.stop());
  return { client, links, replace(next) { protocol = next; links.at(-1).receiver.closed(); } };
}

test("negotiated owner links expose the legacy allowlist and refuse an unknown protocol", async t => {
  const f = clientFixture(t);
  const old = await f.client.ownerLink();
  assert.equal(old.version, 0);
  assert.deepEqual(old.operations, legacyOperations);
  f.replace({ version: 999, operations: [] });
  await assert.rejects(f.client.ownerLink(), { code: "unsupported_version" });
});

test("scoped transcript changes and trace requests stay on the negotiated owner link with Rex down", async t => {
  const f = clientFixture(t, full);
  const old = await f.client.ownerLink();
  assert.equal(f.client.connectionState(), "rex-down");
  assert.equal(old.version, 1);
  assert.deepEqual(old.operations, full.operations);
  const seen = [];
  old.subscribeTranscript({ changed: event => seen.push(event), disconnected: () => seen.push("closed") });
  f.links[0].push({ event: { ...transcript, effort: "../another" } });
  f.links[0].push({ event: transcript });
  await old.requestEngine("diagnostics.trace.end", { span: 1, failed: false });
  assert.deepEqual(seen, [transcript]);

  f.replace(full);
  const current = await f.client.ownerLink();
  assert.notEqual(old.generation, current.generation);
  assert.throws(() => old.subscribeTranscript({ changed() {}, disconnected() {} }), /selected owner link changed/);
  await assert.rejects(old.requestEngine("diagnostics.trace.end", { span: 1, failed: false }), /selected owner link changed/);
  f.links[0].push({ event: transcript });
  f.links[1].push({ event: transcript });
  assert.deepEqual(seen, [transcript, "closed"]);
  assert.deepEqual(f.links[1].requests.map(({ op }) => op), ["ping"]);
});
