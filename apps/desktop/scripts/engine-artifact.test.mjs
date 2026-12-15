import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import retainEnginePaths from "./retain-engine-paths.cjs";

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
  copyFileSync(fileURLToPath(new URL("./stage-artifact.mjs", import.meta.url)), join(dirname(script), "stage-artifact.mjs"));
  copyFileSync(fileURLToPath(new URL("./desktop-release.mjs", import.meta.url)), join(dirname(script), "desktop-release.mjs"));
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

test("package a supplied CLI and keep the bundled engine's worker aliases", async t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-cli-artifact-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const supplied = join(dir, "installed cli");
  const bundle = join(dir, "unpacked app");
  const resources = join(bundle, "resources");
  for (const path of ["bin", "app/node_modules/undici", "app/node_modules/transcribe-cpp", "engine/node/bin", "engine/node/src/engine",
    "engine/node/src/node", "engine/node/src/shared", "engine/node/starter", "engine/node/rex_effort"]) {
    mkdirSync(join(resources, path), { recursive: true });
  }
  mkdirSync(join(supplied, "bin"), { recursive: true });
  const manifest = JSON.stringify({
    format: 1, executable: "bin/rex-effort", readExecutable: "bin/rex-effort-read", resources: ["bin"],
  });
  writeFileSync(join(supplied, "cli-artifact.json"), manifest);
  writeFileSync(join(supplied, "bin/rex-effort"), "#!/bin/sh\nprintf 'independent cli'\n", { mode: 0o755 });
  writeFileSync(join(resources, "bin/rex-effort"), "#!/bin/sh\nprintf 'stable cli'\n", { mode: 0o755 });
  writeFileSync(join(resources, "engine/node/src/engine/worker.ts"), "export {};\n");
  const variable = "EFFORT_DESKTOP_CLI_ARTIFACT";
  const before = process.env[variable];
  process.env[variable] = supplied;
  t.after(() => {
    if (before === undefined) delete process.env[variable];
    else process.env[variable] = before;
  });

  const pack = () => retainEnginePaths({ appOutDir: bundle, electronPlatformName: "linux" });
  await assert.rejects(pack, /executable is missing.*rex-effort-read/);
  assert.equal(existsSync(join(resources, "cli")), false);
  writeFileSync(join(supplied, "bin/rex-effort-read"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  await pack();
  assert.equal(readFileSync(join(resources, "cli/cli-artifact.json"), "utf8"), manifest);
  assert.equal(execFileSync(join(resources, "cli/bin/rex-effort"), { encoding: "utf8" }), "independent cli");
  assert.equal(execFileSync(join(resources, "engine/node/bin/rex-effort"), { encoding: "utf8" }), "stable cli");
  assert.equal(readFileSync(join(resources, "mac-app/src/engine/worker.ts"), "utf8"), "export {};\n");
});
