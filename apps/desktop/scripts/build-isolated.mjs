import { execFileSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, symlinkSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const desktopRoot = "apps/desktop";
const shellInputs = ["build", "electron-builder.yml", "electron.vite.config.ts", "package.json", "pnpm-lock.yaml", "renderer", "src", "tsconfig.json",
  "scripts/build-engine.mjs", "scripts/desktop-release.mjs", "scripts/stage-artifact.mjs", "scripts/retain-engine-paths.cjs"];
const integrationInputs = ["LICENSE", "bin", "rex", "skills", ".claude-plugin", "hooks"];
const packages = {
  ui: { name: "@effort/ui", directory: "packages/ui", required: ["src/bootstrap.ts", "public/icon-512.png"] },
  sdk: { name: "@effort/client-ts", directory: "packages/client-ts", required: ["dist/index.js", "dist/node.js"] },
  gateway: { name: "@effort/gateway", directory: "packages/gateway", required: ["dist/index.js", "dist/node.js", "bin/rex-effort-gateway.mjs"] },
};

function copy(source, destination) {
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(source, destination, {
    recursive: true,
    filter(path) {
      const name = basename(path);
      if (name === "node_modules" || name.endsWith(".test.ts")) return false;
      const stat = lstatSync(path);
      if (!stat.isFile() && !stat.isDirectory()) throw Error("Non-portable desktop build input: " + path);
      return true;
    },
  });
}

export function stageDesktopInputs(source, destination, artifacts) {
  const stage = resolve(destination);
  mkdirSync(stage, { recursive: true });
  if (readdirSync(stage).length) throw Error("The isolated desktop build directory must be empty.");
  for (const [key, { name, directory, required }] of Object.entries(packages)) {
    const input = realpathSync(artifacts[key]);
    const manifest = JSON.parse(readFileSync(join(input, "package.json"), "utf8"));
    if (manifest.name !== name) throw Error("Expected an extracted " + name + " package.");
    for (const path of required) {
      if (!lstatSync(join(input, path), { throwIfNoEntry: false })?.isFile()) throw Error("Missing " + name + " resource: " + path);
    }
    copy(input, join(stage, directory));
  }
  for (const path of [...integrationInputs, ...shellInputs.map(input => join(desktopRoot, input))]) {
    copy(join(source, path), join(stage, path));
  }
  return join(stage, desktopRoot);
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    ui: { type: "string" }, sdk: { type: "string" }, gateway: { type: "string" },
    engine: { type: "string" }, cli: { type: "string" },
  } });
  if (positionals.length !== 1 || ["ui", "sdk", "gateway", "engine", "cli"].some(component => !values[component])) {
    throw Error("Supply an empty build directory and extracted packages via --ui, --sdk, --gateway, --engine and --cli.");
  }
  const owner = realpathSync(values.engine);
  const cli = realpathSync(values.cli);
  const stage = resolve(positionals[0]);
  const desktop = stageDesktopInputs(fileURLToPath(new URL("../../../", import.meta.url)), stage, values);
  const run = (command, args, env = process.env) => execFileSync(command, args, { cwd: desktop, stdio: "inherit", env });
  run("pnpm", ["install", "--frozen-lockfile"]);
  // The UI package's required renderer dependencies are in the desktop lockfile.
  symlinkSync(relative(stage, join(desktop, "node_modules")), join(stage, "node_modules"), "dir");
  run("pnpm", ["exec", "tsc", "--noEmit"]);
  run("pnpm", ["exec", "electron-vite", "build"]);
  if (["engine/node", "apps/cli", "apps/web"].some(path => existsSync(join(stage, path)))) throw Error("A source sibling entered the desktop build.");

  // The packager's compatibility filter includes legacy raw desktop modules when building from a checkout.
  renameSync(join(desktop, "src"), join(desktop, "shell-source"));
  const env = { ...process.env, EFFORT_DESKTOP_ENGINE_ARTIFACT: owner, EFFORT_DESKTOP_CLI_ARTIFACT: cli };
  run(process.execPath, ["scripts/build-engine.mjs"], env);
  const mac = process.platform === "darwin" ? ["-c.mac.identity=-", "-c.mac.hardenedRuntime=false", "-c.mac.notarize=false"] : [];
  run("pnpm", ["exec", "electron-builder", "--dir", "--publish", "never", ...mac], env);
}
