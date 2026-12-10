import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const version = JSON.parse(readFileSync(join(app, "package.json"))).version;
const tag = "v" + version;
function run(command, env = {}) {
  return spawnSync("bash", ["scripts/macos-release.sh", command], {
    cwd: app, encoding: "utf8", env: { PATH: process.env.PATH, GITHUB_REF_NAME: tag, ...env },
  });
}

test("only the tag matching the desktop version can be released", () => {
  assert.equal(run("check-tag").status, 0);
  assert.match(run("check-tag", { GITHUB_REF_NAME: "v" + version + "1" }).stderr, /must match/);
});

test("every signing credential is required before running the packager", () => {
  const values = Object.fromEntries(["CSC_LINK", "CSC_KEY_PASSWORD", "APPLE_API_KEY_P8",
    "APPLE_API_KEY_ID", "APPLE_API_ISSUER"].map(key => [key, "fixture"]));
  for (const key of Object.keys(values)) {
    const result = run("sign", { ...values, [key]: "" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, new RegExp(key));
  }
});

test("upload creates one draft, reuses it, and fails closed on published releases and API errors", t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "gh"), `#!/bin/sh
set -eu
case "$1 $2" in
  "api --paginate") test ! -e "$FIXTURE/error"; cat "$FIXTURE/state" ;;
  "release create") test "$3" = "$GITHUB_REF_NAME"; test "$4" = --draft; test "$5" = --verify-tag
    printf '[{"tag_name":"%s","draft":true}]' "$GITHUB_REF_NAME" > "$FIXTURE/state"; echo create >> "$FIXTURE/log" ;;
  "release upload") test "$3" = "$GITHUB_REF_NAME"; test "$4" = "dist/Effort-${tag.slice(1)}-arm64.dmg"; test "$5" = --clobber
    echo upload >> "$FIXTURE/log" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  const upload = () => run("upload", { PATH: dir + ":" + process.env.PATH, FIXTURE: dir, GITHUB_REPOSITORY: "owner/repo" });
  writeFileSync(join(dir, "state"), "[]");
  assert.equal(upload().status, 0);
  assert.equal(upload().status, 0);
  writeFileSync(join(dir, "state"), JSON.stringify([{ tag_name: tag, draft: false }]));
  assert.match(upload().stderr, /published/);
  writeFileSync(join(dir, "error"), "");
  assert.notEqual(upload().status, 0);
  assert.equal(readFileSync(join(dir, "log"), "utf8"), "create\nupload\nupload\n");
});
