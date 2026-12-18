import assert from "node:assert/strict";
import { test } from "node:test";
import { invoke, ownerCommand } from "./bridge.ts";

const relay = ["/fixtures/Effort Rune", "--engine-relay", "/fixtures/Rex Effort", "serve", "--connect"];
const args = ["local", "Fixture", "block:fixture"];

test("uses the existing owner relay without implicitly starting another owner", () => {
  assert.deepEqual(ownerCommand(JSON.stringify(relay)), [...relay.slice(0, -1), "--connect-only"]);
  for (const invalid of [undefined, 'null', '["serve","--connect"]', '["cli", "serve", null]', '["cli", "serve", "--connect-only"]']) {
    assert.throws(() => ownerCommand(invalid));
  }
});

test("the private invocation reaches exactly the requested owner and block", async () => {
  let reads = 0;
  let calls = 0;
  const read = async (effort: string, owner: string[]) => {
    reads++;
    assert.equal(effort, "Fixture");
    assert.deepEqual(owner, [...relay.slice(0, -1), "--connect-only"]);
    return { host: "local", name: effort, blocks: [{ id: "block:fixture" }] };
  };
  const run = async (...command: string[]) => {
    calls++;
    assert.equal(reads, 1);
    assert.deepEqual(command, ["rex", "client", "ls", "--json"]);
    return '{"clients":[]}';
  };
  await assert.rejects(invoke(args, JSON.stringify(relay), run, read), /Open a Rex app connected/);
  assert.equal(calls, 1);
  await assert.rejects(invoke(["studio", ...args.slice(1)], JSON.stringify(relay), run, read), /This Mac only/);
  assert.equal(reads, 1);
  assert.equal(calls, 1);
});

test("the real SDK adapter reads a synthetic connect-only owner using the exact Board selector", { timeout: 8000 }, async () => {
  const { readFile } = await import("node:fs/promises");
  const fixture = JSON.parse(await readFile(new URL("../../../engine/protocol/board-v1.fixtures.json", import.meta.url), "utf8"));
  const result = fixture.accepted[1].reply.result;
  const owner = String.raw`
const assert = require("node:assert/strict");
const { createInterface } = require("node:readline");
assert.deepEqual(process.argv.slice(1), ["serve", "--connect-only"]);
const emit = message => process.stdout.write(JSON.stringify(message) + "\n");
emit({ version: 1, engine: "typescript", link: "up" });
createInterface({ input: process.stdin }).on("line", line => {
  const { id, op, params } = JSON.parse(line);
  if (op === "ping") emit({ id, result: { runtime: "typescript", protocol: { version: 1, operations: ["board"] } } });
  else {
    assert.equal(op, "board");
    assert.deepEqual(params, { effort: "Fixture" });
    emit({ id, version: 1, result: ${JSON.stringify(result)} });
  }
});
`;
  let invoked = false;
  await assert.rejects(invoke(["local", "Fixture", "block:worker"], JSON.stringify([
    process.execPath, "--eval", owner, "--", "serve", "--connect",
  ]), async (...command) => {
    invoked = true;
    assert.deepEqual(command, ["rex", "client", "ls", "--json"]);
    return '{"clients":[]}';
  }), /Open a Rex app connected/);
  assert.equal(invoked, true);
});
