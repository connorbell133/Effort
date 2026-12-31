import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("../", import.meta.url));
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const output = join(project, "dist");
const stage = join(project, "dist-stage-" + process.pid);
const packageFiles = ["src", "bin", "starter", "rex_effort", "package.json", "pnpm-lock.yaml"];
const integrationFiles = ["LICENSE", "rex", "skills", ".claude-plugin", "hooks", "bin/rex-effort-guard"];
const args = process.argv.slice(2);
const [desktopRelease] = args.filter(arg => arg !== "--engine-only");
if (desktopRelease !== undefined && !/^\d+\.\d+\.\d+(?:[-+][\da-z.+-]{1,64})?$/i.test(desktopRelease)) throw Error("Invalid desktop release");
const copied = path => basename(path) !== "fixtures" && !basename(path).endsWith(".test.ts");
/**
 * The commit this is built from. `-dirty` when a tracked file has uncommitted changes or a file Git does not know
 * would be copied into the engine. None outside a Git checkout, or when the checkout is a folder of another one.
 */
function sourceRevision() {
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  try {
    if (realpathSync(git("rev-parse", "--show-toplevel")) !== realpathSync(repo)) return undefined;
    const paths = [...packageFiles.map(path => "engine/node/" + path), ...integrationFiles];
    const added = git("ls-files", "-z", "--others", "--exclude-standard", "--", ...paths).split("\0")
      .filter(path => path && (!path.startsWith("engine/node/") || path.split("/").every(copied)));
    return git("rev-parse", "HEAD") + (added.length || git("status", "--porcelain", "--untracked-files=no") ? "-dirty" : "");
  } catch {
    return undefined;
  }
}
mkdirSync(stage, { recursive: false });
try {
  for (const path of packageFiles) {
    cpSync(join(project, path), join(stage, path), {
      recursive: true,
      filter: copied,
    });
  }
  for (const path of integrationFiles) {
    cpSync(join(repo, path), join(stage, path), { recursive: true });
  }
  const manifest = {
    format: 1,
    desktopRelease,
    sourceRevision: sourceRevision(),
    node: ">=24",
    executable: "bin/rex-effort-engine",
    resources: [...packageFiles, ...integrationFiles, "node_modules"],
  };
  writeFileSync(join(stage, "engine-artifact.json"), JSON.stringify(manifest, null, 2) + "\n");
  execFileSync("pnpm", ["install", "--prod", "--frozen-lockfile", "--offline", "--ignore-scripts", "--config.node-linker=hoisted"], { cwd: stage, stdio: "inherit" });
  rmSync(output, { recursive: true, force: true });
  renameSync(stage, output);
  console.log("Built standalone Effort engine at " + output);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
