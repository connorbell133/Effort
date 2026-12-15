import assert from "node:assert/strict";
import { test } from "node:test";

import { filterFiles, matchesPattern, splitPatterns } from "./ChangesSurface.logic.ts";

const files = ["README.md", "mac-app/src/main/bridge.ts", "mac-app/src/main/bridge.test.ts", "mac-app/src/shared/fixtures.ts", "rex_effort/effort.py", "tests/test_logic.py", "mac-app/pnpm-lock.yaml"].map((path) => ({ path }));
const paths = (include: string, exclude = "") => filterFiles(files, include, exclude).map((f) => f.path);

test("patterns split on commas, not inside braces", () => {
  assert.deepEqual(splitPatterns(" *.ts , ./src/**,*.{md,py} ,, "), ["*.ts", "src/**", "*.{md,py}"]);
});

test("plain text is found anywhere in the path, any case", () => {
  assert.deepEqual(paths("Bridge"), ["mac-app/src/main/bridge.ts", "mac-app/src/main/bridge.test.ts"]);
  assert.deepEqual(paths("src/main"), ["mac-app/src/main/bridge.ts", "mac-app/src/main/bridge.test.ts"]);
});

test("a glob without a slash names a file or folder at any depth", () => {
  assert.deepEqual(paths("*.py"), ["rex_effort/effort.py", "tests/test_logic.py"]);
  assert.deepEqual(paths("*.{md,yaml}"), ["README.md", "mac-app/pnpm-lock.yaml"]);
  assert.equal(matchesPattern("mac-app/src/main/bridge.ts", "ma?n"), true); // a folder: everything under it
  assert.equal(matchesPattern("mac-app/src/main/bridge.ts", "*.t"), false); // whole names, not prefixes
});

test("a glob with a slash: ** crosses folders, * does not", () => {
  assert.deepEqual(paths("mac-app/src/**/*.ts"), ["mac-app/src/main/bridge.ts", "mac-app/src/main/bridge.test.ts", "mac-app/src/shared/fixtures.ts"]);
  assert.deepEqual(paths("mac-app/*.ts"), []);
  assert.deepEqual(paths("src/*/fixtures.ts"), ["mac-app/src/shared/fixtures.ts"]);
});

test("exclude wins over include; no include means all", () => {
  assert.deepEqual(paths("*.ts", "*.test.ts, fixtures"), ["mac-app/src/main/bridge.ts"]);
  assert.deepEqual(paths("", "mac-app, tests/"), ["README.md", "rex_effort/effort.py"]);
});

test("a renamed file matches by its old path too", () => {
  assert.equal(filterFiles([{ path: "new/name.ts", old_path: "old/thing.ts" }], "thing", "").length, 1);
});
