import assert from "node:assert/strict";
import { test } from "node:test";
import type { Client } from "@effort/client-ts";
import { commandMetadata } from "./commandMetadata.ts";
import { runShell } from "./shell/run.ts";
import { runSnapshot, snapshotOperation } from "./snapshots.ts";

async function transcript(args: string[], reply: unknown, effort?: string, color = false) {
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
    exit: code => { status = code; }, withInterruption: fn => fn(new AbortController().signal), color,
  });
  return { calls, out, err, status, handled };
}

test("global portfolio snapshots preserve all rows and never resolve a caller", async () => {
  const rows = [{ name: "Plain", live: true, effort: false }, { name: "Closed", live: false, inbox: null }];
  assert.deepEqual(await transcript(["portfolio", "--json"], rows), {
    calls: [["portfolio", {}]], out: JSON.stringify(rows) + "\n", err: "", status: 0, handled: true,
  });
  assert.deepEqual(await transcript(["portfolio"], [{ session: "Other", counts: { working: 2, blocked: 1 } }]), {
    calls: [["portfolio.programs", {}]], out: "Other: blocked 1 working 2\n", err: "", status: 0, handled: true,
  });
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

test("blocks and tickets project text and JSON from the same observed Board", async () => {
  const b = {
    id: "block:worker", name: "Worker", role: "agent", state: "working", task: "", tickets: ["EFT-193"],
    prs: [{ repo: "example/effort", n: 170 }], holds: ["src"], ports: [4000], shared: [], now: "Reading",
    verdict: null, decision: "", unfinished: "", done: "",
  };
  const child = { id: "EFT-193", title: "Read Board", state: "Building", parent: "EFT-165",
    prs: ["https://example.test/pull/170"], burst: "Worker" };
  const reply = { asks: [], done: [], blocks: [b, { ...b, role: "cockpit" }], tickets: [child] };
  const blocks = await transcript(["blocks"], reply, "Demo");
  assert.deepEqual(blocks.calls, [["board.details", { effort: "Demo" }]]);
  assert.equal(blocks.out, "Worker                 agent        working    -     EFT-193                      effort#170     :4000 src                      Reading\n");
  const tickets = await transcript(["tickets", "eft-165", "--json"], reply, "Demo");
  assert.deepEqual(tickets.calls, blocks.calls);
  assert.equal(tickets.out, JSON.stringify([child]) + "\n");
  assert.equal((await transcript(["tickets", "Other"], reply, "Demo")).out, "no subtickets of Other\n");
});

test("archive display consumes a verified inventory without exposing transport metadata", async () => {
  const result = await transcript(["archived"], { session: null, observedAt: "now", rows: [] }, "Demo");
  assert.deepEqual(result.calls, [["archived.inventory", { effort: "Demo" }]]);
  assert.equal(result.out, "nothing archived\n");
  assert.equal((await transcript(["archived", "--json"], { session: null, observedAt: "now", rows: [] }, "Demo")).out, "[]\n");
  assert.equal((await transcript(["archived"], Error("Rex link down"), "Demo")).err, "Rex link down\n");
});

test("board writes colour only to a terminal that takes it: never into a pipe or with NO_COLOR (EFT-303)", async () => {
  const details = {
    session: "Demo", revision: { observedAt: "2026-12-16T05:00:00Z" }, merge: [], asks: [], progress: [],
    agents: ["block:w"], blocks: [{ id: "block:w", name: "Worker", folder: "Agents", state: "working", since: "2026-12-16T04:00:00Z" }],
    checkouts: [], checkoutTree: [],
  };
  const plain = await transcript(["board"], details, "Demo");
  assert.equal(plain.status, 0);
  assert.match(plain.out, /^ Demo  \d\d:\d\d:\d\d\n\n▌ INBOX \(0\)/);
  assert.doesNotMatch(plain.out, /\x1b\[/);
  assert.match((await transcript(["board"], details, "Demo", true)).out, /\x1b\[1;97;45m Demo \x1b\[0m/);
});

test("the text board keeps a 12-character folder apart from the name, and shows each block's status as the app does (EFT-344)", async () => {
  const at = "2026-12-16T05:00:00Z";
  const details = {
    session: "Demo", revision: { observedAt: at }, merge: [], asks: [], progress: [{ id: "EFT-12345678", title: "Long id", children: [] }],
    agents: ["block:lead", "block:w", "block:old"], checkouts: [], checkoutTree: [],
    blocks: [
      // A plain-command Orchestrator: Rex reports no state, the engine's status says idle.
      { id: "block:lead", name: "Orchestrator", folder: "qa-opus-repo", state: "", status: "idle", since: null },
      { id: "block:w", name: "A burst with a very long name", folder: "a-folder-longer-than-twelve", state: "blocked", status: "needs-you", since: null },
      // An older engine sends no status: its raw state is shown.
      { id: "block:old", name: "Old", folder: "f", state: "working", since: null },
    ],
  };
  const lines = (await transcript(["board"], details, "Demo")).out.split("\n");
  const rows = lines.slice(lines.indexOf("▌ BLOCKS") + 1, lines.indexOf("▌ BLOCKS") + 4);
  assert.deepEqual(rows, [
    "  qa-opus-repo Orchestrator           idle           -",
    "  a-folder-lo… A burst with a very l… needs you      -",
    "  f            Old                    working        -",
  ]);
  assert.ok(lines.includes("  EFT-12345… 0/0  Long id"), lines.join("\n"));
});
