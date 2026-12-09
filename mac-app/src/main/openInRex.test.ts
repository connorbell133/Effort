import assert from "node:assert/strict";
import { test } from "node:test";
import { openInRex } from "./openInRex.ts";

function server(apps: string[], detached = false) {
  const calls: string[][] = [];
  const run = async (...args: string[]) => {
    calls.push(args);
    if (args[1] === "client") return JSON.stringify({ clients: apps.map(client_id =>
      ({ client_id, connection_state: "connected", info: { kind: "app" } })) });
    if (args[1] === "session") return JSON.stringify({ session_id: "session:A", windows: [{
      label: "Block", window_id: "window:B", layers: [{ blocks: [{ block_id: detached ? "other" : "block:C" }] }],
    }] });
    if (args[1] === "-C" && args[2] !== "accept") throw Error(args[2] === "slow" ? "timeout" : "Turn on Remote Control");
    return "";
  };
  return { calls, run };
}
test("no app fails before looking up or editing layout", async () => {
  const s = server([]);
  await assert.rejects(openInRex("block:C", s.run), /Open a Rex app/);
  assert.equal(s.calls.length, 1);
});
test("all selections refused or timed out report the layout effect and permission guidance", async () => {
  const s = server(["slow", "denied"], true);
  await assert.rejects(openInRex("block:C", s.run), /moved the block.*timeout[\s\S]*Remote Control/);
  assert(s.calls.some(c => c.includes("session.move_block")));
});
test("any accepting client succeeds and every app receives the selection", async () => {
  const s = server(["denied", "accept"]);
  await openInRex("block:C", s.run);
  assert.deepEqual(s.calls.filter(c => c[1] === "-C").map(c => c[2]), ["denied", "accept"]);
});

test("an app attached only to another session can select the requested session and window", async () => {
  const s = server(["accept"]);
  await openInRex("block:C", async (...args) => {
    if (args[1] === "client" && args.includes("-s")) return '{"clients":[]}';
    return s.run(...args);
  });
  assert(s.calls.some(call => call.includes("session_id=session:A") && call.includes("window_id=window:B")));
});

test("a detach failure reports the completed move and leaves existing blocks alone", async () => {
  const s = server(["accept"], true);
  await assert.rejects(openInRex("block:C", async (...args) => {
    if (args.includes("session.detach_block")) throw Error("detach failed");
    return s.run(...args);
  }), /moved the block.*detach failed/);
  assert(!s.calls.some(call => call.includes("block.close") || call.includes("session.select")));
});

test("a failed move cleans up only the placeholder this request created", async () => {
  const s = server(["accept"]);
  const closed: object[] = [];
  await assert.rejects(openInRex("block:C", async (...args) => {
    if (args[1] === "session") return '{"session_id":"session:A","windows":[]}';
    if (args[1] === "window") return '{"window_id":"window:new","block_ids":["block:new"]}';
    if (args.includes("session.move_block")) throw Error("move failed");
    if (args.includes("block.close")) closed.push(JSON.parse(args.at(-1)!));
    return s.run(...args);
  }), /created the Block window.*closed the placeholder.*move failed/);
  assert.deepEqual(closed, [{ block_id: "block:new" }]);
});
