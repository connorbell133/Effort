import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

const required = ["engine", "cli", "desktop", "gateway", "web"];
const fullRevision = /^[0-9a-f]{40}$/;
const sha256 = /^[0-9a-f]{64}$/;

// Version 1 describes externally extracted engine, CLI, desktop, gateway, and web packages.
// Each component records its installation root, relative entry, original archive, revision, and archive SHA-256.
// Only the historical bundled layout may share roots. Stage each root from verified archive bytes before running the fixture.

function owns(parent, path) {
  const part = relative(parent, path);
  return !isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep);
}

async function digest(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

export async function readInstalledArtifacts(path, sourceCheckout) {
  const manifest = JSON.parse(await readFile(path, "utf8"));
  assert.equal(manifest.version, 1, "installed-client manifest version");
  assert.ok(manifest.mode === "isolated" || manifest.mode === "milestone-8", "known layout mode");
  assert.ok(manifest.desktopAssembly === undefined || (manifest.desktopAssembly === "isolated" && manifest.mode === "isolated"),
    "isolated desktop assembly requires independently installed artifacts");
  const directory = dirname(resolve(path));
  const checkout = await realpath(sourceCheckout);
  const artifacts = {};
  // Different artifacts can reference the same source archive in an older bundled layout.
  const digests = new Map();
  for (const name of required) {
    const artifact = manifest.artifacts?.[name];
    assert.ok(artifact && fullRevision.test(artifact.revision) && sha256.test(artifact.sha256),
      `${name} needs a full revision and archive SHA-256`);
    const root = await realpath(resolve(directory, artifact.root));
    const entry = await realpath(resolve(root, artifact.entry));
    const archive = await realpath(resolve(directory, artifact.archive));
    assert.ok((await stat(root)).isDirectory() && owns(root, entry) && (await stat(entry)).isFile(),
      `${name} entry must be a file inside its installed root`);
    assert.ok(!owns(checkout, root) && !owns(root, checkout) && !owns(checkout, archive), `${name} must come from staged artifacts outside the checkout`);
    const actual = digests.get(archive) ?? await digest(archive);
    assert.equal(actual, artifact.sha256, `${name} archive checksum`);
    digests.set(archive, actual);
    if (manifest.mode === "isolated")
      for (const [other, value] of Object.entries(artifacts))
        assert.ok(!owns(root, value.root) && !owns(value.root, root), `${name} and ${other} need distinct installation roots`);
    artifacts[name] = { root, entry, revision: artifact.revision, sha256: actual };
  }
  return { mode: manifest.mode, desktopAssembly: manifest.desktopAssembly, artifacts };
}

export function artifactEvidence(layout) {
  return Object.fromEntries(Object.entries(layout.artifacts).map(([name, { revision, sha256 }]) => [name, { revision, sha256 }]));
}
