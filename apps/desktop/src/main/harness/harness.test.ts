import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readToolImage, transcriptParser } from "../../../../../engine/node/src/adapters/harness/claudeTranscript.ts";
import { recordedLog } from "../../../../../engine/node/src/adapters/transcriptHistory.ts";
import { opensTerminal } from "../../../../../engine/node/src/shared/effort.ts";
import { harnessFor } from "../../../../../engine/node/src/adapters/harness/index.ts";
import { rolloutParser } from "../../../../../engine/node/src/adapters/harness/rollout.ts";

test("harnessFor: one module per known kind; anything else is a shell", () => {
  assert.equal(harnessFor("claude")?.transcript?.parser, transcriptParser);
  assert.equal(harnessFor("claude")?.transcript?.image, readToolImage);
  assert.equal(harnessFor("codex")?.transcript?.parser, rolloutParser);
  assert.notEqual(harnessFor("codex")?.models, null);
  assert.equal(harnessFor("opencode")?.transcript, null);
  assert.equal(harnessFor("opencode")?.models, null);
  for (const k of [null, undefined, "", "zsh", "__proto__", "toString", 1]) assert.equal(harnessFor(k), null, String(k));
});

test("harness modules: opencode has no commands yet; codex reads its built-ins, Claude its own", async () => {
  const home = mkdtempSync(join(tmpdir(), "harness-"));
  const b = { home, cwd: home, args: "" };
  assert.deepEqual(await harnessFor("opencode")!.commands(b), []);
  assert.ok((await harnessFor("codex")!.commands(b)).some((c) => c.name === "diff"));
  assert.ok((await harnessFor("claude")!.commands(b)).some((c) => c.name === "effort"));
  const m = await harnessFor("claude")!.models!({ ...b, args: "claude --model haiku" }, null, null);
  assert.equal(m.harness, "claude");
  assert.equal(m.current.model, "Haiku");
  assert.equal((await harnessFor("codex")!.models!({ ...b, args: "codex -m gpt-test" }, null, null)).current.model, "gpt-test");
});

test("recordedLog: the path and the kind that recorded it; a record without one is Claude Code's hook", async () => {
  const state = mkdtempSync(join(tmpdir(), "state-"));
  mkdirSync(join(state, "e"));
  writeFileSync(
    join(state, "e", "state.json"),
    JSON.stringify({
      transcripts: { "block:a": { transcript_path: "/t/a.jsonl" }, "block:b": { transcript_path: "/t/b.jsonl", kind: "codex", session_id: "t-b" } },
      archived: { "block:c": { transcript: "/t/c.jsonl" }, "block:d": { transcript: "/t/d.jsonl", kind: "codex" } },
    }),
  );
  assert.deepEqual(await recordedLog(state, "block:a"), { path: "/t/a.jsonl", kind: "claude", session: null });
  assert.deepEqual(await recordedLog(state, "block:b"), { path: "/t/b.jsonl", kind: "codex", session: "t-b" }); // its thread
  assert.deepEqual(await recordedLog(state, "block:c"), { path: "/t/c.jsonl", kind: "claude", session: null });
  assert.deepEqual(await recordedLog(state, "block:d"), { path: "/t/d.jsonl", kind: "codex", session: null });
  assert.equal(await recordedLog(state, "block:x"), null);
});

test("opensTerminal: a picker or screen command alone, per kind; a block of no known kind gets Claude Code's", () => {
  assert.equal(opensTerminal("claude", " /model "), true);
  assert.equal(opensTerminal("claude", "/output-style"), true);
  assert.equal(opensTerminal("claude", "/model sonnet"), false); // takes its argument on the line
  assert.equal(opensTerminal("claude", "/compact"), false);
  assert.equal(opensTerminal(null, "/status"), true);
  assert.equal(opensTerminal("codex", "/status"), true);
  assert.equal(opensTerminal("__proto__", "/status"), true);
  assert.equal(opensTerminal("claude", "status"), false);
});

test("typed text waits before its Enter only in Codex", () => {
  assert.ok(harnessFor("codex")!.submitPause >= 200); // Codex takes an Enter within ~120 ms of input as a newline
  assert.equal(harnessFor("claude")!.submitPause, 0); // Claude's send echo stays as fast as it was
  assert.equal(harnessFor("opencode")!.submitPause, 0);
});
