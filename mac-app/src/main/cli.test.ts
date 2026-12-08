import assert from "node:assert/strict";
import { test } from "node:test";
import { connectedAppIds } from "./cli.ts";

test("Open in Rex finds a connected app after an unidentified peer", () => {
  assert.deepEqual(connectedAppIds([
    { client_id: "peer", connection_state: "connected" },
    { client_id: "terminal", connection_state: "connected", info: { kind: "cli" } },
    { client_id: "asleep", connection_state: "lost", info: { kind: "app" } },
    { client_id: "mac", connection_state: "connected", info: { kind: "app" } },
  ]), ["mac"]);
});
