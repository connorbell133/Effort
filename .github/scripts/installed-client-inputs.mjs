import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { packageArtifactMetadata } from "./package-artifact-metadata.mjs";

const clients = ["engine", "cli", "desktop", "gateway", "web"];
const producerInputs = ["engine", "cli", "gateway", "sdk", "ui"];
const npmPackages = new Set(["gateway", "sdk", "ui"]);

async function checkedArtifact(revision, component, directory) {
  const metadata = JSON.parse(await readFile(join(directory, "artifact.json"), "utf8"));
  assert.equal(metadata.revision, revision, `${component} revision`);
  assert.equal(metadata.component, component, `${component} identity`);
  assert.equal(metadata.archive, basename(metadata.archive), `${component} archive name`);
  const archive = join(directory, metadata.archive);
  assert.deepEqual(await packageArtifactMetadata(component, revision, archive, metadata.entry), metadata, `${component} payload digest`);
  return { ...metadata, archive };
}

async function readInputs(revision, downloads, components) {
  const supplied = Object.fromEntries(await Promise.all(components.map(async component =>
    [component, await checkedArtifact(revision, component, join(downloads, component))])));
  const inputs = JSON.parse(await readFile(join(downloads, "cli", "inputs.json"), "utf8"));
  const identity = entry => ({ ...entry, archive: basename(entry.archive) });
  assert.deepEqual(inputs.sdk, identity(supplied.sdk), "CLI must use the verified SDK archive");
  const gateway = JSON.parse(await readFile(join(downloads, "gateway", "inputs.json"), "utf8"));
  assert.deepEqual(gateway, { version: 1, engine: identity(supplied.engine), sdk: identity(supplied.sdk) },
    "Gateway must have tested the verified engine and SDK archives");
  return supplied;
}

function extract(component, archive, root) {
  const strip = npmPackages.has(component) ? ["--strip-components=1"] : [];
  execFileSync("tar", ["-xzf", archive, "-C", root, ...strip]);
}

export async function stageDesktopProofInputs(revision, downloads, destination) {
  const supplied = await readInputs(revision, downloads, producerInputs);
  await mkdir(destination, { recursive: false });
  for (const component of producerInputs) {
    const root = join(destination, component);
    await mkdir(root);
    extract(component, supplied[component].archive, root);
  }
}

export async function installProofArtifacts(revision, downloads, destination) {
  const supplied = await readInputs(revision, downloads, [...clients, "sdk"]);
  await mkdir(destination, { recursive: false });
  const artifacts = {};
  for (const component of clients) {
    const { archive, entry, sha256 } = supplied[component];
    const root = join(destination, component);
    await mkdir(root);
    extract(component, archive, root);
    artifacts[component] = { root: component, archive: relative(destination, archive), entry, revision, sha256 };
  }
  const gatewaySdk = join(destination, "gateway", "node_modules", "@effort", "client-ts");
  await mkdir(gatewaySdk, { recursive: true });
  extract("sdk", supplied.sdk.archive, gatewaySdk);
  const manifest = { version: 1, mode: "isolated", desktopAssembly: "isolated", artifacts };
  await writeFile(join(destination, "artifacts.json"), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}

if (import.meta.main) {
  const [action, revision, downloads, destination] = process.argv.slice(2);
  if (!(action === "desktop-inputs" || action === "install") || !revision || !downloads || !destination)
    throw Error("Supply desktop-inputs or install, the revision, downloads directory and a new destination.");
  const run = action === "desktop-inputs" ? stageDesktopProofInputs : installProofArtifacts;
  await run(revision, resolve(downloads), resolve(destination));
}
