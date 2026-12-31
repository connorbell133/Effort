import { readFileSync } from "node:fs";
import { join } from "node:path";
import { engineResources } from "./core.ts";

export const version = /^\d+\.\d+\.\d+(?:[-+][\da-z.+-]{1,64})?$/i;
const commit = /^[\da-f]{40}(?:-dirty)?$/;

export type EngineBuild = {
  /** The desktop release it was packaged for. */
  release?: string;
  /** The commit it was built from, with `-dirty` when tracked files had uncommitted changes. */
  revision?: string;
};

export function readEngineBuild(resources = engineResources): EngineBuild {
  try {
    const { desktopRelease, sourceRevision } = JSON.parse(readFileSync(join(resources, "engine-artifact.json"), "utf8"));
    return {
      ...(typeof desktopRelease === "string" && version.test(desktopRelease) ? { release: desktopRelease } : {}),
      ...(typeof sourceRevision === "string" && commit.test(sourceRevision) ? { revision: sourceRevision } : {}),
    };
  } catch {
    // An engine run from its source has no build.
    return {};
  }
}

/** Read once as this process starts: replacing the app does not change what is already running. */
export const engineBuild = readEngineBuild();
