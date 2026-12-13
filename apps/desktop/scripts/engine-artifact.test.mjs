import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("stage a prebuilt engine without its source checkout and reject escaping links", t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-engine-artifact-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const desktop = join(dir, "workspace", "apps", "desktop");
  const script = join(desktop, "scripts", "build-engine.mjs");
  const supplied = join(dir, "installed engine");
  const executable = "bin/rex-effort-engine";
  mkdirSync(dirname(script), { recursive: true });
  mkdirSync(join(supplied, "bin"), { recursive: true });
  copyFileSync(fileURLToPath(new URL("./build-engine.mjs", import.meta.url)), script);
  writeFileSync(join(desktop, "package.json"), JSON.stringify({ version: "0.0.2" }));
  const manifest = JSON.stringify({ format: 1, executable, desktopRelease: "0.0.1", resources: ["bin"] });
  writeFileSync(join(supplied, "engine-artifact.json"), manifest);
  writeFileSync(join(supplied, executable), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  symlinkSync("rex-effort-engine", join(supplied, "bin", "compatibility"));
  const engine = join(dir, "workspace", "engine", "node");
  const build = () => execFileSync(process.execPath, [script], {
    cwd: desktop, env: { ...process.env, EFFORT_DESKTOP_ENGINE_ARTIFACT: supplied },
    stdio: "pipe",
  });
  assert.equal(existsSync(engine), false);
  build();
  assert.equal(existsSync(join(engine, "src")), false);
  assert.equal(readFileSync(join(engine, "dist", "engine-artifact.json"), "utf8"), manifest);
  assert.ok(statSync(join(engine, "dist", executable)).mode & 0o111);
  assert.equal(readFileSync(join(engine, "dist", "bin", "compatibility"), "utf8"), "#!/bin/sh\nexit 0\n");

  const metadata = join(supplied, "engine-artifact.json");
  writeFileSync(metadata, JSON.stringify({ format: 1, executable, resources: ["bin", "missing"] }));
  assert.throws(build, /Missing engine artifact resource: missing/);
  writeFileSync(metadata, manifest);
  const outside = join(dir, "outside");
  writeFileSync(outside, "external resource");
  symlinkSync(outside, join(supplied, "bin", "outside"));
  assert.throws(build, /link escapes its package/);
  assert.equal(readFileSync(join(engine, "dist", "engine-artifact.json"), "utf8"), manifest);
  assert.equal(existsSync(join(engine, "dist", "bin", "outside")), false);
});
