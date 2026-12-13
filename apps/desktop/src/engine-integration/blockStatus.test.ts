import assert from "node:assert/strict";
import { test } from "node:test";
import type { Block, EffortHome, InboxItem, Verdict } from "../../../../engine/node/src/shared/effort.ts";
import { blockStatus, statusIn, statusLine, type BlockStatus } from "../../../../engine/node/src/shared/blockStatus.ts";
import { mapLanes } from "../../../../engine/node/src/shared/checkoutMap.ts";
import { effortKpis } from "../../../web/src/components/dashboard/dashboard.logic.ts";
import { homeSource } from "../../../web/src/components/dashboard/CheckoutMap.logic.ts";
import { agentRows, finishedAgents, needsYou } from "../../../web/src/components/Sidebar.logic.ts";
import { finished } from "../../../web/src/lib/blocks.ts";

const accepted: Verdict = { verdict: "accepted", text: "", at: "2026-12-12T11:08:00Z", done: null, by: "o" };
const burst = (over: Partial<Block> = {}): Block =>
  ({ id: "b", name: "BURST-1", role: "agent", state: "idle", now: "", task: "add done()", prs: [], parent: null,
    profile: "backend", unfinished: null, verdict: null, checkout: "/w/b", checkout_role: "writer", since: null, ...over }) as Block;
const item = (kind: InboxItem["kind"], over: Partial<InboxItem> = {}): InboxItem =>
  ({ id: `${kind}:b`, kind, block: "b", title: `${kind} BURST-1`, text: "?", ...over }) as InboxItem;
const home = (b: Block, inbox: InboxItem[] = []): EffortHome =>
  ({ name: "e", session: "e", host: "local", orchestrator: null, blocks: [b], inbox, prs: [], tickets: [], at: "",
    checkouts: [{ path: "/w/b", main: "/r", kind: "worktree", branch: "b", head: null, base: "main", base_commit: null,
      parent: null, made_by: "BURST-1", writer: "BURST-1", helpers: [], writers: 1, blocks: ["b"], changes: 0, pr: null,
      orphan: false, missing: false }] }) as EffortHome;

/** What every view says about the one burst in `h`. */
function views(h: EffortHome) {
  const b = h.blocks[0]!;
  const k = effortKpis(h);
  const map = mapLanes([homeSource(h)]).flatMap((l) => l.agents)[0]!.state;
  const sidebar = agentRows(h.blocks, { inbox: h.inbox, show: "active", sort: "status", query: "", activeId: null });
  return {
    status: statusIn(b, h.inbox),
    needsYou: needsYou(b, h.inbox),
    counted: { working: k.working, needsYou: k.needsYou, done: k.done, live: k.liveBursts },
    map,
    // the right panel's Bursts tab: under Completed
    completed: finished(b, h.inbox),
    // the sidebar's Active filter and its Retire finished
    activeInSidebar: sidebar.rows.some((r) => r.block.id === b.id),
    retirable: finishedAgents(h.blocks, h.inbox).length === 1,
  };
}

test("one burst has one status in Blocks, the sidebar, the checkout map, the counts and the Bursts tab", () => {
  // P2 alpha 3: reported done, accepted, but its PR check is unmet (no remote) and Codex's screen still waits.
  const acceptedBurst = views(home(burst({ state: "done", unfinished: "open the pull request", verdict: accepted })));
  assert.deepEqual(acceptedBurst, {
    status: "accepted", needsYou: false, counted: { working: 0, needsYou: 0, done: 1, live: 0 }, map: "done",
    completed: true, activeInSidebar: false, retirable: true,
  });
  // P2 beta 6: Rex says done, but a check is unmet: Unfinished everywhere, not "done" in the map or Completed.
  const unfinished = views(home(burst({ state: "done", unfinished: "open the pull request" })));
  assert.deepEqual(unfinished, {
    status: "unfinished", needsYou: false, counted: { working: 0, needsYou: 0, done: 0, live: 1 }, map: "unfinished",
    completed: false, activeInSidebar: true, retirable: false,
  });
  // A DONE line in the inbox counts as done in every view, even before Rex's state says so.
  const reported = views(home(burst({ state: "idle" }), [item("done")]));
  assert.deepEqual([reported.status, reported.counted.done, reported.map, reported.completed], ["done", 1, "done", true]);
  // An ask: Needs you everywhere.
  const asking = views(home(burst({ state: "working" }), [item("ask")]));
  assert.deepEqual([asking.status, asking.needsYou, asking.counted.needsYou, asking.map, asking.counted.working], ["needs-you", true, 1, "needs-you", 0]);
  // Rex's "blocked" with its question answered (no ask in the inbox) is not Needs you anywhere.
  const answered = views(home(burst({ state: "blocked", now: "waiting for approval" })));
  assert.deepEqual([answered.status, answered.needsYou, answered.map], ["idle", false, "idle"]);
  // Working: working everywhere, and live.
  const working = views(home(burst({ state: "working" })));
  assert.deepEqual([working.status, working.counted.working, working.counted.live, working.map], ["working", 1, 1, "working"]);
});

test("blockStatus: an ask wins; a stale acceptance is judged again; statusLine never says waiting for approval unless it is", () => {
  const order: [Partial<Block>, { asks: boolean; reported?: boolean }, BlockStatus][] = [
    [{ state: "working", verdict: accepted }, { asks: true }, "needs-you"],
    [{ state: "working", verdict: accepted }, { asks: false }, "working"],
    [{ state: "idle", unfinished: "x", verdict: { ...accepted, stale_at: "2026-12-12T11:09:00Z" } as Verdict }, { asks: false }, "unfinished"],
    [{ state: "exited" }, { asks: false }, "exited"],
    [{ state: "idle" }, { asks: false, reported: true }, "done"],
  ];
  for (const [over, flags, want] of order) assert.equal(blockStatus(burst(over), flags), want, JSON.stringify(over));
  const blocked = burst({ state: "blocked", now: "waiting for approval" });
  assert.equal(statusLine(blocked, "working"), "add done()");
  assert.equal(statusLine(blocked, "needs-you"), "waiting for approval");
  assert.equal(statusLine(burst({ unfinished: "open the PR", verdict: accepted }), "accepted"), "add done()");
  assert.equal(statusLine(burst({ unfinished: "open the PR" }), "unfinished"), "Unfinished: open the PR");
});
