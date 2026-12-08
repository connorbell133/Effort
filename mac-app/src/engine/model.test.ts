import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Bag } from "./core.ts";

const scratch = mkdtempSync(join(tmpdir(), "effort-model-test-"));
process.env.REX_EFFORT_HOME = join(scratch, "config");
process.env.REX_EFFORT_STATE = join(scratch, "state");
delete process.env.LINEAR_API_KEY;
const { defaults, loadState, updateState } = await import("./core.ts");
const { collect, home, patchBlocks, signals, triage, handoff, handoffText } = await import("./model.ts");
const { closeEffort, archived, sweepable } = await import("./upkeep.ts");
const cfg: Bag = {
  ...defaults,
  name: "fixture",
  session: "fixture",
  state: join(scratch, "state/fixture/state.json"),
  archive: join(scratch, "archive"),
  tickets_dir: join(scratch, "tickets"),
  tickets: ["DEV-1"],
  orchestrator: "Lead",
};
const base: Bag = {
  role: "agent",
  placed: true,
  state: "idle",
  wlabel: null,
  app: "claude-code",
  cwd: "",
  screen: "",
  screen_done: "",
  screen_ask: "",
  done: "",
  question: "",
  now: "looking",
  since: "2026-02-01T01:00:00Z",
  folder: "",
};
const blocks = (): Bag[] => [
  { ...base, id: "agent-1", name: "DEV-2" },
  { ...base, id: "orch-1", name: "Lead" },
];
const pr = (over: Bag = {}): Bag => ({
  repo: "owner/test",
  n: 5,
  url: "https://github.com/owner/test/pull/5",
  title: "first",
  state: "OPEN",
  draft: false,
  closed: null,
  branch: "feature",
  head: "1".repeat(40),
  ci: "SUCCESS",
  review: "APPROVED",
  tickets: ["DEV-2"],
  rec: null,
  ...over,
});
before(() => {
  mkdirSync(cfg.tickets_dir, { recursive: true });
  writeFileSync(join(cfg.tickets_dir, "parent.md"), "# DEV-1 — Parent");
  writeFileSync(join(cfg.tickets_dir, "child.md"), "# DEV-2 — Child\nParent: DEV-1\n");
});
after(() => rmSync(scratch, { recursive: true, force: true }));

test("board links PRs and tickets to their effort, recomputing signals on Rex events without another fetch", async () => {
  const rows = [pr(), pr({ n: 6, url: "other", tickets: ["OTHER-123"] })];
  let fetches = 0;
  const d = await collect(cfg, {
    sid: "session:fixture",
    blocks: blocks(),
    engine: null,
    prs: () => {
      fetches++;
      return rows;
    },
  });
  const h = await home(cfg, d);
  assert.equal(h.orchestrator, "orch-1");
  assert.equal(h.prs[0].block, "agent-1");
  assert.deepEqual(
    h.inbox.map((r: Bag) => r.kind),
    ["merge"],
  );
  assert.deepEqual(
    h.tickets.map((r: Bag) => [r.id, r.parent, r.state]),
    [
      ["DEV-1", null, ""],
      ["DEV-2", "DEV-1", "review"],
    ],
  );
  assert.equal(h.prs[1].via, null);
  assert.equal(rows[0].block, undefined);
  const fresh = blocks();
  fresh[0].screen_ask = "Can I proceed?";
  patchBlocks(cfg, d, fresh);
  assert.equal(d.asks[0].question, "Can I proceed?");
  assert.equal(d.prs[0].block, fresh[0]);
  assert.equal(fetches, 1);
});
test("a command signal survives idle, then a send or a return to work consumes it", () => {
  const item = { by: "agent-1", action: "ask", at: "2026-01-01T00:00:00Z", text: "Choose a path" };
  const b = blocks()[0],
    st = loadState(cfg);
  signals(cfg, [b], st, false, [item]);
  assert.equal(b.ask, item.text);
  st.answered[b.id] = item.at;
  assert.deepEqual(triage(cfg, [b], st)[0], []);
  signals(cfg, [b], st, false, [item, { action: "send", block: b.id }]);
  assert.equal(b.ask, "");
  assert.equal(b.question, "");
  st.waited[b.id] = { at: item.at };
  signals(cfg, [{ ...b, state: "working" }], st, true, [item]);
  assert.equal(loadState(cfg).waited[b.id].over, true);
});
test("offline close previews preserve records, apply files dead bursts and final handoff stays readable", async () => {
  updateState(cfg, (st) => {
    st.spawned.missing = { name: "Old", task: "keep", branch: "topic", at: "2025-01-01T00:00:00Z" };
    st.transcripts.missing = { transcript_path: "/logs/old.jsonl", kind: "codex" };
  });
  const before = readFileSync(cfg.state, "utf8");
  const d = { sid: null, blocks: [] };
  const lines = await closeEffort(cfg, d, true);
  assert.ok(lines.includes("would file 1 burst whose block is already gone: Old"));
  assert.equal(readFileSync(cfg.state, "utf8"), before);
  await handoffText(cfg, { blocks: [], prs: [], asks: [] });
  await closeEffort(cfg, d, false);
  assert.equal(archived(cfg)[0].transcript, "/logs/old.jsonl");
  const saved = await handoff(cfg, false);
  assert.equal(saved.final, true);
  assert.match(saved.text, /# Handoff: fixture/);
});
test("sweep protects checked-out blocks, dirty worktrees, and unpublished commits", () => {
  assert.match(sweepable(true, "", ["busy", "busy"])!, /^busy still works/);
  assert.match(sweepable(true, "?? a", [])!, /uncommitted/);
  assert.match(sweepable(false, "", [])!, /not in the merged PR/);
  assert.equal(sweepable(true, "", []), null);
});
