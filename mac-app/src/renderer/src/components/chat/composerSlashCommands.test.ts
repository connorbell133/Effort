import assert from "node:assert/strict";
import { test } from "node:test";
import type { SlashCommand } from "../../../../../../engine/node/src/shared/effort";
import { applyCommand, searchCommands, slashQuery } from "./composerSlashCommands.ts";

const cmd = (name: string, description = ""): SlashCommand => ({ name, description, source: "built-in" });

test("the menu opens on a leading slash, only inside the first word", () => {
  assert.equal(slashQuery("/", 1), "");
  assert.equal(slashQuery("/con", 4), "con");
  assert.equal(slashQuery("/con", 2), "c");
  assert.equal(slashQuery("/compact now", 12), null);
  assert.equal(slashQuery("hi /con", 7), null);
  assert.equal(slashQuery("", 0), null);
});

test("search ranks name matches before description matches, ties in list order", () => {
  const cmds = [cmd("compact"), cmd("context"), cmd("re:effort-status", "where the effort stands"), cmd("cost", "compact costs"), cmd("status")];
  assert.deepEqual(searchCommands(cmds, "").map((c) => c.name), cmds.map((c) => c.name));
  assert.deepEqual(searchCommands(cmds, "co").map((c) => c.name), ["compact", "context", "cost"]);
  assert.deepEqual(searchCommands(cmds, "status").map((c) => c.name), ["status", "re:effort-status"]);
  assert.deepEqual(searchCommands(cmds, "effort").map((c) => c.name), ["re:effort-status"]);
  assert.deepEqual(searchCommands(cmds, "compact").map((c) => c.name), ["compact", "cost"]);
  assert.deepEqual(searchCommands(cmds, "zzz"), []);
});

test("picking replaces the first word and puts the caret after a space", () => {
  assert.deepEqual(applyCommand("/con", 4, { name: "context" }), { text: "/context ", caret: 9 });
  assert.deepEqual(applyCommand("/co keep this", 3, { name: "compact" }), { text: "/compact keep this", caret: 9 });
  assert.deepEqual(applyCommand("/coXX rest", 3, { name: "compact" }), { text: "/compact rest", caret: 9 });
});

test("Codex skills: the menu opens on $ with only them, / lists them too, and a pick types $name", () => {
  const skill: SlashCommand = { name: "rex-effort", description: "", source: "personal", sigil: "$" };
  const cmds = [cmd("review"), skill];
  assert.equal(slashQuery("$re", 3), "re");
  assert.deepEqual(searchCommands(cmds, "re", "$"), [skill]);
  assert.deepEqual(searchCommands(cmds, "re").map((c) => c.name), ["review", "rex-effort"]);
  assert.deepEqual(applyCommand("/rex", 4, skill), { text: "$rex-effort ", caret: 12 });
  assert.deepEqual(applyCommand("$rex do it", 4, skill), { text: "$rex-effort do it", caret: 12 });
});
