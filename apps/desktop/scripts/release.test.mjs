import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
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
    cwd, encoding: "utf8", env: { PATH: process.env.PATH, RELEASE_TAG: tag, ...env },
  });
}

test("only the tag matching the desktop version can be released", () => {
  assert.equal(run("check-tag").status, 0);
  assert.match(run("check-tag", { RELEASE_TAG: "v" + version + "1" }).stderr, /must match/);
});

test("bundled Mach-O verification checks every path using Xcode 16 lipo syntax", t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-machos-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const helper = join(dir, "Effort Helper (GPU)");
  const main = join(dir, "Effort");
  // Newer lipo accepts both argument orders. Enforce the release runner's grammar.
  writeFileSync(join(dir, "lipo"), `#!/bin/sh
[ "$#" -eq 3 ] && [ -f "$1" ] && [ "$2" = -verify_arch ] && [ "$3" = arm64 ] || exit 64
if [ "$(uname)" = Darwin ]; then exec /usr/bin/lipo "$@"; fi
test "$(cat "$1")" = arm64
`, { mode: 0o755 });
  function fixture(path, arch) {
    if (process.platform === "darwin") {
      execFileSync("xcrun", ["clang", "-arch", arch, "-x", "c", "-c", "-", "-o", path], { input: "int fixture;" });
    } else {
      writeFileSync(path, arch);
    }
  }
  const verify = () => spawnSync("bash", [join(app, "scripts/macos-release.sh"), "verify-architectures"], {
    encoding: "utf8", input: [main, helper, ""].join("\n"), env: { PATH: dir + ":" + process.env.PATH },
  });
  fixture(main, "arm64");
  fixture(helper, "arm64");
  assert.equal(verify().status, 0);
  fixture(helper, "x86_64");
  assert.equal(verify().status, 1);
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

test("signing masks every decoded key line and never prints a credential", t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-sign-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  // Stand in for the packager: record what it receives, then stop before any Apple tool runs.
  writeFileSync(join(bin, "pnpm"), `#!/bin/sh
printf '%s|%s|%s\\n' "$CSC_LINK" "\${APPLE_API_KEY_P8-unset}" "\${DEBUG-unset}" > "$RUNNER_TEMP/packager-env"
cat "$APPLE_API_KEY" > "$RUNNER_TEMP/packager-key"
exit 9
`, { mode: 0o755 });
  const body = ["MIGTAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBHkwdwIBAQQgFixtureLineOne",
    "oAoGCCqGSM49AwEHoUQDQgAEFixtureLineTwoFixtureLineTwoFixtureLine", "FixtureLineThree"];
  const pem = ["-----BEGIN PRIVATE KEY-----", ...body, "-----END PRIVATE KEY-----"].join("\n");
  const values = { CSC_LINK: Buffer.from("p12 fixture").toString("base64"), CSC_KEY_PASSWORD: "fixture-password",
    APPLE_API_KEY_ID: "FIXTUREKEY", APPLE_API_ISSUER: "00000000-0000-0000-0000-000000000000" };
  for (const p8 of [Buffer.from(pem + "\n").toString("base64"), pem, pem.replaceAll("\n", "\r\n")]) {
    const result = run("sign", { ...values, APPLE_API_KEY_P8: p8, DEBUG: "electron-builder",
      RUNNER_TEMP: dir, PATH: bin + ":" + process.env.PATH });
    assert.equal(result.status, 9, result.stderr);
    const masks = result.stdout.split("\n").filter(line => line.startsWith("::add-mask::"));
    assert.deepEqual(masks, body.map(line => "::add-mask::" + line));
    const printed = result.stdout.replace(/^::add-mask::.*$/gm, "") + result.stderr;
    for (const secret of [...Object.values(values), p8, ...body]) assert.ok(!printed.includes(secret));
    const [link, inherited, debug] = readFileSync(join(dir, "packager-env"), "utf8").trim().split("|");
    assert.match(link, /\/effort-sign\.[^/]+\/developer-id\.p12$/);
    assert.equal(inherited, "unset");
    assert.equal(debug, "unset");
    assert.equal(readFileSync(join(dir, "packager-key"), "utf8").replaceAll("\r", ""), pem + "\n");
  }
});

test("draft uploads preserve completed assets across retries and publication", async t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "--bare", "origin.git");
  git("init");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.test");
  mkdirSync(join(dir, "apps/desktop"), { recursive: true });
  writeFileSync(join(dir, "apps/desktop/package.json"), JSON.stringify({ version }));
  git("add", "apps/desktop/package.json");
  git("commit", "-m", "Landed version");
  git("tag", "-a", tag, "-m", tag);
  git("remote", "add", "origin", join(dir, "origin.git"));
  git("push", "origin", "refs/tags/" + tag);
  const tagOid = git("rev-parse", "refs/tags/" + tag);
  const landed = git("rev-parse", "HEAD");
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
  const manifestSha = () => sha(names.map(asset => sha(readFileSync(join(dir, "dist", asset))) + "  " + asset + "\n").join(""));
  const upload = (env = {}) => run("upload", {
    PATH: dir + ":" + process.env.PATH,
    GITHUB_REPOSITORY: "owner/repo", GITHUB_SHA: landed, TAG_OID: tagOid,
    VERIFIED_SET_SHA256: manifestSha(),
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
  for (const extra of ["other.dmg", names[1]]) {
    await t.test("an extra entry for " + extra + " stops a partial upload before any write", () => {
      const unexpected = structuredClone(complete);
      unexpected.release.assets.shift();
      unexpected.release.assets.push({ ...complete.release.assets[0], name: extra });
      save(unexpected);
      const result = upload();
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /Unexpected or duplicate/);
      assert.deepEqual(read(), unexpected);
    });
  }
  await t.test("an unexpected asset attached during the final upload prevents completion", () => {
    save({ creates: 0, uploads: 0, release: null });
    const result = upload({ ADD_EXTRA_ON_UPLOAD: names.at(-1) });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Unexpected or duplicate/);
    assert.deepEqual(read().release.assets.map(asset => asset.name), [...names, "unverified.txt"]);
  });
  for (const asset of [names[0], names.at(-1)]) {
    await t.test("a tag moved during upload of " + asset + " fails the job", () => {
      save({ creates: 0, uploads: 0, release: null });
      git("--git-dir=origin.git", "update-ref", "refs/tags/" + tag, tagOid);
      const result = upload({ MOVE_TAG_ON_UPLOAD: asset });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /changed after preflight/);
      assert.equal(read().uploads, names.indexOf(asset) + 1);
    });
  }
  git("--git-dir=origin.git", "update-ref", "refs/tags/" + tag, tagOid);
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
  assert.notEqual(upload().status, 0, "an empty draft from a different package must retain its original receipt");
  assert.deepEqual(read(), complete);
  complete.release.body = `<!-- verified-set-sha256 ${manifestSha()} -->`;
  for (const fields of [{ isPrerelease: true }, { targetCommitish: "b".repeat(40) }]) {
    const wrong = { ...complete, release: { ...complete.release, ...fields } };
    save(wrong);
    assert.notEqual(upload().status, 0);
    assert.deepEqual(read(), wrong);
  }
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
  await t.test("RC transfer and publication retries preserve the original DMG and public prerelease", () => {
    const rc = "v999.0.0-rc.2";
    const allocation = rc + "-allocation";
    git("tag", "-a", allocation, "-m", "RC allocation for Actions run 201, package attempt 1");
    git("push", "origin", "refs/tags/" + allocation);
    const allocationOid = git("rev-parse", allocation);
    const asset = "Effort-999.0.0-rc.2-arm64.dmg";
    const candidate = join(dir, "dist", asset);
    writeFileSync(candidate, "candidate");
    const retry = (options = {}) => upload({
      RELEASE_TAG: rc, GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: "refs/heads/main",
      TAG_OID: allocationOid, GITHUB_RUN_ID: "201", ARTIFACT_ID: "710", VERIFIED_SET_SHA256: sha(sha(readFileSync(candidate)) + "  " + asset + "\n"),
      ...options,
    });
    save({ creates: 0, uploads: 0, release: null });
    assert.notEqual(retry({ FAIL: "create" }).status, 0);
    assert.equal(read().release, null);
    assert.notEqual(retry({ GITHUB_RUN_ID: "202" }).status, 0);
    assert.notEqual(retry({ ARTIFACT_ID: "711" }).status, 0);
    writeFileSync(candidate, "different bytes before draft exists");
    assert.notEqual(retry().status, 0);
    assert.equal(read().release, null);
    writeFileSync(candidate, "candidate");
    assert.notEqual(retry({ FAIL: "transfer" }).status, 0);
    assert.deepEqual(read().release.assets, []);
    writeFileSync(candidate, "rebuilt");
    assert.notEqual(retry().status, 0, "an empty RC draft binds the original bytes");
    writeFileSync(candidate, "candidate");
    assert.notEqual(retry({ FAIL: "publish" }).status, 0);
    assert.equal(read().release.isDraft, true);
    const draft = read();
    assert.notEqual(retry({ FAIL: "replace-after-view" }).status, 0);
    assert.equal(read().release.isDraft, true);
    save(draft);
    assert.notEqual(retry({ FAIL: "edit-before-publish" }).status, 0);
    assert.equal(read().release.isDraft, false, "GitHub has no asset-digest condition on PATCH");
    save(draft);
    const result = retry({ FAIL: "lost-publish" });
    assert.equal(result.status, 0, result.stderr);
    const published = read();
    assert.equal(published.release.isDraft, false);
    assert.equal(published.release.isPrerelease, true);
    assert.deepEqual(published.release.assets.map(a => a.name), [asset]);
    assert.equal(retry().status, 0);
    assert.deepEqual(read(), published);
    writeFileSync(candidate, "different");
    assert.notEqual(retry().status, 0);
    assert.deepEqual(read(), published);
  });
});

test("stable GitHubProvider selects latest stable when a newer RC heads the Atom feed", async () => {
  const { GitHubProvider } = await import("electron-updater/out/providers/GitHubProvider.js");
  const base = "/owner/repo/releases";
  const requests = [];
  let latestStable = "v1.0.0";
  const executor = { async request({ path }) {
    requests.push(path);
    if (path === base + ".atom") {
      return '<feed>' + ["v2.0.0-rc.1", latestStable].filter(Boolean).map(tag =>
        `<entry><link href="https://github.com${base}/tag/${tag}"/><title>${tag}</title><content>Notes</content></entry>`).join("") + '</feed>';
    }
    if (path === base + "/latest") {
      if (!latestStable) throw Error("404: no stable release");
      return JSON.stringify({ tag_name: latestStable });
    }
    if (path === base + "/download/v1.0.0/latest-mac.yml") return "version: 1.0.0\npath: stable.zip\nsha512: fixture";
    assert.fail("Unexpected update request " + path);
  } };
  const provider = new GitHubProvider({ owner: "owner", repo: "repo" }, { allowPrerelease: false },
    { platform: "darwin", executor });
  assert.equal((await provider.getLatestVersion()).version, "1.0.0");
  assert.deepEqual(requests, [base + ".atom", base + "/latest", base + "/download/v1.0.0/latest-mac.yml"]);
  latestStable = null;
  requests.length = 0;
  await assert.rejects(provider.getLatestVersion(), /Unable to find latest version/);
  assert.deepEqual(requests, [base + ".atom", base + "/latest"]);
});
