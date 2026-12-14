const { existsSync, mkdirSync, symlinkSync } = require("node:fs");
const { dirname, join, relative } = require("node:path");

module.exports = async function retainEnginePaths({ appOutDir, electronPlatformName, packager }) {
  if (electronPlatformName !== "darwin" && electronPlatformName !== "linux") return;
  const resources = electronPlatformName === "darwin"
    ? join(appOutDir, packager.appInfo.productFilename + ".app", "Contents", "Resources")
    : join(appOutDir, "resources");
  const suppliedCli = process.env.EFFORT_DESKTOP_CLI_ARTIFACT;
  if (suppliedCli) {
    const { stageArtifact } = await import("./stage-artifact.mjs");
    stageArtifact(suppliedCli, join(resources, "cli"), {
      kind: "CLI", manifestFile: "cli-artifact.json",
      executables: { executable: "bin/rex-effort", readExecutable: "bin/rex-effort-read" },
    });
  }
  const aliases = {
    // Raw headless bridge modules resolve bare imports from Resources, beside the app tree.
    "node_modules/undici": "app/node_modules/undici",
    "node_modules/transcribe-cpp": "app/node_modules/transcribe-cpp",
    // A daemon from the previous layout may still have lazy worker URLs in this bundle.
    "mac-app/src/engine": "engine/node/src/engine",
    "mac-app/src/node": "engine/node/src/node",
    "mac-app/src/shared": "engine/node/src/shared",
    "starter": "engine/node/starter",
    "rex_effort": "engine/node/rex_effort",
  };
  for (const [oldPath, newPath] of Object.entries(aliases)) {
    const link = join(resources, oldPath);
    const source = join(resources, newPath);
    if (!existsSync(source)) throw new Error("Missing packaged resource " + newPath);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(relative(dirname(link), source), link, "dir");
  }
};
