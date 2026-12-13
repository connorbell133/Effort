import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { SkillCheck } from "../shared/effort.ts";
import type { BurstCheckOptions } from "./burstCheck.ts";

test("typed burst.check matches the CLI on skill, placement and dependency fixtures without writing", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "effort-check-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo"), previous = join(root, "previous"), planned = join(root, "planned");
  const home = join(root, "config"), state = join(root, "state");
  const env = { HOME: root, REX_EFFORT_HOME: home, REX_EFFORT_STATE: root, PATH: root + ":/usr/bin:/bin" };
  mkdirSync(repo);
  const gitPath = execFileSync("sh", ["-c", "command -v git"], { env, encoding: "utf8" }).trim();
  const git = (...args: string[]) => execFileSync(gitPath, ["-C", repo, ...args], { env, encoding: "utf8", stdio: "pipe" });
  git("init", "-qb", "main");
  git("-c", "user.name=Fixture", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "fixture");
  git("worktree", "add", "-qb", "previous", previous);
  mkdirSync(join(previous, "nested"));

  mkdirSync(join(repo, ".agents/skills/fixture-added"), { recursive: true });
  writeFileSync(join(repo, ".agents/skills/fixture-added/SKILL.md"), "# Fixture skill");
  mkdirSync(join(home, "efforts"), { recursive: true });
  const config = JSON.stringify({
    session: "session:fixture", state, orchestrator: "Lead",
    burst: { worktrees: planned, profiles: { preview: { agent: "codex", skills: ["./missing"] } } },
  });
  writeFileSync(join(home, "efforts/fixture.json"), config);
  const savedState = JSON.stringify({
    spawned: { "block:review": { name: "Review", dir: previous, shared: true, profile: "preview", agent: "claude", model: "haiku", model_source: "override", skills_without: ["./missing"] } },
    queue: [
      { name: "Follow", after: "block:review", after_name: "Review", args: {}, status: "queued", at: "2026-12-01T00:00:00Z" },
      { name: "Verify", after: "Follow", after_name: "Follow", args: {}, status: "queued", at: "2026-12-01T00:00:00Z" },
    ],
  });
  writeFileSync(state, savedState);

  const block = (id: string, label: string, cwd: string) => ({
    block: { block_id: id, label, creator_name: "com.superlogical.terminal" },
    status: { records: [{ app: "codex", state: "idle" }] },
    process: { foreground: { cwd } },
  });
  const snapshot = { sid: "session:fixture", here: "session:fixture", blocks: [
    block("block:lead", "Lead", repo), block("block:review", "Review", join(previous, "nested")),
  ] };
  const calls = join(root, "calls");
  writeFileSync(join(root, "rex"), `#!${process.execPath}
    const a = process.argv.slice(2);
    require("node:fs").appendFileSync(${JSON.stringify(calls)}, JSON.stringify(a) + "\\n");
    if (a[0] !== "do" || !a.some(arg => arg.endsWith("/rex_effort/snap.lua"))) process.exit(2);
    console.log(${JSON.stringify(JSON.stringify(snapshot))});
  `, { mode: 0o700 });

  const gitCalls = join(root, "git-calls");
  writeFileSync(join(root, "git"), `#!${process.execPath}
    const args = process.argv.slice(2);
    require("node:fs").appendFileSync(${JSON.stringify(gitCalls)}, JSON.stringify(args) + "\\n");
    const result = require("node:child_process").spawnSync(${JSON.stringify(gitPath)}, args, { stdio: "inherit" });
    process.exit(result.status ?? 1);
  `, { mode: 0o700 });

  const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const script = `
    import { burstCheck } from ${JSON.stringify(new URL("./burstCheck.ts", import.meta.url).href)};
    import { loadConfig } from ${JSON.stringify(new URL("./core.ts", import.meta.url).href)};
    try {
      const checked = await burstCheck(loadConfig("fixture"), JSON.parse(process.argv[1]));
      console.log(JSON.stringify(checked));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  `;
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, args, { cwd: root, env, encoding: "utf8", timeout: 10_000 });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  const compare = (options: BurstCheckOptions, ...flags: string[]) => {
    const direct = run("--input-type=module", "-e", script, JSON.stringify(options));
    const parsed = run(cli, "-e", "fixture", "burst", "--check", ...flags);
    assert.deepEqual(direct, parsed);
    return direct;
  };
  const worktrees = git("worktree", "list", "--porcelain");
  const refs = git("show-ref");
  const before = readdirSync(root).sort();

  const missing = compare({ profile: "preview", repo }, "--profile", "preview", "--repo", repo);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /skill '\.\/missing': no SKILL\.md/);
  assert.equal(missing.stdout, "");

  const override = compare({
    profile: "preview", from_orchestrator: true, agent: "claude", model: "sonnet",
    skill: ["fixture-added"], without_skill: ["./missing"], name: "Candidate",
  }, "--profile", "preview", "--from-orchestrator", "--agent", "claude", "--model", "sonnet",
    "--skill", "fixture-added", "--without-skill", "./missing", "--name", "Candidate");
  assert.equal(override.status, 0);
  assert.equal(override.stderr, "");
  const selected: SkillCheck = JSON.parse(override.stdout);
  assert.deepEqual([selected.agent, selected.model, selected.model_source], ["claude", "sonnet", "override"]);
  assert.deepEqual(selected.skills.map(({ name, delivery }) => [name, delivery]), [["fixture-added", "plugin"]]);
  assert.equal(selected.layout?.checkout, join(planned, "repo-candidate"));
  assert.equal(selected.layout?.new, true);

  const incompatible = compare({ dir: repo, repo }, "--dir", repo, "--repo", repo);
  assert.deepEqual(incompatible, { status: 1, stdout: "", stderr: "give one of --in, --dir or --repo\n" });
  const blocked = compare({ after: "Verify", replace: "Review" }, "--after", "Verify", "--replace", "Review");
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /--after queues a new burst and --replace starts one now/);

  const dependent = compare({ after: "Verify" }, "--after", "Verify");
  assert.equal(dependent.status, 0);
  const queued: SkillCheck = JSON.parse(dependent.stdout);
  assert.deepEqual([queued.checkout, queued.layout?.branch, queued.layout?.new], [previous, "previous", false]);

  const replacement = compare({ replace: "Review", move_to: repo }, "--replace", "Review", "--move-to", repo);
  assert.equal(replacement.status, 0);
  const moving: SkillCheck = JSON.parse(replacement.stdout);
  assert.deepEqual([moving.checkout, moving.model, moving.model_source, moving.skills.length], [repo, "haiku", "override", 0]);

  const rex: string[][] = readFileSync(calls, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.ok(rex.length > 0);
  assert.ok(rex.every(args => args[0] === "do" && args.some(arg => arg.endsWith("/rex_effort/snap.lua"))));
  const gitCommands: string[][] = readFileSync(gitCalls, "utf8").trim().split("\n").map(line => JSON.parse(line));
  for (const args of gitCommands) {
    const cmd = args.slice(2).findIndex(arg => !arg.startsWith("-")) + 2; // after -C and optional Git flags
    assert.ok(!["fetch", "checkout", "switch", "update-ref"].includes(args[cmd]!));
    if (args[cmd] === "worktree") assert.equal(args[cmd + 1], "list");
  }
  assert.equal(git("worktree", "list", "--porcelain"), worktrees);
  assert.equal(git("show-ref"), refs);
  assert.deepEqual(readdirSync(root).sort(), [...before, "calls", "git-calls"].sort());
  assert.deepEqual(readdirSync(home), ["efforts"], "a check uses defaults without initializing global settings");
  assert.equal(readFileSync(join(home, "efforts/fixture.json"), "utf8"), config);
  assert.equal(readFileSync(state, "utf8"), savedState);
  assert.equal(existsSync(planned), false);
});
