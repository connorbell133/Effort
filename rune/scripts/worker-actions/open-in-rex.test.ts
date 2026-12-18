import assert from "node:assert/strict";
import { test } from "node:test";
import { openWorkerInRex } from "./open-in-rex.ts";

const target = { host: "local", effort: "Fixture", block: "block:worker-a" };
const board = { host: "local", name: "Fixture", blocks: [{ id: "block:worker-a" }, { id: "block:worker-b" }] };

function fixture() {
  const reads: string[] = [];
  const calls: string[][] = [];
  return {
    reads, calls,
    async read(effort: string) { reads.push(effort); return board; },
    async run(...args: string[]) {
      calls.push(args);
      if (args[1] === "client") return JSON.stringify({ clients: [
        { client_id: "terminal", connection_state: "connected", info: { kind: "cli" } },
        { client_id: "local-app", connection_state: "connected", info: { kind: "app" } },
      ] });
      if (args[1] === "session") return JSON.stringify({ session_id: "session:fixture", windows: [{
        label: "Worker", window_id: "window:a", layers: [{ blocks: [{ block_id: target.block }] }],
      }] });
      return "";
    },
  };
}

test("local Open in Rex reads the exact effort before selecting the exact block", async () => {
  const f = fixture();
  await openWorkerInRex(target, f.read, f.run);
  assert.deepEqual(f.reads, [target.effort]);
  assert.deepEqual(f.calls, [
    ["rex", "client", "ls", "--json"],
    ["rex", "session", "inspect", target.block, "--json"],
    ["rex", "api", "call", "-s", target.block, "session.focus_block", JSON.stringify({ block_id: target.block })],
    ["rex", "-C", "local-app", "do", "session.select", "session_id=session:fixture", "window_id=window:a", "--timeout", "5s"],
  ]);
});

test("remote or malformed targets never request the owner or run Rex", async () => {
  const f = fixture();
  for (const invalid of [{ ...target, host: "studio" }, { ...target, block: "Worker A" }, { ...target, effort: "../Fixture" }]) {
    await assert.rejects(openWorkerInRex(invalid, f.read, f.run));
  }
  assert.deepEqual(f.reads, []);
  assert.deepEqual(f.calls, []);
});

test("same-named or stale owner Boards cannot open the replacement or another host's worker", async () => {
  const f = fixture();
  for (const wrong of [
    { ...board, host: "studio" },
    { ...board, name: "Different effort" },
    { ...board, blocks: [{ id: "block:replacement" }] },
    { ...board, blocks: [...board.blocks, board.blocks[0]] },
  ]) {
    await assert.rejects(openWorkerInRex(target, async () => wrong, f.run), /no longer on the selected local Board/);
  }
  await assert.rejects(openWorkerInRex(target, async () => { throw Error("owner disconnected"); }, f.run), /owner disconnected/);
  assert.deepEqual(f.calls, []);
});

test("existing connected-app requirement and permission guidance are preserved", async () => {
  const f = fixture();
  await assert.rejects(openWorkerInRex(target, f.read, async (...args) => {
    assert.deepEqual(args, ["rex", "client", "ls", "--json"]);
    return '{"clients":[]}';
  }), /Open a Rex app connected to this server/);
  await assert.rejects(openWorkerInRex(target, f.read, async (...args) => {
    if (args[1] === "-C") throw Error("Turn on Remote Control");
    return f.run(...args);
  }), /Rex focused the block.*Rex\.app > Settings > General > Remote Control/);
});
