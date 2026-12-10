import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const version = JSON.parse(readFileSync(join(app, "package.json"))).version;
const tag = "v" + version;
function run(command, env = {}, cwd = app) {
  return spawnSync("bash", [join(app, "scripts/macos-release.sh"), command], {
    cwd, encoding: "utf8", env: { PATH: process.env.PATH, GITHUB_REF_NAME: tag, ...env },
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

test("draft uploads preserve completed assets across retries and publication", t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const name = `Effort-${version}-arm64.dmg`;
  mkdirSync(join(dir, "dist"));
  const names = [name, name.replace(".dmg", ".zip"), name.replace(".dmg", ".zip.blockmap"), "latest-mac.yml"];
  const dmg = join(dir, "dist", name);
  for (const asset of names.slice(1)) writeFileSync(join(dir, "dist", asset), asset);
  const sha = bytes => createHash("sha256").update(bytes).digest("hex");
  const statePath = join(dir, "release.json");
  const read = () => JSON.parse(readFileSync(statePath, "utf8"));
  const save = state => writeFileSync(statePath, JSON.stringify(state));
  const mock = fileURLToPath(new URL("./fixtures/release-gh.cjs", import.meta.url));
  symlinkSync(mock, join(dir, "gh"));
  const upload = (env = {}) => run("upload", {
    PATH: dir + ":" + process.env.PATH,
    GITHUB_REPOSITORY: "owner/repo",
    VERIFIED_SET_SHA256: sha(names.map(asset => sha(readFileSync(join(dir, "dist", asset))) + "  " + asset + "\n").join("")),
    ...env,
  }, dir);
  writeFileSync(dmg, "original");
  save({ creates: 0, uploads: 0, release: null });
  assert.notEqual(upload({ VERIFIED_SET_SHA256: "wrong" }).status, 0);
  assert.notEqual(upload({ FAIL: "lookup" }).status, 0);
  assert.equal(read().creates, 0);
  assert.notEqual(upload({ FAIL: "transfer" }).status, 0);
  assert.equal(read().creates, 1);
  assert.deepEqual(read().release.assets, []);
  assert.equal(upload({ FAIL: "lost-response" }).status, 0);
  const complete = read();
  assert.equal(complete.uploads, 5);
  assert.equal(complete.release.assets[0].bytes, "original");
  assert.deepEqual(complete.release.assets.map(asset => asset.name), names);
  const partial = structuredClone(complete);
  partial.release.assets.shift();
  partial.release.assets.at(-1).digest = "sha256:" + "1".repeat(64);
  save(partial);
  assert.notEqual(upload().status, 0);
  assert.deepEqual(read(), partial, "preflight the entire draft before filling a missing asset");
  partial.release.assets.pop();
  save(partial);
  assert.equal(upload().status, 0);
  assert.equal(read().uploads, partial.uploads + 2);
  save(complete);
  assert.equal(upload().status, 0);
  assert.deepEqual(read(), complete);
  writeFileSync(dmg, "freshly signed");
  const conflict = upload();
  assert.notEqual(conflict.status, 0);
  assert.ok(conflict.stderr.includes(complete.release.assets[0].digest));
  assert.deepEqual(read(), complete);

  for (const changes of [{ state: "starter" }, { digest: null }]) {
    const incomplete = structuredClone(complete);
    Object.assign(incomplete.release.assets[0], changes);
    save(incomplete);
    assert.notEqual(upload().status, 0);
    assert.deepEqual(read(), incomplete);
  }

  complete.release.assets = [];
  save(complete);
  assert.notEqual(upload({ FAIL: "view" }).status, 0);
  assert.notEqual(upload({ PUBLISH: "after-list" }).status, 0);
  assert.match(upload().stderr, /published/);
  assert.equal(read().uploads, 5);
  save(complete);
  // GitHub may accept an additive upload if someone publishes after the last client-side check.
  const race = upload({ PUBLISH: "after-view" });
  assert.notEqual(race.status, 0);
  assert.match(race.stderr, /published/);
  assert.equal(read().uploads, 6);

  save(complete);
  assert.equal(upload().status, 0);
  assert.equal(read().release.assets[0].bytes, "freshly signed");
});
