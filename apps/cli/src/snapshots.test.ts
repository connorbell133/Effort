import assert from "node:assert/strict";
import { test } from "node:test";
import type { Client } from "@effort/client-ts";
import { commandMetadata } from "./commandMetadata.ts";
import { runShell } from "./shell/run.ts";
import { runSnapshot, snapshotOperation } from "./snapshots.ts";

async function transcript(args: string[], reply: unknown, effort?: string) {
  const calls: unknown[] = [];
  const client = {
    async requestEngine(op: string, params: unknown) {
      calls.push([op, params]);
      if (reply instanceof Error) throw reply;
      return reply;
    },
  } as Pick<Client, "requestEngine">;
  let out = "", err = "", status = 0, handled: boolean | undefined;
  await runShell(args, commandMetadata, async request => {
    const options = request.options();
    if (options) handled = await runSnapshot(request, options, client, effort);
  }, {
    stdin: () => "", stdout: chunk => { out += chunk; }, stderr: chunk => { err += chunk; },
    exit: code => { status = code; }, withInterruption: fn => fn(new AbortController().signal),
  });
  return { calls, out, err, status, handled };
}

test("global portfolio snapshots preserve all rows and never resolve a caller", async () => {
  const rows = [{ name: "Plain", live: true, effort: false }, { name: "Closed", live: false, inbox: null }];
  assert.deepEqual(await transcript(["portfolio", "--json"], rows), {
    calls: [["portfolio", {}]], out: JSON.stringify(rows) + "\n", err: "", status: 0, handled: true,
  });
  for (const args of [["portfolio"], ["board"], ["board", "--dry-run"], ["blocks"], ["tickets", "--json"]]) {
    const result = await transcript(args, null, "Demo");
    assert.deepEqual(result.calls, []);
    assert.equal(result.handled, false);
  }
});

test("live Board output retains the standalone payload and hotkey subtitle rules", async () => {
  const long = "長".repeat(200);
  const inbox = [
    { kind: "merge", id: "pr:url", block: "block:writer", title: "MERGE task", text: long },
    { kind: "ask", id: "ask:b", block: "block:b", title: "ASK B", text: long },
    { kind: "done", block: "block:c", title: "DONE C", text: "ready", verdict: { verdict: "reject", text: "" } },
  ];
  const home = { name: "Demo", inbox, queue: [], blocks: [], workSources: { linear: "stale" }, notices: { ask: "keep" } };
  const board = { ...home, revision: { epoch: "one", sequence: 2 } };
  const calls = [["board", { effort: "Demo" }]];
  assert.deepEqual(await transcript(["board", "--json"], board, "Demo"), {
    calls, out: JSON.stringify(home) + "\n", err: "", status: 0, handled: true,
  });
  assert.deepEqual(await transcript(["inbox"], board, "Demo"), {
    calls, out: JSON.stringify([
      { id: "pr:url", title: "MERGE task", subtitle: long },
      { id: "block:b", title: "ASK B", subtitle: long.slice(0, 160) },
      { id: "block:c", title: "DONE C", subtitle: "ready (reject before: -)" },
    ]) + "\n", err: "", status: 0, handled: true,
  });
  assert.equal(snapshotOperation("inbox", {}), "board");
  assert.equal((await transcript(["inbox"], { inbox: [] }, "Demo")).handled, false);
  assert.deepEqual((await transcript(["inbox"], board)).calls, []);
});

test("handoff preserves exact bytes, keeps final JSON and leaves text regeneration to the standalone path", async () => {
  const live = { text: "# Handoff\n\nlast line\n", at: "t", final: false };
  const final = { ...live, final: true };
  const calls = [["handoff", { effort: "Demo" }]];
  assert.deepEqual(await transcript(["handoff"], live, "Demo"), {
    calls, out: live.text, err: "", status: 0, handled: true,
  });
  assert.deepEqual(await transcript(["handoff", "--json"], final, "Demo"), {
    calls, out: JSON.stringify(final) + "\n", err: "", status: 0, handled: true,
  });
  assert.deepEqual(await transcript(["handoff"], final, "Demo"), {
    calls, out: "", err: "", status: 0, handled: false,
  });
  assert.deepEqual(await transcript(["handoff"], Error("lost reply"), "Demo"), {
    calls, out: "", err: "lost reply\n", status: 1, handled: undefined,
  });
});
