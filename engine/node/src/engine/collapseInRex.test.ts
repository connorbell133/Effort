import assert from "node:assert/strict";
import { test } from "node:test";
import { collapseInRex } from "./collapseInRex.ts";

const clients = {
  clients: [
    { client_id: "client:cli", info: { kind: "cli" }, connection_state: "connected" },
    { client_id: "client:app", info: { kind: "app" }, connection_state: "connected" },
    { client_id: "client:gone", info: { kind: "app" }, connection_state: "disconnected" },
    { client_id: "client:refuses", info: { kind: "app" }, connection_state: "connected" },
  ],
};

test("collapseInRex folds the session in each connected Rex app and survives an app that refuses", () => {
  const calls: string[][] = [];
  const run = (...args: string[]) => {
    calls.push(args);
    if (args[0] === "client") return JSON.stringify(clients);
    if (args[1] === "client:refuses") throw Error("remote control is off");
    return "null";
  };
  assert.deepEqual(collapseInRex({}, "session:s1", run), ["client:app"]);
  assert.deepEqual(calls.slice(1), [
    ["-C", "client:app", "do", "session.collapse", "session_id=session:s1", "--timeout", "5s"],
    ["-C", "client:refuses", "do", "session.collapse", "session_id=session:s1", "--timeout", "5s"],
  ]);
});

test("collapseInRex does nothing when turned off, without a session, or when Rex cannot list clients", () => {
  let called = 0;
  const run = () => (called++, JSON.stringify(clients));
  assert.deepEqual(collapseInRex({ collapse_in_rex: false }, "session:s1", run), []);
  assert.deepEqual(collapseInRex({}, undefined, run), []);
  assert.equal(called, 0);
  assert.deepEqual(collapseInRex({}, "session:s1", () => { throw Error("no server"); }), []);
  assert.deepEqual(collapseInRex({}, "session:s1", () => "{}"), []);
});
