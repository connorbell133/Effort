import assert from "node:assert/strict";
import { test } from "node:test";
import { equivalentCallerBurstInputs } from "../dist/callerBurst.js";

const legacy = "burst.cli.create";
const neutral = "burst.caller.create";
const brief = { source: "file", text: "# Brief\r\n\r\nUnicode 🐍\n" };
const identity = { effort: "Fixture", mode: "effort", requestId: "durable-id", task: "Run checks" };
const caller = { cwd: "/work/project", block: "block:caller" };
const options = { profile: "codex", name: "Worker", skill: ["first", "second"] };
const cli = { ...identity, ...caller, options, brief };
const peer = { brief: { text: brief.text, source: "file" }, options: { skill: options.skill, name: "Worker", profile: "codex" },
  caller: { block: caller.block, cwd: caller.cwd }, ...identity };

test("caller-neutral correlation recognizes identical CLI intents and ignores JSON object order", () => {
  assert.ok(equivalentCallerBurstInputs(legacy, cli, neutral, peer));
  assert.ok(equivalentCallerBurstInputs(neutral, peer, legacy, cli));
  assert.ok(equivalentCallerBurstInputs(neutral, { ...identity, caller, options, brief }, neutral, peer));
  assert.equal(equivalentCallerBurstInputs(legacy, cli, legacy, { ...cli, options: peer.options }), false,
    "two legacy requests keep the exact input comparison");
  const { block: _block, ...withoutBlock } = cli;
  assert.ok(equivalentCallerBurstInputs(legacy, withoutBlock, neutral, { ...peer, caller: { cwd: caller.cwd } }));
});

test("caller-neutral correlation retains scope, authorization, sequence, and durable request identity", () => {
  for (const changed of [
    { requestId: "other-id" },
    { effort: "Another" },
    { mode: "session" },
    { task: "Different task" },
    { caller: { ...caller, cwd: "/another" } },
    { caller: { ...caller, block: "block:another" } },
    { caller: { ...caller, local: true } },
    { options: { ...options, skill: ["second", "first"] } },
    { options: { ...options, approved: true } },
    { brief: { ...brief, text: brief.text.replaceAll("\r\n", "\n") } },
    { brief: { ...brief, source: "stdin" } },
    { by: "claimed actor" },
  ]) assert.equal(equivalentCallerBurstInputs(legacy, cli, neutral, { ...peer, ...changed }), false, JSON.stringify(changed));
  assert.equal(equivalentCallerBurstInputs(legacy, { ...cli, by: "legacy actor" }, neutral, peer), false);
  assert.equal(equivalentCallerBurstInputs(legacy, { ...cli, options: { ...options, approved: false } }, neutral, peer), false);
  assert.equal(equivalentCallerBurstInputs("burst.create", cli, neutral, peer), false);
});
