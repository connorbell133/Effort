import assert from "node:assert/strict";
import { test } from "node:test";

import { bridgeMethods } from "../shared/bridgeMethods.ts";
import type { Bridge } from "../shared/effort.ts";
import { configureBridge, whenKnown } from "./bridge.ts";
import { httpBridge } from "./httpBridge.ts";
import { canWriteSetting } from "./settingWrites.ts";

const every = Object.keys(bridgeMethods(async () => undefined));

/** A browser on `rex-effort serve --http`: /bridge lists the methods, /bridge/info says its config writes are scoped. */
async function browser(t: { mock: { method: (o: object, name: string, fn: (...a: never[]) => unknown) => unknown } }, info: object) {
  t.mock.method(globalThis, "fetch", async (url: string) => Response.json(url === "/bridge/info" ? info : every));
  configureBridge(httpBridge(), "test");
  await whenKnown();
}

test("a browser whose host scopes config writes cannot change harness commands, at either scope (EFT-280)", async (t) => {
  await browser(t, { version: "x", settingsWrites: "scoped" });
  for (const global of [false, true]) {
    for (const key of ["burst.agents.claude.cmd", "burst.agents.claude.kind", "burst.agents.claude.dialogs", "burst.agents.new"])
      assert.equal(canWriteSetting(key, global), false, `${key} global=${global}`);
    for (const key of ["burst.profiles.writer.model", "burst.default", "burst.checkout_policy.mode", "burst.profiles.new"])
      assert.equal(canWriteSetting(key, global), true, `${key} global=${global}`);
  }
  assert.equal(canWriteSetting("since_days", false), true);
  assert.equal(canWriteSetting("since_days", true), false);
});

test("a host that does not scope config writes (the desktop app's bridge, an older gateway) can change every key", async (t) => {
  await browser(t, { version: "x" });
  assert.equal(canWriteSetting("burst.agents.claude.cmd", false), true);
  configureBridge({ ...bridgeMethods(async () => undefined), onChange: () => () => {} } as Bridge, "test");
  await whenKnown();
  assert.equal(canWriteSetting("burst.agents.claude.cmd", true), true);
});

test("a client without configSet can change nothing", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string) =>
    Response.json(url === "/bridge/info" ? {} : every.filter(name => name !== "configSet")));
  configureBridge(httpBridge(), "test");
  await whenKnown();
  assert.equal(canWriteSetting("burst.default", false), false);
});
