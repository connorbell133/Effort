import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { claudeSession, codexLimits, codexSession } from "./session.ts";

const fixture = (name: string) => new URL(`./fixtures/${name}`, import.meta.url).pathname;
const tmp = () => mkdtempSync(join(tmpdir(), "session-"));

test("Claude: one usage per message, no sidechain, compaction resets context, a limit message until a turn runs", async () => {
  const dir = tmp();
  const path = join(dir, "s-claude.jsonl");
  copyFileSync(fixture("claude-session.jsonl"), path);
  const s = await claudeSession(path, "s-claude");
  assert.equal(s.model, "claude-opus-4-1");
  // msg_1 is written twice (one line per content block) and counted once; the sidechain's turn is its own.
  assert.deepEqual(s.tokens, [
    { label: "Input", value: 3 },
    { label: "Cache read", value: 15 },
    { label: "Cache write", value: 23 },
    { label: "Output", value: 34 },
  ]);
  assert.deepEqual(s.compactions, [{ at: "2000-01-01T12:00:05.000Z", trigger: "auto", before: 75, after: 25 }]);
  // After the compaction the context is what it kept; the window is what /context printed for this model.
  assert.deepEqual(s.context, { used: 25, at: "2000-01-01T12:00:05.000Z", window: 400000 });
  assert.equal(s.limits, null, "Claude Code records no account limits");
  assert.match(s.limitNote!.text, /resets at noon/);
  assert.deepEqual(s.subagents, []);

  // Appended: read from where it stopped; a turn since the limit message clears it, the model change drops the window.
  appendFileSync(
    path,
    JSON.stringify({
      type: "assistant",
      isSidechain: false,
      uuid: "a9",
      timestamp: "2026-12-08T15:00:00.000Z",
      message: { model: "sonnet", id: "msg_9", usage: { input_tokens: 1, cache_creation_input_tokens: 100, cache_read_input_tokens: 31000, output_tokens: 10 } },
    }) + "\n",
  );
  const next = await claudeSession(path, "s-claude");
  assert.equal(next.limitNote, null);
  assert.equal(next.tokens.find((t) => t.label === "Output")!.value, 44);
  assert.deepEqual(next.context, { used: 31101, at: "2026-12-08T15:00:00.000Z", window: null });
});

test("Claude: no turn yet is no tokens and no context, not zeros", async () => {
  const path = join(tmp(), "empty.jsonl");
  writeFileSync(path, '{"type":"user","message":{"role":"user","content":"hi"},"uuid":"u"}\n');
  const s = await claudeSession(path, null);
  assert.deepEqual(s.tokens, []);
  assert.equal(s.context, null);
});

test("Claude subagents: their records beside the transcript; running until finished", async () => {
  const dir = tmp();
  const path = join(dir, "s1.jsonl");
  writeFileSync(path, "");
  const subs = join(dir, "s1", "subagents");
  mkdirSync(subs, { recursive: true });
  writeFileSync(join(subs, "agent-a1.meta.json"), JSON.stringify({ agentType: "general-purpose", description: "Review the diff", requestShape: "background", model: "haiku" }));
  writeFileSync(join(subs, "agent-a1.jsonl"), "{}\n");
  writeFileSync(join(subs, "agent-a2.meta.json"), JSON.stringify({ agentType: "fork", description: "Port the panel", requestShape: "foreground", model: "inherit", finished: true }));
  writeFileSync(join(subs, "agent-bad.meta.json"), "{not json");
  const s = await claudeSession(path, "s1");
  assert.deepEqual(
    s.subagents.map(({ id, name, type, model, state, background }) => ({ id, name, type, model, state, background })),
    [
      { id: "agent-a1", name: "Review the diff", type: "general-purpose", model: "haiku", state: "running", background: true },
      { id: "agent-a2", name: "Port the panel", type: "fork", model: null, state: "completed", background: false },
    ],
  );
});

test("Codex: thread totals, context window, account limits, its own subagents only, compactions", async () => {
  const home = tmp();
  const path = join(home, "rollout-2026-12-08T10-01-17-00000001-0000-4000-8000-000000000001.jsonl");
  copyFileSync(fixture("codex-session.jsonl"), path);
  const s = await codexSession(path, "00000001", home);
  assert.equal(s.model, "gpt-test-large");
  assert.deepEqual(s.tokens, [
    { label: "Input", value: 100, part: { label: "cached", value: 20 } },
    { label: "Output", value: 10 },
    { label: "Total", value: 110 },
  ]);
  assert.deepEqual(s.limits, {
    plan: "sample",
    at: "2000-01-01T00:00:02.000Z",
    source: "this session",
    windows: [{ label: "Weekly", usedPercent: 10, resetsAt: "2000-01-02T00:00:00.000Z" }],
    credits: null,
    reached: null,
  });
  // A compaction: what it held before, nothing after until the next turn (Codex records no size after it).
  assert.deepEqual(s.compactions, [{ at: "2000-01-01T00:00:09.000Z", trigger: null, before: 110, after: null }]);
  assert.equal(s.context, null);
  // The parent ("/root") it talks to is not its subagent.
  assert.deepEqual(
    s.subagents.map(({ name, type, model, state }) => ({ name, type, model, state })),
    [
      { name: "sample", type: "worker", model: "gpt-test-large · high", state: "running" },
      { name: "second", type: null, model: "gpt-test-large · high", state: "completed" },
    ],
  );
});

test("Codex limits: the newest session of the same account is fresher; another account's never counts", async () => {
  const home = tmp();
  const own = join(home, "own.jsonl");
  copyFileSync(fixture("codex-session.jsonl"), own);
  const d = new Date();
  const day = join(home, ".codex/sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
  mkdirSync(day, { recursive: true });
  const other = join(day, "rollout-2026-12-08T11-00-00-00000002-0000-7000-8000-000000000001.jsonl");
  const later = (account: string) =>
    [
      JSON.stringify({ timestamp: "2026-12-08T19:00:00.000Z", type: "session_meta", payload: { creator_account_id: account } }),
      JSON.stringify({
        timestamp: "2026-12-08T19:30:00.000Z",
        type: "event_msg",
        payload: { type: "token_count", info: null, rate_limits: { limit_id: "codex", primary: { used_percent: 41, window_minutes: 10080, resets_at: 1797349517 }, plan_type: "pro" } },
      }),
    ].join("\n") + "\n";
  writeFileSync(other, later("example-account"));
  const s = await codexSession(own, null, home);
  assert.equal(s.limits?.windows[0]?.usedPercent, 41);
  assert.equal(s.limits?.at, "2026-12-08T19:30:00.000Z");
  assert.equal(s.limits?.source, "another Codex session (00000002)");
  writeFileSync(other, later("someone-else"));
  assert.equal((await codexSession(own, null, home)).limits?.source, "this session");
});

test("codexLimits: window names, a second limit by name, credits; nothing reported is null", () => {
  const l = codexLimits(
    {
      limit_id: "codex_other",
      limit_name: "Example model",
      primary: { used_percent: 12.5, window_minutes: 300, resets_at: 0 },
      secondary: { used_percent: 3, window_minutes: 10080 },
      credits: { has_credits: true, balance: "4.20" },
      rate_limit_reached_type: "primary",
    },
    null,
    "this session",
  )!;
  assert.deepEqual(l.windows, [
    { label: "Example model · 5-hour", usedPercent: 12.5, resetsAt: "1970-01-01T00:00:00.000Z" },
    { label: "Example model · Weekly", usedPercent: 3, resetsAt: null },
  ]);
  assert.equal(l.credits, "4.20");
  assert.equal(l.reached, "primary");
  assert.equal(codexLimits(null, null, "x"), null);
  assert.equal(codexLimits({ primary: null, secondary: null, credits: { has_credits: false } }, null, "x"), null);
});
