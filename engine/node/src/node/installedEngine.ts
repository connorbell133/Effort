import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { engineResources } from "../engine/core.ts";

const entry = "bin/rex-effort-engine";
const incompatible = (message: string) => Object.assign(Error(message + " Reinstall Effort or rebuild its engine artifact."), { exitCode: 78 });

/** Validate the bundled layout without opening a socket or launching a process. */
export function installedEngineExecutable(resources = engineResources): string {
  const marker = join(resources, "engine-artifact.json");
  const executable = join(resources, entry);
  let fd: number | undefined;
  try {
    fd = openSync(marker, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    const bytes = Buffer.alloc(8193);
    if (!info.isFile() || info.size >= bytes.length) throw Error("invalid engine manifest");
    const length = readSync(fd, bytes);
    if (length !== info.size) throw Error("invalid engine manifest");
    const sealed = JSON.parse(bytes.subarray(0, length).toString("utf8"));
    if (sealed?.format !== 1 || sealed.executable !== entry) throw Error("unsupported engine manifest");
  } catch (error) {
    // Source checkouts have the same private executable and no installed artifact manifest.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || fd !== undefined)
      throw incompatible("The Effort engine artifact at " + resources + " is incompatible.");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  if (!lstatSync(executable, { throwIfNoEntry: false })?.isFile())
    throw incompatible("The Effort engine executable is missing at " + executable + ".");
  return executable;
}
