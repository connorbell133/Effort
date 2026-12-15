import { execFileSync } from "node:child_process";
import { cpSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const common = ["package.json", "pnpm-lock.yaml", "tsconfig.json", "src"];
const packages = [
  ["packages/client-ts", "@effort/client-ts", [...common, "LICENSE", "README.md"]],
  ["packages/ui", "@effort/ui", [...common, "public"]],
  ["apps/web", "@effort/web", [...common, "index.html", "vite.config.ts"]],
];

export function stageWebInputs(source, stage) {
  const repo = realpathSync(source);
  mkdirSync(stage, { recursive: true });
  if (readdirSync(stage).length) throw Error("The isolated web build directory must be empty.");

  for (const [path, , inputs] of packages) {
    const root = join(repo, path);
    if (realpathSync(root) !== root) throw Error("Symlink in isolated web package path: " + path);
    const destination = join(stage, path);
    mkdirSync(destination, { recursive: true });
    for (const input of inputs) {
      cpSync(join(root, input), join(destination, input), {
        recursive: true,
        filter: file => {
          const entry = lstatSync(file);
          if (!entry.isFile() && !entry.isDirectory()) throw Error("Non-portable isolated web input: " + relative(repo, file));
          if (basename(file) === "node_modules" || (basename(file) === "package.json" && file !== join(root, "package.json"))) {
            throw Error("Undeclared package in isolated web input: " + relative(repo, file));
          }
          return true;
        },
      });
    }
  }

  const identities = new Map(packages.map(([path, name]) => [resolve(stage, path), name]));
  for (const [path, name] of packages) {
    const root = resolve(stage, path);
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    if (pkg.name !== name) throw Error("Expected " + name + " in " + path + "/package.json");
    for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      for (const [dependency, specifier] of Object.entries(pkg[field] ?? {})) {
        if (!/^(?:file:|link:|workspace:|portal:|\.{1,2}[\\/]|[\\/]|[a-z]:[\\/])/i.test(specifier)) continue;
        const target = /^(?:file|link):(.+)$/.exec(specifier)?.[1];
        if (!target || isAbsolute(target) || identities.get(resolve(root, target)) !== dependency) {
          throw Error("Undeclared local package in " + path + ": " + dependency + " (" + specifier + ")");
        }
      }
    }
  }
}

if (import.meta.main) {
  const target = process.argv[2];
  if (!target) throw Error("Supply an empty directory for the isolated web build.");
  const stage = resolve(target);
  stageWebInputs(fileURLToPath(new URL("../../../", import.meta.url)), stage);
  for (const [path] of packages) {
    execFileSync("pnpm", ["install", "--frozen-lockfile"], { cwd: join(stage, path), stdio: "inherit" });
  }
  execFileSync("pnpm", ["build"], { cwd: join(stage, "packages/client-ts"), stdio: "inherit" });
  const web = join(stage, "apps/web");
  execFileSync("pnpm", ["typecheck"], { cwd: web, stdio: "inherit" });
  execFileSync("pnpm", ["build"], { cwd: web, stdio: "inherit" });
}
