import assert from "node:assert/strict";
import { test } from "node:test";

import type { SettingRow } from "../../shared/effort";
import {
  agentsFrom,
  copyName,
  copyOf,
  dialogsAt,
  executable,
  finishModes,
  nameProblem,
  profileHarnessChanges,
  draftProblem,
  parseDraft,
  checkoutCapProblem,
  profileFields,
  removable,
  flagKeys,
  flagNameProblem,
  flagRemoval,
  takesValue,
  prefillFor,
  type Agent,
  type Valued,
} from "./agentSettings.logic.ts";

const row = (key: string, value: unknown, source: SettingRow["source"] = "built-in"): SettingRow => ({
  area: "",
  key,
  value,
  source,
  problem: "",
});

const ROWS: SettingRow[] = [
  row("burst.profiles.ui.agent", "claude"),
  row("burst.profiles.ui.skills", ["pr-proof"], "global"),
  row("burst.agents.claude.cmd", "claude --dangerously-skip-permissions"),
  row("burst.agents.claude.model", "--model {model}"),
  row("burst.agents.claude-lean.dialogs.Allow external CLAUDE.md file imports?", "enter"),
  row("burst.agents.claude-lean.dialogs.Mine", "y", "global"),
  row("burst.agents.codex.cmd", "codex --yolo", "global"),
  row("burst.agents.empty.dialogs", {}, "effort"),
  row("burst.finish.report", "…"),
  row("burst.finish.green", "…"),
];

test("harnesses keep dotted dialog text whole and skip an empty dialogs object", () => {
  const agents = agentsFrom(ROWS);
  assert.deepEqual(
    agents.map((a) => a.name),
    ["claude", "claude-lean", "codex", "empty"],
  );
  assert.equal(agents[0]!.fields.cmd!.value, "claude --dangerously-skip-permissions");
  assert.deepEqual(
    agents[1]!.dialogs.map((d) => d.text),
    ["Allow external CLAUDE.md file imports?", "Mine"],
  );
  assert.deepEqual(agents[3]!.dialogs, []);
  assert.deepEqual(dialogsAt(agents[1]!, "global"), { Mine: "y" });
  assert.deepEqual(dialogsAt(agents[1]!, "effort"), {});
});

test("profile fields, finish modes and the executable", () => {
  assert.deepEqual(Object.keys(profileFields(ROWS, "ui")), ["agent", "skills"]);
  assert.equal(profileFields(ROWS, "ui").skills!.source, "global");
  assert.deepEqual(finishModes(ROWS), ["report", "green"]);
  assert.equal(executable("  claude --x"), "claude");
  assert.equal(executable(""), null);
  assert.equal(executable(undefined), null);
});

test("removable only where it is set and nothing is built in", () => {
  assert.equal(removable(["global", "global"], "global"), true);
  assert.equal(removable(["global"], "effort"), false);
  assert.equal(removable(["built-in", "global"], "global"), false);
  assert.equal(removable([], "global"), false);
});

test("copies, names and drafts", () => {
  const [, lean] = agentsFrom(ROWS);
  assert.deepEqual(copyOf({ cmd: { value: "c", source: "built-in", problem: "" } }, lean!.dialogs), {
    cmd: "c",
    dialogs: { "Allow external CLAUDE.md file imports?": "enter", Mine: "y" },
  });
  assert.equal(copyName("ui", ["ui", "ui-copy"]), "ui-copy-2");
  assert.equal(copyName("ui", ["ui", "UI-Copy"]), "ui-copy-2", "a copy's name follows the case-blind name rule");
  assert.equal(nameProblem("a.b", []), "Letters, digits, - and _ only: profile names can't contain “.”.");
  assert.equal(nameProblem("ui", ["ui"]), "A profile named ui already exists.");
  assert.equal(nameProblem("x y", [], "harness"), "Letters, digits, - and _ only: harness names can't contain spaces.");
  assert.equal(nameProblem("__proto__", []), "__proto__ is a reserved name.");
  assert.equal(nameProblem("ok_1", ["ui"]), null);
  assert.deepEqual(parseDraft("skills", " a, b ,,"), ["a", "b"]);
  assert.equal(parseDraft("model", "  "), undefined);
  // A list whose empty value means "none", not "back to the default" (protected checkouts).
  assert.deepEqual(parseDraft("list", "  "), []);
  assert.deepEqual(parseDraft("list", "main, ~/b"), ["main", "~/b"]);
  assert.equal(parseDraft("model", " m "), "m");
});

test("flags: built-in ones first, then the harness's own; − unsets its own, switches the rest off", () => {
  const v = (value: unknown, source: Valued["source"]): Valued => ({ value, source, problem: "" });
  const agent: Agent = { name: "claude", fields: { cmd: v("claude", "built-in"), model: v("--model {model}", "built-in"), chrome: v("--chrome", "global"), dialogs: v({}, "built-in") }, dialogs: [] };
  assert.deepEqual(flagKeys(agent), ["model", "effort", "plugin", "skills", "tools", "chrome"]);
  assert.equal(flagRemoval("chrome", agent.fields.chrome, "global"), undefined);
  assert.equal(flagRemoval("chrome", agent.fields.chrome, "effort"), "");
  assert.equal(flagRemoval("model", agent.fields.model, "global"), "");
  assert.equal(flagRemoval("model", v("", "global"), "global"), null);
  assert.equal(flagNameProblem("chrome", agent), "chrome is taken.");
  assert.equal(flagNameProblem("mcp", agent), null);
  assert.equal(flagNameProblem("cmd", agent), "cmd is taken.");
  assert.ok(takesValue("mcp", "--mcp-config {mcp}"));
  assert.ok(!takesValue("chrome", "--chrome"));
});

test("a new harness of a kind starts from the built-in one of that kind, only its built-in values", () => {
  const agents = agentsFrom([
    row("burst.agents.claude.kind", "claude"),
    row("burst.agents.claude.cmd", "claude --yolo"),
    row("burst.agents.claude.model", "--model {model}", "global"), // the user's override: not copied
    row("burst.agents.claude.dialogs.Yes, I trust this folder", "enter"),
    row("burst.agents.claude-lean.kind", "claude"),
    row("burst.agents.claude-lean.cmd", "claude --lean"),
    row("burst.agents.oc.kind", "opencode", "global"), // the user's own: not the built-in opencode
    row("burst.agents.oc.cmd", "oc"),
    row("burst.agents.opencode.kind", "opencode"),
    row("burst.agents.opencode.cmd", "opencode --auto"),
    row("burst.agents.opencode.prompt", "--prompt {prompt}"),
  ]);
  assert.deepEqual(prefillFor(agents, "claude"), { kind: "claude", cmd: "claude --yolo", dialogs: { "Yes, I trust this folder": "enter" } });
  assert.deepEqual(prefillFor(agents, "opencode"), { kind: "opencode", cmd: "opencode --auto", prompt: "--prompt {prompt}" });
  assert.deepEqual(prefillFor(agents, "codex"), { kind: "codex" }); // none built in: only the kind
});

test("kind is not a flag", () => {
  const agent = agentsFrom([row("burst.agents.x.cmd", "x"), row("burst.agents.x.kind", "codex")])[0]!;
  assert.deepEqual(flagKeys(agent), ["model", "effort", "plugin", "skills", "tools"]);
  assert.equal(flagNameProblem("kind", agent), "kind is taken.");
});

test("max parallel checkouts takes only a whole number, 0 for no cap, or empty to reset (EFT-257)", () => {
  for (const ok of ["", "  ", "0", "1", " 12 ", "100"]) assert.equal(checkoutCapProblem(ok), null, ok);
  for (const bad of ["-1", "1.5", "1e20", "abc", "+3", "0x10", "99999999999999999999", "-0", "1.0"])
    assert.match(checkoutCapProblem(bad) ?? "", /\. Enter 1 or more, or 0 for no cap\. Not saved\.$/, bad);
});

test("a refused max checkouts value is told what is wrong with it, not called a fraction (EFT-275)", () => {
  // -1 is a whole number: its fault is being below 0.
  for (const neg of ["-1", " -12 ", "-1.5", "-.5"]) assert.match(checkoutCapProblem(neg)!, /^-[\d.]+ is below 0\./, neg);
  for (const frac of ["1.5", ".5", "2.25"]) assert.match(checkoutCapProblem(frac)!, /^[\d.]+ is not a whole number\./, frac);
  assert.match(checkoutCapProblem("99999999999999999999")!, /^99999999999999999999 is too large\./);
  for (const odd of ["abc", "+3", "1e20", "0x10", "1.0", "-0", "1 2"])
    assert.match(checkoutCapProblem(odd)!, /has characters other than digits\./, odd);
  // Only a fraction is called "not a whole number".
  for (const bad of ["-1", "99999999999999999999", "abc", "1e20"]) assert.doesNotMatch(checkoutCapProblem(bad)!, /whole number/, bad);
});

test("a profile edit writes only the fields that changed; harness default is written only over a real model (EFT-293)", () => {
  // A new profile with no model, switched to codex: the model is untouched, so it is not written as "".
  assert.deepEqual(profileHarnessChanges({ agent: "claude", model: "" }, { agent: "codex", model: "" }), { agent: "codex" });
  // The built-in ui profile's opus does not run on codex: "" is the override that says harness default.
  assert.deepEqual(profileHarnessChanges({ agent: "claude", model: "opus" }, { agent: "codex", model: "" }), { agent: "codex", model: "" });
  assert.deepEqual(profileHarnessChanges({ agent: "claude", model: "opus" }, { agent: "claude", model: "sonnet" }), { model: "sonnet" });
  assert.deepEqual(profileHarnessChanges({ agent: "codex", model: "" }, { agent: "codex", model: "" }), {});
});

test("typed profile and checkout fields are judged by the engine's rules before saving (EFT-308)", () => {
  assert.match(draftProblem("prompt", "../../etc/passwd")!, /not a path/);
  assert.match(draftProblem("prompt", "/etc/passwd")!, /not a path/);
  assert.equal(draftProblem("prompt", "ui.md"), null);
  assert.match(draftProblem("dir", "relative/dir")!, /An absolute folder/);
  assert.equal(draftProblem("dir", "~/x"), null);
  assert.equal(draftProblem("dir", "/nonexistent/qa"), null, "made when a burst first runs there");
  assert.equal(draftProblem("skills", "a,b,,a"), "Listed more than once: a.");
  assert.equal(draftProblem("skills", "a, b ,,"), null, "empty comma items are dropped, not refused");
  assert.equal(draftProblem("list", "qa-s1-a, qa-s1-a"), "Listed more than once: qa-s1-a.");
  assert.equal(draftProblem("dir", "  "), null, "an empty field resets");
});
