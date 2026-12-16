import { linearCredential } from "../node/linearCredential.ts";
import { mock as credentialMock } from "node:test";
credentialMock.method(linearCredential, "read", async () => process.env.LINEAR_API_KEY);
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { recordedLead } from "../adapters/leadBinding.ts";
import { storedProblems } from "../shared/settingsSchema.ts";
import { canChooseRecoveryAgent, leadFailureMessage, readLeadFailure } from "../shared/leadRecovery.ts";
import { burstArgs, burstCheckArgs } from "../adapters/args.ts";
import { address, holdThread, readHold, takeArgv } from "./supervisor.ts";
import { parse } from "./args.ts";
import { unframe } from "../adapters/harness/appserver.ts";
import type { Bag } from "./core.ts";
import { guardOf, readRegistry } from "./ownership.ts";
import { conventions } from "./launch.ts";

/** The harness argv a supervisor command carries in its private argv file. */
const harnessArgv = (command: string[]): string[] => {
  const i = command.indexOf("--argv-file");
  return i < 0 ? command : takeArgv(command[i + 1]!);
};

test("burst writes a ticket brief, answers startup once and detaches only the new block in the target session", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rex-effort-burst-"));
  const sid = "session:fixture",
    bid = "block:" + randomUUID(),
    config = join(dir, "effort.json"),
    log = join(dir, "rex-calls");
  const ticket = "ABC-123",
    task = "Exercise the launch path",
    fake = join(dir, "rex");
  const server = createServer((peer) => peer.once("data", () => peer.end('{"running":true}\n')));
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(address(bid, true), resolve));
  try {
    mkdirSync(join(dir, "tickets"));
    writeFileSync(join(dir, "tickets", ticket + ".md"), "# " + ticket + " — " + task + "\n\nA local brief.\n");
    writeFileSync(
      config,
      JSON.stringify({
        session: sid,
        tickets_dir: join(dir, "tickets"),
        state: join(dir, "state.json"),
        burst: {
          agents: { fixture: { cmd: "fake-harness", kind: "opencode", dialogs: { "Trust fixture?": "enter" } } },
          profiles: { fixture: { agent: "fixture", place: "dir" } },
          default: "fixture",
        },
      }),
    );
    writeFileSync(
      fake,
      `#!${process.execPath}
      const args=process.argv.slice(2);
      require("node:fs").appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+"\\n");
      let result={};
      if(args[0]==="do") result={blocks:[],view:{windows:[]}};
      else if(args[0]==="window") result={block_ids:[${JSON.stringify(bid)}]};
      else if(args.includes("process")) result={foreground:{name:"fake-harness"}};
      else if(args.includes("format")) result={content:"Trust fixture?"};
      console.log(JSON.stringify(result));`,
    );
    chmodSync(fake, 0o700);
    const launch = new URL("./launch.ts", import.meta.url).href,
      core = new URL("./core.ts", import.meta.url).href;
    const program = `
      import { createBurst } from ${JSON.stringify(launch)};
      import { loadConfig } from ${JSON.stringify(core)};
      const result = await createBurst(loadConfig(${JSON.stringify(config)}), {
        prompt: ${JSON.stringify(ticket)}, dir: ".", holds: "port:8084", approved: true,
      }, { requestId: "fixture-immediate", cwd: ${JSON.stringify(dir)}, actor: "fixture" });
      console.log(JSON.stringify(result));
    `;
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", program], {
      env: { ...process.env, PATH: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir },
    });
    assert.deepEqual(JSON.parse(stdout), {
      phase: "started", requestId: "fixture-immediate", effort: "effort", name: ticket,
      block: bid, label: "Other/" + ticket + " " + bid, harness: "settled",
    });
    const state = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")),
      sp = state.spawned[bid];
    assert.deepEqual(state.holds[bid], ["port:8084"]);
    assert.equal(sp.name, ticket);
    assert.equal(sp.request_id, "fixture-immediate");
    assert.equal(sp.kind, "opencode");
    // What it runs with is recorded on the block: harness, model and where it came from, the skills it was handed.
    assert.deepEqual([sp.agent, sp.model, sp.model_source, sp.skills], ["fixture", null, "default", []]);
    assert.match(readFileSync(sp.brief, "utf8"), /A local brief\.[\s\S]*rex-effort conventions/);
    const calls = readFileSync(log, "utf8")
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);
    assert.ok(calls.every((c) => c.includes(sid)));
    assert.deepEqual(
      calls.filter((c) => c[0] === "send-key"),
      [["send-key", "-s", sid, "-b", bid, "enter"]],
    );
    const actions = calls.filter((c) => c[0] === "api").map((c) => [c[4], JSON.parse(c[5]!)]);
    assert.deepEqual(actions, [
      ["session.set_block_label", { block_id: bid, label: "Other/" + ticket }],
      ["session.detach_block", { block_id: bid }],
    ]);
    const logRow: Bag = JSON.parse(readFileSync(join(dir, "actions.jsonl"), "utf8"));
    assert.equal(logRow.action, "burst");
    assert.equal(logRow.block, bid);
    assert.equal(logRow.by, "fixture");
    assert.equal(logRow.request_id, "fixture-immediate");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a burst whose harness stops at a picker Effort won't answer blind gets an ask, and no key is pressed (EFT-312)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rex-effort-burst-"));
  const sid = "session:fixture",
    bid = "block:" + randomUUID(),
    config = join(dir, "effort.json"),
    log = join(dir, "rex-calls"),
    fake = join(dir, "rex");
  const server = createServer((peer) => peer.once("data", () => peer.end('{"running":true}\n')));
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(address(bid, true), resolve));
  try {
    writeFileSync(
      config,
      JSON.stringify({
        session: sid,
        state: join(dir, "state.json"),
        // A user's dialog that names the question, not a choice: which row Enter takes is the harness's call.
        burst: {
          agents: { fixture: { cmd: "fake-harness", kind: "codex", dialogs: { "Trust this folder?": "enter" } } },
          profiles: { fixture: { agent: "fixture", place: "dir" } },
          default: "fixture",
        },
      }),
    );
    const picker = "  Trust this folder? Codex can read, edit, and run files here.\n\n  1. Trust and continue\n› 2. Quit\n\n  enter continue";
    writeFileSync(
      fake,
      `#!${process.execPath}
      const args=process.argv.slice(2);
      require("node:fs").appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+"\\n");
      let result={};
      if(args[0]==="do") result={blocks:[],view:{windows:[]}};
      else if(args[0]==="window") result={block_ids:[${JSON.stringify(bid)}]};
      else if(args.includes("process")) result={foreground:{name:"fake-harness"}};
      else if(args.includes("format")) result={content:${JSON.stringify(picker)}};
      console.log(JSON.stringify(result));`,
    );
    chmodSync(fake, 0o700);
    const program = `
      import { createBurst } from ${JSON.stringify(new URL("./launch.ts", import.meta.url).href)};
      import { loadConfig } from ${JSON.stringify(new URL("./core.ts", import.meta.url).href)};
      const r = await createBurst(loadConfig(${JSON.stringify(config)}), { prompt: "Reply OK", name: "plain", dir: ".", approved: true },
        { requestId: "fixture-picker", cwd: ${JSON.stringify(dir)}, actor: "fixture" });
      console.log(JSON.stringify(r));
    `;
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", program], {
      env: { ...process.env, PATH: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir },
    });
    // The receipt says it waits on you, as the Burst dialog shows a waiting start.
    assert.equal(JSON.parse(stdout).harness, "waiting");
    const calls = readFileSync(log, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line) as string[]);
    // On main Enter went into the picker, on "Quit".
    assert.deepEqual(calls.filter((c) => c[0] === "send-key"), []);
    const ask = readFileSync(join(dir, "actions.jsonl"), "utf8").trimEnd().split("\n").map((l) => JSON.parse(l)).find((a) => a.action === "ask");
    assert.equal(ask?.by, bid);
    assert.match(ask.text, /plain is waiting at a startup question .*"Trust this folder\?" is not one of the choices on screen \(Trust and continue · Quit\)/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a burst into another worktree of a repository records the branch its new worktree was made from", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "rex-effort-base-")));
  const sid = "session:fixture",
    bid = "block:" + randomUUID(),
    config = join(dir, "effort.json"),
    repo = join(dir, "repo"),
    side = join(dir, "side");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
  const commit = (cwd: string) => git(cwd, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "--allow-empty", "-qm", "c");
  const server = createServer((peer) => peer.once("data", () => peer.end('{"running":true}\n')));
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(address(bid, true), resolve));
  try {
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "trunk");
    commit(repo);
    git(repo, "remote", "add", "origin", "https://github.com/fixture/effort.git");
    // The burst's --repo is a second worktree on its own branch; git makes the new worktree from the main checkout.
    git(repo, "worktree", "add", "-qb", "feat", side);
    commit(side);
    writeFileSync(
      config,
      JSON.stringify({
        session: sid,
        state: join(dir, "state.json"),
        burst: {
          worktrees: join(dir, "trees"),
          agents: { fixture: { cmd: "fake-harness", kind: "opencode" } },
          profiles: { fixture: { agent: "fixture" } },
          default: "fixture",
        },
      }),
    );
    writeFileSync(
      join(dir, "rex"),
      `#!${process.execPath}
      const args=process.argv.slice(2);
      let result={};
      if(args[0]==="do") result={blocks:[],view:{windows:[]}};
      else if(args[0]==="window") {
        const cwd = args[args.indexOf("-c") + 1];
        require("node:child_process").execFileSync("git", ["-C", cwd, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "--allow-empty", "-qm", "First burst change"]);
        require("node:fs").writeFileSync(${JSON.stringify(join(dir, "reports", "tester.md"))}, "First burst report");
        result={block_ids:[${JSON.stringify(bid)}]};
      }
      else if(args.includes("process")) result={foreground:{name:"fake-harness"}};
      console.log(JSON.stringify(result));`,
      { mode: 0o700 },
    );
    const launch = new URL("./launch.ts", import.meta.url).href,
      core = new URL("./core.ts", import.meta.url).href;
    const program = `import {launchCommand} from ${JSON.stringify(launch)}; import {loadConfig} from ${JSON.stringify(core)}; await launchCommand("burst",{prompt:"Do the task",repo:${JSON.stringify(side)},name:"tester",until:"pr",base:"HEAD"},loadConfig(${JSON.stringify(config)}),true);`;
    await promisify(execFile)(process.execPath, ["--input-type=module", "-e", program], {
      env: { ...process.env, PATH: dir + ":/usr/bin:/bin", REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir },
    });
    const state = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
    const sp = state.spawned[bid];
    assert.equal(sp.base_commit, git(repo, "rev-parse", "HEAD"));
    assert.equal(sp.base, "trunk");
    assert.equal(sp.parent_checkout, repo);
    const outcome = state.work_outcomes[bid];
    assert.equal(outcome.finish.intent, "pr");
    assert.equal(outcome.initialHead, sp.base_commit);
    assert.notEqual(git(sp.dir, "rev-parse", "HEAD"), outcome.initialHead);
    const reportedAt = statSync(sp.report).mtimeMs;
    assert.ok(Date.parse(outcome.launchedAt) <= reportedAt);
    assert.ok(reportedAt < Date.parse(sp.at));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("burst: a dash branch is refused, a symlinked worktrees folder is recorded resolved, and --fork is checked and undone when the start fails", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "rex-effort-fork-")));
  const sid = "session:fixture",
    bid = "block:" + randomUUID(),
    config = join(dir, "effort.json"),
    repo = join(dir, "repo");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
  const server = createServer((peer) => peer.once("data", () => peer.end('{"running":true}\n')));
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(address(bid, true), resolve));
  try {
    mkdirSync(repo);
    mkdirSync(join(dir, "real"));
    symlinkSync(join(dir, "real"), join(dir, "link"));
    git(repo, "init", "-q", "-b", "trunk");
    git(repo, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "--allow-empty", "-qm", "c");
    writeFileSync(
      config,
      JSON.stringify({
        session: sid,
        state: join(dir, "state.json"),
        burst: {
          worktrees: join(dir, "link"),
          agents: { fixture: { cmd: "fake-harness", kind: "opencode" } },
          profiles: { fixture: { agent: "fixture" } },
          default: "fixture",
        },
      }),
    );
    writeFileSync(
      join(dir, "rex"),
      `#!${process.execPath}
      const args=process.argv.slice(2);
      let result={};
      if(args[0]==="do") result={blocks:[],view:{windows:[]}};
      else if(args[0]==="window") { if(process.env.NO_WINDOW) process.exit(1); result={block_ids:[${JSON.stringify(bid)}]}; }
      else if(args.includes("process") && !process.env.NO_HARNESS) result={foreground:{name:"fake-harness"}};
      console.log(JSON.stringify(result));`,
      { mode: 0o700 },
    );
    const launch = new URL("./launch.ts", import.meta.url).href,
      core = new URL("./core.ts", import.meta.url).href;
    const burst = (a: Bag, env: Bag = {}) =>
      promisify(execFile)(
        process.execPath,
        ["--input-type=module", "-e", `import {launchCommand} from ${JSON.stringify(launch)}; import {loadConfig} from ${JSON.stringify(core)}; await launchCommand("burst",${JSON.stringify({ prompt: "Do the task", base: "HEAD", ...a })},loadConfig(${JSON.stringify(config)}),true);`],
        { cwd: repo, env: { ...process.env, PATH: dir + ":/usr/bin:/bin", REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, REX_BLOCK: "", ...env } },
      );
    const state = () => JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));

    await assert.rejects(burst({ repo, name: "dash", branch: "-M" }), /can't start with '-'/);
    assert.equal(git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads"), "trunk");

    await burst({ repo, name: "tester" });
    assert.equal(state().spawned[bid].dir, join(dir, "real", "repo-tester"));

    await assert.rejects(burst({ fork: true, base: "origin/main" }), /--base does not go with --fork/);
    await assert.rejects(burst({ from_last_commit: true }), /go with --fork/);
    await assert.rejects(burst({ ask_writer: true }), /go with --fork/);

    await assert.rejects(burst({ fork: true, name: "forky" }, { NO_HARNESS: "1" }), /exited right after starting/);
    assert.equal(state().forks?.forky, undefined);
    assert.ok(!existsSync(join(dir, "real", "repo-forky")));
    assert.equal(git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads"), "tester\ntrunk");

    await burst({ fork: true, name: "forky" });
    const st = state(),
      sp = st.spawned[bid];
    assert.deepEqual([sp.fork, sp.base, sp.parent_checkout, sp.until, sp.dir], ["forky", "trunk", repo, "report", join(dir, "real", "repo-forky")]);
    assert.equal(st.forks.forky.block, bid);

    await assert.rejects(burst({ fork: true, name: "lostfork" }, { NO_WINDOW: "1" }), /Rex could not confirm the burst/);
    const retained = join(dir, "real", "repo-lostfork");
    assert.equal(state().forks.lostfork.path, retained);
    assert.ok(existsSync(join(retained, ".git")));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a burst into a pinned checkout works on its own branch, and a failed start puts the checkout back", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "rex-effort-pin-")));
  const repo = join(dir, "app"), pin = join(dir, "pin"), bin = join(dir, "bin"), config = join(dir, "effort.json"), seen = join(dir, "seen");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-C", cwd, "-c", "user.name=Fixture", "-c", "user.email=test@example.com", ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  try {
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(dir, "origin.git")]);
    execFileSync("git", ["clone", "-q", join(dir, "origin.git"), repo], { stdio: "pipe" });
    git(repo, "commit", "--allow-empty", "-qm", "one");
    git(repo, "push", "-q", "origin", "HEAD:main");
    git(repo, "worktree", "add", "-q", "-b", "left", pin);
    writeFileSync(
      config,
      JSON.stringify({
        session: "session:fixture",
        state: join(dir, "state.json"),
        burst: {
          agents: { fixture: { cmd: "fake-harness", kind: "opencode" } },
          profiles: { fixture: { agent: "fixture", place: "worktree" } },
          default: "fixture",
          worktrees: join(dir, "worktrees"),
          checkout_policy: { pinned: [pin] },
        },
      }),
    );
    mkdirSync(bin);
    // Note the pin's branch where Rex receives the request. The harness then fails unless the window reply is lost first.
    writeFileSync(
      join(bin, "rex"),
      `#!${process.execPath}
      const args=process.argv.slice(2);
      if(args[0]==="window"){
        const at=args[args.indexOf("-c")+1];
        require("node:fs").writeFileSync(${JSON.stringify(seen)},at+" "+require("node:child_process").execFileSync("git",["-C",at,"branch","--show-current"],{encoding:"utf8"}));
        if (process.env.LOSE_REX_REPLY) process.exit(1);
        console.log(JSON.stringify({ block_ids: ["block:pin-fixture"] }));
        process.exit(0);
      }
      console.log(JSON.stringify(args[0]==="do"?{blocks:[],view:{windows:[]}}:args[0]==="session"?{sessions:[]}:{}));`,
    );
    chmodSync(join(bin, "rex"), 0o700);
    const launch = new URL("./launch.ts", import.meta.url).href,
      core = new URL("./core.ts", import.meta.url).href;
    const burst = (name: string, extraEnv: NodeJS.ProcessEnv = {}) => {
      const program = `import {launchCommand} from ${JSON.stringify(launch)}; import {loadConfig} from ${JSON.stringify(core)}; await launchCommand("burst",{prompt:"Fix it",name:${JSON.stringify(name)}},loadConfig(${JSON.stringify(config)}),true);`;
      return promisify(execFile)(process.execPath, ["--input-type=module", "-e", program], {
        cwd: repo,
        env: { ...process.env, PATH: bin + ":" + process.env.PATH, HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, ...extraEnv },
      });
    };
    await assert.rejects(burst("Fix"), /exited right after starting/);
    assert.equal(readFileSync(seen, "utf8").trim(), pin + " fix");
    assert.equal(git(pin, "branch", "--show-current"), "left");
    assert.throws(() => git(repo, "show-ref", "-q", "--verify", "refs/heads/fix"));
    await assert.rejects(burst("Lost", { LOSE_REX_REPLY: "1" }), /Rex could not confirm the burst.*rex: exit 1/);
    assert.equal(git(pin, "branch", "--show-current"), "lost");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Mac burst check and launch use the selected orchestrator and the profile's place", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rex-effort-place-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo"), checkout = join(root, "orchestrator"), trees = join(root, "trees");
  const env = { HOME: root, PATH: root + ":/usr/bin:/bin", REX_EFFORT_HOME: root, REX_EFFORT_STATE: root };
  mkdirSync(repo);
  const git = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, ...args], { env, stdio: "pipe" });
  git(repo, "init");
  const commit = (dir: string) => git(dir, "-c", "user.name=Fixture", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "fixture");
  commit(repo);
  git(repo, "worktree", "add", "-qb", "selected", checkout);
  const skill = ".agents/skills/only-here";
  mkdirSync(join(checkout, skill), { recursive: true });
  writeFileSync(join(checkout, skill, "SKILL.md"), "# only-here");
  git(checkout, "add", skill);
  commit(checkout);
  mkdirSync(join(checkout, "nested"));
  mkdirSync(join(root, "efforts"));
  writeFileSync(join(root, "efforts/target.json"), JSON.stringify({
    session: "session:selected", orchestrators: ["Lead"],
    burst: { worktrees: trees, profiles: {
      tree: { agent: "claude", skills: ["only-here"] },
      read: { agent: "claude", place: "dir", shared: true },
      folder: { dir: "relative-folder", shared: true },
      fixed: { dir: root },
    } },
  }));
  const snapshot = join(root, "snapshot.json");
  const orchestrator = (cwd: string) => writeFileSync(snapshot, JSON.stringify({ blocks: [{
    block: { creator_name: "com.superlogical.terminal", block_id: "block:lead", label: "Lead" },
    status: { records: [{ app: "codex" }] }, process: { foreground: { cwd } },
  }] }));
  orchestrator(join(checkout, "nested"));
  writeFileSync(join(root, "rex"), `#!${process.execPath}
    const fs = require("node:fs"), a = process.argv.slice(2);
    if (a[0] === "do" && a[1] !== "-s") console.log("{}");
    else if (a[0] === "do" && a[2] === "session:selected") process.stdout.write(fs.readFileSync(${JSON.stringify(snapshot)}));
    else if (a[0] === "window") {
      const dir = a[a.indexOf("-c") + 1];
      console.error("launch directory " + dir);
      console.error("has repo skill " + fs.existsSync(dir + "/" + ${JSON.stringify(skill)}));
      process.exit(1);
    } else process.exit(2);
  `, { mode: 0o700 });
  const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const run = (args: string[], cwd = root) => execFileSync(process.execPath, [cli, ...args], { cwd, env, encoding: "utf8", stdio: "pipe" });
  const check = (req: Parameters<typeof burstCheckArgs>[1]) => JSON.parse(run(burstCheckArgs("target", req)));
  const launch = (profile: string) => run(burstArgs("target", { profile, name: "Tester", task: "Do the task" }));
  const checked = check({ profile: "tree" });
  assert.equal(checked.checkout, checkout);
  assert.equal(checked.skills[0].path, join(checkout, skill));
  const launchedAt = (dir: string) => (e: Error) => e.message.includes("launch directory " + dir + "\n");
  // The repo has no remote: a profile that finishes on a PR is flagged for the Start a burst dialog, and its
  // brief tells the agent to finish on its commits and report instead of pushing.
  assert.equal(checked.pr_without_remote, false, "until report needs no PR");
  assert.equal(check({ profile: "backend" }).pr_without_remote, true);
  assert.throws(() => run(burstArgs("target", { profile: "backend", name: "Local", task: "Do the task" })), launchedAt(join(trees, "repo-local")));
  const brief = execFileSync("find", [root, "-name", "Local.md", "-path", "*briefs*"], { encoding: "utf8" }).trim();
  assert.match(readFileSync(brief, "utf8"), /no GitHub origin, so there is no pull request to open/);
  assert.doesNotMatch(readFileSync(brief, "utf8"), /rex-effort checks --wait/);
  // Nor do the PR rules in the conventions: no `rex-effort pr`, checks or proof to post (EFT-93).
  assert.doesNotMatch(readFileSync(brief, "utf8"), /rex-effort (pr|checks|proof)\b/);
  assert.match(readFileSync(brief, "utf8"), /- Never merge a PR/);
  assert.throws(() => launch("tree"), launchedAt(join(trees, "repo-tester")));
  assert.throws(() => run(burstArgs("target", { profile: "read", repo: checkout, name: "Explicit", task: "task" })),
    /launch directory .*repo-explicit\nhas repo skill false/);
  assert.equal(check({ profile: "read" }).checkout, checkout);
  assert.throws(() => launch("read"), launchedAt(checkout));
  // --in names a checkout by a block working there; a second writer needs an area no writer has.
  const joinLead = (...more: string[]) => run(["-e", "target", "burst", "-p", "tree", "--in", "Lead", ...more, "--name", "Joiner", "--", "task"]);
  assert.throws(() => joinLead("--owns", "docs"), /already the checkout of Lead, and Lead writes the whole checkout/);
  assert.throws(() => joinLead("--as", "helper"), launchedAt(checkout));
  // EFT-288: burst --check and burst decide by one rule. What the launch refuses, the check refuses first, in the same words.
  const checkJoin = (...more: string[]) => JSON.parse(run(["-e", "target", "burst", "-p", "tree", "--in", "Lead", ...more, "--name", "Joiner", "--check"])).layout;
  const refusedJoin = checkJoin("--owns", "docs");
  assert.match(refusedJoin.refused, /already the checkout of Lead, and Lead writes the whole checkout/);
  assert.throws(() => joinLead("--owns", "docs"), (e: Error) => e.message.includes(refusedJoin.refused));
  assert.match(checkJoin().refused, /Lead writes the whole checkout/, "the orchestrator writes the whole checkout");
  assert.equal(checkJoin("--as", "helper").refused, null);
  assert.throws(() => joinLead("--owns", "../x", "--as", "writer"), /an area stays inside the checkout/);
  assert.equal(check({ profile: "folder" }).checkout, join(checkout, "relative-folder"));
  assert.equal(existsSync(join(checkout, "relative-folder")), false);
  assert.throws(() => launch("folder"), launchedAt(join(checkout, "relative-folder")));
  assert.equal(existsSync(join(checkout, "relative-folder")), true);

  const jj = join(repo, "jj"), second = join(repo, "second");
  mkdirSync(join(jj, ".jj/repo"), { recursive: true });
  mkdirSync(join(jj, "nested"));
  mkdirSync(join(second, ".jj"), { recursive: true });
  writeFileSync(join(second, ".jj/repo"), "../../jj/.jj/repo");
  orchestrator(join(jj, "nested"));
  const writer = (dir: string) => run(burstArgs("target", { profile: "fixed", dir, name: "Writer", task: "task" }));
  assert.throws(() => writer(jj), /already the checkout of Lead.*another jj workspace/);
  assert.throws(() => writer(second), launchedAt(second));
  assert.throws(() => check({ profile: "tree" }), /Use --dir/);
  assert.throws(() => launch("tree"), /Use --dir/);

  orchestrator("");
  for (const operation of [() => check({ profile: "tree" }), () => launch("read")])
    assert.throws(operation, /choose.*Repo.*Directory/i);
  assert.equal(check({ profile: "fixed" }).checkout, root);
  assert.throws(() => launch("fixed"), launchedAt(root));
  assert.equal(check({ profile: "folder", dir: root }).checkout, root);
  assert.throws(() => run(burstArgs("target", { profile: "folder", repo, name: "Override", task: "task" })), launchedAt(join(trees, "repo-override")));
  assert.equal(check({ profile: "folder", repo }).checkout, repo);
  assert.equal(JSON.parse(run(["-e", "target", "burst", "-p", "read", "--check"], checkout)).checkout, null);
  assert.throws(() => run(["-e", "target", "burst", "-p", "read", "--name", "Legacy", "--", "task"]), launchedAt(root));
  const settings = JSON.parse(run(["-e", "target", "settings", "--json"], checkout));
  assert.match(settings.find((s: Bag) => s.key === "burst.profiles.tree.skills").problem, /no SKILL.md/);
});

test("burst --after --check previews the live checkout through queued dependencies", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rex-effort-after-preview-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo"), dependency = join(root, "dependency"), state = join(root, "state.json");
  const env = { HOME: root, PATH: root + ":/usr/bin:/bin", REX_EFFORT_HOME: root, REX_EFFORT_STATE: root };
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { env, encoding: "utf8", stdio: "pipe" }).trim();
  mkdirSync(repo);
  git("init", "-q");
  git("-c", "user.name=Fixture", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "fixture");
  git("worktree", "add", "-qb", "dependency", dependency);
  const nested = join(dependency, "nested");
  mkdirSync(nested);
  mkdirSync(join(root, "efforts"));
  writeFileSync(join(root, "efforts/target.json"), JSON.stringify({ state, session: "session:selected", orchestrator: "Lead" }));
  const block = (id: string, label: string, cwd: string) => ({
    block: { creator_name: "com.superlogical.terminal", block_id: id, label },
    status: { records: [{ app: "codex" }] },
    process: { foreground: { cwd } },
  });
  const snapshot = { blocks: [block("block:lead", "Lead", repo), block("block:review", "Review", nested)] };
  writeFileSync(join(root, "rex"), `#!${process.execPath}
    const a = process.argv.slice(2);
    if (a[0] === "do" && a[2] === "session:selected") console.log(${JSON.stringify(JSON.stringify(snapshot))});
    else if (a[0] === "do" && a[1] !== "-s") console.log("{}");
    else process.exit(2);
  `, { mode: 0o700 });
  const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const run = (args: string[]) => execFileSync(process.execPath, [cli, ...args], { cwd: repo, env, encoding: "utf8", stdio: "pipe" });
  assert.match(run(burstArgs("target", { name: "Followup", after: "Review", task: "Follow up" })), /queued Followup after Review/);
  assert.match(run(burstArgs("target", { name: "Verify", after: "Followup", task: "Verify the result" })), /queued Verify after Followup/);

  const direct = `
    import { createBurst } from ${JSON.stringify(new URL("./launch.ts", import.meta.url).href)};
    import { loadConfig } from ${JSON.stringify(new URL("./core.ts", import.meta.url).href)};
    const result = await createBurst(loadConfig("target"), {
      name: "NativeFollowup", after: "Verify", prompt: "Check the followup", approved: true,
    }, { requestId: "fixture-queued", cwd: ${JSON.stringify(repo)} });
    console.log(JSON.stringify(result));
  `;
  const created = execFileSync(process.execPath, ["--input-type=module", "-e", direct], { cwd: repo, env, encoding: "utf8" });
  assert.deepEqual(JSON.parse(created), {
    phase: "queued", requestId: "fixture-queued", effort: "target", name: "NativeFollowup",
    queueId: "fixture-queued", after: "Verify", afterName: "Verify",
  });
  const queued = JSON.parse(readFileSync(state, "utf8")).queue.find((entry: Bag) => entry.name === "NativeFollowup");
  assert.equal(queued.request_id, "fixture-queued");
  assert.equal(queued.args.approved, true);

  const before = readFileSync(state, "utf8");
  const check = (after: string) => JSON.parse(run(burstCheckArgs("target", { after })));
  for (const after of ["Review", "Verify"]) {
    const { checkout, layout } = check(after);
    assert.equal(checkout, dependency, after);
    assert.deepEqual([layout.checkout, layout.branch, layout.new, layout.refused, layout.others],
      [dependency, "dependency", false, null, ["Review"]], after);
  }
  assert.equal(readFileSync(state, "utf8"), before, "preview leaves the queue unchanged");
});

for (const [agent, custom] of [
  ["claude", false], ["claude-lean", false], ["codex", false], ["opencode", false], ["codex", true],
] as const) {
  test(`new effort delivers the orchestrator role to ${agent}${custom ? " with custom context" : ""}`, () => {
    const dir = mkdtempSync(join(tmpdir(), "rex-effort-new-"));
    try {
      const log = join(dir, "calls"), fake = join(dir, "rex");
      if (custom) writeFileSync(join(dir, "burst.json"), JSON.stringify({ texts: {
        new_orchestrator: "Custom kickoff. You are the orchestrator of Rex session {session} in {checkout}. Skills: {skills}.",
      } }));
      writeFileSync(fake, `#!${process.execPath}
        const args=process.argv.slice(2);
        require("node:fs").appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+"\\n");
        console.log(JSON.stringify(args[0]==="session" ? {sessions:[]} : {}));`);
      chmodSync(fake, 0o700);
      const program = `import {launchCommand} from ${JSON.stringify(new URL("./launch.ts", import.meta.url).href)};
        await launchCommand("new", {name:"Fixture Effort",repo:${JSON.stringify(dir)},agent:${JSON.stringify(agent)}}, {});`;
      execFileSync(process.execPath, ["--input-type=module", "-e", program], {
        env: { PATH: dir, HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir },
      });
      const calls = readFileSync(log, "utf8").trim().split("\n").map((s) => JSON.parse(s));
      const create = calls.find((args) => args[2] === "session.create");
      const command: string[] = JSON.parse(create[3]).initial_windows[0].layout.block.options.command;
      assert.ok(command.every((a) => a.length < 500), "no long argument reaches the Node supervisor");
      const argv = harnessArgv(command);
      const prompt = argv.at(-1)!;
      if (custom) {
        assert.match(prompt, /^Custom kickoff/);
        assert.doesNotMatch(prompt, /team-lead-kickoff\.md/);
      } else {
        assert.match(prompt, /If an absolute kickoff path is supplied, read it first/);
        assert.match(prompt, /rex-effort -e "Fixture Effort" config/);
        assert.match(prompt, /rex-effort -e "Fixture Effort" kickoff prints this effort's kickoff/);
        assert.match(prompt, /kickoff --ack "GOAL; FIRST ACTION" \(it reaches the source block/);
        assert.match(prompt, /delegated kickoff.*wait for the explicit handoff/);
        assert.match(prompt, /manual effort without an objective, wait for the human/);
      }
      assert.match(prompt, /orchestrator of Rex session Fixture Effort/);
      assert.match(prompt, /rex-effort burst/);
      assert.match(prompt, /implementation, investigation, reviews and fixes/);
      assert.match(prompt, /recover or reassign/);
      assert.match(prompt, /Never merge a PR/);
      assert.doesNotMatch(prompt, /\{(?:session|checkout|skills)\}/);
      assert.ok(argv.includes(agent === "claude-lean" ? "claude" : agent));
      assert.equal(argv.at(-2), agent === "opencode" ? "--prompt" : "--");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("project lead creation is intentional, durable and concurrent-safe, with clean Board stdout and no dead routes", async (t) => {
  const dir = realpathSync(mkdtempSync("/tmp/rex-project-lead-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, "repo"), tree = join(dir, "tree"), config = join(dir, "efforts/legacy.json"), db = join(dir, "sessions.json"), log = join(dir, "calls");
  mkdirSync(repo); mkdirSync(join(dir, "efforts"));
  const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { stdio: "pipe" });
  git("init", "-q");
  git("-c", "user.name=Fixture", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "test");
  git("worktree", "add", "-qb", "tree", tree);
  // The requesting effort runs a raw command. The lead's harness (Codex) comes from the project's settings below (EFT-298).
  const legacy = JSON.stringify({ session: "Legacy", orchestrator: "Orchestrator", agent_cmd: "bash" });
  const seen: Bag[] = [], thread = randomUUID(), rollout = join(dir, "rollout.jsonl");
  let refuseThread = false, requireLogin = false;
  let crashOnBootstrap: (() => void) | undefined;
  const socketDir = join(dir, "codex-profile/app-server-control");
  mkdirSync(socketDir, { recursive: true, mode: 0o700 });
  const server = createServer((peer) => {
    let head = true, buf: Buffer = Buffer.alloc(0);
    peer.on("data", (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (head) {
        const end = buf.indexOf("\r\n\r\n");
        if (end < 0) return;
        buf = buf.subarray(end + 4); head = false;
        peer.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
      }
      const { frames, rest } = unframe(buf); buf = rest;
      for (const [, payload] of frames) {
        const m = JSON.parse(payload.toString());
        if (m.id === undefined) continue;
        seen.push(m);
        if (m.method === "turn/start") {
          const journalDir = join(dir, "project-leads");
          const receipt = readdirSync(journalDir).find(f => f.endsWith(".json"));
          assert.ok(receipt, "durable receipt precedes any bootstrap turn");
          const journal = JSON.parse(readFileSync(join(journalDir, receipt), "utf8"));
          assert.equal(journal.thread.session_id, m.params.threadId);
          assert.equal(journal.thread.transcript_path, rollout);
          if (crashOnBootstrap) { crashOnBootstrap(); crashOnBootstrap = undefined; continue; }
        }
        const result = m.method === "initialize" ? { userAgent: "fixture", codexHome: join(dir, ".codex") }
          : m.method === "account/read" ? { account: null, requiresOpenaiAuth: requireLogin }
          : m.method === "thread/start" && !refuseThread ? { thread: { id: thread, path: rollout } }
          : m.method === "thread/read" ? { thread: { turns: [{ id: "first", status: "inProgress" }] } } : {};
        const text = Buffer.from(JSON.stringify({ id: m.id, result }));
        const reply = () => peer.write(Buffer.concat([Buffer.from([0x81, text.length < 126 ? text.length : 126]), ...(text.length < 126 ? [] : [Buffer.from([text.length >> 8, text.length & 255])]), text]));
        if (m.method === "thread/start") setTimeout(reply, 200);
        else reply();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(join(socketDir, "ready.sock"), resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  writeFileSync(join(dir, "codex"), `#!${process.execPath}
    const fs=require("node:fs");
    if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(["app-server","daemon","start"])) process.exit(1);
    fs.symlinkSync("ready.sock", ${JSON.stringify(join(socketDir, "app-server-control.sock"))});
  `, { mode: 0o700 });
  writeFileSync(join(dir, "claude"), "#!/bin/sh\n" + `echo '{"loggedIn":true}'`, { mode: 0o700 });
  writeFileSync(config, legacy);
  writeFileSync(db, JSON.stringify([{ label: "Legacy", session_id: "session:legacy" }]));
  writeFileSync(join(dir, "rex"), `#!${process.execPath}
    const fs=require('node:fs'), a=process.argv.slice(2), db=${JSON.stringify(db)};
    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a)+'\\n');
    const sessions=JSON.parse(fs.readFileSync(db)); let out={};
    if(a[0]==='session' && a[1]==='list') out={sessions};
    else if(a[0]==='session' && a[1]==='inspect') out={windows:[{window_id:'window:orchestrator',label:'Orchestrator'}]};
    else if(a[0]==='window') out={window_id:'window:board'};
    else if(a[0]==='api' && a[2]==='session.create') {
      if(fs.existsSync(${JSON.stringify(join(dir, "fail-create"))})) {console.error('fixture create failed');process.exit(1);}
      const spec=JSON.parse(a[3]), id='lead'+(sessions.filter(s=>s.label!=='Legacy').length || '');
      const failed=fs.existsSync(${JSON.stringify(join(dir, "exit-on-start"))});
      sessions.push({label:spec.label,session_id:'session:'+id,block_id:'block:'+id,status:failed?'exited':'idle'});
      fs.writeFileSync(db,JSON.stringify(sessions));
      out={session_id:'session:'+id,initial_windows:[{block_ids:['block:'+id]}]};
    } else if(a[0]==='do') {
      if(a[1]==='-s') {
        const session=sessions.find(s=>s.session_id===a[2]);
        const id=session.block_id || 'block:legacy', label=session.block_label || 'Orchestrator';
        out={blocks:session.empty?[]:[{
          block:{creator_name:'com.superlogical.terminal',block_id:id,label},
          status:{records:session.starting?[]:[{app:'claude',state:session.status || 'idle'}]}, process:{foreground:{cwd:${JSON.stringify(tree)}}}
        }],view:{windows:[]}};
      }
      else { const args=JSON.parse(a.at(-1)), s=sessions.find(s=>s.label===args.name||s.session_id===args.name); out={sid:s?.session_id,label:s?.label}; }
    }
    console.log(JSON.stringify(out));`);
  chmodSync(join(dir, "rex"), 0o700);
  const core = new URL("./core.ts", import.meta.url).href, cli = new URL("./engineMain.ts", import.meta.url).href;
  const program = `import {defaults} from ${JSON.stringify(core)}; defaults.board_window=true; import {engineMain} from ${JSON.stringify(cli)}; await engineMain(['project-lead','--effort','legacy','--host','local','--json']);`;
  const env = { ...process.env, HOME: dir, CODEX_HOME: join(dir, "codex-profile"), PATH: dir + ":/usr/bin:/bin", REX_EFFORT_HOME: dir, REX_EFFORT_STATE: join(dir, "state"), REX_BLOCK: "", REX_SESSION: "" };
  const invoke = (code = program) => promisify(execFile)(process.execPath, ["--input-type=module", "-e", code], { env });
  const projectModule = new URL("./projectConfig.ts", import.meta.url).href;
  await invoke(`import {loadConfig} from ${JSON.stringify(core)}; import {projectConfigUpdate} from ${JSON.stringify(projectModule)}; projectConfigUpdate(loadConfig('legacy'), {'name':'Shared repo','folders':${JSON.stringify(JSON.stringify([{path:repo,prefixes:['ABC']}]))},'linear_projects':'[{"id":"linear-fixture"}]','burst.profiles.backend.model':'gpt-project','burst.profiles.backend.agent':'codex'});`);
  const results = await Promise.all([invoke(), invoke()]);
  const made = JSON.parse(results[0]!.stdout);
  assert.deepEqual(JSON.parse(results[1]!.stdout), made);
  assert.equal(made.host, "local");
  assert.notEqual(made.name, "legacy");
  assert.match(made.session, /^Shared-repo lead-[a-f0-9]{8}$/);
  assert.equal(made.orchestrator, "block:lead");
  // The legacy effort keeps its settings. Finding its session may record that session's id there (EFT-299).
  const { session_id: legacyId, ...legacyNow } = JSON.parse(readFileSync(config, "utf8"));
  assert.deepEqual(legacyNow, JSON.parse(legacy));
  assert.ok(legacyId === undefined || legacyId === "session:legacy", String(legacyId));
  const lead = JSON.parse(readFileSync(made.path, "utf8"));
  assert.deepEqual(storedProblems("effort", lead), {}, "every key a new lead's config holds is one the settings know (EFT-345)");
  assert.equal(lead.project.root, repo);
  assert.equal(lead.project_lead, JSON.stringify(["local", repo]));
  const calls = readFileSync(log, "utf8").trim().split("\n").map((s) => JSON.parse(s));
  const created = calls.filter((a) => a[2] === "session.create");
  assert.equal(created.length, 1);
  assert.equal(calls.filter((a) => a[0] === "window").length, 1);
  assert.equal(seen.filter((m) => m.method === "thread/start").length, 1);
  assert.equal(seen.filter((m) => m.method === "turn/start").length, 1);
  const firstTurn = seen.find((m) => m.method === "turn/start")!.params.input[0].text;
  assert.match(firstTurn, /dedicated project lead/);
  assert.match(firstTurn, /rex-effort new CHILD --repo CHECKOUT --kickoff KICKOFF_FILE --json.*in the child's state before its orchestrator starts/);
  assert.match(firstTurn, /Keep the handoff pending until the child replies with the goal and its first action/);
  assert.match(firstTurn, /linear-fixture/);
  assert.match(firstTurn, /gpt-project/);
  assert.match(firstTurn, /ABC/);
  const spec = JSON.parse(created[0][3]);
  const leadCommand: string[] = spec.initial_windows[0].layout.block.options.command;
  const hold = readHold(leadCommand[leadCommand.indexOf("--argv-file") + 1]!)!;
  assert.deepEqual(harnessArgv(leadCommand).slice(-3), ["codex", "resume", thread]);
  const leadThread = seen.find((m) => m.method === "thread/start")!.params;
  assert.deepEqual([leadThread.config.bypass_hook_trust, leadThread.config.hooks.PreToolUse[0].matcher], [undefined, "^apply_patch$"], "the lead's edits are guarded too");
  assert.ok(leadThread.config.hooks.state["/<session-flags>/config.toml:pre_tool_use:0:0"].trusted_hash, "and trusted without a review prompt");
  // The block's supervisor holds the thread with those hooks: Codex reloads a thread nobody holds with the TUI's config.
  assert.deepEqual(hold, { thread, config: { hooks: leadThread.config.hooks } });
  const codexHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = join(dir, "codex-profile");
  try {
    const held = await holdThread(hold);
    assert.ok(held, "held");
    held!.close();
  } finally {
    if (codexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = codexHome;
  }
  assert.deepEqual(seen.find((m) => m.method === "thread/resume")!.params, { threadId: thread, excludeTurns: true, config: hold.config });
  const state = JSON.parse(readFileSync(join(dir, "state", made.name, "state.json"), "utf8"));
  assert.deepEqual(state.transcripts["block:lead"], { session_id: thread, transcript_path: rollout, kind: "codex" });
  const again = await invoke();
  assert.deepEqual(JSON.parse(again.stdout), made);
  const reopenLead = await invoke(program.replace("'legacy'", JSON.stringify(made.name)));
  assert.deepEqual(JSON.parse(reopenLead.stdout), made);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "state", made.name, "state.json"), "utf8")).transcripts, state.transcripts);
  const fromCheckout = (path: string) => program.replace(
    "['project-lead','--effort','legacy','--host','local','--json']",
    JSON.stringify(["project-lead", "--repo=" + path, "--json"]),
  );
  assert.deepEqual(JSON.parse((await invoke(fromCheckout(tree))).stdout), made);
  const jjRoot = join(dir, "standalone"), second = join(dir, "secondary");
  mkdirSync(join(jjRoot, ".jj/repo"), { recursive: true });
  mkdirSync(join(second, ".jj"), { recursive: true });
  writeFileSync(join(second, ".jj/repo"), "../../standalone/.jj/repo");
  writeFileSync(made.path, JSON.stringify({ ...lead, project: { host: "local", root: second },
    project_lead: JSON.stringify(["local", second]) }));
  assert.deepEqual(JSON.parse((await invoke(fromCheckout(jjRoot))).stdout), made);
  const legacyJj = JSON.parse(readFileSync(made.path, "utf8"));
  const primaryKey = JSON.stringify(["local", jjRoot]);
  assert.equal(recordedLead(made.name, made.orchestrator, primaryKey, legacyJj, state)?.binding.project, primaryKey);
  assert.equal(recordedLead(made.name, made.orchestrator, JSON.stringify(["local", repo]), legacyJj, state), null);
  writeFileSync(made.path, JSON.stringify(lead));
  await assert.rejects(invoke(fromCheckout("relative/path")), /existing project directory/);
  await assert.rejects(invoke(fromCheckout(join(dir, "missing"))), /existing project directory/);
  await assert.rejects(invoke(program.replace("'local'", "'remote'")), /remote hosts are not supported/);
  const fromOldLead = program.replace("'legacy'", JSON.stringify(made.name));
  const sessionList = () => JSON.parse(readFileSync(db, "utf8")) as Bag[];
  const replaceSessions = (list: Bag[]) => writeFileSync(db, JSON.stringify(list));
  const original = sessionList();
  const originalLead = original.find(s => s.label === made.session)!;
  const ordinary = original.find(s => s.label === "Legacy")!;
  const oldStatePath = join(dir, "state", made.name, "state.json");
  // Renaming a Rex session keeps the IDs. A new sibling occupying its old label does not inherit the lead.
  const renamed = { ...originalLead, label: "Renamed dedicated lead" };
  const labelSibling = { label: originalLead.label, session_id: "session:other", block_id: "block:other" };
  replaceSessions([ordinary, renamed, labelSibling]);
  const resultAfterRename = { ...made, session: renamed.label };
  for (const call of [fromOldLead, fromCheckout(repo)]) {
    assert.deepEqual(JSON.parse((await invoke(call)).stdout), resultAfterRename);
    assert.equal(sessionList().length, 3);
  }
  assert.equal(JSON.parse(readFileSync(made.path, "utf8")).session, renamed.label);
  const model = new URL("./model.ts", import.meta.url).href;
  const navigated = JSON.parse((await invoke(`import {loadConfig} from ${JSON.stringify(core)};
    import {collect,summary} from ${JSON.stringify(model)};
    const cfg=loadConfig(${JSON.stringify(made.name)}), board=await collect(cfg,{prs:()=>[],engine:null});
    const member=summary(cfg,true,board); console.log(JSON.stringify([board.sid,member.name,member.session,member.orchestrator]));`)).stdout);
  assert.deepEqual(navigated, [originalLead.session_id, made.name, renamed.label, made.orchestrator]);
  // A renamed session sharing a label with another configured effort cannot be routed safely by the board.
  replaceSessions([ordinary, { ...renamed, label: ordinary.label }, labelSibling]);
  await assert.rejects(invoke(fromOldLead), /unique Rex session label/);
  assert.equal(sessionList().length, 3);
  assert.equal(JSON.parse(readFileSync(made.path, "utf8")).session, renamed.label);
  replaceSessions(original);
  assert.deepEqual(JSON.parse((await invoke(fromOldLead)).stdout), made);
  const savedConfig = readFileSync(made.path, "utf8");
  const preUpgrade = JSON.parse(readFileSync(oldStatePath, "utf8"));
  delete preUpgrade.project_lead;
  writeFileSync(oldStatePath, JSON.stringify(preUpgrade));
  // On the affected upgrade path Codex is alive at its sign-in screen and already has a rollout.
  requireLogin = true;
  const callsBeforeReopen = seen.filter(m => m.method === "thread/start").length;
  await assert.rejects(invoke(fromOldLead), /codex login/);
  const savedFailure = await promisify(execFile)(process.execPath,
    [fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url)), "-e", made.name, "project-lead", "--json"],
    { env }).then(() => assert.fail("expected saved lead sign-in failure"), err => readLeadFailure(Error(leadFailureMessage(err.stderr))));
  assert.deepEqual(savedFailure.savedLead, { effort: made.name, block: made.orchestrator });
  assert.equal(canChooseRecoveryAgent(savedFailure), false);
  assert.equal(seen.filter(m => m.method === "thread/start").length, callsBeforeReopen);
  assert.deepEqual(JSON.parse(readFileSync(oldStatePath, "utf8")).transcripts, preUpgrade.transcripts);
  requireLogin = false;
  // A lead created by the previous release already has its own Codex transcript under its block ID.
  assert.deepEqual(JSON.parse((await invoke(fromOldLead)).stdout), made);
  const savedState = readFileSync(oldStatePath, "utf8");
  assert.deepEqual(JSON.parse(savedState).transcripts, preUpgrade.transcripts);
  // Status is populated asynchronously, even though session.create already supplied the exact block.
  replaceSessions([ordinary, { ...originalLead, starting: true }]);
  assert.deepEqual(JSON.parse((await invoke()).stdout), made);
  // A retry may arrive after the first process persisted "starting" but lost its exact block.
  const interrupted = JSON.parse(savedState);
  interrupted.project_lead.starting = true;
  writeFileSync(oldStatePath, JSON.stringify(interrupted));
  const interruptedBytes = readFileSync(oldStatePath, "utf8");
  // A sibling using the same label cannot take the recorded lead's place.
  replaceSessions([ordinary, { ...originalLead, block_id: "block:sibling" }]);
  const [recovered, repeatedRecovery] = (await Promise.all([invoke(fromOldLead), invoke(fromCheckout(tree))]))
    .map(({stdout}) => JSON.parse(stdout));
  assert.deepEqual(recovered, repeatedRecovery);
  assert.notEqual(recovered.name, made.name);
  assert.notEqual(recovered.orchestrator, "block:sibling");
  assert.equal(sessionList().length, 3);
  assert.equal(readFileSync(made.path, "utf8"), savedConfig);
  assert.equal(readFileSync(oldStatePath, "utf8"), interruptedBytes);
  assert.deepEqual(JSON.parse((await invoke(fromOldLead)).stdout), recovered);
  // An old session returning later cannot win back the current lead.
  replaceSessions(sessionList().map(s => s.label === made.session ? originalLead : s));
  assert.deepEqual(JSON.parse((await invoke()).stdout), recovered);
  const recoveredState = join(dir, "state", recovered.name, "state.json");
  const archived = JSON.stringify({ ...JSON.parse(readFileSync(recoveredState, "utf8")), closed: "2026-01-01",
    archived: { [recovered.orchestrator]: { name: "Orchestrator", screen: "preserve" } } });
  writeFileSync(recoveredState, archived);
  const afterArchive = JSON.parse((await invoke(fromOldLead)).stdout);
  assert.notEqual(afterArchive.name, recovered.name);
  assert.equal(readFileSync(recoveredState, "utf8"), archived);
  replaceSessions(sessionList().map(s => s.label === afterArchive.session ? { ...s, status: "exited" } : s));
  const afterExit = JSON.parse((await invoke()).stdout);
  assert.notEqual(afterExit.name, afterArchive.name);
  // Rex quitting drops the lead's session. The lead reopens in its own effort, keeping its name and generation, and
  // resumes its own conversation in a new block instead of starting one.
  const exitState = join(dir, "state", afterExit.name, "state.json");
  const generationOf = (p: string) => JSON.parse(readFileSync(p, "utf8")).project_lead_generation;
  const exitGeneration = generationOf(afterExit.path);
  const exitThread = JSON.parse(readFileSync(exitState, "utf8")).transcripts[afterExit.orchestrator].session_id;
  const threadsBefore = seen.filter((m) => m.method === "thread/start").length;
  // An unrelated session keeps the fixture count, so the reopen gets a fresh block ID as Rex's UUIDs would.
  replaceSessions(sessionList().map(s => s.label === afterExit.session ? { label: "Unrelated", session_id: "session:unrelated" } : s));
  const afterMissing = JSON.parse((await invoke()).stdout);
  assert.equal(afterMissing.name, afterExit.name);
  assert.equal(afterMissing.session, afterExit.session);
  assert.notEqual(afterMissing.orchestrator, afterExit.orchestrator);
  assert.equal(generationOf(afterMissing.path), exitGeneration);
  assert.equal(seen.filter((m) => m.method === "thread/start").length, threadsBefore, "no new conversation");
  const reopenCreate = readFileSync(log, "utf8").trim().split("\n").map(s => JSON.parse(s)).findLast(a => a[2] === "session.create");
  const reopenSpec = JSON.parse(reopenCreate[3]);
  assert.equal(reopenSpec.label, afterExit.session);
  assert.deepEqual(harnessArgv(reopenSpec.initial_windows[0].layout.block.options.command), ["codex", "resume", exitThread]);
  const relaunched = JSON.parse(readFileSync(exitState, "utf8"));
  assert.equal(relaunched.project_lead.block, afterMissing.orchestrator);
  assert.equal(relaunched.predecessors[afterMissing.orchestrator], afterExit.orchestrator);
  assert.equal(relaunched.transcripts[afterMissing.orchestrator].session_id, exitThread);
  assert.equal(relaunched.transcripts[afterExit.orchestrator], undefined);
  assert.equal(JSON.parse((await invoke()).stdout).name, afterMissing.name);
  // Even if every Rex session stops, the recorded histories still reserve their names.
  replaceSessions([ordinary]);
  requireLogin = true;
  const signIn = await promisify(execFile)(process.execPath,
    [fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url)), "-e", made.name, "project-lead", "--host", "local", "--json"],
    { env }).then(() => assert.fail("expected Codex sign-in action"), error => JSON.parse(error.stderr));
  assert.equal(signIn.code, "harness_sign_in");
  assert.match(signIn.message, /codex login/);
  assert.equal(sessionList().length, 1);
  requireLogin = false;
  // Replacement failures from here on: a closed effort's lead is never reopened.
  writeFileSync(exitState, JSON.stringify({ ...JSON.parse(readFileSync(exitState, "utf8")), closed: "2026-01-01" }));
  refuseThread = true;
  await assert.rejects(invoke(), /project lead was not created/);
  assert.equal(sessionList().length, 1);
  refuseThread = false;
  writeFileSync(join(dir, "fail-create"), "");
  await assert.rejects(invoke(), /fixture create failed/);
  assert.deepEqual(seen.find((m) => m.method === "turn/interrupt")!.params, { threadId: thread, turnId: "first" });
  assert.equal(JSON.parse(readFileSync(db, "utf8")).length, 1);
  rmSync(join(dir, "fail-create"));

  // Kill only this disposable fixture CLI after the daemon receives its turn and before it can reply.
  const crashed = invoke(fromOldLead);
  crashOnBootstrap = () => crashed.child.kill("SIGKILL");
  await assert.rejects(crashed, (e: { signal?: string }) => e.signal === "SIGKILL");
  const afterCrash = seen.length;
  assert.equal(sessionList().length, 1, "the interrupted bootstrap has no Rex block yet");
  writeFileSync(join(dir, "exit-on-start"), "");
  await assert.rejects(invoke(fromOldLead), /codex exited while starting.*Orchestrator in Rex session/);
  const retryMethods = seen.slice(afterCrash).map(m => m.method);
  assert.ok(retryMethods.indexOf("turn/interrupt") >= 0 && retryMethods.indexOf("turn/interrupt") < retryMethods.indexOf("thread/start"),
    "retry reconciles the exact crashed bootstrap before starting the replacement");
  const failedCount = sessionList().length;
  await assert.rejects(invoke(fromOldLead), /codex exited while starting/);
  assert.equal(sessionList().length, failedCount);
  rmSync(join(dir, "exit-on-start"));
  const choose = async (...args: string[]) => JSON.parse((await promisify(execFile)(process.execPath,
    [fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url)), ...args, "--json"], { env })).stdout);
  const alternate = await choose("-e", made.name, "project-lead", "--host", "local", "--agent", "claude");
  assert.equal(JSON.parse(readFileSync(alternate.path, "utf8")).agent_cmd, "claude");
  assert.equal(sessionList().length, failedCount + 1);
  assert.deepEqual(await choose("project-lead", "--repo", tree, "--agent", "codex"), alternate);
  rmSync(config);
  writeFileSync(db, "[]");
  const [added, repeated] = (await Promise.all([invoke(fromCheckout(tree)), invoke(fromCheckout(repo))]))
    .map(({ stdout }) => JSON.parse(stdout));
  assert.deepEqual(added, repeated);
  const addCalls = readFileSync(log, "utf8").trim().split("\n").map(s => JSON.parse(s));
  const addCommand: string[] = JSON.parse(addCalls.findLast(args => args[2] === "session.create")[3]).initial_windows[0].layout.block.options.command;
  const addHarness = harnessArgv(addCommand);
  assert.equal(addHarness[addHarness.indexOf("--plugin-dir") + 1], realpathSync(fileURLToPath(new URL("../../../../", import.meta.url))));
  assert.ok(addCommand.includes(added.name), "the supervisor binds the launch effort to its actual Rex block");
  assert.equal(added.orchestrator, "block:lead");
  assert.notEqual(added.name, made.name);
  assert.deepEqual(JSON.parse(readFileSync(added.path, "utf8")).project, { host: "local", root: repo });
  assert.equal(JSON.parse(readFileSync(db, "utf8")).length, 1);
});

test("a project's Team Lead takes its harness from settings, not the effort that asked, and a failed start is re-resolved (EFT-298)", async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-lead-agent-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, "repo"), db = join(dir, "sessions.json"), log = join(dir, "calls");
  mkdirSync(repo); mkdirSync(join(dir, "efforts"));
  execFileSync("git", ["-C", repo, "init", "-q"]);
  // A sibling effort of the project, started with a raw command as its orchestrator.
  writeFileSync(join(dir, "efforts/qa-a.json"), JSON.stringify({ session: "qa-a", orchestrator: "Orchestrator", agent_cmd: "bash",
    project: { host: "local", root: repo } }));
  writeFileSync(db, JSON.stringify([{ label: "qa-a", session_id: "session:qa-a", block_id: "block:qa-a" }]));
  writeFileSync(join(dir, "claude"), "#!/bin/sh\n" + `echo '{"loggedIn":true}'`, { mode: 0o700 });
  writeFileSync(join(dir, "rex"), `#!${process.execPath}
    const fs=require('node:fs'), a=process.argv.slice(2), db=${JSON.stringify(db)};
    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a)+'\\n');
    const sessions=JSON.parse(fs.readFileSync(db)); let out={};
    if(a[0]==='session' && a[1]==='list') out={sessions};
    else if(a[0]==='session' && a[1]==='inspect') out={windows:[{window_id:'window:orchestrator',label:'Orchestrator'}]};
    else if(a[0]==='window') out={window_id:'window:board'};
    else if(a[0]==='api' && a[2]==='session.create') {
      const spec=JSON.parse(a[3]), id='lead'+sessions.length;
      const failed=fs.existsSync(${JSON.stringify(join(dir, "exit-on-start"))});
      sessions.push({label:spec.label,session_id:'session:'+id,block_id:'block:'+id,status:failed?'exited':'idle'});
      fs.writeFileSync(db,JSON.stringify(sessions));
      out={session_id:'session:'+id,initial_windows:[{block_ids:['block:'+id]}]};
    } else if(a[0]==='do' && a[1]==='-s') {
      const session=sessions.find(s=>s.session_id===a[2]);
      out={blocks:[{block:{creator_name:'com.superlogical.terminal',block_id:session.block_id,label:'Orchestrator'},
        status:{records:[{app:'claude',state:session.status||'idle'}]}, process:{foreground:{cwd:${JSON.stringify(repo)}}}}],view:{windows:[]}};
    }
    console.log(JSON.stringify(out));`, { mode: 0o700 });
  const env = { ...process.env, HOME: dir, PATH: dir + ":/usr/bin:/bin", REX_EFFORT_HOME: dir, REX_EFFORT_STATE: join(dir, "state"), REX_BLOCK: "", REX_SESSION: "" };
  const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const run = async (...args: string[]) => JSON.parse((await promisify(execFile)(process.execPath, [cli, ...args, "--json"], { env })).stdout);
  const created = () => readFileSync(log, "utf8").trim().split("\n").map(s => JSON.parse(s)).filter(a => a[2] === "session.create");
  const launched = (spec: string[]) => harnessArgv(JSON.parse(spec[3]!).initial_windows[0].layout.block.options.command)[0];

  // Before any lead exists, the app asks from the sibling which harness the project's lead will use.
  assert.deepEqual(await run("-e", "qa-a", "project-lead", "--provider"), { agent: "claude", existing: false });
  // A lead whose start failed with a raw command, as one made from the sibling's agent_cmd did before this fix.
  writeFileSync(join(dir, "exit-on-start"), "");
  const launch = new URL("./launch.ts", import.meta.url).href, core = new URL("./core.ts", import.meta.url).href;
  const failed = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", `import {loadConfig} from ${JSON.stringify(core)};
    import {openProjectLead} from ${JSON.stringify(launch)}; await openProjectLead(loadConfig("qa-a"), "local", undefined, "bash");`], { env })
    .then(() => assert.fail("expected the bash lead to exit"), error => error.stderr as string);
  assert.match(failed, /bash exited while starting the team lead/);
  rmSync(join(dir, "exit-on-start"));
  // Retry, opened from the sibling with no harness chosen, re-resolves from settings instead of replaying the failure.
  const lead = await run("-e", "qa-a", "project-lead", "--host", "local");
  assert.equal(JSON.parse(readFileSync(lead.path, "utf8")).agent_cmd, "claude");
  assert.equal(created().length, 2);
  assert.equal(launched(created()[1]), "claude");
  assert.deepEqual(await run("-e", "qa-a", "project-lead", "--provider"), { agent: "claude", existing: true });
  assert.deepEqual(await run("-e", "qa-a", "project-lead", "--host", "local"), lead);
  assert.equal(created().length, 2);
  assert.equal(JSON.parse(readFileSync(join(dir, "efforts/qa-a.json"), "utf8")).agent_cmd, "bash");
});

test("Add Project reports the selected missing or signed-out harness before creating a Rex session", async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-lead-setup-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, "project"), log = join(dir, "rex.log");
  mkdirSync(repo);
  writeFileSync(join(dir, "rex"), `#!/bin/sh
echo "$*" >> "${log}"
if [ "$1" = session ] && [ "$2" = list ]; then echo '{"sessions":[]}'; else exit 1; fi
`, { mode: 0o700 });
  const env = { ...process.env, HOME: dir, PATH: dir + ":/usr/bin:/bin", REX_EFFORT_HOME: dir,
    REX_EFFORT_STATE: join(dir, "state"), REX_SESSION: "", REX_BLOCK: "" };
  const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const open = () => promisify(execFile)(process.execPath, [cli, "project-lead", "--repo", repo, "--json"], { env });
  const failure = () => open().then(() => assert.fail("expected a recovery action"), error => JSON.parse(error.stderr));
  writeFileSync(join(dir, "burst.json"), JSON.stringify({ profiles: { backend: { agent: "codex" } } }));
  const missingCodex = await failure();
  assert.equal(missingCodex.code, "harness_missing");
  assert.equal(missingCodex.agent, "codex");
  assert.equal(missingCodex.installAgent, "codex");
  for (const cmd of ["custom-wrapper", join(dir, "codex"), "claude"]) {
    writeFileSync(join(dir, "burst.json"), JSON.stringify({
      profiles: { backend: { agent: "codex" } }, agents: { codex: { kind: "codex", cmd } },
    }));
    const custom = await failure();
    assert.equal(custom.code, "harness_missing");
    assert.equal(custom.agent, "codex");
    assert.equal(custom.installAgent, undefined);
  }
  const override = promisify(execFile)(process.execPath, [cli, "project-lead", "--repo", repo, "--agent", "claude", "--json"], { env });
  await assert.rejects(override, (err: { stderr: string }) => JSON.parse(err.stderr).agent === "claude");
  writeFileSync(join(dir, "burst.json"), "{}");
  const missing = await failure();
  assert.equal(missing.code, "harness_missing");
  assert.equal(missing.agent, "claude");
  assert.equal(missing.installAgent, "claude");
  writeFileSync(join(dir, "claude"), "#!/bin/sh\n" + `echo '{"loggedIn":false}'; exit 1`, { mode: 0o700 });
  const signIn = await failure();
  assert.equal(signIn.code, "harness_sign_in");
  assert.match(signIn.message, /claude auth login/);
  assert.doesNotMatch(readFileSync(log, "utf8"), /session.create/);
  assert.equal(existsSync(join(dir, "efforts")), false);
  rmSync(join(dir, "rex"));
  assert.equal((await failure()).code, "rex_missing");
});

test("folder inspection works before Rex and a changed owner cannot launch or adopt a sibling", async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-owner-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir,"repo"), child = join(repo,"subdir");
  mkdirSync(child, { recursive: true });
  const env = { ...process.env, HOME: dir, PATH: "/usr/bin:/bin", REX_EFFORT_HOME: join(dir,"config"),
    REX_EFFORT_STATE: join(dir,"states"), REX_BLOCK: "", REX_SESSION: "" };
  const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const run = (...args: string[]) => promisify(execFile)(process.execPath, [cli,"project-lead","--repo", child,"--json",...args], { env });
  const before = JSON.parse((await run("--inspect")).stdout);
  assert.deepEqual(before, { key: JSON.stringify(["local",child]), name: "subdir", host: "local", root: child, selected: child, known: null });
  execFileSync("git", ["-C",repo,"init","-q"]);
  const after = JSON.parse((await run("--inspect")).stdout);
  assert.equal(after.root, repo);
  assert.equal(after.selected, child);
  await assert.rejects(run("--project-key=" + before.key), (e: {stderr: string}) => JSON.parse(e.stderr).code === "folder_unavailable");
  assert.equal(existsSync(join(env.REX_EFFORT_HOME,"efforts")), false);
});

test("a plain Rex session owns no project: inspect and provider answer not found, not an engine fault (EFT-276)", async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-plain-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, HOME: dir, PATH: "/usr/bin:/bin", REX_EFFORT_HOME: join(dir, "config"),
    REX_EFFORT_STATE: join(dir, "states"), REX_BLOCK: "", REX_SESSION: "" };
  const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  for (const flag of ["--inspect", "--provider"]) {
    const run = promisify(execFile)(process.execPath, [cli, "-e", "Effort App", "project-lead", flag, "--json"], { env });
    // The gateway reads this wording as "not found" (packages/gateway/src/notFound.ts).
    await assert.rejects(run, (e: { stderr: string }) => /\bno configured effort named Effort App\b/.test(e.stderr));
  }
  assert.equal(existsSync(join(env.REX_EFFORT_HOME, "efforts")), false);
});

test("a repo burst runs its setup outside the burst lock, then checks its name and holds again before it saves", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "rex-effort-burst-race-")));
  const sid = "session:race",
    bid = "block:" + randomUUID(),
    repo = join(dir, "repo"),
    state = join(dir, "state.json");
  const server = createServer((peer) => peer.once("data", () => peer.end('{"running":true}\n')));
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(address(bid, true), resolve));
  try {
    const env = { ...process.env, PATH: dir + ":/usr/bin:/bin", HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir };
    execFileSync("git", ["init", "-q", repo]);
    mkdirSync(join(repo, "tracked"));
    writeFileSync(join(repo, "tracked", "file.txt"), "base\n");
    execFileSync("git", ["-C", repo, "add", "tracked/file.txt"]);
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "base"]);
    mkdirSync(join(dir, "efforts"));
    mkdirSync(join(dir, "trees"));
    symlinkSync(join(dir, "trees"), join(dir, "tree-alias"));
    writeFileSync(join(dir, "efforts", "race.json"), JSON.stringify({
      session: sid, state, project: { host: "local", root: repo },
      burst: { worktrees: join(dir, "trees"), checkout_policy: { pinned: [join(dir, "tree-alias", "repo-reserved", "tracked")] },
        agents: { fixture: { cmd: "fake-harness", kind: "opencode" } },
        profiles: { fixture: { agent: "fixture" } }, default: "fixture" },
    }));
    // The setup fails while another burst could not take the lock, and, once, makes a block named Late appear.
    // In Fourth's checkout, Other claims db:z meanwhile.
    // It writes into the worktree, so a refused burst has more than an empty worktree to remove.
    writeFileSync(join(dir, "setup.sh"), `touch ${JSON.stringify(join(dir, "late"))}; echo installed > setup.out
      perl -e 'open(F,"<",$ARGV[0]) or exit 0; flock(F,6) or exit 7' ${JSON.stringify(state + ".burst.lock")} || exit
      case "$PWD" in
        *repo-reserved) test -d tracked || exit
          perl -e 'open(F,"<",$ARGV[0]) or exit 8; flock(F,6) and exit 8' ${JSON.stringify(join(dir, "pinned.lock"))} || exit;;
        *) perl -e 'open(F,"<",$ARGV[0]) or exit 0; flock(F,6) or exit 8' ${JSON.stringify(join(dir, "pinned.lock"))} || exit;;
      esac
      case "$PWD" in *repo-fourth) ${JSON.stringify(process.execPath)} -e 'const fs = require("node:fs"), s = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        s.holds["block:other"] = [...s.holds["block:other"], "db:z"]; fs.writeFileSync(process.argv[1], JSON.stringify(s))' ${JSON.stringify(state)};;
        *repo-fork) touch ${JSON.stringify(join(dir, "fork-ready"))}
          while [ ! -e ${JSON.stringify(join(dir, "fork-release"))} ]; do sleep .05; done;; esac`);
    // Rex: block Other is live, and it claims db:x while Third's window is being made.
    writeFileSync(join(dir, "rex"), `#!${process.execPath}
      const fs = require("node:fs"), a = process.argv.slice(2), D = ${JSON.stringify(dir)};
      const block = (id, label) => ({ block: { creator_name: "com.superlogical.terminal", block_id: id, label }, process: { foreground: { cwd: D } } });
      let r = {};
      if (a[0] === "do") r = { blocks: [block("block:other", "Other"), ...(fs.existsSync(D + "/late") ? [block("block:late", "Late")] : [])], view: { windows: [] } };
      else if (a[0] === "window") {
        if (a[2] === "Third") {
          const s = JSON.parse(fs.readFileSync(${JSON.stringify(state)}, "utf8"));
          s.holds["block:other"] = ["db:x"];
          fs.writeFileSync(${JSON.stringify(state)}, JSON.stringify(s));
        }
        r = { block_ids: [${JSON.stringify(bid)}] };
      } else if (a.includes("process")) r = { foreground: { name: "fake-harness" } };
      else if (a.includes("format")) r = { content: "" };
      fs.appendFileSync(D + "/calls", JSON.stringify(a) + "\\n");
      console.log(JSON.stringify(r));`, { mode: 0o700 });
    const program = `import {existsSync, readFileSync, writeFileSync} from "node:fs";
      import {setTimeout as delay} from "node:timers/promises";
      import {launchCommand} from ${JSON.stringify(new URL("./launch.ts", import.meta.url).href)};
      import {loadConfig} from ${JSON.stringify(new URL("./core.ts", import.meta.url).href)};
      import {projectConfigUpdate} from ${JSON.stringify(new URL("./projectConfig.ts", import.meta.url).href)};
      projectConfigUpdate(loadConfig("race"), {"bootstrap.setup": ${JSON.stringify("sh " + join(dir, "setup.sh"))}});
      const burst = (name, flags = {repo: ${JSON.stringify(repo)}}) => launchCommand("burst", {prompt: "Do it", name, ...flags}, loadConfig("race"), true).then(() => "ok", (e) => e.message);
      const outcomes = [await burst("Late"), await burst("Reserved-neighbor"), await burst("Third", {repo: ${JSON.stringify(repo)}, holds: "db:x"}),
        await burst("Fourth", {repo: ${JSON.stringify(repo)}, holds: "db:z"})];
      const beforeFork = JSON.parse(readFileSync(${JSON.stringify(state)}, "utf8"));
      outcomes.push(await burst("Reserved"));
      const reserved = JSON.parse(readFileSync(${JSON.stringify(state)}, "utf8")).spawned[${JSON.stringify(bid)}];
      const fork = burst("Fork", {fork: ${JSON.stringify(repo)}});
      try {
        for (let i = 0; i < 100 && !existsSync(${JSON.stringify(join(dir, "fork-ready"))}); i++) await delay(50);
        if (!existsSync(${JSON.stringify(join(dir, "fork-ready"))})) throw Error("Fork setup never started");
        outcomes.push(await burst("Competing", {dir: ${JSON.stringify(join(dir, "trees", "repo-fork"))}}));
      } finally {
        writeFileSync(${JSON.stringify(join(dir, "fork-release"))}, "");
      }
      outcomes.push(await fork);
      console.log(JSON.stringify({outcomes, beforeFork, reserved}));`;
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", program], { env });
    const {outcomes: [late, first, third, fourth, reservedOutcome, competing, fork], beforeFork: st, reserved} = JSON.parse(stdout.trim().split("\n").at(-1)!);
    // A block of the same name started while Late's setup ran: Late is refused and its worktree removed.
    assert.match(late, /a block named Late already exists/);
    assert.equal(existsSync(join(dir, "trees", "repo-late")), false);
    assert.equal(first, "ok");
    assert.equal(st.spawned[bid].bootstrap.passed, true, "a worktree with a similar name kept its setup independent");
    assert.match(readFileSync(st.spawned[bid].brief, "utf8"), /checkout setup `sh .*setup\.sh` ran here and passed/, "the brief says what the bootstrap did");
    // Other claimed db:x while Third was starting: Third is refused rather than holding it as well.
    assert.match(third, /already held: db:x \(held by Other\)/);
    assert.equal(existsSync(join(dir, "trees", "repo-third")), false);
    const calls = readFileSync(join(dir, "calls"), "utf8");
    assert.ok(calls.includes(JSON.stringify(["block", "close", "-s", sid, bid])));
    // Other claimed db:z while Fourth's setup ran: Fourth is refused before its agent starts.
    assert.match(fourth, /--holds: already held: db:z \(held by Other\)/);
    assert.ok(!calls.includes('"window","new","Fourth"'), "no agent started for Fourth");
    assert.equal(existsSync(join(dir, "trees", "repo-fourth")), false);
    assert.equal(reservedOutcome, "ok");
    assert.equal(reserved.bootstrap.passed, true, "setup kept the lock when a configured pin resolved inside the future worktree");
    assert.match(competing, /Another launch is preparing/);
    assert.ok(!calls.includes('"window","new","Competing"'), "no agent started while the fork was being prepared");
    assert.equal(fork, "ok");
    assert.deepEqual(JSON.parse(readFileSync(state, "utf8")).holds, { "block:other": ["db:x", "db:z"] });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("burst flags from every workstream meet in one launch: a bad area makes no worktree, manual policy takes --in as the choice, the part is recorded", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "rex-effort-flags-")));
  const sid = "session:fixture",
    bid = "block:" + randomUUID(),
    config = join(dir, "effort.json"),
    repo = join(dir, "repo"),
    side = join(dir, "side");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
  const commit = (cwd: string) => git(cwd, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "--allow-empty", "-qm", "c");
  const server = createServer((peer) => peer.once("data", () => peer.end('{"running":true}\n')));
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(address(bid, true), resolve));
  try {
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "trunk");
    commit(repo);
    git(repo, "worktree", "add", "-qb", "feat", side);
    const settings = (mode: string) =>
      writeFileSync(
        config,
        JSON.stringify({
          session: sid,
          state: join(dir, "state.json"),
          burst: {
            worktrees: join(dir, "trees"),
            agents: { fixture: { cmd: "fake-harness", kind: "opencode" } },
            profiles: { fixture: { agent: "fixture" } },
            default: "fixture",
            checkout_policy: { mode },
          },
        }),
      );
    writeFileSync(
      join(dir, "rex"),
      `#!${process.execPath}
      const args=process.argv.slice(2);
      let result={};
      if(args[0]==="do") result={blocks:[],view:{windows:[]}};
      else if(args[0]==="window") result={block_ids:[${JSON.stringify(bid)}]};
      else if(args.includes("process")) result={foreground:{name:"fake-harness"}};
      console.log(JSON.stringify(result));`,
      { mode: 0o700 },
    );
    const launch = new URL("./launch.ts", import.meta.url).href,
      core = new URL("./core.ts", import.meta.url).href;
    const burst = (a: Bag) =>
      promisify(execFile)(
        process.execPath,
        ["--input-type=module", "-e", `import {launchCommand} from ${JSON.stringify(launch)}; import {loadConfig} from ${JSON.stringify(core)}; await launchCommand("burst",${JSON.stringify({ prompt: "Do the task", name: "tester", ...a })},loadConfig(${JSON.stringify(config)}),true);`],
        { env: { ...process.env, PATH: dir + ":/usr/bin:/bin", REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, REX_BLOCK: "" }, cwd: repo },
      );
    settings("automatic");
    // --owns is read before the worktree is made: a bad area leaves no worktree and no branch behind.
    await assert.rejects(burst({ repo: side, owns: ["../elsewhere"] }), /an area stays inside the checkout/);
    assert.equal(existsSync(join(dir, "trees")) ? readdirSync(join(dir, "trees")).length : 0, 0);
    assert.equal(git(repo, "branch", "--list", "tester"), "");
    // Two ways to name the checkout, from two workstreams' flags.
    await assert.rejects(burst({ in: side, repo: side }), /give one of --in, --dir or --repo/);
    await assert.rejects(burst({ fork: true, in: side }), /give --fork, or --in, not both/);
    settings("manual");
    await assert.rejects(burst({}), /Checkout policy manual refuses this burst: it names no checkout/);
    // --in with a part is the explicit choice manual asks for; the block is the writer of its area there.
    await burst({ in: side, as: "writer", owns: ["src/api", "docs/"] });
    const st = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")),
      sp = st.spawned[bid];
    assert.deepEqual([sp.dir, sp.checkout_role, sp.owns], [side, "writer", ["src/api", "docs"]]);
    assert.deepEqual(st.checkout_policy[side][bid], { name: "tester", role: "writer", owns: ["src/api", "docs"] });
    assert.equal(sp.base_commit, undefined, "it made no worktree");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});


test("burst --replace, --brief -, a read-only done and the send guard act where the commands run", async () => {
  // The fixture daemon also needs a Unix socket path short enough for macOS.
  const dir = realpathSync(mkdtempSync("/tmp/rex-effort-replace-"));
  const sid = "session:fixture",
    old = "block:" + randomUUID(),
    next = "block:" + randomUUID(),
    repo = join(dir, "repo"),
    config = join(dir, "effort.json"),
    statePath = join(dir, "state.json"),
    log = join(dir, "rex-calls"),
    brief = join(dir, "briefs", "A.md"),
    report = join(dir, "reports", "A.md");
  const env = { ...process.env, HOME: dir, CODEX_HOME: join(dir, "codex"), PATH: dir + ":/usr/bin:/bin", REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, REX_SESSION: "" };
  const daemon = createServer();
  const server = createServer((peer) => peer.once("data", () => peer.end('{"running":true}\n')));
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(address(next, true), resolve));
  try {
    for (const d of [join(repo, "scratch"), join(dir, "briefs"), join(dir, "reports")]) mkdirSync(d, { recursive: true });
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdio: "pipe" });
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "start");
    writeFileSync(join(repo, "scratch", "old.md"), "there before the block\n");
    const { readonlyBaseline } = await import("./blockControl.ts");
    const baseline = readonlyBaseline(repo);
    writeFileSync(brief, "# Fix login\n\nDo it.\n\n---\n## rex-effort conventions (added by burst)\nfooter\n");
    writeFileSync(report, "first report line\n");
    writeFileSync(
      config,
      JSON.stringify({
        session: sid,
        state: statePath,
        burst: {
          agents: { fixture: { cmd: "fake-harness", kind: "opencode" } },
          profiles: { fixture: { agent: "fixture", place: "dir", readonly: true } },
          default: "fixture",
        },
      }),
    );
    writeFileSync(
      statePath,
      JSON.stringify({
        spawned: {
          [old]: { name: "A", dir: repo, brief, report, profile: "fixture", readonly: baseline },
          "block:e": { name: "E", dir, profile: "fixture" },
        },
        holds: { [old]: ["db:x"] },
      }),
    );
    const row = (id: string, label: string, cwd: string) => ({
      block: { creator_name: "com.superlogical.terminal", block_id: id, label },
      status: { records: [{ app: "claude", state: "idle" }] },
      process: { foreground: { cwd, name: "fake-harness" } },
    });
    writeFileSync(join(dir, "snapshot.json"), JSON.stringify({ blocks: [row(old, "A", repo), row("block:e", "E", dir)], view: { windows: [] } }));
    writeFileSync(
      join(dir, "rex"),
      `#!${process.execPath}
      const fs=require("node:fs"),args=process.argv.slice(2);
      fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+"\\n");
      if(args[0]==="do"){
        // snapshot-next.json: what Rex lists from the next read on (a block that goes between two reads).
        const now=${JSON.stringify(join(dir, "snapshot.json"))},out=fs.readFileSync(now);
        if(fs.existsSync(now.replace(".json","-next.json"))) fs.renameSync(now.replace(".json","-next.json"),now);
        return process.stdout.write(out);
      }
      if(args.includes("--format=vt")) return console.log(args.includes("block:e") ? "❯ half a sentence" : "");
      for(const [verb,flag] of [["window","no-window"],["block","no-close"]])
        if(args[0]===verb&&args[1]!=="capture"&&fs.existsSync(${JSON.stringify(dir)}+"/"+flag)){console.error(flag);process.exit(1)}
      let result={};
      if(args[0]==="window") result={block_ids:[${JSON.stringify(next)}]};
      else if(args[0]==="session") result={sessions:[]};
      else if(args.includes("process")) result={foreground:{name:"fake-harness"}};
      else if(args.includes("format")) result={content:""};
      console.log(JSON.stringify(result));`,
    );
    chmodSync(join(dir, "rex"), 0o700);
    const url = (f: string) => JSON.stringify(new URL(f, import.meta.url).href);
    const invoke = (body: string, block = "") => {
      const run = promisify(execFile)(
        process.execPath,
        ["--input-type=module", "-e", `import {loadConfig} from ${url("./core.ts")}; const cfg=loadConfig(${JSON.stringify(config)}); ${body}`],
        { env: { ...env, REX_BLOCK: block } },
      );
      run.child.stdin!.end(); // an empty stdin, as a failed producer leaves it
      return run;
    };
    const burst = (a: Bag, block = "") =>
      invoke(`import {launchCommand} from ${url("./launch.ts")}; await launchCommand("burst",${JSON.stringify(a)},cfg,true);`, block);
    const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n").map((l) => JSON.parse(l) as string[]) : []);
    const closed = () => calls().filter((c) => c[1] === "close").length;
    const state = () => JSON.parse(readFileSync(statePath, "utf8"));

    // --brief - with nothing on stdin starts nothing.
    await assert.rejects(burst({ brief: "-", name: "N", dir }), /--brief -: nothing on stdin/);

    // A read-only block's done sees a new file in a folder that was untracked before it started.
    writeFileSync(join(repo, "scratch", "mine.md"), "written by the read-only block\n");
    const done = `import {signal} from ${url("./localCommands.ts")}; console.log(signal(cfg,"done","rep"));`;
    await assert.rejects(invoke(done, old), /A is read-only[\s\S]*scratch\/mine\.md/);
    rmSync(join(repo, "scratch", "mine.md"));
    assert.match((await invoke(done, old)).stdout, /done recorded for A/);

    // send refuses a prompt that holds unsent text.
    await assert.rejects(
      invoke(`import {blockCommand} from ${url("./localCommands.ts")}; await blockCommand("send",cfg,{name:"E",text:"hi"});`),
      /E has unsent text/,
    );

    // A block that replaces itself would close the block this command runs in, before any successor exists.
    await assert.rejects(burst({ replace: "A", prompt: "carry on" }, old), /A can't replace itself/);
    assert.equal(closed(), 0);

    // A name already taken fails before the old block is retired.
    await assert.rejects(burst({ replace: "A", name: "E", prompt: "carry on" }), /a block named E already exists/);
    assert.equal(closed(), 0);
    assert.equal(state().archived?.[old], undefined);

    // Another replace of A, under another name, got there first: A is gone once this one has the burst lock.
    const listed = readFileSync(join(dir, "snapshot.json"), "utf8");
    writeFileSync(join(dir, "snapshot-next.json"), JSON.stringify({ blocks: [row("block:e", "E", dir)], view: { windows: [] } }));
    await assert.rejects(burst({ replace: "A", name: "B", prompt: "carry on" }), /A is already gone: another burst --replace/);
    assert.equal(closed(), 0);
    assert.equal(state().archived?.[old], undefined);
    writeFileSync(join(dir, "snapshot.json"), listed);

    // The old block could not be closed (another replace of it won): nothing was retired here, so no reopen advice.
    // The successor holds what A held, which E holds too here; only --holds "" gets it as far as closing A.
    const taken = state();
    taken.holds["block:e"] = ["db:x"];
    writeFileSync(statePath, JSON.stringify(taken));
    await assert.rejects(burst({ replace: "A", prompt: "carry on" }), /--holds: already held: db:x \(held by E\)/);
    writeFileSync(join(dir, "no-close"), "");
    await assert.rejects(burst(parse("burst", ["--replace", "A", "--holds", "", "carry on"])), (e: Error) => /no-close/.test(e.message) && !/reopen/.test(e.message));
    rmSync(join(dir, "no-close"));
    assert.equal(state().archived?.[old], undefined);
    delete taken.holds["block:e"];
    writeFileSync(statePath, JSON.stringify(taken));

    // A successor that fails to start: the advice names the retired block's id, which reopen always resolves.
    writeFileSync(join(dir, "no-window"), "");
    await assert.rejects(burst({ replace: "A", prompt: "carry on" }), (e: Error) => e.message.includes("rex-effort reopen " + old + " "));
    assert.equal(closed(), 2);
    rmSync(join(dir, "no-window"));

    // Retirement frees the old holds even when starting its successor failed. Model reopening the
    // old block and claiming them again before the independent successful replacement below.
    assert.equal(state().holds[old], undefined);
    const reopened = state();
    reopened.holds[old] = ["db:x"];
    delete reopened.archived[old];
    writeFileSync(statePath, JSON.stringify(reopened));
    // The successor: retires the old block, keeps its holds, records a read-only baseline, and is pointed at the report.
    await burst({ replace: "A", prompt: "carry on" });
    assert.equal(closed(), 3);
    const st = state(),
      sp = st.spawned[next];
    assert.equal(sp.replaces, old);
    assert.deepEqual(st.holds[next], ["db:x"]);
    assert.deepEqual(sp.readonly, { dirty: ["scratch/old.md"] });
    const text = readFileSync(sp.brief, "utf8");
    assert.match(text, /Do it\./);
    assert.ok(text.includes(report), "names the report");
    assert.ok(!text.includes("first report line"), "does not copy the report");

    // A move keeps the old checkout and associates the continuation with the same agent.
    Object.assign(reopened.spawned[old], {
      agent: "codex",
      model: "gpt-move-fixture",
      model_source: "override",
      level: "high",
      skills_extra: ["inherited"],
      skills_without: ["profile-omit"],
    });
    writeFileSync(statePath, JSON.stringify(reopened));
    const target = join(dir, "target");
    git("worktree", "add", "-qb", "target", target);
    for (const skill of ["profile-keep", "profile-omit", "inherited", "override"]) {
      const path = join(target, ".agents", "skills", skill);
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, "SKILL.md"), "# " + skill);
    }
    const settings = JSON.parse(readFileSync(config, "utf8"));
    settings.burst.profiles.fixture.skills = ["profile-keep", "profile-omit"];
    writeFileSync(config, JSON.stringify(settings));
    const sourceObserver = row("block:source", "Source", repo);
    const destinationObserver = row("block:destination", "Destination", target);
    writeFileSync(join(dir, "snapshot.json"), JSON.stringify({
      blocks: [row(old, "A", repo), sourceObserver, destinationObserver], view: { windows: [] },
    }));
    await assert.rejects(burst({ replace: "A", move_to: repo, prompt: "carry on" }), /already works in/);
    assert.equal(closed(), 3);
    const thread = randomUUID();
    const turns: { closed: number; archived: boolean; recorded: boolean; guarded: boolean }[] = [];
    const startedWith: { model: string; level: string }[] = [];
    const socketDir = join(env.CODEX_HOME, "app-server-control");
    mkdirSync(socketDir, { recursive: true, mode: 0o700 });
    daemon.on("connection", (peer) => {
      let http = true, buf: Buffer = Buffer.alloc(0);
      peer.on("data", (data: Buffer) => {
        buf = Buffer.concat([buf, data]);
        if (http) {
          const end = buf.indexOf("\r\n\r\n");
          if (end < 0) return;
          buf = buf.subarray(end + 4);
          http = false;
          peer.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
        }
        const { frames, rest } = unframe(buf);
        buf = rest;
        for (const [op, payload] of frames) {
          if (op !== 1) continue;
          const m = JSON.parse(payload.toString());
          if (m.id === undefined) continue;
          // The first turn waits until the guard can tell its edits are this block's (EFT-99).
          if (m.method === "turn/start") {
            const guard = guardOf(target);
            turns.push({
              closed: closed(),
              archived: !!state().archived?.[old],
              recorded: state().transcripts?.[next]?.session_id === m.params.threadId,
              guarded: !!(guard && readRegistry(guard)?.members[next]),
            });
          }
          if (m.method === "thread/start") startedWith.push({ model: m.params.model, level: m.params.config?.model_reasoning_effort });
          const result = m.method === "thread/start" ? { thread: { id: thread, path: join(dir, "rollout.jsonl") } } : {};
          const reply = Buffer.from(JSON.stringify({ id: m.id, result }));
          const head = reply.length < 126 ? Buffer.from([0x81, reply.length]) : Buffer.from([0x81, 126, reply.length >> 8, reply.length & 255]);
          peer.write(Buffer.concat([head, reply]));
        }
      });
    });
    await new Promise<void>((resolve, reject) =>
      daemon.once("error", reject).listen(join(socketDir, "app-server-control.sock"), resolve),
    );
    const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
    const move = (...args: string[]) => promisify(execFile)(process.execPath,
      [cli, "-e", config, "burst", "--replace", "A", "--move-to", target, "--as", "helper", ...args],
      { env: { ...env, REX_BLOCK: "" } },
    );
    const check = async (...args: string[]) => JSON.parse((await move(...args, "--check")).stdout);
    const skills = (preview: Bag) => preview.skills.map((s: Bag) => s.name);
    const inherited = await check();
    assert.deepEqual(skills(inherited), ["profile-keep", "inherited"]);
    assert.deepEqual([inherited.model, inherited.model_source], ["gpt-move-fixture", "override"]);
    const explicit = await check("--skill=override", "--without-skill=profile-keep", "--model=gpt-explicit-fixture", "--effort-level=medium");
    assert.deepEqual(skills(explicit), ["profile-omit", "override"]);
    assert.deepEqual([explicit.model, explicit.model_source], ["gpt-explicit-fixture", "override"]);
    await assert.rejects(move("--skill=missing-move-skill", "--", "carry on"), /skill 'missing-move-skill': no SKILL.md/);
    assert.equal(closed(), 3);
    assert.deepEqual(turns, []);
    await move("--", "carry on");
    assert.deepEqual(turns, [{ closed: 4, archived: true, recorded: true, guarded: true }],
      "retirement, the successor's transcript and its place in the checkout guard all come before its first Codex turn");
    assert.deepEqual(startedWith, [{ model: "gpt-move-fixture", level: "high" }]);
    const moved = state();
    assert.equal(moved.predecessors[next], old);
    assert.equal(moved.spawned[next].dir, target);
    assert.equal(moved.spawned[next].moved_from, repo);
    assert.equal(moved.transcripts[next].session_id, thread);
    assert.deepEqual(
      [moved.spawned[next].model, moved.spawned[next].model_source, moved.spawned[next].level],
      ["gpt-move-fixture", "override", "high"],
      "the next continuation can inherit the overrides from the current block",
    );
    assert.deepEqual(moved.spawned[next].skills.map((s: Bag) => s.name), ["profile-keep", "inherited"]);
    assert.deepEqual(moved.spawned[next].skills_extra, ["inherited"]);
    assert.deepEqual(moved.spawned[next].skills_without, ["profile-omit"]);
    assert.equal(moved.holds[next], undefined);
    assert.equal(readFileSync(join(repo, "scratch", "old.md"), "utf8"), "there before the block\n");
    assert.match(readFileSync(moved.spawned[next].brief, "utf8"), /Work already on disk or committed stays in/);
    for (const id of ["block:source", "block:destination"])
      assert.ok(calls().some((c) => c[0] === "send" && c.includes(id) && c.some((arg) => arg.includes("A moved from"))), id);
  } finally {
    if (daemon.listening) await new Promise<void>((resolve) => daemon.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("burst --repo of a worktree records the main checkout it really started from, and the real path it made", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rex-effort-burst-"));
  const bid = "block:" + randomUUID(),
    config = join(dir, "effort.json"),
    fake = join(dir, "rex"),
    main = join(dir, "app"),
    wt = join(dir, "wt-a");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  const server = createServer((peer) => peer.once("data", () => peer.end('{"running":true}\n')));
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(address(bid, true), resolve));
  try {
    mkdirSync(main);
    git(main, "init", "-q", "-b", "main");
    git(main, "commit", "-q", "--allow-empty", "-m", "one");
    git(main, "worktree", "add", "-q", "-b", "a", wt);
    git(wt, "commit", "-q", "--allow-empty", "-m", "two");
    // The worktrees folder is reached through a symlink; git lists the worktree by its real path.
    mkdirSync(join(dir, "real"));
    symlinkSync(join(dir, "real"), join(dir, "link"));
    writeFileSync(
      config,
      JSON.stringify({
        session: "session:fixture",
        state: join(dir, "state.json"),
        orchestrators: ["Lead"],
        burst: {
          worktrees: join(dir, "link"),
          agents: { fixture: { cmd: "fake-harness", kind: "opencode" } },
          profiles: { fixture: { agent: "fixture" } },
          default: "fixture",
        },
      }),
    );
    writeFileSync(
      fake,
      `#!${process.execPath}
      const args=process.argv.slice(2);
      let result={};
      if(args[0]==="do") result={blocks:[{block:{creator_name:"com.superlogical.terminal",block_id:"block:lead",label:"Lead"},status:{records:[{app:"codex"}]},process:{foreground:{cwd:${JSON.stringify(wt)}}}}],view:{windows:[]}};
      else if(args[0]==="window") result={block_ids:[${JSON.stringify(bid)}]};
      else if(args.includes("process")) result={foreground:{name:"fake-harness"}};
      console.log(JSON.stringify(result));`,
    );
    chmodSync(fake, 0o700);
    const launch = new URL("./launch.ts", import.meta.url).href,
      core = new URL("./core.ts", import.meta.url).href;
    // base "HEAD" is what the command line passes when no --base is given.
    const gitDir = execFileSync("/bin/sh", ["-c", "dirname \"$(command -v git)\""], { encoding: "utf8" }).trim();
    const burst = async (args: Record<string, unknown>) => {
      const program = `import {launchCommand} from ${JSON.stringify(launch)}; import {loadConfig} from ${JSON.stringify(core)}; await launchCommand("burst",${JSON.stringify({ prompt: "fork it", holds: "", ...args })},loadConfig(${JSON.stringify(config)}),true);`;
      await promisify(execFile)(process.execPath, ["--input-type=module", "-e", program], {
        env: { ...process.env, PATH: dir + ":" + gitDir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir },
      });
      return JSON.parse(readFileSync(join(dir, "state.json"), "utf8")).spawned[bid];
    };
    const sp = await burst({ name: "b", repo: wt, base: "HEAD" });
    // What the record says it came from is where its commit came from.
    assert.equal(sp.base_commit, git(main, "rev-parse", "HEAD"));
    assert.notEqual(sp.base_commit, git(wt, "rev-parse", "HEAD"));
    assert.deepEqual([sp.base, sp.parent_checkout], ["main", realpathSync(main)]);
    assert.equal(git(sp.dir, "rev-parse", "HEAD"), sp.base_commit);
    // The path git lists the worktree by, so the checkout finds the burst that made it.
    assert.equal(sp.dir, join(realpathSync(dir), "real", "app-b"));
    assert.match(git(main, "worktree", "list", "--porcelain"), new RegExp("^worktree " + sp.dir + "$", "m"));
    // Placed by the orchestrator, which sits in wt-a: its HEAD is a fork of wt-a; a named base is not.
    const fork = await burst({ name: "c", from_orchestrator: true, base: "HEAD" });
    assert.deepEqual([fork.base, fork.base_commit, fork.parent_checkout], ["a", git(wt, "rev-parse", "HEAD"), realpathSync(wt)]);
    const named = await burst({ name: "d", from_orchestrator: true, base: "main" });
    assert.deepEqual([named.base, named.base_commit, named.parent_checkout], ["main", git(main, "rev-parse", "HEAD"), realpathSync(main)]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});


test("the conventions' {pr} line is the PR rules, and goes when there is no PR to open", () => {
  const file = "- You are `{name}`.\n- {pr}\n- Never merge a PR.";
  assert.equal(conventions(file, "Open `{name}` with `rex-effort pr`.", { name: "A" }),
    "- You are `A`.\n- Open `A` with `rex-effort pr`.\n- Never merge a PR.");
  assert.equal(conventions(file, "", { name: "A" }), "- You are `A`.\n- Never merge a PR.");
  assert.equal(conventions("- {name}\n- {pr}", "", { name: "A" }), "- A");
  // A conventions file of the user's own without the placeholder is left as it is.
  assert.equal(conventions("- You are {name}.", "", { name: "A" }), "- You are A.");
});

for (const off of [false, true]) {
  test(`new effort ${off ? "leaves its session expanded when collapse_in_rex is false" : "collapses its new session in each connected Rex app"}`, () => {
    const dir = mkdtempSync(join(tmpdir(), "rex-effort-collapse-"));
    try {
      const log = join(dir, "calls"), fake = join(dir, "rex");
      if (off) writeFileSync(join(dir, "burst.json"), JSON.stringify({ collapse_in_rex: false }));
      writeFileSync(fake, `#!${process.execPath}
        const args=process.argv.slice(2);
        require("node:fs").appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+"\\n");
        let out={};
        if(args[0]==="session") out={sessions:[]};
        else if(args[0]==="client") out={clients:[{client_id:"client:app",info:{kind:"app"},connection_state:"connected"},{client_id:"client:cli",info:{kind:"cli"},connection_state:"connected"}]};
        else if(args[2]==="session.create") out={session_id:"session:new",initial_windows:[{window_id:"window:w",block_ids:["block:lead"],revision:1}]};
        console.log(JSON.stringify(out));`);
      chmodSync(fake, 0o700);
      const program = `import {launchCommand} from ${JSON.stringify(new URL("./launch.ts", import.meta.url).href)};
        await launchCommand("new", {name:"Fixture Effort",repo:${JSON.stringify(dir)},agent:"opencode"}, {});`;
      execFileSync(process.execPath, ["--input-type=module", "-e", program], {
        env: { PATH: dir, HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir },
      });
      const calls = readFileSync(log, "utf8").trim().split("\n").map((s) => JSON.parse(s) as string[]);
      const collapses = calls.filter((args) => args.includes("session.collapse"));
      assert.deepEqual(collapses, off ? [] : [["-C", "client:app", "do", "session.collapse", "session_id=session:new", "--timeout", "5s"]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
