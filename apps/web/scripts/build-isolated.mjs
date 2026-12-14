import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const target = process.argv[2];
if (!target) throw Error("Supply an empty directory for the isolated web build.");
const stage = resolve(target);
mkdirSync(stage, { recursive: true });
if (readdirSync(stage).length) throw Error("The isolated web build directory must be empty.");

const common = ["package.json", "pnpm-lock.yaml", "tsconfig.json", "src"];
const packages = [
  ["packages/client-ts", [...common, "LICENSE", "README.md"]],
  ["packages/ui", [...common, "public"]],
  ["apps/web", [...common, "index.html", "vite.config.ts"]],
];
for (const [path, inputs] of packages) {
  const destination = join(stage, path);
  mkdirSync(destination, { recursive: true });
  for (const input of inputs) cpSync(join(repo, path, input), join(destination, input), { recursive: true });
  execFileSync("pnpm", ["install", "--frozen-lockfile"], { cwd: destination, stdio: "inherit" });
}
execFileSync("pnpm", ["build"], { cwd: join(stage, "packages/client-ts"), stdio: "inherit" });
const web = join(stage, "apps/web");
execFileSync("pnpm", ["typecheck"], { cwd: web, stdio: "inherit" });
execFileSync("pnpm", ["build"], { cwd: web, stdio: "inherit" });
