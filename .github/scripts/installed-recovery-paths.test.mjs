import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { classifyPullRequest, needsInstalledRecovery } from "./installed-recovery-paths.mjs";

test("selects the tested PR merge after its base advances", async t => {
  const root = mkdtempSync(join(tmpdir(), "installed-recovery-paths-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "source");
  mkdirSync(cwd);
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
  put("docs/input.json");
  put("rune/src/old.rs");
  git("add", ".");
  git("commit", "-qm", "common");
  const common = git("rev-parse", "HEAD");
  put("apps/cli/src/dispatch.ts");
  put("packages/ui/src/unrelated.ts");
  git("add", ".");
  git("commit", "-qm", "base advanced on a relevant file");
  const base = git("rev-parse", "HEAD");

  const cases = [
    ["docs only", () => {
      put("README.md");
      put("docs/reference/engine.md");
      put("engine/protocol/README.md");
    }, false, true],
    ["standard documentation only", () => {
      put("README.md");
      put("docs/reference/engine.md");
    }, false, false],
    ["Rune only", () => {
      put("rune/src/view.rs");
      put("tests/fixtures/rune/fixture.json");
    }, false, false],
    ["Rune and documentation", () => {
      put("rune/src/view.rs");
      put("docs/reference/rune.md");
    }, false, false],
    ["Rune and shared source", () => {
      put("rune/src/view.rs");
      put("packages/ui/src/button.ts");
    }, false, true],
    ["unknown mixed input", () => {
      put("rune/src/view.rs");
      put("new-input.txt");
    }, false, true],
    ["move out of Rune", () => {
      renameSync(join(cwd, "rune/src/old.rs"), join(cwd, "old.rs"));
    }, false, true],
    ["move into Rune", () => {
      renameSync(join(cwd, "engine/protocol/old.json"), join(cwd, "rune/old.json"));
    }, true, true],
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
    ["move into an input directory", () => {
      renameSync(join(cwd, "docs/input.json"), join(cwd, "engine/protocol/input.json"));
    }, true],
  ];
  for (const [name, change, expected, packages = true] of cases) {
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
      assert.equal(needsInstalledRecovery(topic, revision, cwd), expected);
      assert.deepEqual(classifyPullRequest(topic, revision, cwd), { required: expected, packages });
      if (name === "docs only") {
        assert.throws(() => needsInstalledRecovery(common, revision, cwd), /second parent/);
        assert.throws(() => needsInstalledRecovery(topic, base, cwd), /checked-out PR merge/);
        assert.throws(() => needsInstalledRecovery("HEAD", revision, cwd), /PR head revision/);
        assert.throws(() => needsInstalledRecovery(topic, "HEAD", cwd), /tested merge revision/);
        const tooShallow = join(root, "merge only");
        git("clone", "--quiet", "--depth", "1", "--branch", "base", pathToFileURL(cwd).href, tooShallow);
        assert.throws(() => needsInstalledRecovery(topic, revision, tooShallow), /merge commit with both parents/);
      }
      if (name === "docs only" || name === "Rune only" || name === "protocol file") {
        const shallow = join(root, name);
        git("clone", "--quiet", "--depth", "2", "--branch", "base", pathToFileURL(cwd).href, shallow);
        git("-C", shallow, "checkout", "--quiet", "--detach", revision);
        assert.equal(git("-C", shallow, "rev-parse", "--is-shallow-repository"), "true");
        assert.throws(() => git("-C", shallow, "cat-file", "-e", common));
        const script = fileURLToPath(new URL("./installed-recovery-paths.mjs", import.meta.url));
        const result = execFileSync(process.execPath, [script], {
          cwd: shallow, encoding: "utf8",
          env: { ...process.env, BASE_SHA: common, PR_HEAD_SHA: topic, MERGE_SHA: revision },
        });
        assert.equal(result.trim(), `required=${expected}\npackages=${packages}`);
      }
      git("reset", "--hard", base);
    });
  }
  assert.throws(() => needsInstalledRecovery(common, base, cwd), /merge commit with both parents/);
});
