const { existsSync, mkdirSync, symlinkSync } = require("node:fs");
const { dirname, join, relative } = require("node:path");

module.exports = function retainEnginePaths({ appOutDir, electronPlatformName, packager }) {
  if (electronPlatformName !== "darwin" && electronPlatformName !== "linux") return;
  const resources = electronPlatformName === "darwin"
    ? join(appOutDir, packager.appInfo.productFilename + ".app", "Contents", "Resources")
    : join(appOutDir, "resources");
  // A daemon from the previous layout may still have lazy worker URLs in this bundle.
  const aliases = {
    "mac-app/src/engine": "engine/node/src/engine",
    "mac-app/src/node": "engine/node/src/node",
    "mac-app/src/shared": "engine/node/src/shared",
    "starter": "engine/node/starter",
    "rex_effort": "engine/node/rex_effort",
  };
  for (const [oldPath, newPath] of Object.entries(aliases)) {
    const link = join(resources, oldPath);
    const source = join(resources, newPath);
    if (!existsSync(source)) throw new Error("Missing packaged engine resource " + newPath);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(relative(dirname(link), source), link, "dir");
  }
};
