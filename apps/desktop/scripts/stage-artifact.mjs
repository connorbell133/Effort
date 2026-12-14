import { cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

function inside(root, path) {
  const part = relative(root, path);
  return part !== ".." && !part.startsWith(".." + sep) && !isAbsolute(part);
}

function checkResources(kind, root, path = root) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const file = join(path, entry.name);
    if (entry.isDirectory()) checkResources(kind, root, file);
    else if (entry.isSymbolicLink()) {
      if (!inside(root, realpathSync(file))) throw Error(kind + " artifact link escapes its package: " + relative(root, file));
    } else if (!entry.isFile()) throw Error("Unsupported " + kind.toLowerCase() + " artifact resource: " + relative(root, file));
  }
}

function verifyArtifact(root, { kind, manifestFile, executables }) {
  const marker = join(root, manifestFile);
  if (!lstatSync(marker, { throwIfNoEntry: false })?.isFile()) throw Error("The supplied " + kind + " needs a " + manifestFile + " manifest.");
  const manifest = JSON.parse(readFileSync(marker, "utf8"));
  if (manifest.format !== 1) throw Error("Unsupported Effort " + kind + " artifact.");
  for (const [field, entry] of Object.entries(executables)) {
    if (manifest[field] !== entry) throw Error("Unsupported Effort " + kind + " artifact entry: " + field);
    const executable = lstatSync(join(root, entry), { throwIfNoEntry: false });
    if (!executable?.isFile() || !(executable.mode & 0o111)) throw Error("The supplied " + kind + " executable is missing or cannot run: " + entry);
  }
  if (!Array.isArray(manifest.resources) || !manifest.resources.length) throw Error("The " + kind + " artifact does not declare its resources.");
  for (const entry of manifest.resources) {
    if (typeof entry !== "string" || !entry || isAbsolute(entry)) throw Error("Invalid " + kind + " artifact resource.");
    const resource = resolve(root, entry);
    if (resource === root || !inside(root, resource)) throw Error(kind + " artifact resource escapes its package: " + entry);
    if (!lstatSync(resource, { throwIfNoEntry: false })) throw Error("Missing " + kind.toLowerCase() + " artifact resource: " + entry);
  }
  checkResources(kind, root);
}

export function stageArtifact(path, destination, spec) {
  const artifact = realpathSync(resolve(path));
  verifyArtifact(artifact, spec);
  if (artifact === destination) return;
  if (inside(destination, artifact) || inside(artifact, destination)) throw Error("Select an artifact outside the desktop staging directory.");

  // Complete the copy and check its links before replacing generated packaging input.
  const parent = dirname(destination);
  mkdirSync(parent, { recursive: true });
  const work = mkdtempSync(join(parent, ".supplied-artifact-"));
  const staged = join(work, "next");
  const previous = join(work, "previous");
  let preserveBackup = false;
  try {
    cpSync(artifact, staged, { recursive: true, verbatimSymlinks: true });
    verifyArtifact(staged, spec);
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
