import assert from "node:assert/strict";
import { test } from "node:test";
import { httpBridge } from "@effort/ui/http";

test("a patch subscriber owns the event stream until its own unsubscribe", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json([]));
  const originals = ["document", "EventSource"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  t.after(() => {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const streams: Stream[] = [];
  class Stream {
    closed = false;
    onmessage?: (event: { data: string }) => void;
    constructor() { streams.push(this); }
    close() { this.closed = true; }
  }
  Object.defineProperty(globalThis, "document", { configurable: true, value: new EventTarget() });
  Object.defineProperty(globalThis, "EventSource", { configurable: true, value: Stream });
  const bridge = await httpBridge(() => {});
  const patches: unknown[] = [];
  const off = bridge!.onPatch!(p => patches.push(p));
  // The tab takes the browser's one stream once the Web Lock is granted (packages/ui eventFeed).
  while (!streams.length) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(streams.length, 1);
  bridge!.onChange(() => {})();
  assert.equal(streams[0]!.closed, false);
  streams[0]!.onmessage!({ data: JSON.stringify({ patch: { effort: "A", prs: [] } }) });
  assert.deepEqual(patches, [{ effort: "A", prs: [] }]);
  off();
  assert.equal(streams[0]!.closed, true);
  await new Promise(resolve => setTimeout(resolve, 0));
  await navigator.locks.request("effort-bridge-events", { ifAvailable: true }, lock => assert.ok(lock, "the lock is free for the next tab"));
});
