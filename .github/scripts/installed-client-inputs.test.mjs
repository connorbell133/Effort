import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { installProofArtifacts, stageDesktopProofInputs } from "./installed-client-inputs.mjs";
import { packageArtifactMetadata } from "./package-artifact-metadata.mjs";

const revision = "a".repeat(40);

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "effort-installed-inputs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const inputs = join(root, "downloads");
  const source = join(root, "payload");
  const npm = new Set(["gateway", "sdk", "ui"]);
  const metadata = {};
  for (const component of ["engine", "cli", "gateway", "web", "desktop", "sdk", "ui"]) {
    const directory = join(inputs, component);
    const archive = join(directory, component + ".tgz");
    const content = join(source, component);
    const packageRoot = npm.has(component) ? join(content, "package") : content;
    mkdirSync(directory, { recursive: true });
    mkdirSync(packageRoot, { recursive: true });
    writeFileSync(join(packageRoot, "entry"), component);
    execFileSync("tar", ["-czf", archive, "-C", content, npm.has(component) ? "package" : "."]);
    metadata[component] = await packageArtifactMetadata(component, revision, archive, "entry");
    writeFileSync(join(directory, "artifact.json"), JSON.stringify(metadata[component]));
  }
  writeFileSync(join(inputs, "cli", "inputs.json"), JSON.stringify({ sdk: metadata.sdk }));
  writeFileSync(join(inputs, "gateway", "inputs.json"), JSON.stringify({ version: 1, engine: metadata.engine, sdk: metadata.sdk }));
  return { root, inputs, metadata };
}

test("installs verified producer artifacts and stages separate desktop build inputs", async t => {
  const { root, inputs, metadata } = await fixture(t);
  const desktop = join(root, "desktop-build-inputs");
  const candidate = join(root, "candidate");
  await stageDesktopProofInputs(revision, inputs, desktop);
  assert.equal(readFileSync(join(desktop, "ui", "entry"), "utf8"), "ui");
  const manifest = await installProofArtifacts(revision, inputs, candidate);
  assert.deepEqual(Object.keys(manifest.artifacts), ["engine", "cli", "desktop", "gateway", "web"]);
  assert.equal(manifest.artifacts.desktop.sha256, metadata.desktop.sha256);
  assert.equal(readFileSync(join(candidate, "gateway", "node_modules", "@effort", "client-ts", "entry"), "utf8"), "sdk");
  assert.equal(readFileSync(join(candidate, "gateway", "entry"), "utf8"), "gateway");
});

test("rejects mixed revisions and a substituted CLI SDK before installation", async t => {
  const { root, inputs, metadata } = await fixture(t);
  const destination = join(root, "candidate");
  await assert.rejects(installProofArtifacts("b".repeat(40), inputs, destination), /revision/);
  writeFileSync(join(inputs, "cli", "inputs.json"), JSON.stringify({ sdk: { ...metadata.sdk, sha256: "0".repeat(64) } }));
  await assert.rejects(installProofArtifacts(revision, inputs, destination), /verified SDK archive/);
  writeFileSync(join(inputs, "cli", "inputs.json"), JSON.stringify({ sdk: metadata.sdk }));
  const gatewayInputs = join(inputs, "gateway", "inputs.json");
  writeFileSync(gatewayInputs, JSON.stringify({ version: 1, engine: metadata.engine, sdk: { ...metadata.sdk, sha256: "1".repeat(64) } }));
  await assert.rejects(installProofArtifacts(revision, inputs, destination), /tested the verified engine and SDK/);
  writeFileSync(gatewayInputs, JSON.stringify({ version: 1, engine: metadata.engine, sdk: metadata.sdk }));
  writeFileSync(join(inputs, "gateway", "gateway.tgz"), "replacement bytes");
  await assert.rejects(installProofArtifacts(revision, inputs, destination), /gateway payload digest/);
});
