import { checkedEdit, fileMap } from "./moves.mjs";

const root = process.argv[2];
const { tracked, apply, read, write, change } = fileMap(root);
const old = "mac-app/";
const desktop = "apps/desktop/";
const web = "apps/web/";
const cli = "apps/cli/";
const moves = new Map();
for (const path of tracked) {
  if (!path.startsWith(old)) continue;
  const local = path.slice(old.length);
  let to = desktop + local;
  if (local.startsWith("src/renderer/")) to = web + local.slice("src/renderer/".length);
  if (local === "src/main/cliEntry.ts") to = cli + "src/main.ts";
  if (local === "src/main/readCli.ts") to = cli + "src/read.ts";
  if (local === "src/main/headless.ts") to = web + "server/headless.ts";
  moves.set(path, to);
}
apply(moves);

const desktopConfig = desktop + "electron.vite.config.ts";
const oldVite = read(desktopConfig);
const rendererStart = oldVite.indexOf("  renderer: {");
const rendererEnd = oldVite.lastIndexOf("  },\n});");
if (rendererStart < 0 || rendererEnd <= rendererStart) throw Error("Unexpected desktop renderer config");
const rendererOptions = oldVite.slice(rendererStart + "  renderer: {\n".length, rendererEnd);
const webConfig =
  'import { fileURLToPath } from "node:url";\n' +
  oldVite.split("\n").filter(line => /tailwindcss|tanstackRouter.*from|import react/.test(line) && line.startsWith("import")).join("\n") +
  '\nimport { defineConfig } from "vite";\n\n' +
  'const path = (name: string) => fileURLToPath(new URL(name, import.meta.url));\n\n' +
  'export default defineConfig({\n  root: path("./"),\n  base: "./",\n' +
  rendererOptions.replaceAll('resolve("src/renderer/src', 'path("./src').replace(/^  /gm, "") + '});\n';
write(web + "vite.config.ts", webConfig);
const electron = oldVite.slice(0, rendererStart)
  .split("\n").filter(line => !line.startsWith("import tailwindcss") && !line.startsWith("import { tanstackRouter") && !line.startsWith("import react")).join("\n")
  .replace('import { defineConfig } from "electron-vite";', 'import { defineConfig } from "electron-vite";\nimport web from "../web/vite.config.ts";');
write(desktopConfig, electron + '  renderer: {\n    ...web,\n    build: {\n      ...web.build,\n      outDir: resolve("out/renderer"),\n      emptyOutDir: true,\n      rollupOptions: { ...web.build?.rollupOptions, input: resolve("../web/index.html") },\n    },\n  },\n});\n');

const app = JSON.parse(read(desktop + "package.json"));
const dep = Object.fromEntries(Object.entries(app.dependencies).filter(([name]) =>
  !name.startsWith("@opentelemetry/") && !["electron-updater", "transcribe-cpp", "undici"].includes(name)));
const dev = Object.fromEntries(Object.entries(app.devDependencies).filter(([name]) => !["electron", "electron-builder", "electron-vite"].includes(name)));
const renderer = {
  name: "@effort/web",
  version: app.version,
  private: true,
  license: "MIT",
  type: "module",
  scripts: {
    dev: "vite",
    build: "vite build",
    typecheck: "tsc --noEmit",
    test: "node --test --test-concurrency=3 'src/**/*.test.ts'",
  },
  dependencies: dep,
  devDependencies: dev,
  pnpm: { onlyBuiltDependencies: ["esbuild"] },
};
write(web + "package.json", JSON.stringify(renderer, null, 2) + "\n");
write(web + "pnpm-lock.yaml", read(desktop + "pnpm-lock.yaml"));
write(web + ".gitignore", "/dist/\n/node_modules/\n");
const tsconfig = JSON.parse(read(desktop + "tsconfig.json"));
const webTypes = structuredClone(tsconfig);
webTypes.compilerOptions.paths = { "~/*": ["./src/*"] };
webTypes.include = ["src", "vite.config.ts"];
write(web + "tsconfig.json", JSON.stringify(webTypes, null, 2) + "\n");
tsconfig.compilerOptions.paths = { "~/*": ["../web/src/*"] };
write(desktop + "tsconfig.json", JSON.stringify(tsconfig, null, 2) + "\n");
change(desktop + "package.json", text => text.replace("../engine/node", "../../engine/node"));

write(cli + "package.json", JSON.stringify({
  name: "@effort/cli", version: app.version, private: true, type: "module", license: "MIT",
  bin: { "rex-effort": "bin/rex-effort", "rex-effort-read": "bin/rex-effort-read" },
}, null, 2) + "\n");
for (const [bin, main] of [["rex-effort", "main"], ["rex-effort-read", "read"]]) {
  const original = read("bin/" + bin);
  write(cli + "bin/" + bin, original.replace(/\.\.\/apps\/cli\/src\/(?:main|read)\.ts/, "../src/" + main + ".ts"), 0o755);
}

change(desktop + "src/main/cli.ts", text => checkedEdit(
  'import { existsSync } from "node:fs";\n' + text,
  'const effortEntry = (appPath: string) => join(appPath, "../bin/rex-effort");',
  'const effortEntry = (appPath: string) => {\n  const packaged = join(appPath, "../bin/rex-effort");\n  return existsSync(packaged) ? packaged : join(appPath, "../../bin/rex-effort");\n};',
  "desktop CLI entry"));
change(web + "server/headless.ts", text => checkedEdit(text,
  '[join(appPath(), "out/renderer"), join(appPath(), "../app/out/renderer")]',
  '[join(appPath(), "out/renderer"), fileURLToPath(new URL("../dist/", import.meta.url)), join(appPath(), "../../app/out/renderer")]',
  "browser build location").replace('import { join } from "node:path";', 'import { join } from "node:path";\nimport { fileURLToPath } from "node:url";').replace("pnpm --dir mac-app build", "pnpm --dir apps/web build"));

change(desktop + "electron-builder.yml", text => {
  let next = text.replace("  - from: ..\n", "  - from: ../..\n")
    .replaceAll("mac-app/", "apps/desktop/")
    .replace("  - from: ../engine/node/dist", "  - from: ../../engine/node/dist")
    .replace("  icon: src/renderer/public/icon-512.png", "  icon: ../web/public/icon-512.png");
  next = checkedEdit(next, "      - apps/desktop/src/main/**/*.ts\n",
    "      - apps/desktop/src/main/**/*.ts\n      - apps/web/server/**/*.ts\n      - apps/cli/src/**/*.ts\n      - apps/cli/package.json\n", "packaged client source list");
  return next;
});

const burst = desktop + "scripts/burst-launch.test.mjs";
change(burst, text => {
  let next = text.replace('new URL("../../", import.meta.url)', 'new URL("../../../", import.meta.url)')
    .replaceAll("mac-app/scripts/", "apps/desktop/scripts/")
    .replaceAll("mac-app/out/", "apps/desktop/out/")
    .replaceAll("--dir mac-app build", "--dir apps/desktop build");
  next = checkedEdit(next, 'const { serveLink: previousClient } = await import(pathToFileURL(join(previousCheckout, "mac-app/src/main/serve.ts")).href);',
    'const previousTransport = ["engine/node/src/node/engineClient.ts", "mac-app/src/main/serve.ts"].map(path => join(previousCheckout, path)).find(existsSync);\n  assert.ok(previousTransport, "The previous checkout includes its client transport");\n  const { serveLink: previousClient } = await import(pathToFileURL(previousTransport).href);', "previous client entry");
  return next;
});
console.log("Moved " + moves.size + " desktop, CLI, and browser files");
