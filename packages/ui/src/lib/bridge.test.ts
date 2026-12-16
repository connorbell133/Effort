import assert from "node:assert/strict";
import { test } from "node:test";

import { bridgeMethods, type BridgeMethod } from "../shared/bridgeMethods.ts";
import type { Bridge } from "../shared/effort.ts";
import { api, configureBridge, isUnsupportedBridgeMethod, need, supports, whenKnown } from "./bridge.ts";
import { httpBridge } from "./httpBridge.ts";

// What a browser on the gateway cannot do (packages/gateway browserRoutes browserUnsupported): the desktop app's own
// Rex windows, uploads, terminal keys and Doctor.
const desktopOnly: BridgeMethod[] = ["key", "upload", "openInRex", "reopen", "doctor"];
const every = Object.keys(bridgeMethods(async () => undefined)) as BridgeMethod[];

test("the browser client offers only the methods its gateway lists, though the late bridge defines them all", async (t) => {
  const listed = every.filter(name => !desktopOnly.includes(name));
  t.mock.method(globalThis, "fetch", async () => Response.json(listed));
  configureBridge(httpBridge(), "test");
  // Not known before /bridge answers: nothing is offered early.
  assert.equal(supports("board"), false);
  assert.equal(typeof api.key, "function");
  await api.portfolio().catch(() => undefined); // waits for the client
  for (const name of desktopOnly) assert.equal(supports(name), false, name);
  for (const name of ["board", "send", "capture", "sweep", "burst"] as const) assert.equal(supports(name), true, name);
});

test("once the browser client is known, api has only the methods it offers, so `api.x` checks answer for it (EFT-279)", async (t) => {
  const listed = every.filter(name => !desktopOnly.includes(name) && name !== "session" && name !== "diff");
  t.mock.method(globalThis, "fetch", async () => Response.json(listed));
  configureBridge(httpBridge(), "test");
  await whenKnown(); // the renderer mounts after this
  for (const name of [...desktopOnly, "session", "diff"] as const) assert.equal(api[name], undefined, name);
  for (const name of listed) assert.equal(typeof api[name], "function", name);
  assert.equal(typeof api.onChange, "function");
  // A caller that names what the client lacks still gets UnsupportedBridgeMethod, not a TypeError.
  await assert.rejects(need("session")("block:1"), (e: unknown) => isUnsupportedBridgeMethod(e) && e.method === "session");
});

test("the desktop client offers every method", async () => {
  configureBridge({ ...bridgeMethods(async () => undefined), onChange: () => () => {} } as Bridge, "test");
  await whenKnown();
  for (const name of every) assert.equal(supports(name), true, name);
  for (const name of every) assert.equal(typeof api[name], "function", name);
});
