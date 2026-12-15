import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { installRecoveryArtifacts } from "./installed-recovery-inputs.mjs";
import { packageArtifactMetadata } from "./package-artifact-metadata.mjs";

const revision = "a".repeat(40);
const json = (path, value) => writeFile(path, JSON.stringify(value));

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "installed-recovery-inputs-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const downloads = join(root, "downloads");
  const destination = join(root, "installed");
  const directories = {};
  const metadata = {};
  // npm tarballs have one package prefix, unlike the engine, desktop and web archives.
  const payload = join(root, "payload");
  await mkdir(join(payload, "package"), { recursive: true });
  await writeFile(join(payload, "package", "entry"), "test only");
  for (const component of ["engine", "cli", "gateway", "sdk", "ui", "web", "desktop"]) {
    const attempt = component === "desktop" ? 2 : 1;
    const directory = directories[component] = join(downloads, "effort-" + component + "-" + attempt);
    await mkdir(directory, { recursive: true });
    const archive = join(directory, component + ".tgz");
    const npm = ["gateway", "sdk", "ui"].includes(component);
    execFileSync("tar", ["-czf", archive, "-C", npm ? payload : join(payload, "package"), npm ? "package" : "."]);
    metadata[component] = await packageArtifactMetadata(component, revision, archive, "entry");
    await json(join(directory, "artifact.json"), metadata[component]);
  }
  await json(join(directories.cli, "inputs.json"), { sdk: metadata.sdk });
  await json(join(directories.gateway, "inputs.json"), { version: 1, engine: metadata.engine, sdk: metadata.sdk });
  for (const component of ["engine", "cli", "gateway", "sdk", "ui"]) {
    const input = join(directories.desktop, "inputs", component);
    await mkdir(input, { recursive: true });
    await json(join(input, "artifact.json"), metadata[component]);
  }
  return { downloads, destination, directories, metadata };
}

test("installs an exact revision with consistent producer inputs across partial reruns", async t => {
  const { downloads, destination, metadata } = await fixture(t);
  const artifacts = await installRecoveryArtifacts(revision, downloads, destination);
  assert.deepEqual(artifacts.desktop, { name: "effort-desktop-2", metadata: metadata.desktop });
  assert.deepEqual(artifacts.web, { name: "effort-web-1", metadata: metadata.web });
});

test("rejects a different revision and a substituted desktop input before installation", async t => {
  const { downloads, destination, directories, metadata } = await fixture(t);
  await assert.rejects(installRecoveryArtifacts("b".repeat(40), downloads, destination), /UI revision/);
  const path = join(directories.desktop, "inputs", "engine", "artifact.json");
  await json(path, { ...metadata.engine, sha256: "b".repeat(64) });
  await assert.rejects(installRecoveryArtifacts(revision, downloads, destination), /Desktop must use the verified engine/);
});
