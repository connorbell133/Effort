import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readEngineBuild } from "./engineBuild.ts";

test("a packaged engine reports its release and commit, and nothing it cannot vouch for", t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-engine-build-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const read = (manifest: unknown) => {
    writeFileSync(join(dir, "engine-artifact.json"), JSON.stringify(manifest));
    return readEngineBuild(dir);
  };
  assert.deepEqual(readEngineBuild(dir), {}, "a source checkout has no manifest");
  const revision = "0123456789abcdef0123456789abcdef01234567";
  assert.deepEqual(read({ desktopRelease: "0.1.3", sourceRevision: revision }), { release: "0.1.3", revision });
  assert.deepEqual(read({ sourceRevision: revision + "-dirty" }), { revision: revision + "-dirty" });
  // 0.1.4-rc.3 and earlier record no commit.
  assert.deepEqual(read({ desktopRelease: "0.1.4-rc.3" }), { release: "0.1.4-rc.3" });
  assert.deepEqual(read({ desktopRelease: "../x", sourceRevision: "main" }), {});
});

test("a build records the commit it matches, and marks one that has anything more in it", t => {
  const root = mkdtempSync(join(tmpdir(), "effort-engine-source-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "checkout");
  const write = (path: string, text = "x\n") => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  const script = "engine/node/scripts/build.mjs";
  for (const path of ["src/a.ts", "bin/rex-effort-engine", "starter/burst.json", "rex_effort/link.lua", "package.json", "pnpm-lock.yaml"])
    write("engine/node/" + path);
  for (const path of ["LICENSE", "rex/effort.lua", "skills/a/SKILL.md", ".claude-plugin/plugin.json", "hooks/hooks.json", "bin/rex-effort-guard", script])
    write(path);
  copyFileSync(fileURLToPath(new URL("../../scripts/build.mjs", import.meta.url)), join(repo, script));
  write(".gitignore", "/engine/node/dist*\n");
  const tools = join(root, "tools");
  mkdirSync(tools);
  writeFileSync(join(tools, "pnpm"), "#!/bin/sh\n", { mode: 0o755 });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const recorded = () => {
    execFileSync(process.execPath, [join(repo, script)], { env: { ...process.env, PATH: tools + delimiter + process.env.PATH }, stdio: "ignore" });
    return JSON.parse(readFileSync(join(repo, "engine/node/dist/engine-artifact.json"), "utf8")).sourceRevision;
  };

  // An unpacked source tree inside someone else's repository is not at that repository's commit.
  git(root, "init", "-q");
  git(root, "commit", "-q", "--allow-empty", "-m", "around");
  assert.equal(recorded(), undefined);

  git(repo, "init", "-q");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "source");
  const head = git(repo, "rev-parse", "HEAD");
  assert.equal(recorded(), head);
  // Neither is copied into the engine.
  write("notes.txt");
  write("engine/node/src/a.test.ts");
  assert.equal(recorded(), head);
  for (const path of ["skills/mine/SKILL.md", "engine/node/starter/prompts/mine.md"]) {
    write(path);
    assert.equal(recorded(), head + "-dirty", path);
    rmSync(join(repo, path));
  }
  write("README.md");
  git(repo, "add", "README.md");
  assert.equal(recorded(), head + "-dirty", "a staged change");
});
