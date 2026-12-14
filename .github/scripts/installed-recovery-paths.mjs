import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";

const inputs = [
  "engine/protocol/",
  "engine/node/bin/",
  "engine/node/scripts/build.mjs",
  "engine/node/src/adapters/",
  "engine/node/src/node/",
  "engine/node/src/shared/",
  "engine/node/src/engine/{serve,engineMain,core,ownership,launchAgent,supervisor,queue,routingSettings,hookCommands}.ts",
  "engine/node/src/engine/{burst*,operation*}.ts",
  "engine/node/src/engine/commands.json",
  "apps/cli/",
  "apps/desktop/src/main/{index,appPath,bridge*,burst*,cli,desktopArguments,desktopBurstConfirmation,engineContracts,engineRequired,handlers,localPaths,rexConnection,sdkRelay}.ts",
  "apps/desktop/scripts/",
  "apps/desktop/electron*.ts",
  "apps/desktop/electron-builder.yml",
  "apps/web/scripts/",
  "apps/web/vite.config.ts",
  "packages/client-ts/",
  "packages/gateway/",
  "{engine/node,apps/desktop,apps/web,packages/ui}/{package.json,pnpm-lock.yaml,tsconfig.json}",
  "packages/ui/src/lib/burstRecovery*.ts",
  "packages/ui/src/components/dashboard/BurstRecovery.tsx",
  "bin/",
  "hooks/",
  ".github/workflows/{test,installed-client-acceptance,client-ts,ui-package,macos-release,macos-preflight}.yml",
  ".github/scripts/{installed-*,package-artifact-*,verify-package-*,verify-installed-*,*macos*}",
];

// Git pathspecs do not expand braces. Expand these small path lists before invoking Git.
function pathspecs(pattern) {
  const group = /\{([^{}]+)\}/.exec(pattern);
  return group
    ? group[1].split(",").flatMap(value => pathspecs(pattern.replace(group[0], value)))
    : [":(top" + (pattern.includes("*") ? ",glob" : ",literal") + ")" + pattern];
}

export function needsInstalledRecovery(base, revision, cwd = process.cwd()) {
  assert.match(base, /^[a-f0-9]{40}$/, "Expected the PR base revision");
  assert.match(revision, /^[a-f0-9]{40}$/, "Expected the tested merge revision");
  const git = args => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  assert.equal(git(["rev-parse", "HEAD"]), revision, "Expected the checked-out PR merge revision");
  assert.equal(git(["rev-parse", "HEAD^1"]), base, "Expected the PR base as first parent of the merge revision");
  assert.match(git(["rev-parse", "HEAD^2"]), /^[a-f0-9]{40}$/, "Expected a PR merge commit");

  // Compare the tested tree. Disabling rename detection includes both ends of a move.
  const diff = spawnSync("git", ["diff", "--quiet", "--no-ext-diff", "--no-renames", "--ignore-submodules=none",
    base, revision, "--", ...inputs.flatMap(pathspecs), ":(top,glob,exclude)**/*.md"], { cwd, encoding: "utf8" });
  if (diff.error) throw diff.error;
  assert.ok(diff.status === 0 || diff.status === 1, diff.stderr || "Unable to select installed-recovery paths");
  return diff.status === 1;
}

if (import.meta.main) console.log("required=" + needsInstalledRecovery(process.env.BASE_SHA, process.env.MERGE_SHA));
