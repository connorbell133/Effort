import assert from "node:assert/strict";
import { test } from "node:test";
import type { Block, EffortHome, InboxItem, PR, Ticket } from "../../shared/effort";
import { agentRows, burstDraftProblem, dashboardIntro, dashboardUpkeeps, editText, effortKpis, engineMetric, needsYou, otherBlocks, pageOf, profileKey, upkeepInputs, upkeepPlan, GONE_HOLDS } from "./dashboard.logic.ts";
import { ticketStage, workTree } from "../../lib/effortWork.ts";
import { sessionKind, UNMANAGED_SESSION_NOTE } from "../../lib/effortState.logic.ts";

const b = (id: string, role: Block["role"], state = "idle", parent: string | null = null) =>
  ({ id, name: id, role, state, parent }) as Block;
const pr = (n: number, state: PR["state"], merge_ready = false) => ({ url: `u${n}`, n, state, merge_ready }) as PR;
const tk = (id: string, parent: string | null, state: string, prs: string[] = []): Ticket => ({ id, title: id, state, parent, prs });
const ask = (id: string, kind: InboxItem["kind"]) => ({ id, kind }) as InboxItem;
const home = (h: Partial<EffortHome>) =>
  ({ orchestrator: "o", blocks: [], inbox: [], prs: [], tickets: [], ...h }) as EffortHome;

test("effortKpis counts working agents, actionable inbox items, done bursts, open merge-ready PRs and live bursts", () => {
  const k = effortKpis(
    home({
      blocks: [b("o", "orchestrator", "working"), b("a", "agent", "working"), b("d", "agent", "done"), b("s", "service", "working")],
      inbox: [ask("1", "ask"), ask("2", "done"), ask("3", "ask")],
      prs: [pr(1, "open", true), pr(2, "merged", true), pr(3, "open")],
    }),
  );
  assert.deepEqual(k, { working: 2, needsYou: 2, done: 1, mergeReady: 1, liveBursts: 1 }, "a done burst is not live");
});

test("needsYou puts asks first, then merge-ready and leaves DONEs out", () => {
  const order = needsYou(home({ inbox: [ask("d1", "done"), ask("m1", "merge"), ask("a1", "ask"), ask("a2", "ask")] }));
  assert.deepEqual(order.map((i) => i.id), ["a1", "a2", "m1"]);
});

test("agentRows puts the orchestrator first and nests bursts; otherBlocks orders services, recorders, shells", () => {
  const h = home({
    blocks: [b("sh", "shell"), b("c", "agent", "idle", "a"), b("rec", "recorder"), b("a", "agent"), b("o", "orchestrator"), b("svc", "service"), b("board", "cockpit")],
  });
  assert.deepEqual(agentRows(h).map((r) => `${r.block.id}:${r.depth}`), ["o:0", "a:0", "c:1"]);
  assert.deepEqual(otherBlocks(h).map((x) => x.id), ["svc", "rec", "sh"]);
});

test("a cyclic burst family stays visible, with its descendants under the right parent", () => {
  const h = home({ blocks: [b("x", "agent", "idle", "y"), b("child", "agent", "idle", "x"), b("y", "agent", "idle", "x")] });
  assert.deepEqual(agentRows(h).map((r) => [r.block.id, r.depth]), [["x", 0], ["child", 1], ["y", 0]]);
});

test("ticketStage follows tickets.progress: merged > open PR > started > todo", () => {
  const prs = new Map([pr(1, "merged"), pr(2, "open")].map((p) => [p.url, p]));
  assert.equal(ticketStage(tk("t", "p", "In Progress", ["u1"]), prs), "done");
  assert.equal(ticketStage(tk("t", "p", "Done"), prs), "done");
  assert.equal(ticketStage(tk("t", "p", "In Progress", ["u2"]), prs), "review");
  assert.equal(ticketStage(tk("t", "p", "In Progress"), prs), "doing");
  assert.equal(ticketStage(tk("t", "p", "review"), prs), "review"); // board stage without a linked PR
  assert.equal(ticketStage(tk("t", "p", "Todo"), prs), "todo");
});

test("workTree groups children under parents, keeps orphans as parents, and lists PRs no ticket names", () => {
  const w = workTree(
    home({
      tickets: [tk("p", null, "In Progress"), tk("c1", "p", "Done"), tk("c2", "p", "Todo"), tk("orphan", "gone", "Todo", ["u1"])],
      prs: [pr(1, "open"), { ...pr(2, "open"), via: "burst" }, { ...pr(3, "open"), via: null }],
    }),
  );
  assert.deepEqual(w.parents.map((p) => p.ticket.id), ["p", "orphan"]);
  assert.deepEqual(w.parents[0]!.counts, { done: 1, review: 0, doing: 0, todo: 1 });
  assert.deepEqual(w.loosePrs.map((p) => p.n), [2]);
  assert.deepEqual(w.otherPrs.map((p) => p.n), [3]); // not the effort's: the folded list
});

test("profileKey and editText match what config set takes", () => {
  assert.equal(profileKey("ui", "model"), "burst.profiles.ui.model");
  assert.equal(profileKey("ui", "model", true), "profiles.ui.model");
  assert.equal(editText("opus"), "opus");
  assert.equal(editText(["pr-proof"]), '["pr-proof"]');
  assert.equal(editText(600), "600");
  assert.equal(editText(null), "");
});

test("upkeepPlan: sweep lines become sections, folders by name, repeats once, the CLI hint dropped", () => {
  const plan = upkeepPlan([
    "kept /wt/demo-example-b: its branch has commits that are not in the merged PR",
    "would remove /wt/demo-example-a and branch feat/example-a (#2 merged)",
    "kept /wt/rex-effort-mac-app: Orchestrator still works in it",
    "kept /wt/rex-effort-mac-app: Orchestrator still works in it",
    "would retire sample-chat",
    "/repo/rex-effort: main is up to date",
    "would forget 2 finished bursts: sample-menu, sample-review",
    "rex-effort sweep --yes does it",
    "something new",
    "would tidy something new",
  ]);
  assert.deepEqual(plan.map((s) => [s.key, s.items.map((i) => i.name)]), [
    ["retire", ["sample-chat"]],
    ["remove", ["demo-example-a"]],
    ["forget", ["sample-menu", "sample-review"]],
    ["update", ["rex-effort"]],
    ["kept", ["demo-example-b", "rex-effort-mac-app"]],
    // A line the plan does not know reads in the app's words, never as the CLI's `would …`.
    ["other", ["Something new", "Tidy something new"]],
  ]);
  assert.deepEqual(plan[1]!.items[0], { name: "demo-example-a", detail: "feat/example-a · #2 merged", title: "/wt/demo-example-a", id: "/wt/demo-example-a" });
});

test("upkeepPlan: every change sweep offers can be unticked, and kept rows never count as changes", () => {
  const plan = upkeepPlan([
    "would update /Users/me/Effort (main)",
    "would free the holds of 2 blocks that are gone",
    "kept /Users/me/Other: it has uncommitted changes",
    "kept fork docs (/wt/docs): Writer still works in it",
  ]);
  assert.deepEqual(plan.map((s) => [s.key, s.items.map((i) => i.id ?? null)]), [
    ["update", ["/Users/me/Effort"]],
    ["kept", [null, null]],
    ["other", [GONE_HOLDS]],
  ]);
  assert.deepEqual(plan[0]!.items[0], { name: "Effort", detail: "Fast-forward main", title: "/Users/me/Effort", id: "/Users/me/Effort" });
  assert.deepEqual(plan[1]!.items[1], { name: "fork docs (/wt/docs)", detail: "Writer still works in it" });
  const offered = plan.filter((s) => s.key !== "kept").flatMap((s) => s.items);
  assert.ok(offered.every((i) => i.id), "a change without an id would render a disabled checkbox");
});

test("upkeepPlan: a checkout that was only fetched is kept, not counted as updated", () => {
  assert.deepEqual(upkeepPlan(["/Users/me/My Repo: on feat/x, fetched only", "/repo/b: main is up to date"]), [
    { key: "update", label: "Update checkouts", items: [{ name: "b", detail: "main is up to date", title: "/repo/b" }] },
    { key: "kept", label: "Kept", items: [{ name: "My Repo", detail: "on feat/x, fetched only", title: "/Users/me/My Repo" }] },
  ]);
});

test("pageOf slices pages in order, clamps a page past a shrunk list and keeps one page when empty", () => {
  const items = [1, 2, 3, 4, 5, 6, 7];
  assert.deepEqual(pageOf(items, 0, 5), { items: [1, 2, 3, 4, 5], page: 0, pages: 2 });
  assert.deepEqual(pageOf(items, 1, 5), { items: [6, 7], page: 1, pages: 2 });
  assert.deepEqual(pageOf(items.slice(0, 3), 1, 5), { items: [1, 2, 3], page: 0, pages: 1 });
  assert.deepEqual(pageOf([], 4, 5), { items: [], page: 0, pages: 1 });
  assert.deepEqual(pageOf(items, -1, 5).page, 0);
});

test("engineMetric warns that the engine is stopped only for an effort, not for a plain session the engine watches", () => {
  assert.deepEqual(engineMetric("serve", "effort"), { value: "Running", warn: false });
  assert.deepEqual(engineMetric("board", "effort"), { value: "Board", warn: false });
  assert.deepEqual(engineMetric(null, "effort"), { value: "Stopped", warn: true }, "an adopted effort with no one acting");
  const plain = engineMetric(null, "session");
  assert.equal(plain.value, "Watching", "an un-adopted session served by the running engine");
  assert.equal(plain.warn, false);
  assert.ok(plain.title);
  assert.deepEqual(engineMetric(null, null), { value: "Stopped", warn: true }, "no portfolio row yet keeps the old reading");
});

test("a plain session's dashboard says it is not an effort and offers no effort upkeep (EFT-318)", () => {
  const plain = sessionKind({ effort: false });
  assert.deepEqual(dashboardUpkeeps(plain, true), ["doctor"]);
  assert.deepEqual(dashboardUpkeeps(plain, false), []);
  assert.deepEqual(dashboardIntro(plain), { description: UNMANAGED_SESSION_NOTE, makeEffort: true });
  const effort = sessionKind({ effort: true });
  assert.deepEqual(dashboardUpkeeps(effort, true), ["doctor", "sweep", "retire", "close"]);
  assert.deepEqual(dashboardUpkeeps(effort, false), ["sweep", "retire", "close"]);
  assert.equal(dashboardIntro(effort).makeEffort, false);
  // Not listed yet: neither the effort actions nor Make this an effort until the portfolio answers.
  assert.deepEqual(dashboardUpkeeps(sessionKind(undefined), true), ["doctor"]);
  assert.equal(dashboardIntro(sessionKind(undefined)).makeEffort, false);
});

test("a project profile's edit box says why the engine would refuse its text (EFT-308)", () => {
  assert.match(burstDraftProblem("burst.profiles.ui.prompt", "../../etc/passwd")!, /^Profile ui prompt: .*not a path/);
  assert.match(burstDraftProblem("burst.profiles.ui.dir", "relative")!, /An absolute folder/);
  assert.match(burstDraftProblem("burst.profiles.ui.skills", '["a","a"]')!, /Listed more than once: a/);
  assert.match(burstDraftProblem("burst.profiles.qa", '{"agent":"codex","prompt":"/etc/passwd"}')!, /^Profile qa prompt/);
  assert.equal(burstDraftProblem("burst.profiles.ui.prompt", "ui.md"), null);
  assert.equal(burstDraftProblem("burst.profiles.ui.prompt", ""), null, "an empty box resets");
  assert.equal(burstDraftProblem("since_days", "../x"), null, "not a burst key");
});

test("a cleanup preview reloads when the effort's blocks, queue or checkouts change, not when a block's status flips", () => {
  const block = (id: string, status: string) => ({ id, role: "agent", name: id, status }) as unknown as EffortHome["blocks"][number];
  const home = (blocks: EffortHome["blocks"], changes = 0) =>
    ({ blocks, queue: [], checkouts: [{ path: "/w", branch: "main", head: "a", changes, blocks: blocks.map((b) => b.id) }] }) as unknown as EffortHome;
  const before = upkeepInputs(home([block("block:lead", "working"), block("block:qa", "idle")]));
  assert.equal(upkeepInputs(home([block("block:qa", "working"), block("block:lead", "idle")])), before);
  assert.notEqual(upkeepInputs(home([block("block:lead", "idle")])), before);
  assert.notEqual(upkeepInputs(home([block("block:lead", "working"), block("block:qa", "idle")], 1)), before);
  assert.equal(upkeepInputs(null), null);
});
