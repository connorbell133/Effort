import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { needsInstalledRecovery } from "./installed-recovery-paths.mjs";

test("selects the tested PR merge by paths and ignores unrelated base advances", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "installed-recovery-paths-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", [
    "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args,
  ], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  function put(path, text = "fixture\n") {
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  git("init", "-qb", "base");
  put("engine/protocol/old.json");
  git("add", ".");
  git("commit", "-qm", "common");
  const common = git("rev-parse", "HEAD");
  put("apps/cli/src/dispatch.ts");
  git("add", ".");
  git("commit", "-qm", "base advanced on a relevant file");
  const base = git("rev-parse", "HEAD");

  const cases = [
    ["docs only", () => {
      put("README.md");
      put("docs/reference/engine.md");
      put("engine/protocol/README.md");
    }, false],
    ["unrelated source", () => put("packages/ui/src/button.ts"), false],
    ["protocol file", () => put("engine/protocol/wire\n new.json"), true],
    ["owner startup", () => put("engine/node/src/engine/engineMain.ts"), true],
    ["engine burst adapter", () => put("engine/node/src/engine/burstCliScope.ts"), true],
    ["desktop handlers", () => put("apps/desktop/src/main/handlers.ts"), true],
    ["desktop SDK relay", () => put("apps/desktop/src/main/sdkRelay.ts"), true],
    ["desktop burst actions", () => put("apps/desktop/src/main/burstActions.ts"), true],
    ["browser recovery logic", () => put("packages/ui/src/lib/burstRecovery.ts"), true],
    ["browser recovery view", () => put("packages/ui/src/components/dashboard/BurstRecovery.tsx"), true],
    ["packaging", () => put("apps/desktop/package.json"), true],
    ["move out of an input directory", () => {
      mkdirSync(join(cwd, "docs"), { recursive: true });
      renameSync(join(cwd, "engine/protocol/old.json"), join(cwd, "docs/old.json"));
    }, true],
  ];
  for (const [name, change, expected] of cases) {
    await t.test(name, () => {
      git("checkout", "-q", "--detach", common);
      change();
      git("add", ".");
      git("commit", "-qm", name);
      const topic = git("rev-parse", "HEAD");
      git("checkout", "-q", "base");
      git("merge", "--no-ff", "--no-commit", topic);
      git("commit", "-qm", "merge");
      const revision = git("rev-parse", "HEAD");
      assert.equal(needsInstalledRecovery(base, revision, cwd), expected);
      assert.throws(() => needsInstalledRecovery(common, revision, cwd), /first parent/);
      git("reset", "--hard", base);
    });
  }
});
