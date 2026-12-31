import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { boundaryErrors, scan } from "./check-package-boundaries.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "effort-boundaries-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const write = (file, content) => {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
    return path;
  };
  return { root, write };
}

test("runtime checks reject private sources, undeclared packages, deep exports and direct state access", t => {
  const { root, write } = fixture(t);
  write("apps/desktop/package.json", { name: "desktop", dependencies: { allowed: "1", "@effort/client-ts": "1", "@effort/web": "1" } });
  write("apps/web/package.json", { name: "@effort/web", exports: "./src/main.ts" });
  write("packages/client-ts/package.json", { name: "@effort/client-ts", exports: { ".": "./dist/index.js", "./node": "./dist/node.js" } });
  write("apps/desktop/src/main.ts", [
    'import type { State } from "../../../engine/node/src/core.ts";',
    'type Other = import("../../../engine/node/src/other.ts").Other;',
    'export { value } from "./adapter.ts";',
    'export * from "~/router.ts";',
    'const client = await import("undeclared/subpath");',
    'const extension = await import(computePath());',
    'const secret = require("desktop-only");',
    'import "allowed";',
    'import { writeFileSync as persist, readFile as inspect } from "node:fs";',
    'import "@effort/client-ts/node";',
    'import "@effort/client-ts/src/private";',
    'import "@effort/web";',
    'const path = join(root, "state.json");',
    'persist(path, data);',
    'await inspect(join(root, "burst-receipts", "entry"));',
    '// import "ignored";',
  ].join("\n"));
  write("apps/desktop/src/adapter.ts", 'export { value } from "../../../engine/node/src/core.ts";');
  const errors = boundaryErrors(scan(root));
  assert.equal(errors.length, 12);
  for (const edge of [
    "outside package | ../../../engine/node/src/core.ts", "outside package | ../../../engine/node/src/other.ts",
    "outside package | ~/router.ts", "computed import | <computed>", "undeclared dependency | desktop-only",
    "undeclared dependency | undeclared/subpath", "unexported package subpath | @effort/client-ts/src/private",
    "private workspace package | @effort/web", "private workspace dependency | @effort/web", "state write | state.json", "state read | burst-receipts",
  ]) assert.ok(errors.some(message => message.includes(edge)), edge);
  assert.ok(errors.some(message => message.includes("state write | state.json at line(s) 14")));
});

test("the standalone engine rejects even the public SDK as a runtime dependency", t => {
  const { root, write } = fixture(t);
  write("engine/node/package.json", { name: "engine", dependencies: { "@effort/client-ts": "1" } });
  write("packages/client-ts/package.json", { name: "@effort/client-ts", exports: "./dist/index.js" });
  write("engine/node/src/main.ts", 'import "@effort/client-ts";');
  assert.deepEqual(boundaryErrors(scan(root)), [
    "engine/node/package.json | private workspace dependency | @effort/client-ts",
    "engine/node/src/main.ts | private workspace package | @effort/client-ts at line(s) 1",
  ]);
});

test("package inputs refuse file and directory symlinks that escape their source root", t => {
  const { root, write } = fixture(t);
  const outside = write("engine/node/src/private.ts", "export const value = 1;");
  write("apps/desktop/src/main.ts", "export {};");
  const link = join(root, "apps/desktop/src/linked.ts");
  symlinkSync(outside, link);
  assert.throws(() => scan(root), /linked\.ts is a symlink outside its package/);
  rmSync(link);
  symlinkSync(dirname(outside), join(root, "apps/desktop/src/linked-directory"), "dir");
  assert.throws(() => scan(root), /linked-directory is a symlink outside its package/);
});

test("a checkout reached through a symlinked directory is checked like its real path", t => {
  const { root, write } = fixture(t);
  write("checkout/engine/node/src/private.ts", "export const value = 1;");
  write("checkout/apps/desktop/src/main.ts", 'import "../../../engine/node/src/private.ts";');
  const linked = join(root, "linked"), scripts = join(root, "scripts");
  symlinkSync(join(root, "checkout"), linked, "dir");
  symlinkSync(import.meta.dirname, scripts, "dir");
  const expected = ["apps/desktop/src/main.ts | outside package | ../../../engine/node/src/private.ts at line(s) 1"];
  assert.deepEqual(boundaryErrors(scan(linked)), expected);
  const run = spawnSync(process.execPath, [join(scripts, "check-package-boundaries.mjs"), linked], { encoding: "utf8" });
  assert.equal(run.stderr.trim(), expected[0]);
  assert.equal(run.status, 1);
});

test("tests can drive cross-package fixtures but runtime source cannot depend on them", t => {
  const { root, write } = fixture(t);
  write("apps/desktop/src/main.test.ts", 'import "../../../engine/node/src/private.ts";');
  write("apps/desktop/src/fixtures/mocked.ts", 'export * from "../../../../engine/node/src/private.ts";');
  write("apps/desktop/src/main.ts", 'export {};');
  assert.deepEqual(boundaryErrors(scan(root)), []);
  write("apps/desktop/src/main.ts", 'import "./fixtures/mocked.ts";');
  assert.deepEqual(boundaryErrors(scan(root)), [
    "apps/desktop/src/main.ts | test fixture source | ./fixtures/mocked.ts at line(s) 1",
  ]);
  write("apps/desktop/src/main.ts", 'import "./fixtures";');
  assert.deepEqual(boundaryErrors(scan(root)), [
    "apps/desktop/src/main.ts | test fixture source | ./fixtures at line(s) 1",
  ]);
});

test("production launchers cannot reintroduce a raw headless application dependency", t => {
  const { root, write } = fixture(t);
  write("bin/rex-effort", [
    "#!/usr/bin/env node",
    'const source = new URL("../apps/cli/src/main.ts", import.meta.url);',
    'import(checkout ? source.href : new URL("../cli/src/main.ts", import.meta.url).href);',
    'await import("../apps/desktop/src/main/handlers.ts");',
  ].join("\n"));
  write("apps/cli/bin/rex-effort", '#!/usr/bin/env node\nimport("../../../engine/node/src/private.ts");');
  write("engine/node/bin/rex-effort-engine", '#!/usr/bin/env node\nimport("../../../apps/cli/src/main.ts");');
  write("apps/desktop/scripts/headlessEntry.mjs", 'await import("../../web/server/headless.ts");');
  write("apps/web/server/headless.ts", 'import "../../desktop/src/main/handlers.ts";');
  assert.deepEqual(boundaryErrors(scan(root)), [
    "bin/rex-effort | outside package | ../apps/desktop/src/main/handlers.ts at line(s) 4",
    "engine/node/bin/rex-effort-engine | outside package | ../../../apps/cli/src/main.ts at line(s) 2",
    "apps/desktop/scripts/headlessEntry.mjs | outside package | ../../web/server/headless.ts at line(s) 1",
    "apps/web/server/headless.ts | outside package | ../../desktop/src/main/handlers.ts at line(s) 1",
    "apps/cli/bin/rex-effort | outside package | ../../../engine/node/src/private.ts at line(s) 2",
  ]);
  write("apps/cli/bin/rex-effort", '#!/bin/sh\nexec node ../../../engine/node/src/private.ts');
  assert.ok(boundaryErrors(scan(root)).some(message => message.includes("apps/cli/bin/rex-effort | unsupported launcher")));
});
