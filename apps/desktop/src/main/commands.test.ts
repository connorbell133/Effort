import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { versionOf } from "./cli.ts";
import { blockHarness, claudeCommands, codexCommands, frontmatter, harnessOf, pluginDirs } from "../../../../engine/node/src/adapters/commands.ts";

const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

test("frontmatter: plain, quoted, folded and wrapped values", () => {
  assert.deepEqual(frontmatter("no frontmatter"), {});
  assert.deepEqual(
    frontmatter(
      '---\nname: review\ndescription: >-\n  Reasoning contract\n  for a review.\nversion: "1"\nuser-invocable: false\nnote: one\n  two\n---\n# body',
    ),
    { name: "review", description: "Reasoning contract for a review.", version: "1", "user-invocable": "false", note: "one two" },
  );
  assert.equal(frontmatter("---\ndescription: 'Say: where we stand'\n---").description, "Say: where we stand");
});

test("harness from the foreground process, --plugin-dir from its command line", () => {
  assert.equal(harnessOf({ argv0: "claude", invoked_path: "/fixture/home/.local/bin/claude" }), "claude");
  assert.equal(harnessOf({ argv0: "/opt/homebrew/bin/codex" }), "codex");
  assert.equal(harnessOf({ argv0: "-zsh", path: "/bin/zsh" }), null);
  assert.deepEqual(pluginDirs("claude --plugin-dir /a/b --model x --plugin-dir=/c -- use --plugin-dir /not"), ["/a/b", "/c"]);
});

test("Claude Code: built-ins, then personal, project and enabled plugin skills", async () => {
  const home = mkdtempSync(join(tmpdir(), "cmds-"));
  const cwd = join(home, "repo", "sub");
  put(join(home, ".claude/skills/rex/SKILL.md"), "---\nname: rex\ndescription: Use the rex CLI\n---");
  put(join(home, ".claude/skills/hidden/SKILL.md"), "---\ndescription: x\nuser-invocable: false\n---");
  put(join(home, ".claude/skills/compact/SKILL.md"), "---\ndescription: mine\n---"); // a built-in's name: built-in wins
  put(join(home, ".claude/commands/standup.md"), "Write my standup.\nMore.");
  put(join(home, "repo/.claude/skills/deploy/SKILL.md"), "---\ndescription: Deploy it\n---");
  put(join(home, ".claude/settings.json"), JSON.stringify({ enabledPlugins: { "re@rex-effort": true, "off@m": false, "other@m": true, "sy@synced": true } }));
  put(join(home, ".claude/plugins/synced/acct/sy/skills/laws/SKILL.md"), "---\ndescription: Laws of UX\n---");
  const re = join(home, "cache/re"), off = join(home, "cache/off"), other = join(home, "cache/other");
  put(join(re, "skills/effort-status/SKILL.md"), "---\nname: effort-status\ndescription: Where the effort stands\n---");
  put(join(off, "skills/nope/SKILL.md"), "---\ndescription: disabled\n---");
  put(join(other, "commands/elsewhere.md"), "---\ndescription: project scope elsewhere\n---");
  put(
    join(home, ".claude/plugins/installed_plugins.json"),
    JSON.stringify({
      plugins: {
        "re@rex-effort": [{ scope: "user", installPath: re }],
        "off@m": [{ scope: "user", installPath: off }],
        "other@m": [{ scope: "project", projectPath: join(home, "elsewhere"), installPath: other }],
      },
    }),
  );
  const burst = join(home, "burst");
  put(join(burst, ".claude-plugin/plugin.json"), JSON.stringify({ name: "burst" }));
  put(join(burst, "skills/pr-proof/SKILL.md"), "---\ndescription: Record proof\n---");

  const cmds = await claudeCommands({ home, cwd, pluginDirs: [burst] });
  const extra = cmds.filter((c) => c.source !== "built-in").map((c) => [c.name, c.source, c.description]);
  assert.deepEqual(extra, [
    ["rex", "personal", "Use the rex CLI"],
    ["standup", "personal", "Write my standup."],
    ["deploy", "project", "Deploy it"],
    ["re:effort-status", "plugin", "Where the effort stands"],
    ["sy:laws", "plugin", "Laws of UX"],
    ["burst:pr-proof", "plugin", "Record proof"],
  ]);
  assert.equal(cmds.find((c) => c.name === "compact")?.source, "built-in");
  assert.ok(cmds.some((c) => c.name === "context"));
});

test("Codex: built-ins and prompts", async () => {
  const home = mkdtempSync(join(tmpdir(), "cmds-"));
  put(join(home, ".codex/prompts/ship.md"), "---\ndescription: Ship it\n---");
  put(join(home, ".agents/skills/rex/SKILL.md"), "---\nname: rex\ndescription: Use rex\n---");
  put(join(home, ".codex/skills/.system/skill-creator/SKILL.md"), "---\nname: skill-creator\ndescription: Make a skill\n---");
  put(join(home, "repo/.agents/skills/deploy/SKILL.md"), "---\nname: deploy\ndescription: Ship it\n---");
  put(join(home, "repo/.codex/skills/rex/SKILL.md"), "---\nname: rex\ndescription: The project's rex\n---");
  const cmds = await codexCommands(home, join(home, "repo/sub"));
  assert.ok(cmds.some((c) => c.name === "compact" && c.source === "built-in" && !c.sigil));
  assert.ok(cmds.some((c) => c.name === "subagents") && cmds.some((c) => c.name === "goal"), "the 1.0.0 list");
  assert.ok(!cmds.some((c) => c.name.startsWith("prompts:")), "~/.codex/prompts is gone from Codex: not read");
  assert.deepEqual(
    cmds.filter((c) => c.sigil === "$"),
    [
      { name: "deploy", description: "Ship it", source: "project", sigil: "$" },
      { name: "rex", description: "The project's rex", source: "project", sigil: "$" }, // the project's wins
      { name: "skill-creator", description: "Make a skill", source: "built-in", sigil: "$" },
    ],
  );
});

test("the board's harness (a burst's kind) wins over the guess from the process", () => {
  const claudeProc = { argv0: "claude" };
  assert.equal(blockHarness("opencode", claudeProc), "opencode"); // e.g. opencode run through a wrapper named claude-ish
  assert.equal(blockHarness("codex", {}), "codex");
  assert.equal(blockHarness(null, claudeProc), "claude"); // no kind on the board: the process guess
  assert.equal(blockHarness(undefined, { argv0: "zsh" }), null);
  assert.equal(blockHarness("../../etc", claudeProc), "claude"); // not a harness name (from the HTTP bridge): ignored
});

test("a harness is ready when its --version answers in time, not merely when it is on PATH", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ver-"));
  const exe = (name: string, body: string) => {
    put(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
    return join(dir, name);
  };
  assert.equal(await versionOf(exe("ok", "echo 'codex-cli 1.0.0'; echo more")), "codex-cli 1.0.0");
  assert.equal(await versionOf(exe("hangs", "exec sleep 30"), 300), null); // a quarantined binary that never starts
  assert.equal(await versionOf(exe("fails", "exit 1")), null);
});
