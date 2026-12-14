import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DIRECT_ENGINE_ENV } from "../../../../engine/node/src/shared/engineProtocol.ts";
import { serveLink } from "../../../../engine/node/src/node/engineClient.ts";

const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));

async function waitFor(ready: () => boolean, description: string) {
  for (let i = 0; i < 150; i++) {
    if (ready()) return;
    await delay(25);
  }
  throw Error("Timed out waiting for " + description);
}

test("checkout commands share the live host's holds, writer policy and edit evidence with the standalone CLI", { timeout: 35_000 }, async (t) => {
  const dir = realpathSync(mkdtempSync("/tmp/effort-checkout-"));
  const socket = join(dir, "serve.sock");
  const state = join(dir, "state.json");
  const calls = join(dir, "rex-calls.jsonl");
  const pauseWriter = join(dir, "pause-guard");
  const paused = join(dir, "guard-paused");
  const release = join(dir, "release-guard");
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: dir + ":" + process.env.PATH };
  const alpha = "block:alpha", beta = "block:beta", solo = "block:solo";
  const shared = join(dir, "shared"), isolated = join(dir, "isolated"), other = join(dir, "other");
  const effort = "Fixture";
  const git = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8", env }).trim();
  mkdirSync(join(dir, "efforts"));
  for (const repo of [shared, other]) execFileSync("git", ["init", "-qb", "main", repo], { env });
  execFileSync("git", ["-C", shared, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
    "commit", "--allow-empty", "-qm", "fixture"], { env });
  execFileSync("git", ["-C", shared, "worktree", "add", "-qb", "solo", isolated], { env });
  mkdirSync(join(shared, "src"));
  mkdirSync(join(shared, "docs"));
  symlinkSync(other, join(shared, "src", "escape"));
  writeFileSync(join(isolated, "solo.txt"), "isolated\n");
  writeFileSync(join(dir, "efforts", "Fixture.json"), JSON.stringify({
    session: effort, state, interval: 60, auto_detach: false, notify_orchestrator: false, nudge_max: 0,
  }));
  const blocks = {
    [alpha]: { name: "Alpha", dir: shared, checkout_role: "writer", owns: ["src"] },
    [beta]: { name: "Beta", dir: shared, checkout_role: "writer", owns: ["docs"] },
    [solo]: { name: "Solo", dir: isolated, checkout_role: "writer" },
  };
  writeFileSync(state, JSON.stringify({ spawned: blocks, transcripts: { [alpha]: { session_id: "codex-conversation" } } }));
  writeFileSync(join(dir, "rex"), `#!${process.execPath}
    const fs = require("node:fs");
    const args = process.argv.slice(2);
    const sid = "session:fixture";
    const sessions = { sessions: [{ session_id: sid, label: "Fixture" }] };
    const snap = { sid, view: { windows: [] }, blocks: Object.entries(${JSON.stringify(blocks)}).map(([id, v]) => ({
      block: { block_id: id, creator_name: "com.superlogical.terminal", label: "fixture/" + v.name, placement: "detached" },
      status: { records: [{ app: "opencode", state: "idle" }] },
      process: { foreground: { cwd: v.dir, name: "fixture-harness" } },
    })) };
    if (args.includes("--all")) {
      const { fifo } = JSON.parse(args.at(-1));
      require("node:readline").createInterface({ input: fs.createReadStream(fifo) }).on("line", line => {
        const q = JSON.parse(line);
        console.log(JSON.stringify({ id: q.id, result: q.method === "session.list" ? sessions : snap }));
      });
    } else if (args[0] === "do") {
      fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.ppid) + "\\n");
      const request = JSON.parse(args.at(-1));
      console.log(JSON.stringify(request.block ? { ...snap, here: sid } : snap));
    } else if (args[0] === "session") console.log(JSON.stringify(sessions));
    else console.log("{}");
  `, { mode: 0o700 });
  const daemon = spawn(process.execPath, [cli, "serve", "--daemon"], { env, cwd: dir, stdio: ["ignore", "ignore", "pipe"] });
  const exit = once(daemon, "exit");
  let log = "";
  daemon.stderr?.on("data", (chunk) => { log += chunk.toString(); });
  const client = serveLink({ start: () => createConnection(socket), engine: "typescript", onEvent() {}, onState() {} });
  t.after(async () => {
    writeFileSync(release, "");
    client.stop();
    daemon.kill("SIGTERM");
    await exit;
    rmSync(dir, { recursive: true, force: true });
  });
  for (let i = 0; !existsSync(socket) && i < 150; i++) {
    assert.equal(daemon.exitCode, null, log);
    await delay(25);
  }
  assert.ok(existsSync(socket), log);
  client.start();
  for (let i = 0; !client.up() && i < 150; i++) await delay(25);
  assert.ok(client.up(), log);
  const params = { effort };
  const run = (args: string[], direct = false, input?: string, block = alpha) => {
    const result = spawnSync(process.execPath, [cli, ...(args[0] === "touched" ? [] : ["-e", effort]), ...args], {
      env: { ...env, REX_BLOCK: block, REX_SESSION: "session:fixture", [DIRECT_ENGINE_ENV]: direct ? "1" : "0" },
      input, cwd: shared, encoding: "utf8", timeout: 9000,
    });
    assert.ifError(result.error);
    return { stdout: result.stdout, stderr: result.stderr, status: result.status, signal: result.signal };
  };
  assert.deepEqual(run(["hold", "db:fixture"]), { stdout: "Alpha holds db:fixture\n", stderr: "", status: 0, signal: null });
  assert.ok(readFileSync(calls, "utf8").trim().split("\n").map(Number).includes(daemon.pid!), "the ordinary CLI hold used the host");
  const conflict = run(["hold", "Beta", "db:fixture"]);
  assert.equal(conflict.status, 1);
  assert.match(conflict.stderr, /already held: db:fixture \(held by Alpha\)/);
  assert.deepEqual(conflict, run(["hold", "Beta", "db:fixture"], true));
  assert.deepEqual(run(["holds"]), run(["holds"], true));
  assert.deepEqual(await client.requestEngine("checkout.holds", params), [{ block: "Alpha", items: ["db:fixture"] }]);
  assert.equal(run(["release"], true).stdout, "Alpha holds nothing declared\n");
  assert.deepEqual(await client.requestEngine("checkout.hold", { ...params, items: ["db:fixture"], forBlock: "Beta" }),
    { block: "Beta", items: ["db:fixture"] });
  assert.equal(run(["release", "--for=Beta"]).stdout, "Beta holds nothing declared\n");
  const competing = await Promise.allSettled(["Alpha", "Beta"].map(forBlock =>
    client.requestEngine("checkout.hold", { ...params, items: ["db:race"], forBlock })));
  assert.equal(competing.filter(outcome => outcome.status === "fulfilled").length, 1);
  assert.match(competing.find(outcome => outcome.status === "rejected")?.reason.message, /already held: db:race/);

  const writerArgs = ["writer", "src", "Alpha", "--owns=src"];
  const writer = run(writerArgs);
  assert.equal(writer.stdout, `Alpha writes src in ${shared}. Tell the blocks whose part changed.\n`);
  assert.deepEqual(writer, run(writerArgs, true));
  const before = JSON.parse(readFileSync(state, "utf8")).checkout_policy;
  assert.deepEqual(run(["writer", other, "Alpha"]), run(["writer", other, "Alpha"], true));
  await assert.rejects(client.requestEngine("checkout.writer", { ...params, checkout: other, path: other, name: "Alpha" }), /works in.*not/);
  await assert.rejects(client.requestEngine("checkout.writer", {
    ...params, checkout: "escape", path: join(shared, "src", "escape"), name: "Alpha",
  }), /works in.*not/);
  await assert.rejects(client.requestEngine("checkout.writer", { ...params, checkout: "src", path: "src", name: "Alpha" }),
    /Invalid engine operation parameters/);
  assert.deepEqual(JSON.parse(readFileSync(state, "utf8")).checkout_policy, before);
  rmSync(join(shared, "src", "escape"));
  assert.deepEqual(await client.requestEngine("checkout.touched", {
    files: [join(other, "unregistered")], block: alpha, tool: "try-outside", check: true, failed: false,
  }), { status: "use-local" });
  const reservation = {
    files: [join(shared, "src", "failed.txt")], session: "codex-conversation", block: beta, tool: "failed-edit",
  };
  const completed = { status: "done", output: "", warnings: [] };
  assert.deepEqual(await client.requestEngine("checkout.touched", { ...reservation, check: true, failed: false }), completed);
  assert.equal(Object.values<{ block: string }>(JSON.parse(readFileSync(state, "utf8")).editClaims)[0]?.block, alpha);
  assert.deepEqual(await client.requestEngine("checkout.touched", { ...reservation, check: false, failed: true }), completed);
  assert.deepEqual(JSON.parse(readFileSync(state, "utf8")).editClaims, {});

  const hook = (file: string, event: string) => JSON.stringify({
    cwd: shared, session_id: "codex-conversation", tool_use_id: "edit-1",
    tool_name: "apply_patch", tool_input: { command: "*** Update File: " + file }, hook_event_name: event,
  });
  const denied = run(["touched", "--check"], false, hook("docs/no.txt", "PreToolUse"), beta);
  assert.equal(denied.status, 0);
  assert.equal(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision, "deny");
  assert.deepEqual(denied, run(["touched", "--check"], true, hook("docs/no.txt", "PreToolUse"), beta));
  const beforeEdit = hook("src/edit.txt", "PreToolUse");
  const silent = { stdout: "", stderr: "", status: 0, signal: null };
  assert.deepEqual(run(["touched", "--check"], false, beforeEdit, beta), silent);
  assert.deepEqual(run(["touched", "--check"], false, "{bad json", beta), silent);
  writeFileSync(join(shared, "src", "edit.txt"), "shared\n");
  assert.deepEqual(run(["touched"], false, hook("src/edit.txt", "PostToolUse"), beta), silent);
  const rows = await client.requestEngine("checkout.changed", { ...params, block: "Alpha" });
  assert.deepEqual(rows.rows, [{ path: "src/edit.txt", how: ["edit", "area"], committed: false }]);
  assert.deepEqual((await client.requestEngine("checkout.changed", { ...params, block: "Solo" })).rows,
    [{ path: "solo.txt", how: ["checkout"], committed: false }]);
  for (const args of [["changed"], ["changed", "Solo", "--json"], ["checkouts"], ["checkouts", "--json"]])
    assert.deepEqual(run(args), run(args, true), args.join(" "));
  const checkouts = await client.requestEngine("checkout.list", params);
  assert.deepEqual(checkouts.find(c => c.path === shared)?.areas, { Alpha: ["src"], Beta: ["docs"] });
  assert.deepEqual(checkouts.find(c => c.path === isolated)?.blocks, [solo]);

  writeFileSync(join(dir, "git"), `#!${process.execPath}
    const fs = require("node:fs");
    const args = process.argv.slice(2);
    const git = () => process.exit(require("node:child_process").spawnSync(${JSON.stringify(git)}, args, { stdio: "inherit" }).status ?? 1);
    if (args.includes("--show-current") && fs.existsSync(${JSON.stringify(pauseWriter)})) {
      try { fs.writeFileSync(${JSON.stringify(paused)}, "", { flag: "wx" }); }
      catch (error) { if (error.code === "EEXIST") git(); throw error; }
      const next = () => fs.existsSync(${JSON.stringify(release)}) ? git() : setTimeout(next, 15);
      next();
    } else git();
  `, { mode: 0o700 });
  writeFileSync(pauseWriter, "");
  const writePolicy = (area: string) => client.requestEngine("checkout.writer", {
    ...params, checkout: shared, path: shared, name: "Alpha", owns: [area],
  });
  const old = writePolicy("src/old");
  await waitFor(() => existsSync(paused), "the first writer paused publishing its guard");
  const latest = writePolicy("src/latest");
  const policy = () => JSON.parse(readFileSync(state, "utf8")).checkout_policy[shared];
  await waitFor(() => policy()[alpha].owns[0] === "src/latest", "the second writer to commit state while the first publishes");
  await Promise.race([latest, delay(1000)]);
  writeFileSync(release, "");
  await Promise.all([old, latest]);
  const guard = execFileSync(git, ["-C", shared, "config", "--worktree", "--get", "core.hooksPath"], { env, encoding: "utf8" }).trim();
  assert.deepEqual(JSON.parse(readFileSync(join(guard, "policy.json"), "utf8")).members, policy());
});

test("lost or invalid dispatched hook replies deny the edit without replay or harness failure", { timeout: 15_000 }, async (t) => {
  const dir = mkdtempSync("/tmp/effort-hook-disconnect-");
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: process.env.PATH, REX_BLOCK: "block:alpha" };
  const lost = Symbol();
  let result: unknown = lost;
  let dispatched = 0;
  const server = createServer(peer => {
    peer.write('{"version":1,"engine":"typescript","link":"down"}\n');
    createInterface({ input: peer }).on("line", line => {
      const request = JSON.parse(line);
      if (request.op === "ping") {
        peer.write(JSON.stringify({ id: request.id, result: {
          runtime: "typescript", protocol: { version: 1, operations: ["checkout.touched"] },
        } }) + "\n");
      } else {
        assert.equal(request.op, "checkout.touched");
        dispatched++;
        if (result === lost) peer.destroy();
        else peer.write(JSON.stringify({ version: 1, id: request.id, result }) + "\n");
      }
    });
  });
  server.listen(join(dir, "serve.sock"));
  await once(server, "listening");
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  async function hook(check: boolean) {
    const child = spawn(process.execPath, [cli, "touched", ...(check ? ["--check"] : [])], {
      env, cwd: dir, stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk.toString(); });
    child.stderr.on("data", chunk => { stderr += chunk.toString(); });
    const exit = once(child, "close");
    child.stdin.end(JSON.stringify({ cwd: dir, tool_input: { file_path: "fixture" } }));
    assert.deepEqual(await exit, [0, null]);
    assert.equal(stderr, "");
    return stdout;
  }
  const denial = {
    hookEventName: "PreToolUse", permissionDecision: "deny",
    permissionDecisionReason: "Effort could not confirm this checkout's edit guard. Wait for the host to reconnect, then retry the edit.",
  };
  assert.deepEqual(JSON.parse(await hook(true)).hookSpecificOutput, denial);
  writeFileSync(join(dir, "burst.json"), "{invalid");
  assert.deepEqual(JSON.parse(await hook(true)).hookSpecificOutput, denial);
  assert.equal(await hook(false), "");
  for (const invalid of [null, { status: "done", output: "not JSON", warnings: [] },
    { status: "done", output: "", warnings: 42 }, { status: "use-local", unexpected: true }]) {
    result = invalid;
    assert.deepEqual(JSON.parse(await hook(true)).hookSpecificOutput, denial);
  }
  result = { status: "use-local" };
  assert.equal(await hook(true), "");
  result = { status: "done", output: "", warnings: [] };
  assert.equal(await hook(true), "");
  assert.equal(dispatched, 9);
});
