import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// Run the probe from a fresh Vite consumer directory outside the source tree.
const [source, archive, chromiumPath] = process.argv.slice(2);
assert(source && archive && chromiumPath, "Supply the isolated UI source, packed tarball and Chromium executable");

const root = dirname(fileURLToPath(import.meta.url));
const readJson = async path => JSON.parse(await readFile(path, "utf8"));
const { dependencies, devDependencies, pnpm } = await readJson(join(source, "package.json"));
await writeFile(join(root, "package.json"), JSON.stringify({
  name: "effort-ui-install-probe", private: true, type: "module", dependencies, devDependencies, pnpm,
}) + "\n");
await cp(join(source, "pnpm-lock.yaml"), join(root, "pnpm-lock.yaml"));
execFileSync("pnpm", ["install", "--frozen-lockfile", "--offline"], { cwd: root, stdio: "inherit" });

// Install the exact archive after dependency resolution to keep the package lock intact.
const installed = join(root, "node_modules", "@effort", "ui");
await mkdir(installed, { recursive: true });
execFileSync("tar", ["-xzf", archive, "--strip-components=1", "-C", installed]);
assert.equal(await realpath(installed), installed, "The consumer must use its own package contents");
const pkg = await readJson(join(installed, "package.json"));
assert.equal(pkg.name, "@effort/ui");
assert.deepEqual(pkg.dependencies, dependencies);
for (const [name, target] of Object.entries(pkg.exports)) {
  const specifier = name === "." ? pkg.name : pkg.name + name.slice(1);
  const resolved = fileURLToPath(import.meta.resolve(specifier));
  assert.equal(resolved, join(installed, target), specifier);
  assert.equal(await realpath(resolved), resolved, specifier);
  assert(!relative(installed, resolved).startsWith(".."), specifier);
}

await writeFile(join(root, "index.html"), [
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Effort UI probe</title></head>',
  '<body><div id="root"></div><script type="module" src="/entry.ts"></script></body></html>',
].join("\n"));
await writeFile(join(root, "entry.ts"), [
  'import { startRenderer } from "@effort/ui";',
  'import { httpBridge } from "@effort/ui/http";',
  'if (typeof httpBridge !== "function") throw Error("The HTTP export is missing");',
  'startRenderer(Promise.resolve(null), "ui-package-probe");',
].join("\n"));

const { build, preview } = await import("vite");
const { default: react } = await import("@vitejs/plugin-react");
const { default: tailwindcss } = await import("@tailwindcss/vite");
const publicDir = join(installed, "public");
await build({ root, configFile: false, publicDir, plugins: [react(), tailwindcss()] });

const { chromium } = await import("playwright-core");
const server = await preview({ root, configFile: false, preview: { host: "127.0.0.1", port: 0 } });
const origin = "http://127.0.0.1:" + server.httpServer.address().port;
let browser;
try {
  browser = await chromium.launch({ executablePath: chromiumPath });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  // Sample data only on purpose (?sample): a renderer with no bridge does not fall back to it (EFT-287).
  const response = await page.goto(origin + "/?sample");
  assert.equal(response.status(), 200);
  const heading = page.getByRole("heading", { name: "Projects", exact: true });
  await heading.waitFor({ timeout: 10_000 });
  assert.match(await page.title(), /^Sample data · /);
  assert.equal(await heading.evaluate(node => getComputedStyle(node).fontWeight), "500");
  assert.deepEqual(errors, []);

  for (const name of ["manifest.webmanifest", "icon-192.png", "favicon.ico", "artifact-preview.html"]) {
    const asset = await page.request.get(origin + "/" + name);
    assert.equal(asset.status(), 200, name);
    assert.deepEqual(await asset.body(), await readFile(join(publicDir, name)), name);
  }
  console.log("Installed " + Object.keys(pkg.exports).length + " UI exports and rendered Projects from the tarball.");
} finally {
  try {
    await browser?.close();
  } finally {
    await new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
  }
}
