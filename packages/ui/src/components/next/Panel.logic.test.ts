import assert from "node:assert/strict";
import { test } from "node:test";

import type { Block, EffortHome, PR } from "../../shared/effort";
import { blockWork, burstDetails, checkoutLanes, contextUse, fileView, parsePatch, verdictText, verdictView, workRows } from "./Panel.logic.ts";

const pr = (over: Partial<PR>): PR => ({ repo: "acme/storefront", n: 1, url: "https://example.test/1", title: "A change", state: "open", ci: "pass", review: null, merge_ready: false, tickets: [], block: null, via: "burst", ...over });

const block = (over: Partial<Block>): Block =>
  ({ id: "b1", name: "cart-summary", role: "agent", state: "working", folder: null, placed: true, host: "local", cwd: "/repo", ports: [], holds: [], now: "", task: "Show tax", ticket: null, prs: [], parent: null, profile: "ui", until: "green", checks: ["test"], unfinished: null, transcript: null, brief: null, report: null, branch: "cart-summary", harness: "claude", since: null, ...over }) as Block;

test("a pull request shares a row with the ticket it names; other tickets get their own row first", () => {
  const rows = workRows({
    tickets: [
      { id: "EFT-210", title: "Checkout redesign", state: "In Progress", parent: null, prs: [] },
      { id: "EFT-212", title: "Payment form", state: "In Review", parent: "EFT-210", prs: [] },
      { id: "EFT-214", title: "Cart summary", state: "In Review", parent: "EFT-210", prs: [] },
    ],
    prs: [
      pr({ n: 119, url: "u119", state: "merged", tickets: ["EFT-214"] }),
      pr({ n: 126, url: "u126", merge_ready: true, tickets: ["EFT-212"] }),
    ],
  });
  assert.deepEqual(rows.map((r) => [r.kind, r.reference, r.ticket, r.status, r.tone]), [
    ["ticket", "EFT-210", undefined, "2 in review", "plain"],
    ["pullRequest", "#126", "EFT-212", "Ready to merge", "needs"],
    ["pullRequest", "#119", "EFT-214", "Merged", "merged"],
  ]);
});

test("a block with no pull request shows its ticket alone", () => {
  assert.deepEqual(blockWork(block({ ticket: "EFT-217" }), { tickets: [] }).map((r) => [r.kind, r.title]), [["ticket", "EFT-217"]]);
  assert.equal(blockWork(block({ ticket: "EFT-217", prs: [pr({ ci: "fail" })] }), { tickets: [] })[0]!.status, "Checks failed");
});

test("a verdict shows only once the burst has finished, and says who gave it", () => {
  const home = { orchestrator: "o1", inbox: [] };
  assert.equal(verdictView(block({}), home), null);
  assert.deepEqual(verdictView(block({ reported_done: true }), home), { state: "waiting", reason: "" });
  assert.equal(verdictView(block({ reported_done: true }), { orchestrator: null, inbox: [] })!.state, "none");
  const rejected = { verdict: "rejected" as const, text: "refund tests are missing", at: "", done: null, by: "o1" };
  assert.equal(verdictView(block({ verdict: rejected }), home)!.state, "rejected");
  assert.equal(verdictView(block({ verdict: { ...rejected, by: null } }), home)!.state, "youRejected");
  assert.equal(verdictView(block({ verdict: { ...rejected, stale_at: "2026-01-01" } }), home), null);
  assert.equal(verdictText("rejected", "refund tests are missing"), "Rejected: refund tests are missing");
});

test("a shell shows its command and port; a burst its task and how it finishes", () => {
  const home = { blocks: [block({ id: "p1", name: "payment-form" })], tickets: [] };
  const shell = burstDetails(block({ role: "shell" as Block["role"], name: "pnpm dev", ports: [5173], parent: "p1", until: null, profile: null }), home, null);
  assert.deepEqual([shell.shell, shell.text, shell.port, shell.finish, shell.setup[0]], [true, "pnpm dev", 5173, "", { label: "Started by", value: "payment-form", code: undefined }]);
  const burst = burstDetails(block({}), home, null);
  assert.deepEqual([burst.shell, burst.text, burst.finish, burst.port], [false, "Show tax", "Until green, with checks: test", null]);
});

test("context is known only when the harness said its window", () => {
  assert.equal(contextUse({ context: { used: 10, window: null, at: null } }), null);
  assert.deepEqual(contextUse({ context: { used: 176_000, window: 200_000, at: null } }), { used: 88, low: true });
});

test("checkouts list forks under the main checkout, with what is wrong and uncommitted work", () => {
  const checkout = (path: string, over: object) => ({ path, main: "/repo", kind: "worktree", branch: path.split("/").pop(), head: null, base: null, base_commit: null, parent: null, made_by: null, writer: null, helpers: [], writers: 1, blocks: [], changes: 0, pr: null, orphan: false, missing: false, ...over });
  const home = {
    name: "checkout", host: "local", orchestrator: null, inbox: [], prs: [], tickets: [],
    blocks: [block({ id: "b1", cwd: "/repo/.worktrees/cart-summary", checkout: "/repo/.worktrees/cart-summary" })],
    checkouts: [checkout("/repo", { kind: "main", branch: "main" }), checkout("/repo/.worktrees/cart-summary", { parent: "/repo", blocks: ["b1"], writer: "cart-summary", changes: 3, writers: 2 })],
  } as unknown as EffortHome;
  const { lanes, trouble } = checkoutLanes(home, false);
  assert.deepEqual(lanes.map((l) => [l.branch, l.fork, l.changes, l.trouble, l.agents.map((a) => a.status)]), [
    ["main", false, "", "", []],
    ["cart-summary", true, "3 uncommitted", "Two writers", ["running"]],
  ]);
  assert.equal(trouble, 1);
});

test("a patch becomes numbered lines, removed lines numbered from the old file", () => {
  const patch = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -41,3 +41,4 @@ head\n const items = useCart();\n-const total = sum(items);\n+const totals = useTotals(items);\n+const { tax } = totals;\n \n\\ No newline at end of file\n";
  assert.deepEqual(parsePatch(patch).map((r) => [r.number, r.change, r.code]), [
    [41, "same", "const items = useCart();"],
    [42, "removed", "const total = sum(items);"],
    [42, "added", "const totals = useTotals(items);"],
    [43, "added", "const { tax } = totals;"],
    [44, "same", ""],
  ]);
  assert.deepEqual(fileView({ path: "src/checkout/totals.ts", status: "added", additions: 58, deletions: 0 }), { path: "src/checkout/totals.ts", name: "totals.ts", folder: "src/checkout", added: 58, removed: undefined, change: "new" });
});
