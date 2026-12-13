import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { baseline, differences, scan } from "./check-package-boundaries.mjs";

test("detects application imports, re-exports, dependencies and direct workflow access", () => {
  const repo = mkdtempSync(join(tmpdir(), "effort-boundaries-"));
  function write(file, content) {
    const path = join(repo, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  try {
    write("apps/desktop/package.json", JSON.stringify({ name: "desktop", dependencies: { allowed: "1" } }));
    write("apps/desktop/src/main.ts", [
      'import type { State } from "../../../engine/node/src/core.ts";',
      'type Other = import("../../../engine/node/src/other.ts").Other;',
      'export { value } from "./adapter.ts";',
      'export * from "~/router.ts";',
      'const client = await import("undeclared/subpath");',
      'const extension = await import(computePath());',
      'const secret = require("desktop-only");',
      'import "allowed";',
      'import "node:path";',
      'writeFileSync(join(root, "state.json"), data);',
      'await cli("rex-effort", "burst");',
      '// import "ignored";',
    ].join("\n"));
    write("apps/desktop/src/adapter.ts", 'export { value } from "../../../engine/node/src/core.ts";');
    write("apps/desktop/src/gateway.ts", [
      'import { routeHosts } from "../../../packages/gateway/index.ts";',
      'import { internal } from "../../../packages/gateway/src/private.ts";',
    ].join("\n"));
    const seen = scan(repo);
    const allowed = baseline(seen);
    assert.deepEqual(Object.keys(allowed).sort(), [
      "apps/desktop/src/adapter.ts | outside package | ../../../engine/node/src/core.ts",
      "apps/desktop/src/gateway.ts | outside package | ../../../packages/gateway/index.ts",
      "apps/desktop/src/gateway.ts | outside package | ../../../packages/gateway/src/private.ts",
      "apps/desktop/src/main.ts | computed import | <computed>",
      "apps/desktop/src/main.ts | outside package | ../../../engine/node/src/core.ts",
      "apps/desktop/src/main.ts | outside package | ../../../engine/node/src/other.ts",
      "apps/desktop/src/main.ts | outside package | ~/router.ts",
      "apps/desktop/src/main.ts | state path | state.json",
      "apps/desktop/src/main.ts | tool call | rex-effort",
      "apps/desktop/src/main.ts | undeclared dependency | desktop-only",
      "apps/desktop/src/main.ts | undeclared dependency | undeclared/subpath",
    ].sort());
    assert.deepEqual(differences(seen, allowed), []);
    const publicOnly = { ...allowed };
    delete publicOnly["apps/desktop/src/gateway.ts | outside package | ../../../packages/gateway/src/private.ts"];
    assert.deepEqual(differences(seen, publicOnly), [
      "apps/desktop/src/gateway.ts | outside package | ../../../packages/gateway/src/private.ts at line(s) 2 [1 observed, 0 allowed]",
    ]);
    assert.ok(differences(seen, {}).some(error => error.includes("main.ts") && error.includes("line(s) 1")));
    write("apps/desktop/src/adapter.ts", "export const value = 1;");
    assert.ok(differences(scan(repo), allowed).some(error => error.includes("adapter.ts") && error.includes("stale allowance")));
  } finally {
    rmSync(repo, { force: true, recursive: true });
  }
});
