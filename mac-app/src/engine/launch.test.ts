import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { burstArgs, burstCheckArgs } from "../main/args.ts";
import { address } from "./supervisor.ts";
import type { Bag } from "./core.ts";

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
    const program = `import {launchCommand} from ${JSON.stringify(launch)}; import {loadConfig} from ${JSON.stringify(core)}; await launchCommand("burst",{prompt:${JSON.stringify(ticket)},dir:${JSON.stringify(dir)},holds:"port:8084"},loadConfig(${JSON.stringify(config)}),true);`;
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", program], {
      env: { ...process.env, PATH: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir },
    });
    assert.equal(stdout.trim(), "Other/" + ticket + " " + bid);
    const state = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")),
      sp = state.spawned[bid];
    assert.deepEqual(state.holds[bid], ["port:8084"]);
    assert.equal(sp.name, ticket);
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
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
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
  const cli = fileURLToPath(new URL("../../../bin/rex-effort", import.meta.url));
  const run = (args: string[], cwd = root) => execFileSync(process.execPath, [cli, ...args], { cwd, env, encoding: "utf8", stdio: "pipe" });
  const check = (req: Parameters<typeof burstCheckArgs>[1]) => JSON.parse(run(burstCheckArgs("target", req)));
  const launch = (profile: string) => run(burstArgs("target", { profile, name: "Tester", task: "Do the task" }));
  const checked = check({ profile: "tree" });
  assert.equal(checked.checkout, checkout);
  assert.equal(checked.skills[0].path, join(checkout, skill));
  const launchedAt = (dir: string) => (e: Error) => e.message.includes("launch directory " + dir + "\n");
  assert.throws(() => launch("tree"), launchedAt(join(trees, "repo-tester")));
  assert.throws(() => run(burstArgs("target", { profile: "read", repo: checkout, name: "Explicit", task: "task" })),
    /launch directory .*repo-explicit\nhas repo skill false/);
  assert.equal(check({ profile: "read" }).checkout, checkout);
  assert.throws(() => launch("read"), launchedAt(checkout));
  assert.equal(check({ profile: "folder" }).checkout, join(checkout, "relative-folder"));
  assert.equal(existsSync(join(checkout, "relative-folder")), false);
  assert.throws(() => launch("folder"), launchedAt(join(checkout, "relative-folder")));
  assert.equal(existsSync(join(checkout, "relative-folder")), true);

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
