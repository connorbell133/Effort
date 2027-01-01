import assert from "node:assert/strict";
import { test } from "node:test";
import type { Block, EffortSummary, InboxItem, PR } from "../../shared/effort";
import type { SidebarProject } from "../Sidebar.logic.ts";
import { burstRows, effortRow, pixelStatus, projectCounts } from "./Sidebar.logic.ts";

const block = (id: string, over: Partial<Block> = {}) =>
  ({ id, name: id, role: "agent", profile: "ui", parent: null, state: "idle", prs: [], ports: [], harness: "claude", since: null, unfinished: null, ...over }) as Block;
const item = (kind: InboxItem["kind"], blockId: string, text = "") => ({ id: `${kind}:${blockId}`, kind, block: blockId, title: blockId, text }) as InboxItem;
const pr = (over: Partial<PR>) => ({ state: "open", ci: null, review: null, merge_ready: false, ...over }) as PR;
const never = () => undefined;
const seen = () => Date.now();
const names = (rows: { name: string }[]) => rows.map((r) => r.name).join(",");

test("pixelStatus: finished work is unseen until opened, and anything that stopped short is failed", () => {
  assert.equal(pixelStatus("needs-you", false), "asks");
  assert.equal(pixelStatus("working", true), "running");
  assert.equal(pixelStatus("unfinished", false), "failed");
  assert.equal(pixelStatus("exited", false), "failed");
  assert.equal(pixelStatus("done", true), "unseen");
  assert.equal(pixelStatus("accepted", false), "idle");
  assert.equal(pixelStatus("idle", false), "waiting");
});

test("burstRows orders by status, keeps a burst's own bursts after it with an owner, and folds finished ones away", () => {
  const home = {
    orchestrator: "orch",
    blocks: [
      block("orch", { role: "orchestrator", profile: null }),
      block("old", { state: "exited" }),
      block("work", { state: "working", prs: [pr({})] }),
      block("tests", { parent: "work", state: "working", harness: "codex" }),
      block("ask", { state: "blocked" }),
      block("ship", { state: "done", prs: [pr({ merge_ready: true, ci: "pass" })] }),
      block("dev", { role: "service", profile: null, ports: [5173], parent: "work", state: "working", harness: null }),
    ],
    inbox: [item("ask", "ask", "Ship behind a flag?"), item("merge", "ship"), item("done", "ship")],
  };
  const { rows, finished, shells } = burstRows(home, { visitedAt: seen });
  assert.equal(names(rows), "ask,ship,work,tests");
  assert.deepEqual(rows[0]!.ask, { question: "Ship behind a flag?", reply: true });
  assert.equal(rows[1]!.note, "Ready to merge");
  assert.equal(rows[1]!.pullRequest, "ready");
  assert.equal(rows[2]!.pullRequest, "open");
  assert.equal(rows[3]!.owner, "work");
  assert.equal(rows[2]!.owner, undefined);
  // Two harnesses in the effort: each row says which it runs.
  assert.equal(rows[3]!.harness, "codex");
  assert.equal(names(finished), "old");
  assert.equal(finished[0]!.status, "failed");
  assert.deepEqual(shells.map((s) => [s.name, s.port, s.owner, s.status, s.close]), [["dev", ":5173", "work", "running", "Stop"]]);
});

test("burstRows hides the harness when every agent runs the same one, and keeps an unread or open finished burst in the list", () => {
  const home = { orchestrator: "orch", blocks: [block("orch", { role: "orchestrator", profile: null }), block("a", { state: "done" }), block("b", { state: "exited" })], inbox: [] };
  const unread = burstRows(home, { visitedAt: never });
  assert.equal(names(unread.rows), "a");
  assert.equal(unread.rows[0]!.status, "unseen");
  assert.equal(unread.rows[0]!.harness, null);
  assert.equal(names(burstRows(home, { visitedAt: seen, activeId: "b" }).rows), "b");
  assert.equal(names(burstRows(home, { visitedAt: seen, query: "b" }).rows), "b");
});

test("burstRows: top level only leaves out a burst's own bursts unless one asks, and the Team lead lists only what it burst", () => {
  const home = {
    orchestrator: "orch",
    blocks: [block("orch", { role: "orchestrator", profile: null }), block("a", { state: "working" }), block("a1", { parent: "a", state: "working" }), block("a2", { parent: "a" }), block("notes", { profile: null })],
    inbox: [item("ask", "a2", "Which one?")],
  };
  assert.equal(names(burstRows(home, { visitedAt: seen, topLevel: true }).rows), "a,a2,notes");
  assert.equal(names(burstRows(home, { visitedAt: seen, lead: true }).rows), "a,a2,a1");
});

const effort = (over: Partial<EffortSummary> = {}) =>
  ({ name: "checkout", session: "Checkout redesign", effort: true, host: "local", live: true, problems: [], needs_you: 0, orchestrator: "orch", archived: null, inbox: [], activity: [], ...over }) as EffortSummary;

test("effortRow says who is asking while closed, and only the orchestrator's own question while open", () => {
  const asking = effort({ inbox: [item("ask", "cart", "Old rounding?")], activity: [{ id: "cart", name: "cart-summary", role: "agent", profile: "ui", state: "blocked", since: null }] });
  assert.deepEqual([effortRow(asking, { visitedAt: seen, open: false }).status, effortRow(asking, { visitedAt: seen, open: false }).note], ["asks", "cart-summary is asking"]);
  assert.equal(effortRow(asking, { visitedAt: seen, open: true }).note, undefined);
  const own = effort({ inbox: [item("ask", "orch", "Run the migration?"), item("merge", "cart")] });
  assert.equal(effortRow(own, { visitedAt: seen, open: true }).note, "Run the migration?");
  const two = effort({ inbox: [item("ask", "a"), item("merge", "b")] });
  assert.equal(effortRow(two, { visitedAt: seen, open: false }).note, "2 need you");
  const ready = effort({ inbox: [item("merge", "pay")] });
  assert.equal(effortRow(ready, { visitedAt: seen, open: false }).note, "pay is ready to merge");
});

test("effortRow: a problem or a gone session is failed, working is running, and the Team lead is named so", () => {
  assert.deepEqual([effortRow(effort({ problems: ["no orchestrator"] }), { visitedAt: seen, open: false }).status, effortRow(effort({ problems: ["no orchestrator"] }), { visitedAt: seen, open: false }).note], ["failed", "no orchestrator"]);
  assert.equal(effortRow(effort({ live: false }), { visitedAt: seen, open: false }).note, "Session gone");
  const working = effort({ activity: [{ id: "a", name: "a", role: "agent", profile: "ui", state: "working", since: null }] });
  assert.equal(effortRow(working, { visitedAt: seen, open: false }).status, "running");
  const lead = effortRow(effort(), { visitedAt: seen, open: false, lead: true });
  assert.deepEqual([lead.kind, lead.name, lead.status, lead.id], ["lead", "Team lead", "waiting", "orch"]);
});

test("projectCounts adds up the lead and the efforts, and says nothing when nothing needs you", () => {
  const project = (efforts: EffortSummary[], lead: EffortSummary | null = null) => ({ key: "k", host: "local", name: "storefront", lead, efforts }) as SidebarProject;
  assert.equal(projectCounts(project([effort()])).text, "");
  const busy = project([effort({ inbox: [item("ask", "a"), item("merge", "b")] }), effort({ problems: ["x"] })], effort({ inbox: [item("ask", "c")] }));
  assert.deepEqual(projectCounts(busy), { needsYou: 3, failed: 1, text: "3 need you  ·  1 failed" });
  assert.equal(projectCounts(project([effort({ inbox: [item("ask", "a")] })])).text, "1 needs you");
});
