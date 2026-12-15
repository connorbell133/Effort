import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

const expected = {
  engine: ["bin/rex-effort-engine", "engine-artifact.json", "package.json", "src/engine/serve.ts", "src/engine/workflowWorker.ts",
    "starter/burst.json", "rex_effort/link.lua", "rex_effort/snap.lua", "rex_effort/watch.lua"],
  cli: ["bin/rex-effort", "bin/rex-effort-read", "cli-artifact.json", "package.json", "src/commands.json",
    "node_modules/@effort/client-ts/dist/index.js", "node_modules/@effort/client-ts/dist/node.js"],
  sdk: ["package.json", "dist/index.js", "dist/index.d.ts", "dist/node.js", "dist/node.d.ts"],
  ui: ["package.json", "src/bootstrap.ts", "public/icon-512.png"],
  gateway: ["package.json", "bin/rex-effort-gateway.mjs", "dist/index.js", "dist/node.js"],
  web: ["index.html"],
  desktop: ["rex-effort-mac", "resources/app/package.json", "resources/app/out/main/index.js",
    "resources/app/out/preload/index.cjs", "resources/app/out/renderer/index.html", "resources/bin/rex-effort",
    "resources/node_modules/@effort/client-ts/dist/index.js",
    "resources/node_modules/@effort/gateway/bin/rex-effort-gateway.mjs",
    "resources/cli/cli-artifact.json", "resources/engine/node/engine-artifact.json",
    "resources/engine/node/bin/rex-effort-engine", "resources/engine/node/bin/rex-effort",
    "resources/mac-app/src/engine/serve.ts"],
};
const forbidden = {
  engine: ["apps", "packages", "shell", "bin/rex-effort"],
  cli: ["engine", "apps", "src/engine"],
  desktop: ["resources/apps/desktop/src", "resources/apps/desktop/scripts/headlessEntry.mjs", "resources/apps/web", "resources/apps/cli/src"],
  web: ["engine", "server", "src"],
};

function inside(root, path) {
  const local = relative(root, path);
  return local && !isAbsolute(local) && local !== ".." && !local.startsWith(".." + sep);
}

async function pathInPackage(root, key) {
  if (typeof key !== "string" || !key || key.includes("\\") || isAbsolute(key) || key.split("/").some(part => !part || part === "." || part === ".."))
    throw Error("Invalid installed resource path: " + key);
  let path;
  try { path = await realpath(join(root, key)); }
  catch { throw Error("Missing installed resource: " + key); }
  if (!inside(root, path)) throw Error("Installed resource escapes its package: " + key);
  return path;
}

async function installedManifest(root, key) {
  return JSON.parse(await readFile(await pathInPackage(root, key), "utf8"));
}

async function checkedResources(root, marker) {
  const manifest = await installedManifest(root, marker);
  if (manifest.format !== 1 || !Array.isArray(manifest.resources) || !manifest.resources.length)
    throw Error("Invalid installed resource manifest: " + marker);
  return Object.fromEntries(await Promise.all(manifest.resources.map(async key => {
    const path = await pathInPackage(root, key);
    const info = await lstat(path);
    if (!info.isFile() && !info.isDirectory()) throw Error("Unsupported installed resource type: " + key);
    return [key, info.isFile() ? "file" : "directory"];
  })));
}

async function fileDigest(root, key) {
  const file = await pathInPackage(root, key);
  const info = await lstat(file);
  if (!info.isFile()) throw Error("Expected an installed file: " + key);
  if (/(?:^|\/)bin\/(?:rex-effort|rex-effort-read|rex-effort-engine|rex-effort-gateway\.mjs)$/.test(key) && !(info.mode & 0o111))
    throw Error("Installed launch entry is not executable: " + key);
  const hash = createHash("sha256");
  for await (const part of createReadStream(file)) hash.update(part);
  return [key, { size: info.size, sha256: hash.digest("hex") }];
}

async function webAssets(root) {
  const html = await readFile(await pathInPackage(root, "index.html"), "utf8");
  const assets = [...html.matchAll(/(?:src|href)=["'](?:\.\/|\/)?(assets\/[^"'#?\s]+)["']/g)].map(match => match[1]);
  if (!assets.some(path => path.endsWith(".js"))) throw Error("The installed browser page needs a compiled script.");
  return assets;
}

/** Run against the extracted archive, where checkout files and dependency links cannot hide missing bytes. */
export async function verifyPackageResources(component, revision, directory) {
  if (!Object.hasOwn(expected, component) || !/^[0-9a-f]{40}$/.test(revision ?? ""))
    throw Error("Expected an installed component and full source revision.");
  const root = await realpath(directory);
  for (const path of forbidden[component] ?? []) {
    try {
      await lstat(join(root, path));
      throw Error("Unexpected source or compatibility resource: " + path);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  const marker = component === "engine" ? "engine-artifact.json" : component === "cli" ? "cli-artifact.json" : undefined;
  const versions = {};
  const declared = {};
  if (component === "desktop") {
    versions.desktop = (await installedManifest(root, "resources/app/package.json")).version;
    for (const [kind, dir] of [["engine", "resources/engine/node"], ["cli", "resources/cli"]]) {
      const installed = await pathInPackage(root, dir);
      versions[kind] = (await installedManifest(installed, "package.json")).version;
      declared[kind] = await checkedResources(installed, kind + "-artifact.json");
    }
  } else if (component !== "web") {
    versions[component] = (await installedManifest(root, "package.json")).version;
    if (marker) declared[component] = await checkedResources(root, marker);
  }
  if (Object.values(versions).some(value => typeof value !== "string" || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(value)))
    throw Error("Invalid installed package version.");
  const paths = component === "web" ? [...expected.web, ...await webAssets(root)] : expected[component];
  const files = Object.fromEntries(await Promise.all([...new Set(paths)].map(key => fileDigest(root, key))));
  return { version: 1, component, revision, versions, declared, files };
}

if (import.meta.main) {
  const [component, revision, directory] = process.argv.slice(2);
  console.log(JSON.stringify(await verifyPackageResources(component, revision, directory), null, 2));
}
