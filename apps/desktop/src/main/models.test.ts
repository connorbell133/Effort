import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { argvState, claudeSettingsState, claudeState, codexConfigState, codexCatalog, firstKnown, modelLabel, withModel } from "../../../../engine/node/src/adapters/models.ts";

// Synthetic Claude command events: /effort high, /model sonnet, /fast on, /fast off, /effort low,
// /effort auto, /model haiku, then one assistant turn.
const lines = readFileSync(new URL("./fixtures/claude-models.jsonl", import.meta.url), "utf8").trim().split("\n");
const upTo = (n: number) => lines.slice(0, n).join("\n");

test("model labels: full ids, aliases and Claude Code's own names", () => {
  assert.equal(modelLabel("haiku"), "Haiku");
  assert.equal(modelLabel("claude-opus-4"), "Opus 4");
  assert.equal(modelLabel("claude-haiku-4-5-20251001"), "Haiku 4.5");
  assert.equal(modelLabel("sonnet"), "Sonnet");
  assert.equal(modelLabel("Opus 4.1 (default)"), "Opus 4.1");
  assert.equal(modelLabel("default"), "default");
});

test("a transcript's last /model, /effort and /fast win, then an assistant turn's model", () => {
  assert.deepEqual(claudeState(""), { model: null, effort: null, fast: null });
  assert.deepEqual(claudeState(upTo(2)), { model: null, effort: "high", fast: null });
  assert.deepEqual(claudeState(upTo(4)), { model: "Sonnet", effort: "high", fast: null });
  // /fast on switches the model to Opus 4.1, its colours stripped
  assert.deepEqual(claudeState(upTo(6)), { model: "Opus 4.1", effort: "high", fast: true });
  assert.deepEqual(claudeState(upTo(8)), { model: "Opus 4.1", effort: "high", fast: false });
  assert.deepEqual(claudeState(upTo(10)), { model: "Opus 4.1", effort: "low", fast: false });
  assert.deepEqual(claudeState(upTo(12)), { model: "Opus 4.1", effort: "auto", fast: false });
  assert.deepEqual(claudeState(upTo(14)), { model: "Haiku", effort: "auto", fast: false });
  assert.deepEqual(claudeState(upTo(15)), { model: "Haiku", effort: "auto", fast: false });
});

test("subagent turns, synthetic messages and broken lines change nothing", () => {
  const extra = [
    JSON.stringify({ type: "assistant", isSidechain: true, message: { model: "claude-opus-4-1" } }),
    JSON.stringify({ type: "assistant", message: { model: "<synthetic>" } }),
    '{"type":"assistant","message":{"model":',
  ];
  assert.equal(claudeState([...lines, ...extra].join("\n")).model, "Haiku");
});

test("the command line: Claude's --model and --effort, Codex's -m and -c model_reasoning_effort, not the prompt's", () => {
  assert.deepEqual(argvState("claude --model haiku --effort high --plugin-dir /x -- use --model opus", "claude"), { model: "haiku", effort: "high", fast: null });
  assert.deepEqual(argvState("claude --model=claude-opus-4", "claude"), { model: "claude-opus-4", effort: null, fast: null });
  assert.deepEqual(argvState("codex -m gpt-test-small -c model_reasoning_effort=high", "codex"), { model: "gpt-test-small", effort: "high", fast: null });
  assert.deepEqual(argvState("claude", "claude"), { model: null, effort: null, fast: null });
});

test("saved defaults: Claude's settings.json, Codex's config.toml top level", () => {
  assert.deepEqual(claudeSettingsState('{"model":"opus","effortLevel":"high"}'), { model: "Opus", effort: "high", fast: null });
  assert.deepEqual(claudeSettingsState("not json"), { model: null, effort: null, fast: null });
  const toml = 'model = "gpt-test-large"\nmodel_reasoning_effort = "medium"\n\n[profiles.x]\nmodel = "other"\n';
  assert.deepEqual(codexConfigState(toml), { model: "gpt-test-large", effort: "medium", fast: null });
});

test("Codex's cached models: only the listed ones", () => {
  const cache = JSON.stringify({
    models: [
      { slug: "gpt-test-small", display_name: "Example Small", description: "Fast", visibility: "list" },
      { slug: "gpt-reserve", display_name: "Reserve", visibility: "hide", supported_reasoning_levels: [{ effort: "high" }] },
    ],
  });
  assert.deepEqual(codexCatalog(cache, "gpt-reserve"), { models: [{ id: "gpt-test-small", label: "Example Small", description: "Fast" }], efforts: ["high"] });
  assert.deepEqual(codexCatalog("", null), { models: [], efforts: [] });
});

test("per field the first source that knows; the block's own model is added once", () => {
  const n = { model: null, effort: null, fast: null };
  assert.deepEqual(firstKnown({ ...n, effort: "low" }, { model: "a", effort: "high", fast: null }), { model: "a", effort: "low", fast: null });
  const list = [{ id: "haiku", label: "Haiku", description: "" }];
  assert.equal(withModel(list, "haiku"), list);
  assert.equal(withModel(list, "haiku", "Haiku"), list);
  assert.deepEqual(withModel(list, "claude-opus-4-1", "Opus 4.1").at(-1), { id: "claude-opus-4-1", label: "Opus 4.1", description: "The model this block was started with" });
  assert.equal(withModel(list, null), list);
});
