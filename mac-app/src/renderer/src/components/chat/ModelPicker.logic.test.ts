import assert from "node:assert/strict";
import { test } from "node:test";
import type { BlockModels } from "../../../../../../engine/node/src/shared/effort";
import { bareCommand, currentModel, jumpIndex, pickCommand, searchModels, shown, triggerText } from "./ModelPicker.logic.ts";

const claude: BlockModels = {
  harness: "claude",
  models: [
    { id: "default", label: "Default", description: "Recommended (Opus 4.1)" },
    { id: "opus", label: "Opus 4.1", description: "For complex work" },
    { id: "haiku", label: "Haiku", description: "Fastest for quick answers" },
    { id: "claude-opus-4", label: "Opus 4", description: "" },
  ],
  efforts: ["auto", "low", "medium", "high", "xhigh", "max"],
  fast: true,
  current: { model: "Haiku", effort: "high", fast: false },
};
const codex: BlockModels = { harness: "codex", models: [{ id: "gpt-test-small", label: "Example Small", description: "" }], efforts: [], fast: false, current: { model: null, effort: null, fast: null } };

test("a pick is one command line, only for what the list offers", () => {
  assert.equal(pickCommand(claude, { model: "opus" }), "/model opus");
  assert.equal(pickCommand(claude, { effort: "xhigh" }), "/effort xhigh");
  assert.equal(pickCommand(claude, { fast: true }), "/fast on");
  assert.equal(pickCommand(claude, { fast: false }), "/fast off");
  assert.equal(pickCommand(codex, { model: "gpt-test-small" }), "/model gpt-test-small");
  assert.throws(() => pickCommand(claude, { model: "sonnet" }), /not a listed model/);
  assert.throws(() => pickCommand({ ...claude, models: [{ id: "opus\n/clear", label: "x", description: "" }] }, { model: "opus\n/clear" }), /not a listed model/);
  assert.throws(() => pickCommand(claude, { effort: "ultra" }), /not a listed effort/);
  assert.throws(() => pickCommand(codex, { effort: "high" }), /not a listed effort/);
  assert.throws(() => pickCommand(codex, { fast: true }), /no fast mode/);
});

test("an effort line with {model}: Codex sets effort on its /model line, with the model it runs now", () => {
  const cx: BlockModels = { ...codex, efforts: ["low", "high"], effortLine: "/model {model} --reasoning={effort}", current: { model: "gpt-test-small", effort: "low", fast: null } };
  assert.equal(pickCommand(cx, { effort: "high" }), "/model gpt-test-small --reasoning=high");
  assert.equal(pickCommand({ ...cx, current: { ...cx.current, model: "Example Small" } }, { effort: "high" }), "/model gpt-test-small --reasoning=high"); // by label
  assert.throws(() => pickCommand({ ...cx, current: { ...cx.current, model: null } }, { effort: "high" }), /not known/);
  assert.throws(() => pickCommand({ ...cx, efforts: ["high --x"] }, { effort: "high --x" }), /not a listed effort/);
});

test("/model and /effort alone open the picker; with an argument they send", () => {
  assert.equal(bareCommand("/model"), "model");
  assert.equal(bareCommand("/effort "), "effort");
  assert.equal(bareCommand("/model opus"), null);
  assert.equal(bareCommand("/models"), null);
  assert.equal(bareCommand("say /model"), null);
});

test("the current model by label or id, an alias before Default; the chip's text", () => {
  assert.equal(currentModel(claude.models, "Opus 4.1")?.id, "opus");
  assert.equal(currentModel(claude.models, "claude-opus-4")?.id, "claude-opus-4");
  assert.equal(currentModel(claude.models, "Default")?.id, "default");
  assert.equal(currentModel(claude.models, "Mystery 9"), null);
  assert.deepEqual(triggerText(claude.models, claude.current), { model: "Haiku", effort: "High" });
  assert.deepEqual(triggerText(claude.models, { model: "Mystery 9", effort: "xhigh", fast: null }), { model: "Mystery 9", effort: "Extra high" });
  assert.deepEqual(triggerText(codex.models, codex.current), { model: "Model", effort: null });
});

test("search matches label, id and description", () => {
  assert.deepEqual(searchModels(claude.models, "").length, 4);
  assert.deepEqual(searchModels(claude.models, "opus").map((m) => m.id), ["default", "opus", "claude-opus-4"]);
  assert.deepEqual(searchModels(claude.models, "QUICK").map((m) => m.id), ["haiku"]);
});

test("a pick shows until the block's report moves off what it was at the pick", () => {
  const before = { model: "Haiku", effort: "high", fast: false };
  const pending = { model: { value: "Default", base: "Haiku" }, effort: { value: "low", base: "high" } };
  assert.deepEqual(shown(before, pending), { model: "Default", effort: "low", fast: false });
  // the transcript recorded both: Default reads back as Opus 4.1
  assert.deepEqual(shown({ model: "Opus 4.1", effort: "low", fast: false }, pending), { model: "Opus 4.1", effort: "low", fast: false });
  assert.deepEqual(shown(before, {}), before);
});

test("⌘1…⌘9 on a Mac, Ctrl elsewhere", () => {
  const k = (key: string, mod: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }>) => ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mod });
  assert.equal(jumpIndex(k("1", { metaKey: true }), true), 0);
  assert.equal(jumpIndex(k("9", { metaKey: true }), true), 8);
  assert.equal(jumpIndex(k("0", { metaKey: true }), true), null);
  assert.equal(jumpIndex(k("1", {}), true), null);
  assert.equal(jumpIndex(k("1", { ctrlKey: true }), true), null);
  assert.equal(jumpIndex(k("2", { ctrlKey: true }), false), 1);
  assert.equal(jumpIndex(k("2", { metaKey: true, shiftKey: true }), true), null);
});

test("picker groups retain the current kind first and keep shared model IDs distinct", async () => {
  const { pickerRows } = await import("./ModelPicker.logic.ts");
  const other = [{ agent: "codex-custom", kind: "codex" as const, models: [{ id: "opus", label: "Other Opus", description: "" }], efforts: [] }];
  const groups = [{ agent: null, kind: claude.harness, models: claude.models }, ...other];
  const items = pickerRows(groups, "opus");
  assert.deepEqual(items.map(r => [r.agent, r.id]), [[null, "default"], [null, "opus"], [null, "claude-opus-4"], ["codex-custom", "opus"]]);
  assert.equal(new Set(items.map(r => r.key)).size, items.length);
  assert.equal(pickerRows(groups, "not offered").length, 0);
});

test("favourites from every harness first with the current model, the rest folded; none, or a search: all, unfolded", async () => {
  const { pickerRows, favoriteSections } = await import("./ModelPicker.logic.ts");
  const rows = pickerRows([{ agent: null, kind: "claude", models: claude.models }, { agent: "codex", kind: "codex", models: codex.models }], "");
  const ids = (l: { key: string }[]) => l.map((r) => r.key);
  const all = ids(rows);
  assert.deepEqual(favoriteSections(rows, [], "/haiku", ""), { main: rows, rest: [] });
  assert.deepEqual(favoriteSections(rows, ["gemini/x", "codex/opus"], "/haiku", ""), { main: rows, rest: [] }); // none listed here
  const s = favoriteSections(rows, ["codex/gpt-test-small", "claude/opus"], "/haiku", "");
  assert.deepEqual(ids(s.main), ["/opus", "/haiku", "codex/gpt-test-small"]); // list order, the current model kept
  assert.deepEqual(ids(s.rest), ["/default", "/claude-opus-4"]);
  assert.deepEqual([...s.main, ...s.rest].length, all.length);
  assert.deepEqual(ids(favoriteSections(rows, ["claude/opus"], "/opus", "").main), ["/opus"]); // current and favourite: once
  assert.deepEqual(ids(favoriteSections(rows, ["claude/opus"], null, "").main), ["/opus"]);
  assert.deepEqual(favoriteSections(rows, ["claude/opus"], "/haiku", " op ").rest, []);
});
