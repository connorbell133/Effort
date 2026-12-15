import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readTranscript, sliceOf } from "../../../../../engine/node/src/adapters/transcript.ts";
import { parseRollout, readRolloutImage, rolloutModel, rolloutParser } from "../../../../../engine/node/src/adapters/harness/rollout.ts";

// Synthetic chat, command, image and interruption events.
const FIXTURE = join(import.meta.dirname, "../fixtures/codex-rollout.jsonl");
const jsonl = readFileSync(FIXTURE, "utf8");

const line = (type: string, payload: object, ordinal = 1) => JSON.stringify({ timestamp: "2026-12-08T15:00:00.000Z", ordinal, type, payload });
const item = (it: object, extra: object = {}) => line("event_msg", { type: "item_completed", item: it, ...extra });

test("rollout: a thread's rows, in order", () => {
  const rows = parseRollout(jsonl).map((m) => (m.tool ? `tool:${m.tool.name}` : m.role));
  assert.deepEqual(rows, [
    "user", "assistant", // ONE
    "user", "assistant", // TWO, after codex resume: the same file
    "user", "assistant", "tool:shell", "tool:shell", "tool:apply_patch", "tool:view_image", "assistant",
    "user", "assistant", "tool:exec", "system", "tool:shell", // interrupted: the script, Interrupted, the command ending after
  ]);
  const out = parseRollout(jsonl);
  assert.equal(out[0]!.text, "Say hello.");
  const echo = out.find((m) => m.tool?.name === "shell")!;
  assert.deepEqual(JSON.parse(echo.tool!.input), { command: "echo fixture-ok", cwd: "/fixture/demo" });
  assert.equal(echo.tool!.output, "fixture-ok\n");
  assert.ok(echo.at && echo.tool!.done && echo.at <= echo.tool!.done, "a run from its start to its end: action cards sit in it");
  const patch = out.find((m) => m.tool?.name === "apply_patch")!;
  assert.deepEqual(JSON.parse(patch.tool!.input), { path: "/fixture/demo/notes.txt", change: "add" });
  assert.equal(patch.tool!.output, "hello\n");
  const view = out.find((m) => m.tool?.name === "view_image")!;
  assert.equal(JSON.parse(view.tool!.input).path, "/fixture/demo/dot.png");
  assert.equal(view.tool!.images?.length, 1);
  assert.equal(view.tool!.images![0]!.media, "image/png");
  const aborted = out.find((m) => m.tool?.name === "exec")!;
  assert.match(aborted.tool!.output!, /aborted by user/);
  assert.equal(out.find((m) => m.role === "system")!.text, "Interrupted");
  assert.equal(new Set(out.map((m) => m.id)).size, out.length, "ids are unique");
});

test("rollout: fed a line at a time, the same rows; an image arriving later changes its row", () => {
  const p = rolloutParser();
  const changed = new Set<number>();
  for (const l of jsonl.split("\n")) for (const i of p.feed(l + "\n")) changed.add(i);
  assert.deepEqual(p.out, parseRollout(jsonl));
  const view = p.out.findIndex((m) => m.tool?.name === "view_image");
  assert.ok(changed.has(view), "the view row is reported changed when its call's output brings the image");
});

test("rollout: each item kind; unknown items and lines are raw, never thrown", () => {
  const out = parseRollout(
    [
      item({ type: "Reasoning", id: "r1", summary_text: ["**Plan**", "read then edit"], raw_content: [] }),
      item({ type: "Reasoning", id: "r2", summary_text: [], raw_content: [] }),
      item({ type: "McpToolCall", id: "m1", server: "github", tool: "get_repo", arguments: { repo: "a/b" }, status: "failed", result: { content: [{ type: "text", text: "NOT_FOUND" }] } }),
      item({ type: "CommandExecution", id: "c1", command: ["/bin/zsh", "-lc", "false"], status: "failed", aggregated_output: "", exit_code: 1 }, { started_at_ms: 1796745000000, completed_at_ms: 1796745001000 }),
      item({ type: "CommandExecution", id: "c2", command: ["rm", "-rf", "x"], status: "declined" }),
      item({ type: "FileChange", id: "f1", changes: { "/a.ts": { type: "update", unified_diff: "@@ -1 +1 @@\n-a\n+b" }, "/b.ts": { type: "delete", content: "" } }, status: "completed" }),
      item({ type: "ContextCompaction", id: "k1" }),
      item({ type: "SubAgentActivity", id: "s1", kind: "interacted" }),
      item({ type: "SubAgentActivity", id: "s2", kind: "started", agent_path: "/root/scout" }),
      item({ type: "UserMessage", id: "u1", content: [{ type: "text", text: "look" }, { type: "local_image", path: "/tmp/shot.png" }] }),
      item({ type: "SomethingNew", id: "n1" }),
      line("event_msg", { type: "error", message: "stream disconnected" }),
      line("event_msg", { type: "token_count", info: null }),
      line("event_msg", { type: "task_complete", last_agent_message: null, error: { message: "The 'x' model is not supported" } }),
      line("event_msg", { type: "task_complete", last_agent_message: "ok" }),
      line("brand_new_line", { x: 1 }),
      "{not json",
    ].join("\n"),
  );
  const by = (id: string) => out.find((m) => m.id === id)!;
  assert.equal(by("r1").role, "thinking");
  assert.equal(by("r1").text, "**Plan**\n\nread then edit");
  assert.equal(out.some((m) => m.id === "r2"), false, "no summary: nothing to show");
  assert.equal(by("m1").tool!.name, "mcp__github__get_repo");
  assert.equal(by("m1").tool!.output, "NOT_FOUND");
  assert.equal(by("c1").tool!.output, "\n(exit 1)");
  assert.equal(by("c1").at, "2026-12-08T15:50:00.000Z");
  assert.equal(by("c1").tool!.done, "2026-12-08T15:50:01.000Z");
  assert.equal(JSON.parse(by("c2").tool!.input).command, "rm -rf x");
  assert.equal(by("c2").tool!.output, "(declined)");
  assert.equal(by("f1:0").tool!.output, "@@ -1 +1 @@\n-a\n+b");
  assert.equal(JSON.parse(by("f1:1").tool!.input).change, "delete");
  assert.equal(by("k1").text, "Context compacted");
  assert.equal(out.some((m) => m.id === "s1"), false);
  assert.equal(by("s2").text, "Agent /root/scout started");
  assert.equal(by("u1").text, "look\n[image: /tmp/shot.png]");
  assert.equal(by("n1").role, "raw");
  assert.ok(out.some((m) => m.role === "system" && m.text === "Error: stream disconnected"));
  assert.equal(out.filter((m) => m.role === "system" && m.text === "Error: The 'x' model is not supported").length, 1, "a failed turn's error, once");
  assert.equal(out.filter((m) => m.role === "raw").length, 3, "the unknown item, the unknown line, the broken line");
});

test("rollout: the model and effort of the last turn", () => {
  assert.deepEqual(rolloutModel(jsonl), { model: "gpt-test-large", effort: "medium" });
  const later = jsonl + line("turn_context", { model: "gpt-test-small", effort: "high" }) + "\n";
  assert.deepEqual(rolloutModel(later), { model: "gpt-test-small", effort: "high" });
  assert.deepEqual(rolloutModel(""), { model: null, effort: null });
});

test("rollout: a viewed image is read from the rollout itself, and only an image", async () => {
  const view = parseRollout(jsonl).find((m) => m.tool?.name === "view_image")!.tool!.images![0]!;
  assert.match(await readRolloutImage(FIXTURE, view.tool, view.index), /^data:image\/png;base64,iVBOR/);
  const spaced = join(mkdtempSync(join(tmpdir(), "rollout-image-")), "log.jsonl");
  writeFileSync(spaced, jsonl.replaceAll('"call_id":', '"call_id": '));
  assert.equal(await readRolloutImage(spaced, view.tool, view.index), await readRolloutImage(FIXTURE, view.tool, view.index));
  await assert.rejects(readRolloutImage(FIXTURE, view.tool, 0), /not an image/); // entry 0 is the script's text
  await assert.rejects(readRolloutImage(FIXTURE, "../../etc/passwd", 0), /bad tool id/);
  await assert.rejects(readRolloutImage(FIXTURE, "call_nope", 1), /no such tool result/);
});

test("rollout: read incrementally through the shared reader, as the chat reads it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rollout-"));
  const path = join(dir, "rollout.jsonl");
  const lines = jsonl.trimEnd().split("\n");
  const cut = lines.findIndex((l) => l.includes('"ImageView"')) + 1; // the view row is read before its image
  writeFileSync(path, lines.slice(0, cut).join("\n") + "\n");
  const first = sliceOf(await readTranscript(path, rolloutParser));
  const view = first.messages.findIndex((m) => m.tool?.name === "view_image");
  assert.equal(first.messages[view]!.tool!.images, undefined);
  appendFileSync(path, lines.slice(cut).join("\n") + "\n");
  const next = sliceOf(await readTranscript(path, rolloutParser), { log: first.log, rev: first.rev });
  assert.equal(next.start, first.total, "only what was appended");
  assert.deepEqual(next.changed.map(([i]) => i), [view], "the view row got its image");
  assert.equal(next.start + next.messages.length, parseRollout(jsonl).length);
});
