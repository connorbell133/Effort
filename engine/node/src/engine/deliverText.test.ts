import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { assignSenders, readSent } from "../adapters/sentLedger.ts";
import { deliverText } from "./core.ts";

test("Effort's messages to a block name their sender in the ledger before they are typed (EFT-68)", t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-deliver-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = join(dir, "core", "state.json");
  const calls = join(dir, "calls");
  // A fake rex that notes, at each call, whether the ledger was already written.
  writeFileSync(join(dir, "rex"), `#!/bin/sh\n[ -f "${join(dir, "core", "sent.jsonl")}" ] && echo ledger >> "${calls}"\necho "$1" >> "${calls}"\n`);
  chmodSync(join(dir, "rex"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = dir + ":" + path;
  t.after(() => { process.env.PATH = path; });
  const nudge = "You are not finished (report). Next: commit.";
  deliverText({ state }, "block:a", nudge, "claude", { kind: "effort", purpose: "nudge" });
  assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n"), ["ledger", "send", "ledger", "send-key"]);
  const turn = { id: "1", role: "user" as const, text: nudge, at: new Date().toISOString() };
  const sent = assignSenders([turn], readSent(join(dir, "core")), new Set(["block:a"])).get(turn);
  assert.deepEqual(sent, { kind: "effort", purpose: "nudge" });
  assert.ok(existsSync(join(dir, "core", "sent.jsonl")));
});
