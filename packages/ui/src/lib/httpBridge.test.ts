import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { bridgeMethods } from "../shared/bridgeMethods.ts";
import { api, configureBridge, sampleData, whenKnown } from "./bridge.ts";
import { DISCOVERY_RETRY_MS, httpBridge, wireArgs, type BridgeStatus } from "./httpBridge.ts";

const every = Object.keys(bridgeMethods(async () => undefined));

test("a host that does not answer at first is retried until it does: never sample data (EFT-287)", async (t) => {
  let asks = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url !== "/bridge") return Response.json({});
    // On main a /bridge that took over 3 s was aborted, and the page switched to the fixture bridge.
    if (++asks < 3) throw new TypeError("Failed to fetch");
    return Response.json(every);
  });
  const seen: BridgeStatus[] = [];
  const found = httpBridge(status => {
    seen.push(status);
    if (status.state === "unreachable") status.retry(); // "Try again now", so the test does not wait out the backoff
  });
  const bridge = await found;
  assert.ok(bridge);
  assert.equal(asks, 3);
  assert.deepEqual(seen.map(s => s.state), ["connecting", "unreachable", "connecting", "unreachable", "connecting", "connected"]);
  const unreachable = seen.find(s => s.state === "unreachable") as Extract<BridgeStatus, { state: "unreachable" }>;
  assert.match(unreachable.error, /did not answer: Failed to fetch/);
  assert.equal(unreachable.retryInMs, DISCOVERY_RETRY_MS[0]);
});

test("a server error is a host not answering yet, not a page without a bridge", async (t) => {
  let asks = 0;
  t.mock.method(globalThis, "fetch", async (url: string) =>
    url === "/bridge" && ++asks === 1 ? new Response("Bad Gateway", { status: 502 }) : Response.json(url === "/bridge" ? every : {}));
  const seen: string[] = [];
  const bridge = await httpBridge(s => { seen.push(s.state); if (s.state === "unreachable") s.retry(); });
  assert.ok(bridge);
  assert.deepEqual(seen, ["connecting", "unreachable", "connecting", "connected"]);
});

test("only a page with no bridge at all (the SPA's HTML for /bridge) is told so, and it does not mount on sample data", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("<!doctype html><title>Effort</title>", { headers: { "content-type": "text/html" } }));
  const seen: string[] = [];
  const source = httpBridge(s => seen.push(s.state));
  assert.equal(await source, null);
  assert.deepEqual(seen, ["connecting", "absent"]);
  configureBridge(source, "test");
  const known = await Promise.race([whenKnown().then(() => "known"), delay(100, "waiting")]);
  assert.equal(known, "waiting");
  assert.equal(sampleData, false);
  // The late bridge holds calls rather than answering them from fixtures.
  assert.equal(await Promise.race([api.portfolio().then(() => "answered", () => "failed"), delay(50, "held")]), "held");
});

test("left-out optional arguments are not sent as null (a jj toggle sends no setup revision)", () => {
  assert.equal(JSON.stringify(wireArgs(["Demo", { jj_enabled: "true" }, "local", undefined])), '["Demo",{"jj_enabled":"true"},"local"]');
  assert.deepEqual(wireArgs([undefined, undefined]), []);
  assert.deepEqual(wireArgs(["a", undefined, "c"]), ["a", undefined, "c"]);
  assert.deepEqual(wireArgs(["a", null]), ["a", null], "an explicit null is a value");
});
