import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  acquireLock,
  actions,
  engineOf,
  findRollout,
  loadState,
  projectBlocks,
  putTranscript,
  record,
  updateState,
} from "./core.ts";

test("terminal snapshot uses the window label, blocked status and non-ephemeral TCP ports", () => {
  const snap = JSON.parse(readFileSync(new URL("../../../tests/fixtures/rex-snapshot.json", import.meta.url), "utf8"));
  const [a, b, c] = projectBlocks(snap);
  assert.deepEqual(
    [a.name, a.folder, a.ports, b.placed, c.name, c.state],
    ["a", "Agents", [3000, 5175], false, "Work", "blocked"],
  );
  assert.equal(a.screen_done, "/r.md");
});

test("the engine owner and state writers use the legacy kernel locks and preserve unknown state", async () => {
  const dir = mkdtempSync("/tmp/rex-core-");
  const cfg = { state: join(dir, "state.json"), name: "test" };
  const path = join(dir, "engine.lock");
  try {
    const release = await acquireLock(path, true);
    assert.ok(release);
    try {
      writeFileSync(path, "serve 12\n");
      assert.equal(engineOf(cfg), "serve");
      assert.equal(await acquireLock(path, true), null);
    } finally {
      release();
    }
    assert.equal(engineOf(cfg), null);
    writeFileSync(cfg.state, '{"existing":[1]}');
    updateState(cfg, (st) => putTranscript(st, "block:a", { session_id: "old", transcript_path: "/old" }));
    updateState(cfg, (st) => putTranscript(st, "block:a", { session_id: "new", transcript_path: "/new" }, "codex"));
    assert.deepEqual(loadState(cfg).existing, [1]);
    assert.equal(loadState(cfg).transcripts["block:a"].previous[0].transcript_path, "/old");
    record(cfg, "done", { by: "block:a", block: "block:a", text: "done" });
    assert.equal(actions(cfg)[0].text, "done");
    writeFileSync(cfg.state, "partial");
    assert.throws(() =>
      updateState(cfg, (st) => {
        st.notes = [];
      }),
    );
    assert.equal(readFileSync(cfg.state, "utf8"), "partial");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Codex rollout matches the physical checkout when Rex knows it through a symlink", async () => {
  const dir = mkdtempSync("/tmp/rex-rollout-");
  try {
    const cwd = join(dir, "checkout"),
      alias = join(dir, "alias");
    mkdirSync(cwd);
    symlinkSync(cwd, alias);
    const now = new Date(),
      stamp = now.toISOString();
    const day = join(
      dir,
      String(now.getFullYear()),
      String(now.getMonth() + 1).padStart(2, "0"),
      String(now.getDate()).padStart(2, "0"),
    );
    mkdirSync(day, { recursive: true });
    const path = join(day, "rollout-thread.jsonl");
    writeFileSync(
      path,
      [
        { type: "session_meta", payload: { timestamp: stamp, cwd: realpathSync(cwd), id: "thread" } },
        { payload: { item: { type: "UserMessage", content: [{ text: "/briefs/test.md" }] } } },
      ]
        .map((r) => JSON.stringify(r))
        .join("\n"),
    );
    assert.deepEqual(await findRollout(alias, stamp, "/briefs/test.md", dir), {
      session_id: "thread",
      transcript_path: path,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
