import assert from "node:assert/strict";
import test from "node:test";
import type { Client } from "@effort/client-ts";
import type { Output } from "./shell/run.ts";
import { runTerminal, terminalOperation } from "./terminal.ts";

const selected = { block: "block:original", name: "Agent" };
const keys = { name: "Agent", keys: ["enter"] };
const capture = { name: "Agent", n: 60 };

function terminal(reply: unknown, resolve = () => selected) {
  const calls: string[] = [];
  const output: Output[] = [];
  const client = {
    async requestEngine(op: string) {
      calls.push(op);
      if (op === "terminal.resolve") return resolve();
      if (reply instanceof Error) throw reply;
      return reply;
    },
  } as unknown as Client;
  const shell = { write: (value: Output) => { output.push(value); } };
  const run = (signal = new AbortController().signal) => runTerminal("terminal.key", shell, keys, client, "Fixture", signal);
  const read = () => runTerminal("terminal.capture", shell, capture, client, "Fixture", new AbortController().signal);
  return { run, read, calls, output };
}

test("key loss, incomplete receipts and replacement blocks never lead to a second key dispatch", async () => {
  for (const reply of [
    ...["disconnected_after_dispatch", "timeout_after_dispatch"].map(code => Object.assign(Error("lost"), { code })),
    { status: "in_progress", message: "check the owner" }, { status: "uncertain", message: "check Rex" },
    { status: "done" }, { status: "done", value: { ...selected, block: "block:other", keys: ["enter"] } },
  ]) {
    const cmd = terminal(reply);
    await assert.rejects(cmd.run(), /Request [0-9a-f-]{36}\./);
    assert.deepEqual(cmd.calls, ["terminal.resolve", "terminal.key"]);
    assert.deepEqual(cmd.output, []);
  }
});

test("interruption after terminal selection sends no keys", async () => {
  const abort = new AbortController();
  const cmd = terminal(null, () => { abort.abort(Error("cancelled")); return selected; });
  await assert.rejects(cmd.run(abort.signal), /cancelled/);
  assert.deepEqual(cmd.calls, ["terminal.resolve"]);
});

test("capture rejects a replacement block and never prints a potentially truncated screen", async () => {
  const stale = terminal({ block: "block:other", text: "different block" });
  await assert.rejects(stale.read(), /terminal changed/);
  assert.deepEqual(stale.output, []);
  const full = terminal({ block: selected.block, text: "x".repeat(64 * 1024) });
  assert.equal(await full.read(), false);
  assert.deepEqual(full.output, []);
  for (const n of [-1, 0, 10_001]) assert.equal(terminalOperation("capture", { ...capture, n }), undefined);
  assert.equal(terminalOperation("key", { ...keys, keys: Array(33).fill("enter") }), undefined);
});
