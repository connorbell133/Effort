import assert from "node:assert/strict";
import { test } from "node:test";
import { boardDetails, withoutBlockStatus } from "./readProjections.ts";

const block = (id: string, extra: Record<string, unknown> = {}) => ({
  id, name: id.slice(6), folder: "qa-opus-repo", role: "agent", state: "", since: null, tickets: [], task: "", prs: [],
  ...extra,
});

test("board.details gives each block the status every view shows, not only Rex's raw state (EFT-344)", () => {
  const data = {
    session: "Demo", sid: "session:1", prs: [], merge: [], progress: [], compare: {}, checkouts: [],
    blocks: [
      block("block:lead", { role: "orchestrator" }), // a plain command: Rex reports no state
      block("block:ask", { state: "blocked", question: "Which?" }),
      block("block:busy", { state: "working" }),
      block("block:told", { state: "idle" }),
      block("block:fine", { state: "done", verdict: { verdict: "accepted", text: "ok" } }),
    ],
    asks: [{ id: "block:ask" }], done: [{ id: "block:told" }],
    agent_blocks: [], cfg: { theme: "dark" }, recorder: null,
  };
  const home = { revision: { epoch: "e", sequence: 1, observedAt: "2026-12-16T05:00:00Z" }, tickets: [], checkouts: [] };
  const details = boardDetails(data, home as never);
  assert.deepEqual(details.blocks.map(b => [b.id, b.state, b.status]), [
    ["block:lead", "", "idle"],
    ["block:ask", "blocked", "needs-you"],
    ["block:busy", "working", "working"],
    ["block:told", "idle", "done"],
    ["block:fine", "done", "accepted"],
  ]);
  const legacy = withoutBlockStatus(details);
  assert.equal(legacy.blocks.length, details.blocks.length);
  assert.ok(legacy.blocks.every(b => !Object.hasOwn(b, "status")));
  assert.equal(details.blocks[0]?.status, "idle", "a legacy read must not change the cached projection");
});
