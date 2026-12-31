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

function mergeBase(prHead, revision, cwd) {
  assert.match(prHead, /^[a-f0-9]{40}$/, "Expected the PR head revision");
  assert.match(revision, /^[a-f0-9]{40}$/, "Expected the tested merge revision");
  const [checkedOut, ...parents] = execFileSync("git", ["rev-list", "--parents", "-n", "1", "HEAD"],
    { cwd, encoding: "utf8" }).trim().split(" ");
  assert.equal(checkedOut, revision, "Expected the checked-out PR merge revision");
  assert.equal(parents.length, 2, "Expected a PR merge commit with both parents available");
  const [base, head] = parents;
  assert.equal(head, prHead, "Expected the PR head as second parent of the merge revision");

  return base;
}

function changed(base, revision, paths, cwd) {
  // GitHub can refresh the test merge onto a newer base than the event recorded.
  // Compare its actual trees and include both ends of a move.
  const diff = spawnSync("git", ["diff", "--quiet", "--no-ext-diff", "--no-renames", "--ignore-submodules=none",
    base, revision, "--", ...paths], { cwd, encoding: "utf8" });
  if (diff.error) throw diff.error;
  assert.ok(diff.status === 0 || diff.status === 1, diff.stderr || "Unable to select installed-recovery paths");
  return diff.status === 1;
}

export function classifyPullRequest(prHead, revision, cwd = process.cwd()) {
  const base = mergeBase(prHead, revision, cwd);
  const required = changed(base, revision,
    [...inputs.flatMap(pathspecs), ":(top,glob,exclude)**/*.md"], cwd);
  // Only the native client, its dedicated fixtures, and documentation can
  // bypass the standalone package graph. Unknown/shared inputs keep the full proof.
  const packages = required || changed(base, revision, [
    ".",
    ":(top,glob,exclude)rune/**",
    ":(top,glob,exclude)tests/fixtures/rune/**",
    ":(top,exclude)README.md",
    ":(top,exclude)CONTRIBUTING.md",
    ":(top,exclude)AGENTS.md",
    ":(top,glob,exclude)docs/**/*.md",
    ":(top,glob,exclude)docs/assets/*.png",
    ":(top,glob,exclude)docs/assets/*.svg",
  ], cwd);
  return { required, packages };
}

export function needsInstalledRecovery(prHead, revision, cwd = process.cwd()) {
  return classifyPullRequest(prHead, revision, cwd).required;
}

if (import.meta.main) {
  const { required, packages } = classifyPullRequest(process.env.PR_HEAD_SHA, process.env.MERGE_SHA);
  console.log(`required=${required}\npackages=${packages}`);
}
