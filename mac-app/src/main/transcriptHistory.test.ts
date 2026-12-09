import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathCandidates } from "../shared/fileLinks.ts";
import { fileRoots, findTexts } from "./files.ts";
import { chatSlice, chatImage, recordedHistory } from "./transcriptHistory.ts";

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
