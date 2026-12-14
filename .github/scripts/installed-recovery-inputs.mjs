import assert from "node:assert/strict";
import { readFile, readdir, rename } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { installProofArtifacts } from "./installed-client-inputs.mjs";
import { packageArtifactMetadata } from "./package-artifact-metadata.mjs";

const desktopInputs = ["engine", "cli", "gateway", "sdk", "ui"];
const components = [...desktopInputs, "web", "desktop"];
const readJson = async path => JSON.parse(await readFile(path, "utf8"));

export async function installRecoveryArtifacts(revision, downloads, destination) {
  const names = await readdir(downloads);
  assert.equal(names.length, components.length, "Expected exactly the same-run recovery artifacts");
  const artifacts = {};
  for (const component of components) {
    // A partial rerun can retain IDs and artifact names from earlier attempts of this run.
    const matches = names.filter(name => new RegExp("^effort-" + component + "-[1-9][0-9]*$").test(name));
    assert.equal(matches.length, 1, "Expected one producer artifact for " + component);
    const [name] = matches;
    const directory = join(downloads, name);
    const metadata = await readJson(join(directory, "artifact.json"));
    assert.equal(metadata.archive, basename(metadata.archive), component + " archive name");
    if (component === "ui") {
      const expected = await packageArtifactMetadata(component, revision, join(directory, metadata.archive), metadata.entry);
      assert.deepEqual(metadata, expected, "UI revision and payload digest");
    }
    artifacts[component] = { name, metadata };
  }

  const desktop = join(downloads, artifacts.desktop.name);
  for (const component of desktopInputs) {
    const record = artifacts[component];
    assert.deepEqual(await readJson(join(desktop, "inputs", component, "artifact.json")), record.metadata,
      "Desktop must use the verified " + component + " archive");
  }
  for (const component of components)
    await rename(join(downloads, artifacts[component].name), join(downloads, component));

  await installProofArtifacts(revision, downloads, destination);
  return artifacts;
}

if (import.meta.main) {
  const [revision, downloads, destination] = process.argv.slice(2);
  const artifacts = await installRecoveryArtifacts(revision, resolve(downloads), resolve(destination));
  console.log(JSON.stringify({ revision, run: process.env.GITHUB_RUN_ID, attempt: process.env.GITHUB_RUN_ATTEMPT,
    artifacts }, null, 2));
}
