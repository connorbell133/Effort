import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { desktopRelease } from "./desktop-release.mjs";
import { stageArtifact } from "./stage-artifact.mjs";

const engine = fileURLToPath(new URL("../../../engine/node/", import.meta.url));
const supplied = process.env.EFFORT_DESKTOP_ENGINE_ARTIFACT;
if (supplied) {
  stageArtifact(supplied, resolve(engine, "dist"), {
    kind: "Engine", manifestFile: "engine-artifact.json", executables: { executable: "bin/rex-effort-engine" },
  });
} else {
  const desktop = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  execFileSync("pnpm", ["--dir", engine, "build", desktopRelease(desktop.version, process.env.RELEASE_TAG)], { stdio: "inherit" });
}
