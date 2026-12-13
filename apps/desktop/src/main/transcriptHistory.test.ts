import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathCandidates } from "../../../../engine/node/src/shared/fileLinks.ts";
import { fileRoots, findTexts } from "./files.ts";
import { chatSlice, chatImage, recordedHistory } from "../../../../engine/node/src/adapters/transcriptHistory.ts";

test("overlapping reads share one history lookup and the next read sees a new session", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "effort-history-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "effort");
  mkdirSync(dir);
  const state = join(dir, "state.json");
  const block = "block:history";
  const record = (session: string) =>
    writeFileSync(state, JSON.stringify({ transcripts: { [block]: { session_id: session } } }));
  record("original");
  const pending = recordedHistory(root, block);
  assert.equal(recordedHistory(root, block), pending);
  assert.equal((await pending)?.sessions[0]?.session, "original");
  record("replacement");
  assert.equal((await recordedHistory(root, block))?.sessions[0]?.session, "replacement");
});

test("a successor pages and updates one chat through a prior block and two harness changes", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "switch-chat-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "scratch");
  mkdirSync(dir);
  const first = join(dir, "first.jsonl"), second = join(dir, "second.jsonl"), third = join(dir, "third.jsonl");
  const user = (uuid: string, content: string) => JSON.stringify({ uuid, type: "user", message: { content } }) + "\n";
  const cwd = join(root, "checkout");
  mkdirSync(cwd);
  writeFileSync(join(cwd, "README.md"), "original checkout");
  writeFileSync(first, user("same", "See README.md"));
  writeFileSync(second, readFileSync(new URL("./fixtures/codex-rollout.jsonl", import.meta.url)));
  writeFileSync(third, user("same", "third"));
  const old = "block:old", next = "block:next";
  const at = "2026-12-08T21:00:00.000Z", later = "2026-12-08T22:00:00.000Z";
  const record = {
    transcript: third, kind: "claude", switch_at: later, switch_model: "opus",
    previous: [{ session_id: "codex", transcript_path: second, kind: "codex", switch_at: at, switch_model: "gpt-test-large" }],
  };
  writeFileSync(join(dir, "state.json"), JSON.stringify({ predecessors: { [next]: old },
    archived: { [old]: { transcript: first }, [next]: record } }));
  const action = (at: string, to: string, model: string) => JSON.stringify({ action: "switch", block: next, at, to, model }) + "\n";
  writeFileSync(join(dir, "actions.1.jsonl"), action(at, "codex", "gpt-test-large"));
  writeFileSync(join(dir, "actions.jsonl"), action(later, "claude", "opus"));
  const tail = await chatSlice(root, old, { limit: 2 });
  assert.deepEqual(tail.messages.map(m => m.text), ["Switched to Claude Code · opus", "third"]);
  const earlier = await chatSlice(root, next, { log: tail.log, before: tail.start });
  assert.deepEqual(earlier.messages.slice(0, 3).map(m => m.text),
    ["See README.md", "Switched to Codex · gpt-test-large", "Say hello."]);
  const paths = pathCandidates(earlier.messages[0]!.text);
  assert.deepEqual(await findTexts(paths, cwd, await fileRoots("scratch", cwd, root, root)), [realpathSync(join(cwd, "README.md"))]);
  assert.notEqual(earlier.messages[0]!.id, tail.messages[1]!.id);
  const image = earlier.messages.flatMap(m => m.tool?.images ?? [])[0]!;
  assert.match(await chatImage(root, next, image.tool, image.index), /^data:image\/png;base64,/);
  rmSync(join(dir, "actions.1.jsonl"));
  const rotated = await chatSlice(root, next, { log: tail.log, before: tail.start });
  assert.deepEqual(rotated.messages, earlier.messages);
  appendFileSync(third, user("new", "send echo"));
  const delta = await chatSlice(root, next, { log: tail.log, rev: tail.rev });
  assert.equal(delta.start, tail.total);
  assert.deepEqual(delta.messages.map(m => m.text), ["send echo"]);
});

test("an evicted chat restores its held history and late tool results from the same transcript", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "effort-cache-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "effort");
  mkdirSync(dir);
  const paths = Array.from({ length: 12 }, (_, i) => join(dir, i + ".jsonl"));
  const user = (uuid: string) => JSON.stringify({ type: "user", uuid, message: { content: uuid } }) + "\n";
  const current = paths[0]!;
  const call = JSON.stringify({ type: "assistant", uuid: "call", message: {
    content: [{ type: "tool_use", id: "tool", name: "Bash", input: {} }],
  } }) + "\n";
  writeFileSync(current, user("earliest") + call + user("middle") + user("tail"));
  for (const path of paths.slice(1)) writeFileSync(path, user(path));
  const block = (i: number) => "block:cache-" + i;
  writeFileSync(join(dir, "state.json"), JSON.stringify({
    transcripts: Object.fromEntries(paths.map((transcript, i) => [block(i), { transcript }])),
  }));

  const tail = await chatSlice(root, block(0), { limit: 1 });
  const earlier = await chatSlice(root, block(0), { log: tail.log, before: tail.start, limit: 2 });
  const cursor = { log: tail.log, rev: tail.rev, continuity: tail.continuity, start: earlier.start };
  assert.equal(cursor.start, 1);
  const spread = async () => {
    let recent;
    for (const i of paths.keys()) if (i) recent = await chatSlice(root, block(i), {});
    assert.equal((await chatSlice(root, block(paths.length - 1), {})).log, recent?.log, "recent transcripts stay warm");
  };
  await spread();

  appendFileSync(current, JSON.stringify({ type: "user", uuid: "result", message: {
    content: [{ type: "tool_result", tool_use_id: "tool", content: "done" }],
  } }) + "\n" + user("appended"));
  const restored = await chatSlice(root, block(0), cursor);
  assert.notEqual(restored.log, tail.log, "the inactive parsed log was evicted");
  assert.equal(restored.restored, true);
  assert.equal(restored.start, 1);
  assert.deepEqual(restored.messages.map(m => m.id), ["call:0", "middle", "tail", "appended"]);
  assert.equal(restored.messages[0]?.tool?.output, "done");

  await spread();
  const page = await chatSlice(root, block(0), {
    log: restored.log, rev: restored.rev, continuity: restored.continuity, before: restored.start, limit: 1,
  });
  assert.equal(page.restored, true, "an earlier-page request restores and prepends in one response");
  assert.deepEqual(page.messages.map(m => m.id), ["earliest", "call:0", "middle", "tail", "appended"]);

  appendFileSync(current, user("later"));
  const delta = await chatSlice(root, block(0), { log: page.log, rev: page.rev, continuity: page.continuity, start: page.start });
  assert.deepEqual(delta.messages.map(m => m.id), ["later"], "updates resume as ordinary deltas");

  await spread();
  // A rewrite can reuse the inode and grow past the old extent. The old prefix still needs to match.
  writeFileSync(current, user("different".repeat(100)) + user("new tail"));
  const replaced = await chatSlice(root, block(0), {
    log: delta.log, rev: delta.rev, continuity: delta.continuity, start: 1, limit: 1,
  });
  assert.equal(replaced.restored, undefined);
  assert.deepEqual(replaced.messages.map(m => m.id), ["new tail"]);
});
