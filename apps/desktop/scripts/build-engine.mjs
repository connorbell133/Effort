import { execFileSync } from "node:child_process";
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const engine = fileURLToPath(new URL("../../../engine/node/", import.meta.url));
const supplied = process.env.EFFORT_DESKTOP_ENGINE_ARTIFACT;

function inside(root, path) {
  const part = relative(root, path);
  return part !== ".." && !part.startsWith(".." + sep) && !isAbsolute(part);
}

function checkResources(root, path = root) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const file = join(path, entry.name);
    if (entry.isDirectory()) checkResources(root, file);
    else if (entry.isSymbolicLink()) {
      if (!inside(root, realpathSync(file))) throw Error("Engine artifact link escapes its package: " + relative(root, file));
    } else if (!entry.isFile()) throw Error("Unsupported engine artifact resource: " + relative(root, file));
  }
}

function verifyArtifact(root) {
  const marker = join(root, "engine-artifact.json");
  if (!lstatSync(marker, { throwIfNoEntry: false })?.isFile()) throw Error("The supplied engine needs an engine-artifact.json manifest.");
  const manifest = JSON.parse(readFileSync(marker, "utf8"));
  if (manifest.format !== 1 || manifest.executable !== "bin/rex-effort-engine") throw Error("Unsupported Effort engine artifact.");
  const executable = lstatSync(join(root, manifest.executable), { throwIfNoEntry: false });
  if (!executable?.isFile() || !(executable.mode & 0o111)) throw Error("The supplied engine executable is missing or cannot run.");
  if (!Array.isArray(manifest.resources) || !manifest.resources.length) throw Error("The engine artifact does not declare its resources.");
  for (const entry of manifest.resources) {
    if (typeof entry !== "string" || !entry || isAbsolute(entry)) throw Error("Invalid engine artifact resource.");
    const resource = resolve(root, entry);
    if (resource === root || !inside(root, resource)) throw Error("Engine artifact resource escapes its package: " + entry);
    if (!lstatSync(resource, { throwIfNoEntry: false })) throw Error("Missing engine artifact resource: " + entry);
  }
  checkResources(root);
}

function stageArtifact(path) {
  const artifact = realpathSync(resolve(path));
  const destination = resolve(engine, "dist");
  verifyArtifact(artifact);
  if (artifact === destination) return;
  if (inside(destination, artifact) || inside(artifact, destination)) throw Error("Select an engine artifact outside the desktop staging directory.");

  // Complete the copy and check its links before replacing generated packaging input.
  mkdirSync(engine, { recursive: true });
  const work = mkdtempSync(join(engine, ".supplied-engine-"));
  const staged = join(work, "next");
  const previous = join(work, "previous");
  let preserveBackup = false;
  try {
    cpSync(artifact, staged, { recursive: true, verbatimSymlinks: true });
    verifyArtifact(staged);
    if (lstatSync(destination, { throwIfNoEntry: false })) renameSync(destination, previous);
    try {
      renameSync(staged, destination);
    } catch (error) {
      if (lstatSync(previous, { throwIfNoEntry: false })) {
        preserveBackup = true;
        renameSync(previous, destination);
        preserveBackup = false;
      }
      throw error;
    }
  } finally {
    if (!preserveBackup) rmSync(work, { recursive: true, force: true });
  }
}

if (supplied) stageArtifact(supplied);
else execFileSync("pnpm", ["--dir", engine, "build", desktop.version], { stdio: "inherit" });
