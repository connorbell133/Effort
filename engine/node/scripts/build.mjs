import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("../", import.meta.url));
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const output = join(project, "dist");
const stage = join(project, "dist-stage-" + process.pid);
const packageFiles = ["src", "bin", "starter", "rex_effort", "package.json", "pnpm-lock.yaml"];
const integrationFiles = ["LICENSE", "rex", "skills", ".claude-plugin", "hooks", "bin/rex-effort-guard"];
const [desktopRelease] = process.argv.slice(2);
if (desktopRelease !== undefined && !/^\d+\.\d+\.\d+(?:[-+][\da-z.+-]{1,64})?$/i.test(desktopRelease)) throw Error("Invalid desktop release");
mkdirSync(stage, { recursive: false });
try {
  for (const path of packageFiles) {
    cpSync(join(project, path), join(stage, path), {
      recursive: true,
      filter: path => basename(path) !== "fixtures" && !basename(path).endsWith(".test.ts"),
    });
  }
  for (const path of integrationFiles) {
    cpSync(join(repo, path), join(stage, path), { recursive: true });
  }
  const shell = join(stage, "shell");
  mkdirSync(shell);
  for (const file of ["arguments.ts", "gateway.ts", "run.ts"])
    cpSync(join(repo, "apps/cli/src/shell", file), join(shell, file));
  writeFileSync(join(shell, "main.ts"), [
    'import commands from "../src/engine/commands.json" with { type: "json" };',
    'import { runShell } from "./run.ts";',
    'import { withGateway } from "./gateway.ts";',
    'export const main = (argv: string[]) => runShell(argv, commands, request =>',
    '  withGateway(request, async invocation => (await import("../src/engine/cli.ts")).runEngineCommand(invocation)));',
    '',
  ].join("\n"));
  const manifest = {
    format: 1,
    desktopRelease,
    node: ">=24",
    executable: "bin/rex-effort-engine",
    compatibilityExecutable: "bin/rex-effort",
    resources: [...packageFiles, ...integrationFiles, "shell", "node_modules"],
  };
  writeFileSync(join(stage, "engine-artifact.json"), JSON.stringify(manifest, null, 2) + "\n");
  execFileSync("pnpm", ["install", "--prod", "--frozen-lockfile", "--offline", "--ignore-scripts", "--config.node-linker=hoisted"], { cwd: stage, stdio: "inherit" });
  rmSync(output, { recursive: true, force: true });
  renameSync(stage, output);
  console.log("Built standalone Effort engine at " + output);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
