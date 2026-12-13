import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";

/** Create exactly the previewed child of a native-selected parent. Never reuse or replace an existing entry. */
export async function createProjectFolder(parent: string, name: unknown) {
  if (typeof name !== "string" || !name.trim() || name.trim() !== name || name === "." || name === ".." ||
      /[/\\:\x00-\x1f]/.test(name) || Buffer.byteLength(name) > 255) throw Error("Enter a folder name without slashes or control characters.");
  if (await realpath(parent) !== parent) throw Error("The selected parent moved. Choose the parent folder again.");
  const path = join(parent, name);
  try { await mkdir(path); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw Error("That name already exists. Choose a different name or open the existing folder.");
    throw Error("Could not create this folder. Check write access to the selected parent.");
  }
  return path;
}
