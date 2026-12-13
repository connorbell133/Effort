import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { artifactEvidence, readInstalledArtifacts } from "./installed-artifact-manifest.mjs";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "eft-installed-manifest-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const checkout = join(dir, "source");
  await mkdir(checkout);
  const archive = join(dir, "synthetic-archive.tgz");
  const bytes = "synthetic archive bytes";
  await writeFile(archive, bytes);
  const revision = "1".repeat(40);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const manifest = { version: 1, mode: "isolated", artifacts: {} };
  for (const name of ["engine", "cli", "desktop", "gateway", "web"]) {
    const root = join(dir, name);
    await mkdir(root);
    await writeFile(join(root, "entry"), "");
    manifest.artifacts[name] = { root, entry: "entry", archive, revision, sha256 };
  }
  const filename = join(dir, "artifacts.json");
  const read = async () => {
    await writeFile(filename, JSON.stringify(manifest));
    return readInstalledArtifacts(filename, checkout);
  };
  return { manifest, read, checkout, sha256 };
}

test("records exact artifact evidence without paths", async t => {
  const { read, sha256 } = await fixture(t);
  const accepted = await read();
  assert.equal(accepted.mode, "isolated");
  assert.deepEqual(artifactEvidence(accepted).engine, { revision: "1".repeat(40), sha256 });
});

test("rejects mismatched hashes and checkout routes", async t => {
  const { read, manifest, checkout } = await fixture(t);
  manifest.artifacts.web.sha256 = "0".repeat(64);
  await assert.rejects(read(), /web archive checksum/);
  manifest.artifacts.web.sha256 = manifest.artifacts.cli.sha256;
  await writeFile(join(checkout, "entry"), "");
  manifest.artifacts.web.root = checkout;
  await assert.rejects(read(), /staged artifacts outside the checkout/);
});

test("rejects symlink escapes and shared roots in an isolated layout", async t => {
  const { read, manifest } = await fixture(t);
  const original = manifest.artifacts.web.entry;
  await symlink(join(manifest.artifacts.cli.root, "entry"), join(manifest.artifacts.web.root, "escape"));
  manifest.artifacts.web.entry = "escape";
  await assert.rejects(read(), /web entry must be a file inside its installed root/);
  manifest.artifacts.web.entry = original;
  manifest.artifacts.web.root = manifest.artifacts.cli.root;
  await assert.rejects(read(), /web and cli need distinct installation roots/);
});
