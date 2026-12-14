import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { packageArtifactMetadata } from "./package-artifact-metadata.mjs";

const revision = "1".repeat(40);

test("records the exact archive digest and a relocatable entry", async t => {
  const root = await mkdtemp(join(tmpdir(), "effort-artifact-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const archive = join(root, "client.tgz");
  await writeFile(archive, "abc");
  const metadata = await packageArtifactMetadata("sdk", revision, archive, "dist/index.js");
  assert.deepEqual(metadata, {
    version: 1, component: "sdk", revision, archive: "client.tgz",
    sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", entry: "dist/index.js",
  });
});

test("rejects invalid source revisions, entry paths and archive links", async t => {
  const root = await mkdtemp(join(tmpdir(), "effort-artifact-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const archive = join(root, "engine.tgz");
  await writeFile(archive, "abc");
  await assert.rejects(packageArtifactMetadata("engine", "main", archive, "bin/rex-effort-engine"), /Git revision/);
  for (const entry of ["/bin/engine", "bin/../engine", "./bin/engine", "bin//engine", "bin\\engine"]) {
    await assert.rejects(packageArtifactMetadata("engine", revision, archive, entry), /relative installed entry/);
  }
  const link = join(root, "link.tgz");
  await symlink(archive, link);
  await assert.rejects(packageArtifactMetadata("engine", revision, link, "bin/rex-effort-engine"), /regular package archive/);
});
