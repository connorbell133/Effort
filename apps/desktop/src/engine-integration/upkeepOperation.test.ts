import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { UpkeepPreview, UpkeepResult } from "../../../../engine/node/src/shared/upkeep.ts";

const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
const execute = promisify(execFile);
const select = (preview: UpkeepPreview) => preview.resources.map(({ id, fingerprint }) => ({ id, fingerprint }));

for (const mode of ["engine", "engine without Rex events"]) {
  test(`confirmed upkeep revalidates files and Rex identities through the ${mode}`, { timeout: 100_000 }, async (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-upkeep-")));
    const repo = join(dir, "repo");
    const tree = (name: string) => join(dir, name);
    const state = join(dir, "state.json");
    const blocks = join(dir, "blocks.json");
    const inventory = join(dir, "inventory");
    const callerCredentials = join(dir, "caller-credentials");
    const env = {
      PATH: dir + ":/usr/bin:/bin", HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, SHELL: "/bin/sh",
    };
    const gitPath = execFileSync("/bin/sh", ["-c", "command -v git"], { env, encoding: "utf8" }).trim();
    const git = (...args: string[]) => execFileSync(gitPath, args, { env, encoding: "utf8" }).trim();
    const ref = (...args: string[]) => git("-C", repo, ...args);
    const port = await new Promise<number>(resolve => {
      const server = createServer().listen(0, "127.0.0.1", () => {
        const address = server.address();
        assert.ok(address && typeof address !== "string");
        server.close(() => resolve(address.port));
      });
    });
    let bridge: ReturnType<typeof spawn> | undefined;
    let daemon: ReturnType<typeof spawn> | undefined;
    let bridgeExit: Promise<unknown> | undefined;
    let daemonExit: Promise<unknown> | undefined;
    t.after(async () => {
      bridge?.kill("SIGTERM");
      await bridgeExit;
      daemon?.kill("SIGTERM");
      await daemonExit;
      rmSync(dir, { recursive: true, force: true });
    });

    mkdirSync(join(dir, "efforts"));
    git("init", "-qb", "main", repo);
    writeFileSync(join(repo, ".gitignore"), "cache/\n");
    writeFileSync(join(repo, "work.txt"), "committed");
    ref("add", "-A");
    ref("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "base");
    ref("remote", "add", "origin", "https://github.com/fixture/upkeep.git");
    const head = ref("rev-parse", "HEAD");
    const names = ["ignored path", "dirty", "locked", "untouched"];
    names.forEach((name, i) => ref("worktree", "add", "-qb", "topic-" + i, tree(name)));
    mkdirSync(join(tree("ignored path"), "cache"));
    writeFileSync(join(tree("ignored path"), "cache", "credentials"), "old");
    const lead = { id: "block:lead", name: "Lead", dir: repo };
    writeFileSync(blocks, JSON.stringify([lead]));
    writeFileSync(join(dir, "efforts", "Fixture.json"), JSON.stringify({
      session: "Fixture", state, orchestrator: "Lead", auto_detach: false, notify_orchestrator: false, nudge_max: 0, pr_poll_seconds: 0,
    }));
    writeFileSync(state, JSON.stringify({
      spawned: Object.fromEntries(names.map((name, i) => ["block:old" + i, { name, dir: tree(name) }])),
    }));
    writeFileSync(join(dir, "git"), `#!${process.execPath}
      const args = process.argv.slice(2);
      if (args.includes("fetch") || args.includes("pull")) process.exit(0);
      process.exit(require("node:child_process").spawnSync(${JSON.stringify(gitPath)}, args, { stdio: "inherit" }).status ?? 1);
    `, { mode: 0o700 });
    const prs = names.map((_, i) => ({
      number: i + 1, url: "https://github.com/fixture/upkeep/pull/" + (i + 1), title: "Topic " + i,
      headRefName: "topic-" + i, state: "MERGED", isDraft: false, closedAt: null, updatedAt: "2026-12-12T00:00:00Z",
      headRefOid: head, repository: { nameWithOwner: "fixture/upkeep" },
    }));
    writeFileSync(join(dir, "gh"), `#!${process.execPath}
      if (process.env.GH_TOKEN === "fixture-only") require("node:fs").writeFileSync(${JSON.stringify(callerCredentials)}, "");
      const open = process.argv.some(a => a.startsWith("query=") && a.includes("reviewDecision"));
      console.log(JSON.stringify([{ data: { search: { nodes: open ? [] : ${JSON.stringify(prs)} } } }]));
    `, { mode: 0o700 });
    writeFileSync(join(dir, "rex"), `#!${process.execPath}
      const fs = require("node:fs"), args = process.argv.slice(2), blocks = ${JSON.stringify(blocks)};
      const existing = () => fs.existsSync(blocks) ? JSON.parse(fs.readFileSync(blocks)) : [];
      const session = "session:fixture";
      const sessions = () => ({ sessions: fs.existsSync(blocks) ? [{ session_id: session, label: "Fixture" }] : [] });
      const snap = () => ({ sid: fs.existsSync(blocks) ? session : null, blocks: existing().map(b => ({
        block: { block_id: b.id, creator_name: "com.superlogical.terminal", label: b.name, placement: "detached" },
        status: { records: [{ app: "opencode", state: "idle" }] },
        process: { foreground: { cwd: b.dir, name: "fake-harness" } },
      })), view: { windows: [] } });
      if (args.includes("--all")) {
        if (${mode === "engine without Rex events"}) process.exit(1);
        const { fifo } = JSON.parse(args.at(-1));
        require("node:readline").createInterface({ input: fs.createReadStream(fifo) }).on("line", line => {
          const q = JSON.parse(line);
          console.log(JSON.stringify({ id: q.id, result: q.method === "session.list" ? sessions() : snap() }));
        });
      } else if (args[0] === "session" && args[1] === "list") {
        fs.appendFileSync(${JSON.stringify(inventory)}, String(process.ppid) + String.fromCharCode(10));
        console.log(JSON.stringify(sessions()));
      }
      else if (args[0] === "session" && args[1] === "kill") fs.unlinkSync(blocks);
      else if (args[0] === "block" && args[1] === "close")
        fs.writeFileSync(blocks, JSON.stringify(existing().filter(b => !args.includes(b.id))));
      else if (args[0] === "capture") console.log("Saved conversation");
      else if (args[0] === "do") console.log(JSON.stringify(snap()));
      else console.log("{}");
    `, { mode: 0o700 });

    daemon = spawn(process.execPath, [cli, "serve", "--daemon"], { env, cwd: dir, stdio: "ignore" });
    daemonExit = once(daemon, "exit");
    for (let tries = 0; !existsSync(join(dir, "serve.sock")); tries++) {
      assert.ok(tries < 200 && daemon.exitCode === null, "waiting for the owned engine socket");
      await delay(25);
    }
    bridge = spawn(process.execPath, [cli, "serve", "--http"], {
      env: { ...env, REX_EFFORT_HTTP_PORT: String(port) }, cwd: dir, stdio: ["ignore", "ignore", "pipe"],
    });
    bridgeExit = once(bridge, "exit");
    let stderr = "";
    bridge.stderr?.on("data", chunk => { stderr += chunk; });
    for (let tries = 0; !stderr.includes("Effort bridge on"); tries++) {
      assert.ok(tries < 200 && bridge.exitCode === null, stderr);
      await delay(25);
    }
    const url = `http://127.0.0.1:${port}/bridge/`;
    const call = async <T,>(method: string, args: unknown[], signal?: AbortSignal): Promise<T> => {
      const response = await fetch(url + method, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args), signal,
      });
      const value = await response.json();
      if (!response.ok) throw Error(value.error || "Bridge request failed");
      return value as T;
    };
    const ask = <T,>(method: string, ...args: unknown[]) => call<T>(method, args);

    // The HTTP listener can be ready before the gateway has received the engine greeting.
    const ownerReady = AbortSignal.timeout(5_000);
    for (;;) {
      try {
        await call("notes", ["Fixture"], ownerReady);
        break;
      } catch (error) {
        if (ownerReady.aborted) throw Error("The gateway did not connect to the upkeep fixture engine", { cause: error });
        if (!(error instanceof Error) || error.message !== "Engine unavailable") throw error;
        await delay(25);
      }
    }

    const run = (...args: string[]) => execute(process.execPath, [cli, "-e", "Fixture", ...args], {
      env: mode === "compatibility" ? { ...env, REX_EFFORT_DIRECT_ENGINE: "1" } : env, cwd: dir,
    });
    const cliLines = async (...args: string[]) => JSON.parse((await run(...args, "--json")).stdout);

    const preview = await ask<UpkeepPreview>("upkeepPreview", "Fixture", "sweep");
    const caller = Number(readFileSync(inventory, "utf8").trim().split("\n").at(-1));
    assert.equal(caller, daemon.pid, "the request ran in the owning engine even without Rex events");
    assert.deepEqual(await cliLines("sweep"), preview.lines);
    assert.deepEqual(await ask("sweep", "Fixture", true), preview.lines);
    const explicit = await execute(process.execPath, [cli, "-e", "Fixture", "sweep", "--json"], {
      env: { ...env, GH_TOKEN: "fixture-only" }, cwd: dir,
    });
    assert.deepEqual(JSON.parse(explicit.stdout), preview.lines);
    assert.ok(existsSync(callerCredentials), "local sweep uses the CLI's explicit GitHub authentication");
    for (const path of names.map(tree)) assert.ok(preview.resources.some(item => item.label === path), JSON.stringify(preview));
    assert.ok(preview.lines.some(line => line.includes("ignored files go with it")));

    writeFileSync(join(tree("ignored path"), "cache", "credentials"), "new");
    writeFileSync(join(tree("dirty"), "work.txt"), "uncommitted");
    ref("worktree", "lock", tree("locked"));
    await assert.rejects(ask("sweep", "Fixture", false), /confirm a new cleanup preview/);
    const applied = await ask<UpkeepResult>("upkeepApply", "Fixture", "sweep", select(preview));
    const status = (name: string) => applied.resources.find(result => result.label === tree(name))?.status;
    assert.equal(status("ignored path"), "stale");
    assert.equal(status("dirty"), "stale");
    assert.equal(status("locked"), "failed");
    assert.equal(status("untouched"), "applied");
    assert.equal(readFileSync(join(tree("ignored path"), "cache", "credentials"), "utf8"), "new");
    assert.equal(readFileSync(join(tree("dirty"), "work.txt"), "utf8"), "uncommitted");
    assert.ok(!existsSync(tree("untouched")));
    assert.throws(() => ref("show-ref", "--quiet", "--verify", "refs/heads/topic-3"));

    ref("worktree", "unlock", tree("locked"));
    const skips = [tree("ignored path"), tree("dirty")];
    const retry = await ask<UpkeepPreview>("upkeepPreview", "Fixture", "sweep", skips);
    const retried = await ask<UpkeepResult>("upkeepApply", "Fixture", "sweep", select(retry), skips);
    assert.equal(retried.resources.find(result => result.label === tree("locked"))?.status, "applied");
    assert.ok(!existsSync(tree("locked")));
    assert.equal(readFileSync(join(tree("ignored path"), "cache", "credentials"), "utf8"), "new");
    assert.equal(readFileSync(join(tree("dirty"), "work.txt"), "utf8"), "uncommitted");

    const closing = await ask<UpkeepPreview>("upkeepPreview", "Fixture", "close");
    assert.deepEqual(await cliLines("archive"), closing.lines);
    assert.deepEqual(await cliLines("close"), closing.lines);
    const service = { id: "block:later", name: "Later", dir: repo };
    writeFileSync(blocks, JSON.stringify([lead, service]));
    const stale = await ask<UpkeepResult>("upkeepApply", "Fixture", "close", select(closing));
    assert.ok(stale.resources.some(resource => resource.status === "stale"));
    assert.ok(existsSync(blocks));
    await assert.rejects(run("retire", "Lead"), /is the orchestrator/);
    const currentState = JSON.parse(readFileSync(state, "utf8"));
    currentState.predecessors[service.id] = "block:original";
    writeFileSync(state, JSON.stringify(currentState));
    await assert.rejects(ask("closeBlock", "Fixture", "block:original"), /was replaced/);
    assert.ok(JSON.parse(readFileSync(blocks, "utf8")).some((b: { id: string }) => b.id === service.id));
    assert.match((await cliLines("retire", "block:original"))[0], /^retired Later/);
    assert.equal(JSON.parse(readFileSync(state, "utf8")).archived[service.id].name, "Later");
    assert.ok((await cliLines("archive", "--yes")).includes("kill the Rex session Fixture"));
    assert.ok(!existsSync(blocks));
    assert.ok(JSON.parse(readFileSync(state, "utf8")).closed);
  });
}

test("sweep fences ignored main-checkout files and the standalone CLI refuses a colliding fast-forward", { timeout: 45_000 }, async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-upkeep-pull-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const upstream = join(dir, "upstream");
  const repo = join(dir, "local");
  const file = join(repo, "local-cache.txt");
  const env = {
    PATH: dir + ":/usr/bin:/bin", HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, SHELL: "/bin/sh",
  };
  const git = (path: string, ...args: string[]) =>
    execFileSync("git", ["-C", path, ...args], { env, encoding: "utf8" }).trim();
  const commit = (text: string) => git(upstream, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", text);
  mkdirSync(upstream);
  git(upstream, "init", "-qb", "main");
  writeFileSync(join(upstream, ".gitignore"), "local-cache.txt\n");
  git(upstream, "add", ".gitignore");
  commit("initial");
  git(dir, "clone", "-q", upstream, repo);
  const before = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(upstream, "local-cache.txt"), "upstream work");
  git(upstream, "add", "-f", "local-cache.txt");
  commit("start tracking the old cache path");
  const after = git(upstream, "rev-parse", "HEAD");
  mkdirSync(join(dir, "efforts"));
  writeFileSync(join(dir, "efforts", "Fixture.json"), JSON.stringify({ session: "Fixture", orchestrator: "Lead" }));
  writeFileSync(join(dir, "rex"), `#!${process.execPath}
    const args = process.argv.slice(2);
    const session = "session:fixture";
    if (args[0] === "session") console.log(JSON.stringify({ sessions: [{ session_id: session, label: "Fixture" }] }));
    else if (args[0] === "do") console.log(JSON.stringify({ sid: session, view: { windows: [] }, blocks: [{
      block: { block_id: "block:lead", creator_name: "com.superlogical.terminal", label: "Lead", placement: "detached" },
      status: { records: [{ app: "opencode", state: "idle" }] },
      process: { foreground: { cwd: ${JSON.stringify(repo)}, name: "fixture" } },
    }] }));
    else console.log("{}");
  `, { mode: 0o700 });

  const operation = new URL("../../../../engine/node/src/engine/upkeepOperation.ts", import.meta.url).href;
  const executeLocal = async <T,>(call: string): Promise<T> => JSON.parse((await execute(process.execPath, [
    "--input-type=module", "-e", `import { runWorkflowOperation as run } from ${JSON.stringify(operation)};
    console.log(JSON.stringify(await ${call}));`,
  ], { env, cwd: dir })).stdout);
  const run = (...args: string[]) => execute(process.execPath, [cli, "-e", "Fixture", ...args, "--json"], {
    env: { ...env, REX_EFFORT_DIRECT_ENGINE: "1" }, cwd: dir,
  });
  const request = { effort: "Fixture", action: "sweep" };
  const preview = await executeLocal<UpkeepPreview>(`run("upkeep.preview", ${JSON.stringify(request)})`);
  assert.deepEqual(JSON.parse((await run("sweep")).stdout), preview.lines);
  assert.ok(preview.lines.includes(`would update ${repo} (main)`));

  // This path was absent at confirmation time. Fetch can move its remote ref, but must not overwrite the new file.
  writeFileSync(file, "local ignored work");
  const result = await executeLocal<UpkeepResult>(`run("upkeep.apply", ${JSON.stringify({ ...request, expected: select(preview) })})`);
  assert.ok(result.resources.some(item => item.label === repo && item.status === "stale"));
  assert.equal(git(repo, "rev-parse", "HEAD"), before);
  assert.equal(git(repo, "rev-parse", "origin/main"), after);
  assert.equal(readFileSync(file, "utf8"), "local ignored work");

  // The standalone CLI takes a fresh preview. Git must still reject an overwrite already visible in that preview.
  await assert.rejects(run("sweep", "--yes"), (error: { code: number; stdout: string }) =>
    error.code === 1 && JSON.parse(error.stdout).some((line: string) => /would be overwritten/i.test(line)));
  assert.equal(git(repo, "rev-parse", "HEAD"), before);
  assert.equal(readFileSync(file, "utf8"), "local ignored work");
  rmSync(file);
  assert.ok(JSON.parse((await run("sweep", "--yes")).stdout).includes(repo + ": main is up to date"));
  assert.equal(git(repo, "rev-parse", "HEAD"), after);
  assert.equal(readFileSync(file, "utf8"), "upstream work");
});
