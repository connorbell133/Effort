import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { stageDesktopInputs } from "./build-isolated.mjs";

const source = fileURLToPath(new URL("../../../", import.meta.url));

function write(dir, path, content) {
  const target = join(dir, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

test("stage the desktop shell from extracted public packages and use the stable installed CLI entries", t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-desktop-build-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ui = join(dir, "ui");
  const sdk = join(dir, "sdk");
  const gateway = join(dir, "gateway");
  write(ui, "package.json", '{"name":"@effort/ui"}');
  write(ui, "src/bootstrap.ts", "export {};\n");
  write(ui, "public/icon-512.png", "fixture");
  write(sdk, "package.json", '{"name":"@effort/client-ts"}');
  write(sdk, "dist/index.js", "export {};\n");
  write(sdk, "dist/node.js", "export {};\n");
  write(gateway, "package.json", '{"name":"@effort/gateway"}');
  write(gateway, "dist/index.js", "export {};\n");
  write(gateway, "dist/node.js", "export {};\n");
  write(gateway, "bin/rex-effort-gateway.mjs", "export {};\n");
  write(gateway, "node_modules/unrelated/package.json", "{}");

  const stage = join(dir, "staged shell");
  assert.equal(stageDesktopInputs(source, stage, { ui, sdk, gateway }), join(stage, "apps/desktop"));
  for (const path of ["engine", "apps/web", "apps/cli", "packages/client-ts/src", "packages/gateway/node_modules"]) {
    assert.equal(existsSync(join(stage, path)), false, path);
  }
  assert.equal(readFileSync(join(stage, "packages/ui/src/bootstrap.ts"), "utf8"), "export {};\n");
  assert.ok(existsSync(join(stage, "apps/desktop/src/main/index.ts")));
  assert.throws(() => stageDesktopInputs(source, stage, { ui, sdk, gateway }), /must be empty/);
  assert.throws(() => stageDesktopInputs(source, join(dir, "invalid"), { ui: sdk, sdk, gateway }), /Expected an extracted @effort\/ui/);

  write(stage, "node_modules/@effort/gateway/bin/rex-effort-gateway.mjs", "export {};\n");
  write(stage, "cli/src/main.ts", 'export function main() { console.log(JSON.stringify([process.env.REX_EFFORT_GATEWAY_ENTRY, process.env.REX_EFFORT_GATEWAY_ENGINE_ENTRY])); }\n');
  write(stage, "cli/src/read.ts", 'export function readMain() { console.log("independent read"); }\n');
  const env = { ...process.env };
  delete env.REX_EFFORT_GATEWAY_ENTRY;
  delete env.REX_EFFORT_WEB_ROOT;
  delete env.REX_EFFORT_ENGINE_ENTRY;
  delete env.REX_EFFORT_ENGINE_EXECUTABLE;
  delete env.REX_EFFORT_ENGINE_SOCKET;
  const invoke = entry => execFileSync(process.execPath, [join(stage, "bin", entry)], { cwd: dir, env, encoding: "utf8" }).trim();
  assert.deepEqual(JSON.parse(invoke("rex-effort")), [
    join(stage, "node_modules/@effort/gateway/bin/rex-effort-gateway.mjs"), join(stage, "bin/rex-effort-engine"),
  ]);
  assert.equal(invoke("rex-effort-read"), "independent read");
  write(stage, "engine/node/bin/rex-effort-engine", 'console.log(JSON.stringify(process.argv.slice(2)));\n');
  assert.deepEqual(JSON.parse(invoke("rex-effort-engine")), []);
  const oldWorker = execFileSync(process.execPath, [join(stage, "bin/rex-effort"), "-e", "/config", "queue", "start", "Next"], {
    cwd: dir, env: { ...env, REX_EFFORT_QUEUE_CLAIM: "recorded-token" }, encoding: "utf8",
  });
  assert.deepEqual(JSON.parse(oldWorker), ["queue-worker", "/config", "Next"]);
});
