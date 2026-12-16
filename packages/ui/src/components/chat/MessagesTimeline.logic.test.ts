import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatMessage } from "../../shared/effort";
import { elapsed, withoutHint, deriveTimelineRows, historyMarker, imageLabel, reuseRows, toolInputSummary, workGroupSummary } from "./MessagesTimeline.logic.ts";

const m = (id: string, role: ChatMessage["role"], name = ""): ChatMessage => ({
  id,
  role,
  text: id,
  at: null,
  ...(role === "tool" ? { tool: { name, input: "" } } : {}),
});

test("tool calls group, and every group but the last folds", () => {
  const rows = deriveTimelineRows([
    m("u1", "user"),
    m("t1", "tool", "Bash"),
    m("t2", "tool", "Read"),
    m("a1", "assistant"),
    m("a2", "assistant"),
    m("t3", "tool", "Bash"),
    m("t4", "tool", "Bash"),
  ]);
  assert.deepEqual(rows.map((r) => r.kind), ["message", "work", "message", "message", "work"]);
  assert.equal(rows[1]!.kind === "work" && rows[1]!.collapsible, true);
  assert.equal(rows[4]!.kind === "work" && rows[4]!.collapsible, false);
  assert.equal(rows[2]!.kind === "message" && rows[2]!.groupedWithNext, true);
  assert.equal(rows[3]!.kind === "message" && rows[3]!.groupedWithPrevious, true);
});

test("summary counts by kind", () => {
  assert.equal(
    workGroupSummary([m("1", "tool", "Bash"), m("2", "tool", "Bash"), m("3", "tool", "Read")]),
    "Ran 2 commands, read a file",
  );
});

test("toolInputSummary shows the telling field of JSON input, and plain input as is", () => {
  assert.equal(toolInputSummary(JSON.stringify({ command: "gh pr\n checks 16", timeout: 5 }, null, 2)), "gh pr checks 16");
  assert.equal(toolInputSummary(JSON.stringify({ limit: 3, file_path: "/a/b.ts" })), "/a/b.ts");
  assert.equal(toolInputSummary("pnpm typecheck"), "pnpm typecheck");
  assert.equal(toolInputSummary("{}"), "{}");
});

test("a tool call with rex-effort actions is a row of its own, between work groups; one without stays in its group", () => {
  const act = { ...m("t2", "tool", "Bash"), tool: { name: "Bash", input: "", actions: [{ effort: "e", at: "2026-12-07T00:00:00Z", by: null, action: "note" as const, text: "x" }] } };
  const rows = deriveTimelineRows([m("t1", "tool", "Bash"), act, m("t3", "tool", "Bash"), m("t4", "tool", "Read")]);
  assert.deepEqual(rows.map((r) => [r.kind, r.kind === "work" ? r.entries.map((e) => e.id) : r.id]), [
    ["work", ["t1"]], ["actions", "t2"], ["work", ["t3", "t4"]],
  ]);
});

test("rows equal to the last ones keep their objects; a grown work group and a regrouped message do not", () => {
  const [u, t1, a] = [m("u", "user"), m("t1", "tool", "Bash"), m("a", "assistant")];
  const prev = deriveTimelineRows([u, t1]);
  const t2 = m("t2", "tool", "Read");
  const grown = reuseRows(prev, deriveTimelineRows([u, t1, t2]));
  assert.equal(grown[0], prev[0], "the user message row");
  assert.notEqual(grown[1], prev[1], "the work group took a call");
  const next = reuseRows(grown, deriveTimelineRows([u, t1, t2, a]));
  assert.equal(next[0], grown[0]);
  assert.equal(next[1], grown[1]);
  const a2 = m("a2", "assistant");
  const more = reuseRows(next, deriveTimelineRows([u, t1, t2, a, a2]));
  assert.notEqual(more[2], next[2], "now grouped with the next message");
});

test("an image row names the file a Read read, or just image, with its size", () => {
  assert.equal(imageLabel('{"file_path": "/a/b/shot.png"}', 60243), "shot.png · 59 KB");
  assert.equal(imageLabel("{}", 900), "image · 900 B");
  assert.equal(imageLabel("not json", 3 * 1024 * 1024), "image · 3.0 MB");
});

test("elapsed: seconds, then minutes and seconds, then hours and minutes; nothing for a bad time", () => {
  assert.equal(elapsed(8_400), "8s");
  assert.equal(elapsed(65_000), "1m 05s");
  assert.equal(elapsed(2 * 3600_000 + 3 * 60_000), "2h 03m");
  assert.equal(elapsed(NaN), "");
  assert.equal(elapsed(-5), "");
});

test("withoutHint drops a harness's own timer and key hint from its now line, and nothing else", () => {
  assert.equal(withoutHint("Fixing action deduplication (8m 27s • esc to interrupt)"), "Fixing action deduplication");
  assert.equal(withoutHint("Running 2 shell commands… (esc to interrupt)"), "Running 2 shell commands…");
  assert.equal(withoutHint("Reading effort.py (the parser)"), "Reading effort.py (the parser)");
});

test("the top of a fully loaded conversation says where it starts, or that earlier history is missing", () => {
  assert.equal(historyMarker(3, [m("a1", "assistant")]), null, "earlier messages still load");
  assert.equal(historyMarker(0, []), null);
  assert.equal(historyMarker(0, null), null);
  assert.equal(historyMarker(0, [m("t1", "tool", "Bash"), m("u1", "user"), m("a1", "assistant")]), "Start of the conversation");
  assert.equal(historyMarker(0, [m("a1", "assistant"), m("u1", "user")]), "Earlier history isn’t available");
});

test("a user turn Effort or another block sent is its own row, never grouped with the person's bubbles (EFT-68)", () => {
  const kickoff: ChatMessage = { ...m("k", "user"), sender: { kind: "effort", purpose: "kickoff" } };
  const nudge: ChatMessage = { ...m("n", "user"), sender: { kind: "effort", purpose: "nudge" } };
  const rows = deriveTimelineRows([kickoff, m("you", "user"), nudge, m("a", "assistant")]);
  assert.deepEqual(rows.map((r) => r.kind), ["sent", "message", "sent", "message"]);
  const yours = rows[1]!;
  assert.ok(yours.kind === "message" && !yours.groupedWithPrevious && !yours.groupedWithNext);
});
