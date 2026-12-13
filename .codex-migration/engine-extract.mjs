import { rmSync, symlinkSync } from "node:fs";
import { join, posix } from "node:path";
import { checkedEdit, fileMap } from "./moves.mjs";

const root = process.argv[2];
const files = fileMap(root);
const { tracked, sources, resolve, relative, read, write, change } = files;
const product = "engine/node";
const desktop = "mac-app/src/";
const engineSources = ["engine/", "node/", "shared/"];
const moves = new Map();
const handlers = new Set();
const appEntryPoints = new Set([desktop + "main/headless.ts", desktop + "main/readCli.ts"]);

function mapEngine(path) {
  const local = path.slice(desktop.length);
  if (local.startsWith("main/")) return product + "/src/adapters/" + local.slice("main/".length);
  return product + "/src/" + local;
}
function references(path) {
  const specs = (sources.get(path) ?? "").matchAll(relative);
  return [...specs].flatMap(([, , spec]) => {
    const value = resolve(path, spec.split(/[?#]/)[0]);
    return value ? [value.place] : [];
  });
}
function collect(path) {
  if (moves.has(path)) return;
  moves.set(path, mapEngine(path));
  if (path.startsWith(desktop + "main/")) handlers.add(path);
  for (const target of references(path)) {
    if (!target.startsWith(desktop)) continue;
    if (appEntryPoints.has(target)) {
      if (path !== desktop + "engine/cli.ts" && path !== desktop + "engine/serve.ts") {
        throw Error("Application-only dependency from " + path + " to " + target);
      }
      continue;
    }
    if (/\/(?:renderer|preload)\//.test(target) || /\/main\/(?:index|bridge|bridgeServer|handlers|cli|appPath|hosts)\.ts$/.test(target)) {
      throw Error("Engine depends on application code: " + path + " -> " + target);
    }
    collect(target);
  }
}
const tests = tracked.filter(path => path.startsWith(desktop) && engineSources.some(name => path.startsWith(desktop + name)) && path.endsWith(".test.ts"));
for (const path of tracked) {
  if (path.startsWith(desktop) && engineSources.some(name => path.startsWith(desktop + name)) && !path.endsWith(".test.ts")) collect(path);
}
for (const path of tests) {
  const appTest = references(path).some(target => target.startsWith(desktop) && !moves.has(target));
  moves.set(path, appTest ? desktop + "engine-integration/" + posix.basename(path) : mapEngine(path));
}
for (const path of handlers) {
  const test = path.replace(/\.ts$/, ".test.ts");
  if (!sources.has(test)) continue;
  const appTest = references(test).some(target => target.startsWith(desktop) && !moves.has(target));
  if (!appTest) moves.set(test, mapEngine(test));
}

for (const asset of ["starter", "rex_effort"]) {
  for (const path of tracked) if (path.startsWith(asset + "/")) moves.set(path, product + "/" + path);
}
files.apply(moves);
for (const asset of ["starter", "rex_effort"]) {
  rmSync(join(root, asset), { recursive: true });
  symlinkSync(product + "/" + asset, join(root, asset), "dir");
}
const cli = product + "/src/engine/cli.ts";
change(cli, text => {
  const main = "export async function main(argv: string[]) {";
  const replacement = "type ClientCommands = { live: (args: string[]) => Promise<unknown>; serve: import(\"./serve.ts\").ServeBridge };\n\nexport async function main(argv: string[], clients?: ClientCommands) {";
  let next = checkedEdit(text, main, replacement, cli);
  next = next.replaceAll("execute(cmd, raw, effort)", "execute(cmd, raw, effort, clients)");
  next = checkedEdit(next, "async function execute(cmd: string, raw: string[], effort: string) {", "async function execute(cmd: string, raw: string[], effort: string, clients?: ClientCommands) {", cli);
  next = next.replace(/^  if \(cmd === "live"\).+$/m, '  if (cmd === "live") {\n    if (!clients) throw Error("The live command requires the Effort CLI client");\n    return clients.live(a.args);\n  }');
  return checkedEdit(next, 'if (cmd === "serve") return (await import("./serve.ts")).serveCommand(raw);', 'if (cmd === "serve") return (await import("./serve.ts")).serveCommand(raw, clients?.serve);', cli);
});
const serve = product + "/src/engine/serve.ts";
change(serve, text => {
  let next = checkedEdit(text, "function install(remove: boolean, http: boolean) {", "function install(remove: boolean, http: boolean, entry = executable()) {", serve);
  next = checkedEdit(next, 'const args = [process.execPath, executable(), "serve", mode];', 'const args = [process.execPath, entry, "serve", mode];', serve);
  next = checkedEdit(next, "export async function serveCommand(args: string[]) {", "export type ServeBridge = { entry: string; http: () => Promise<void>; password: (action?: string) => unknown };\n\nexport async function serveCommand(args: string[], bridge?: ServeBridge) {", serve);
  next = next.replace(/^  if \(args\.includes\("--password"\)\).+$/m, '  if (args.includes("--password")) {\n    if (!bridge) throw Error("The bridge password command requires an Effort client");\n    return bridge.password(args[args.indexOf("--password") + 1]);\n  }');
  next = checkedEdit(next, 'if (args.includes("--install") || args.includes("--uninstall")) return install(args.includes("--uninstall"), args.includes("--http"));', 'if (args.includes("--install") || args.includes("--uninstall")) {\n    if (args.includes("--http") && !bridge) throw Error("The HTTP bridge requires an Effort client");\n    return install(args.includes("--uninstall"), args.includes("--http"), bridge?.entry);\n  }', serve);
  return next.replace(/^  if \(args\.includes\("--http"\)\) return .+$/m, '  if (args.includes("--http")) {\n    if (!bridge) throw Error("The HTTP bridge requires an Effort client");\n    return bridge.http();\n  }');
});
write(desktop + "main/cliEntry.ts", 'import { fileURLToPath } from "node:url";\nimport { main as run } from "../../../engine/node/src/engine/cli.ts";\n\nexport const main = (args: string[]) => run(args, {\n  live: async args => (await import("./readCli.ts")).readMain(args),\n  serve: {\n    entry: fileURLToPath(new URL("../../../bin/rex-effort", import.meta.url)),\n    http: async () => (await import("./headless.ts")).httpCommand(),\n    password: async action => (await import("./headless.ts")).passwordCommand(action),\n  },\n});\n');
const wrapper = read("bin/rex-effort").replace(/import\("\.\.\/engine\/node\/src\/engine\/cli\.ts"\)/, 'import("../src/engine/cli.ts")');
if (!wrapper.includes('import("../src/engine/cli.ts")')) throw Error("Engine entry changed during extraction");
write(product + "/bin/rex-effort", wrapper, 0o755);
change("bin/rex-effort", text => checkedEdit(text, "../engine/node/src/engine/cli.ts", "../mac-app/src/main/cliEntry.ts", "bin/rex-effort"));

const core = product + "/src/engine/core.ts";
change(core, text => checkedEdit(text, 'export const root = fileURLToPath(new URL("../../../", import.meta.url));', 'export const engineResources = fileURLToPath(new URL("../../", import.meta.url));\nexport const root = existsSync(join(engineResources, ".effort-engine-artifact"))\n  ? engineResources\n  : fileURLToPath(new URL("../../../../", import.meta.url));', core));
const supervisor = product + "/src/engine/supervisor.ts";
change(supervisor, text => checkedEdit(text, 'join(root, "mac-app/src/engine/supervisor.ts")', 'fileURLToPath(new URL("./supervisor.ts", import.meta.url))', supervisor).replace('import { homedir } from "node:os";', 'import { homedir } from "node:os";\nimport { fileURLToPath } from "node:url";'));
const telemetry = product + "/src/node/telemetry.ts";
change(telemetry, text => {
  const start = text.indexOf("  const local = createRequire(import.meta.url);");
  const end = text.indexOf("  return {", start);
  if (start < 0 || end < 0) throw Error("Telemetry loader changed");
  return text.slice(0, start) + "  const load = createRequire(import.meta.url);\n" + text.slice(end);
});

const app = JSON.parse(read("mac-app/package.json"));
const dependencies = Object.fromEntries(Object.entries(app.dependencies).filter(([name]) => name.startsWith("@opentelemetry/") || name === "undici"));
const devDependencies = Object.fromEntries(["@types/node", "typescript"].map(name => [name, app.devDependencies[name]]));
const config = {
  name: "@effort/engine-node",
  version: app.version,
  private: true,
  type: "module",
  license: "MIT",
  engines: { node: ">=24" },
  scripts: {
    typecheck: "node scripts/check-boundary.mjs && tsc --noEmit",
    test: "node --test --test-concurrency=3 'src/**/*.test.ts'",
    build: "node scripts/build.mjs",
    smoke: "node scripts/smoke.mjs",
  },
  dependencies, devDependencies,
};
write(product + "/package.json", JSON.stringify(config, null, 2) + "\n");
write(product + "/pnpm-lock.yaml", read("mac-app/pnpm-lock.yaml"));
write(product + "/tsconfig.json", JSON.stringify({
  compilerOptions: {
    target: "ES2023", module: "Preserve", moduleResolution: "Bundler",
    lib: ["ES2023", "DOM", "DOM.Iterable"], types: ["node"], strict: true,
    noEmit: true, skipLibCheck: true, isolatedModules: true, allowImportingTsExtensions: true,
  },
  include: ["src"],
}, null, 2) + "\n");
write(product + "/.gitignore", "/node_modules/\n/dist/\n");
console.log("Moved " + moves.size + " source files. Engine-owned adapters: " + [...handlers].join(", "));
