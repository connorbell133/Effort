import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat } from "node:fs/promises";
import { basename } from "node:path";

export async function packageArtifactMetadata(component, revision, archivePath, entry) {
  if (!/^[a-z][a-z0-9-]*$/.test(component ?? "")) throw Error("Expected an artifact component name");
  if (!/^[a-f0-9]{40}$/.test(revision ?? "")) throw Error("Expected the full checked-out Git revision");
  if (!entry || entry.split("/").some(part => !/^[A-Za-z0-9._-]+$/.test(part) || part === "." || part === "..")) {
    throw Error("Expected a relative installed entry path");
  }
  const archive = basename(archivePath ?? "");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(archive) || !(await lstat(archivePath)).isFile()) {
    throw Error("Expected a regular package archive");
  }
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(archivePath)) hash.update(chunk);
  return { version: 1, component, revision, archive, sha256: hash.digest("hex"), entry };
}

if (import.meta.main) {
  const [component, revision, archive, entry] = process.argv.slice(2);
  const metadata = await packageArtifactMetadata(component, revision, archive, entry);
  console.log(JSON.stringify(metadata, null, 2));
}
