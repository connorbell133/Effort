import assert from "node:assert/strict";
import { test } from "node:test";

import { canReadHostSetup, connectionsAccess, lockedRemedy } from "./connections.logic.ts";

const call = async () => [];

test("a bridge that lists connections but cannot change them shows them read-only, not as none (EFT-326)", () => {
  // The browser's bridge: hosts is routed, hostSet is not (browserRoutes.ts).
  assert.equal(connectionsAccess({ hosts: call }), "read");
  assert.equal(connectionsAccess({ hosts: call, hostSet: undefined }), "read");
});

test("only a bridge with no hosts at all has no connections to show", () => {
  assert.equal(connectionsAccess({}), "none");
  assert.equal(connectionsAccess({ hostSet: call }), "none");
});

test("the desktop app's bridge lists and changes connections", () => {
  assert.equal(connectionsAccess({ hosts: call, hostSet: call }), "edit");
});

test("a locked connection points to Edit connection only where the client has it", () => {
  assert.equal(lockedRemedy({ state: "locked", password: false }, "edit"), "Add it under Edit connection.");
  assert.equal(lockedRemedy({ state: "locked", password: true }, "edit"), "Enter the current one under Edit connection.");
  for (const password of [false, true]) {
    const remedy = lockedRemedy({ state: "locked", password }, "read")!;
    assert.doesNotMatch(remedy, /Edit connection/);
    assert.match(remedy, /desktop app on the machine serving this page/);
  }
});

test("a connection that is not locked has nothing to fix about its password", () => {
  for (const state of ["up", "outdated", "connecting", "down"] as const) assert.equal(lockedRemedy({ state, password: true }, "edit"), null);
});

test("a connection's Setup is offered only where the bridge answers setup for another host", () => {
  assert.equal(canReadHostSetup({ localOnly: ["newEffort", "setupStatus"] }), false); // rex-effort serve --http
  assert.equal(canReadHostSetup({ localOnly: ["newEffort"] }), true);
  assert.equal(canReadHostSetup({}), true); // the desktop app's bridge forwards it
});
