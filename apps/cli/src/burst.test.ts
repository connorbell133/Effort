import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

test("approved CLI preflight, queue and uncertain launch share the public engine client", async t => {
  const dir = mkdtempSync("/tmp/effort-cli-preflight-");
  const observed: Array<{ op: string; params: Record<string, unknown> }> = [];
  const preview = { agent: "codex", model: "example", kind: "codex", model_source: "profile", skills: [], unavailable: [], discoverable: [] };
  const socket = createServer(peer => {
    const send = (body: object) => peer.write(JSON.stringify(body) + "\n");
    send({ version: 1, engine: "typescript", link: "up" });
    createInterface({ input: peer }).on("line", line => {
      const { op, id, params } = JSON.parse(line);
      if (op === "ping") {
        send({ id, result: { runtime: "typescript", protocol: { version: 1, operations: ["caller.resolve", "burst.check", "burst.create"] } } });
        return;
      }
      observed.push({ op, params });
      if (op === "burst.create") {
        if (params.task === "Late rejection")
          return send({ version: 1, id, error: "Rejected after dispatch", code: "unsupported_operation" });
        if (params.task === "Wrong request" || params.task === "Unknown phase")
          return send({ version: 1, id, result: { effort: params.effort,
            requestId: params.task === "Wrong request" ? "different-request" : params.requestId,
            phase: params.task === "Unknown phase" ? "other" : "started", name: "Example",
            label: "Example block", block: "block:example" } });
        if (params.task === "Lose the reply") return peer.destroy();
        if (params.task === "Empty receipt") return send({ version: 1, id, result: null });
        send({ version: 1, id, result: { phase: "queued", effort: params.effort, requestId: params.requestId,
          name: "Queued", queueId: "queue-1", after: params.after, afterName: "Prior" } });
        return;
      }
      send({ version: 1, id, result: op === "caller.resolve" ? { effort: "Fixture" } : preview });
    });
  });
  socket.listen(join(dir, "serve.sock"));
  await once(socket, "listening");
  t.after(async () => {
    await new Promise<void>(resolve => socket.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  const cli = fileURLToPath(new URL("../../../bin/rex-effort", import.meta.url));
  const env = {
    HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: "/usr/bin:/bin",
    GITHUB_ACTIONS: "true", SSH_AUTH_SOCK: join(dir, "ssh-agent.sock"), GIT_PAGER: "cat",
  };
  const run = (...args: string[]) => promisify(execFile)(process.execPath,
    [cli, "-e", "Fixture", "burst", "--approved", ...args], { env, cwd: dir, timeout: 12_000 });
  const { stdout } = await run("--check", "--from-orchestrator", "--dir", dir);
  assert.deepEqual(JSON.parse(stdout), preview);
  assert.deepEqual(observed.slice(), [
    { op: "caller.resolve", params: { effort: "Fixture" } },
    { op: "burst.check", params: { effort: "Fixture", dir, skills: [], without: [] } },
  ]);
  const queued = await run("Queue it", "--after", "Prior");
  assert.equal(queued.stdout, "queued Queued after Prior: it starts in its checkout once rex-effort accept Prior\n");
  assert.equal(queued.stderr, "");
  await assert.rejects(run("Lose the reply", "--from-orchestrator", "--dir", dir),
    (error: Error & { code: number; stdout: string; stderr: string }) => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, "");
      assert.match(error.stderr, /Burst request [\da-f-]{36}/);
      return true;
    });
  await assert.rejects(run("Empty receipt", "--from-orchestrator", "--dir", dir),
    (error: Error & { code: number; stdout: string; stderr: string }) => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, "");
      assert.match(error.stderr, /Burst request [\da-f-]{36}/);
      return true;
    });
  for (const task of ["Late rejection", "Wrong request", "Unknown phase"]) {
    const start = observed.length;
    await assert.rejects(run(task, "--from-orchestrator", "--dir", dir),
      (error: Error & { code: number; stdout: string; stderr: string }) => {
        assert.equal(error.code, 1);
        assert.equal(error.stdout, "");
        const sent = observed.slice(start);
        assert.deepEqual(sent.map(row => row.op), ["caller.resolve", "burst.create"]);
        assert.ok(error.stderr.includes(String(sent[1].params.requestId)));
        return true;
      });
  }
  const launches = observed.filter(row => row.op === "burst.create").map(row => row.params);
  assert.deepEqual(launches.map(row => row.task), ["Queue it", "Lose the reply", "Empty receipt", "Late rejection", "Wrong request", "Unknown phase"]);
  assert.equal(launches[0].after, "Prior");
  assert.match(String(launches[0].requestId), /^[\da-f-]{36}$/);
  assert.notEqual(launches[0].requestId, launches[1].requestId);
  assert.deepEqual(observed.slice(0, 8).map(row => row.op), [
    "caller.resolve", "burst.check", "caller.resolve", "burst.create", "caller.resolve", "burst.create", "caller.resolve", "burst.create",
  ]);
});

test("approved rich preflights match the original CLI through a real owner in another directory", { timeout: 60_000 }, async t => {
  const dir = realpathSync(mkdtempSync("/tmp/effort-cli-rich-check-"));
  let daemon: ReturnType<typeof spawn> | undefined;
  let stopped: Promise<unknown> | undefined;
  let proxy: ReturnType<typeof createServer> | undefined;
  let supervisor: ReturnType<typeof createServer> | undefined;
  t.after(async () => {
    try {
      if (proxy?.listening) await new Promise<void>(done => proxy!.close(() => done()));
      if (supervisor?.listening) await new Promise<void>(done => supervisor!.close(() => done()));
      daemon?.kill("SIGTERM");
      await stopped;
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  const bin = join(dir, "bin"), repo = join(dir, "repo"), hostState = join(dir, "host");
  const skill = join(repo, ".agents", "skills", "preflight-skill");
  for (const path of [bin, hostState, join(dir, "efforts"), skill]) mkdirSync(path, { recursive: true });
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: bin + ":/usr/bin:/bin", EFFORT_BURST_FIXTURE: dir };
  const exec = promisify(execFile);
  const git = (...args: string[]) => exec("git", ["-C", repo, ...args], { env });
  await git("init", "-qb", "main");
  writeFileSync(join(skill, "SKILL.md"), "---\nname: preflight-skill\ndescription: fixture\n---\n");
  await git("add", ".");
  await git("-c", "user.name=Effort fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture");
  writeFileSync(join(dir, "efforts", "Baseline.json"), JSON.stringify({
    session: "Baseline", state: join(dir, "effort-state.json"), auto_detach: false, nudge_max: 0,
    burst: {
      worktrees: join(dir, "worktrees"),
      agents: { raw: { cmd: "fixture-harness", kind: "opencode" } },
      profiles: { fixture: { agent: "claude", skills: ["skip-skill"] } },
    },
  }));
  const startedBlock = "block:" + randomUUID();
  const scopedBlock = "block:" + randomUUID();
  writeFileSync(join(dir, "rex.json"), JSON.stringify({
    sid: "session:preflight", ids: { Started: startedBlock, Scoped: scopedBlock },
  }));
  writeFileSync(join(dir, "blocks.json"), "{}");
  writeFileSync(join(dir, "events.jsonl"), "");
  const rex = readFileSync(new URL("../../../engine/node/scripts/fixtures/smoke-rex.cjs", import.meta.url), "utf8")
    .replace("process.env.EFFORT_BURST_FIXTURE", JSON.stringify(dir));
  writeFileSync(join(bin, "rex"), "#!" + process.execPath + "\n" + rex, { mode: 0o700 });
  const engine = fileURLToPath(new URL("../../../bin/rex-effort-engine", import.meta.url));
  daemon = spawn(process.execPath, [engine, "serve", "--daemon"], {
    cwd: hostState, env: { ...env, REX_EFFORT_STATE: hostState }, stdio: "ignore",
  });
  stopped = once(daemon, "exit");
  const socketPath = join(hostState, "serve.sock");
  for (let i = 0; i < 200 && !existsSync(socketPath) && daemon.exitCode === null; i++) await delay(25);
  assert.ok(existsSync(socketPath), "fixture owner should start");

  const seen: Record<string, unknown>[] = [];
  proxy = createServer(cli => {
    const owner = createConnection(socketPath);
    cli.on("close", () => owner.destroy());
    cli.on("error", () => owner.destroy());
    owner.on("close", () => cli.destroy());
    owner.on("error", () => cli.destroy());
    const frames = createInterface({ input: cli });
    frames.on("line", line => seen.push(JSON.parse(line)));
    frames.on("error", (error: NodeJS.ErrnoException) => {
      // The CLI may end its side between a progress frame and the settled reply.
      if (error.code !== "EPIPE" && error.code !== "ECONNRESET") throw error;
    });
    cli.pipe(owner).pipe(cli);
  });
  proxy.listen(join(dir, "serve.sock"));
  await once(proxy, "listening");
  const cli = fileURLToPath(new URL("../../../bin/rex-effort", import.meta.url));
  const preview = (options: string[], direct: boolean, approved = true) => exec(process.execPath,
    [cli, "-e", "Baseline", "burst", "--check", ...(approved ? ["--approved"] : []), "--profile", "fixture", "--skill", "preflight-skill",
      "--without-skill", "skip-skill", ...options], { cwd: dir, env: direct ? { ...env, REX_EFFORT_DIRECT_BURST: "1" } : env, timeout: 12_000 });
  for (const [options, placement] of [
    [["--repo", "repo", "--base", "HEAD"], { repo, base: "HEAD" }],
    [["--dir", "repo", "--brief", "missing.md"], { dir: repo }],
    [["--in", "repo", "--brief", "-"], { dir: repo }],
  ] as const) {
    const expected = await preview([...options], true);
    const start = seen.length;
    const actual = await preview([...options], false);
    assert.equal(actual.stdout, expected.stdout);
    assert.equal(actual.stderr, expected.stderr);
    assert.deepEqual(seen.slice(start).filter(row => row.op !== "ping").map(({ op, params }) => [op, params]), [
      ["caller.resolve", { effort: "Baseline" }],
      ["burst.check", { effort: "Baseline", profile: "fixture", ...placement, skills: ["preflight-skill"], without: ["skip-skill"] }],
    ]);
    assert.deepEqual(JSON.parse(actual.stdout).skills.map(({ name }: { name: string }) => name), ["preflight-skill"]);
  }

  const start = seen.length;
  const unapproved = await preview(["--dir", "repo"], false, false);
  assert.equal(JSON.parse(unapproved.stdout).layout.approved, false);
  await assert.rejects(preview(["--in", "MissingBlock"], false), /--in MissingBlock: no folder or block of that name/);
  assert.deepEqual(seen.slice(start).filter(row => row.op !== "ping").map(row => row.op), [
    "burst.cli.resolve", "burst.cli.check", "burst.cli.resolve", "burst.cli.check",
  ]);
  assert.equal(unapproved.stdout, (await preview(["--dir", "repo"], true, false)).stdout);
  const launch = (options: string[], stdin: string, caller: NodeJS.ProcessEnv = { REX_BLOCK: "block:prior" }) => {
    const child = spawn(process.execPath, [cli, "-e", "Baseline", "burst", ...options], {
      cwd: dir, env: { ...env, ...caller }, stdio: ["pipe", "pipe", "pipe"],
    });
    child.stdin.end(stdin);
    let stdout = "", stderr = "";
    child.stdout.on("data", (bytes: Buffer) => { stdout += bytes.toString(); });
    child.stderr.on("data", (bytes: Buffer) => { stderr += bytes.toString(); });
    return once(child, "close").then(([code]) => ({ code, stdout, stderr }));
  };
  writeFileSync(join(dir, "blocks.json"), JSON.stringify({
    "block:prior": {
      block: { block_id: "block:prior", label: "Prior", creator_name: "com.superlogical.terminal" },
      status: { records: [{ app: "opencode", state: "working" }] },
      process: { foreground: { cwd: repo, name: "fixture-harness" } },
    },
  }));
  const { address } = await import("../../../engine/node/src/engine/supervisor.ts");
  supervisor = createServer(peer => peer.once("data", () => peer.end('{"running":true}\n')));
  supervisor.listen(address(startedBlock, true));
  await once(supervisor, "listening");
  const started = await launch(["Some work", "--brief", "-", "--name", "Started", "--repo", "repo", "--base", "HEAD",
    "--agent", "raw", "--until", "report", "--approved"], "# Brief\n\nOriginal stdin.\n");
  assert.equal(started.code, 0, started.stderr);
  assert.match(started.stdout, /Started block:/);
  const state = JSON.parse(readFileSync(join(dir, "effort-state.json"), "utf8"));
  assert.match(readFileSync(state.spawned[startedBlock].brief, "utf8"), /^# Brief\n\nOriginal stdin\.\n\nSome work/);
  const sent = seen.filter(row => row.op === "burst.cli.create");
  assert.equal(sent.length, 1);
  const params = sent[0]!.params as import("@effort/client-ts").EngineParams<"burst.cli.create">;
  assert.equal(params.block, "block:prior");
  assert.equal(params.cwd, dir);
  assert.equal(params.brief?.text, "# Brief\n\nOriginal stdin.\n");
  const { createClient } = await import("@effort/client-ts");
  const { socketTransport } = await import("@effort/client-ts/node");
  const peer = createClient({ connect: socketTransport(socketPath) });
  peer.start();
  try {
    for (let i = 0; i < 200 && !peer.ready("burst.cli.create"); i++) await delay(25);
    await assert.rejects(peer.requestEngine("burst.cli.create", { ...params, brief: { source: "stdin", text: "changed" } }),
      /already used for different burst settings/);
    assert.equal((await peer.requestEngine("operation.lookup", { effort: params.effort, requestId: params.requestId }))?.result.phase, "started");
  } finally { peer.stop(); }

  writeFileSync(join(dir, "queued.md"), "# Queued file\n");
  const queued = await launch(["--after", "Prior", "--brief", "queued.md", "--name", "Queued", "--agent", "raw"], "");
  assert.equal(queued.code, 0, queued.stderr);
  assert.equal(queued.stdout, "queued Queued after Prior: it starts in its checkout once rex-effort accept Prior\n");
  const queue = JSON.parse(readFileSync(join(dir, "effort-state.json"), "utf8")).queue;
  assert.equal(readFileSync(queue[0].args.brief, "utf8"), "# Queued file\n");

  const denied = await launch(["Denied launch", "--dir", "repo", "--agent", "raw"], "");
  assert.equal(denied.code, 1);
  assert.equal(denied.stdout, "");
  assert.match(denied.stderr, /protected|writer/i);
  const failed = await launch(["Failed launch", "--repo", "repo", "--base", "HEAD", "--agent", "raw", "--name", "Failed"], "");
  assert.equal(failed.code, 1);
  assert.equal(failed.stdout, "");
  assert.match(failed.stderr, /confirm|Unexpected fixture/);

  const customConfig = join(dir, "custom-config");
  const xdg = { XDG_CONFIG_HOME: customConfig };
  const scopedPreview = (agent: string, caller: NodeJS.ProcessEnv, skill = "caller-only") => exec(process.execPath,
    [cli, "-e", "Baseline", "burst", "--check", "--approved", "--agent", agent, "--dir", "repo", "--skill", skill],
    { cwd: dir, env: { ...env, ...caller }, timeout: 12_000 });
  const claudeSkill = join(dir, ".claude", "skills", "claude-shared");
  mkdirSync(claudeSkill, { recursive: true });
  writeFileSync(join(claudeSkill, "SKILL.md"), "---\nname: claude-shared\ndescription: fixture\n---\n");
  assert.deepEqual(JSON.parse((await scopedPreview("raw", {}, "claude-shared")).stdout).unavailable, []);

  const firstScopedRequest = seen.length;
  for (const [agent, components, caller] of [
    ["codex", [], { CODEX_HOME: customConfig }],
    ["claude", [], { CLAUDE_CONFIG_DIR: customConfig }],
    ["raw", ["opencode"], xdg],
  ] as const) {
    const callerSkill = join(customConfig, ...components, "skills", "caller-only");
    mkdirSync(callerSkill, { recursive: true });
    writeFileSync(join(callerSkill, "SKILL.md"), "---\nname: caller-only\ndescription: fixture\n---\n");
    const actual = await scopedPreview(agent, caller);
    assert.equal(JSON.parse(actual.stdout).skills[0].path, callerSkill);
  }
  await assert.rejects(scopedPreview("raw", { XDG_CONFIG_HOME: join(dir, "absent-config") }),
    /skill 'caller-only': no SKILL\.md/);
  const disabled = await scopedPreview("raw", { OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: "1" }, "claude-shared");
  assert.deepEqual(JSON.parse(disabled.stdout).unavailable, ["claude-shared"]);
  const gitConfig = join(dir, "caller.gitconfig");
  writeFileSync(gitConfig, "");
  assert.equal(JSON.parse((await scopedPreview("raw", { GIT_CONFIG_GLOBAL: gitConfig }, "preflight-skill")).stdout).skills[0].path, skill);

  const scopedSupervisor = createServer(peer => peer.once("data", () => peer.end('{"running":true}\n')));
  scopedSupervisor.listen(address(scopedBlock, true));
  t.after(() => new Promise<void>(done => scopedSupervisor.close(() => done())));
  await once(scopedSupervisor, "listening");
  const launchArgs = ["Scoped launch", "--repo", "repo", "--base", "HEAD", "--agent", "raw", "--name", "Scoped",
    "--skill", "caller-only", "--until", "report", "--approved"];
  const refused = await launch(launchArgs, "", { XDG_CONFIG_HOME: join(dir, "absent-config") });
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /skill 'caller-only': no SKILL\.md/);
  const scoped = await launch(launchArgs, "", xdg);
  assert.equal(scoped.code, 0, scoped.stderr);
  assert.match(scoped.stdout, /Scoped block:/);
  const scopedState = JSON.parse(readFileSync(join(dir, "effort-state.json"), "utf8"));
  assert.equal(scopedState.spawned[scopedBlock].skills[0].path, join(customConfig, "opencode", "skills", "caller-only"));
  assert.deepEqual(seen.slice(firstScopedRequest), []);

  const managedQueue = await launch(["Deferred launch", "--after", "Prior", "--name", "ManagedQueued", "--approved"], "", xdg);
  assert.equal(managedQueue.code, 0, managedQueue.stderr);
  assert.match(managedQueue.stdout, /^queued ManagedQueued after Prior:/);
  assert.deepEqual(seen.slice(firstScopedRequest).filter(row => row.op !== "ping").map(row => row.op), ["caller.resolve", "burst.create"]);

  const firstDirectRequest = seen.length;
  const directQueue = await launch(["Direct queue", "--after", "Prior", "--name", "DirectQueued", "--approved"], "",
    { ...xdg, REX_EFFORT_DIRECT_BURST: "1" });
  assert.equal(directQueue.code, 0, directQueue.stderr);
  assert.match(directQueue.stdout, /^queued DirectQueued after Prior:/);
  assert.deepEqual(seen.slice(firstDirectRequest), []);
});
