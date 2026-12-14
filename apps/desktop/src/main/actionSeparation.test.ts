import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createClient, EngineError } from "@effort/client-ts";
import type { BridgeEvent, BurstCreateReceipt, EffortSummary, Patch } from "@effort/ui/bridge";
import { bridgeMethods } from "@effort/ui/bridge-methods";
import type { SdkRelay } from "./rexConnection.ts";

const patchText = "diff --git a/file.txt b/file.txt\n--- a/file.txt\n+++ b/file.txt\n@@ -1 +1 @@\n-before\n+after\n";
const effort = "Fixture";
const summary: EffortSummary = {
  name: effort, session: effort, host: "local", effort: true, live: true, problems: [],
  needs_you: 0, live_bursts: 0, merge_ready: 0, last_activity: null, orchestrator: null, archived: null,
};
const boardPatch = {
  summary,
  boardRevision: { host: "local", epoch: "fixture", sequence: 1, observedAt: "2026-01-01T00:00:00Z" },
} satisfies Patch;
const started = (requestId: string): BurstCreateReceipt => ({
  phase: "started", effort, requestId, name: "Worker", block: "block:worker", label: "Worker", harness: "settled",
});

test("the composed bridge preserves desktop diff, Run, and burst actions", { timeout: 30_000 }, async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-action-separation-")));
  const cwd = join(dir, "work tree");
  const entry = join(dir, "stub.cjs");
  const shell = join(dir, "shell");
  const log = join(dir, "calls.jsonl");
  mkdirSync(join(cwd, ".git"), { recursive: true });
  // Keep the native environment object so macOS child processes inherit the fixture PATH.
  const fixtureEnv = {
    HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, SHELL: shell,
    REX_EFFORT_ENGINE_ENTRY: entry, PATH: dir,
  };
  const previous = Object.keys(fixtureEnv).map(key => [key, process.env[key]] as const);
  let stopBridge = () => {};
  t.after(() => {
    stopBridge();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  Object.assign(process.env, fixtureEnv);
  writeFileSync(shell, `#!${process.execPath}\nprocess.stdout.write("\\0__PATH__" + process.env.PATH + "\\0");\n`, { mode: 0o700 });

  writeFileSync(entry, `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const { basename } = require("node:path");
const cmd = basename(process.argv[1]);
const args = process.argv.slice(2);
const reply = value => console.log(JSON.stringify(value));
appendFileSync(${JSON.stringify(log)}, JSON.stringify([cmd, ...args]) + "\\n");
switch (cmd) {
  case "git": {
    if (process.cwd() !== ${JSON.stringify(cwd)} || process.env.GIT_OPTIONAL_LOCKS !== "0") process.exit(1);
    const op = args[4];
    if (op === "rev-parse") console.log(args[5] === "--show-toplevel" ? process.cwd() : "fixture-head");
    else if (op === "symbolic-ref") console.log("worker");
    else if (op === "diff") process.stdout.write(${JSON.stringify(patchText)});
    else if (op !== "remote" && op !== "ls-files") process.exit(1);
    break;
  }
  case "jj":
  case "gh": process.stdout.write(${JSON.stringify(patchText)}); break;
  case "rex":
    if (args[4] === "run fail") { console.error("fixture Rex failed"); process.exit(1); }
    reply({ block_ids: ["block:run", "block:other"] });
    break;
  case "stub.cjs":
    if (args[0] !== "desktop-workflow") process.exit(1);
    if (args[1] === "operation.lookup") reply({ ok: true, result: null });
    else if (args[1] === "burst.create") reply({ ok: true, result: ${JSON.stringify(started("legacy-id"))} });
    else process.exit(1);
}`, { mode: 0o755 });
  for (const cmd of ["git", "rex", "gh", "jj"]) symlinkSync(entry, join(dir, cmd));

  const requests: unknown[] = [];
  const changes: BridgeEvent[] = [];
  const pr = { n: 42, repo: "fixture/project", url: "https://example.invalid/pr/42", state: "merged" };
  let fallback = false;
  const sdk: SdkRelay = {
    trace: (_method, run) => run({}),
    connect: ({ onState, onPatch }) => {
      const client = createClient({
        onState, onPatch: patch => onPatch?.(patch as Patch),
        connect(receiver) {
          const send = (value: object) => receiver.line(JSON.stringify(value));
          queueMicrotask(() => send({ link: "up", engine: "typescript" }));
          return {
            close() {},
            write(line) {
              const { id, op, params } = JSON.parse(line);
              const result = (value: unknown) => send({ id, version: 1, result: value });
              if (op === "ping") {
                return result({ runtime: "typescript", protocol: { version: 1, operations: ["board", "archived", "project.config", "project.inspect", "burst.check", "burst.create"] } });
              }
              requests.push([op, params]);
              if (op === "board") return result({ host: "local", blocks: [
                { id: "block:local", host: "local", cwd }, { id: "block:remote", host: "other", cwd },
              ] });
              if (op === "archived") return result([{ id: "block:closed", cwd: "", prs: [pr], branch: "closed" }]);
              if (op === "project.config") return result({ host: "local", key: "fixture-project", jj_enabled: true });
              if (op === "project.inspect") return result({ key: "fixture-project" });
              if (op === "burst.check") return result({ skills: [] });
              if (op === "burst.create") {
                if (params.requestId === "rejected") {
                  return send({ id, version: 1, error: "fixture burst refused", code: "invalid_request" });
                }
                send({ patch: boardPatch });
                return result(started(params.requestId));
              }
              assert.fail(`Unexpected engine operation ${op}`);
            },
          };
        },
      });
      return {
        ...client,
        requestEngine(op, params, signal, options) {
          if (op === "burst.create" && fallback) {
            return Promise.reject(new EngineError("unsupported_operation", "Fixture owner predates burst.create"));
          }
          return client.requestEngine(op, params, signal, options);
        },
      };
    },
  };

  const { startBridge } = await import("./bridgeServer.ts");
  const bridge = startBridge(sdk);
  const api = bridge.handlers;
  const off = bridge.subscribe(event => {
    if ("patch" in event || event.effort === effort) changes.push(event);
  });
  stopBridge = () => { off(); bridge.stop(); };
  assert.deepEqual(Object.keys(api).sort(), Object.keys(bridgeMethods(async () => undefined)).sort());

  const callLog = () => readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]);
  await t.test("diff uses Board ownership, passes exact Git flags, and caches an archived PR", async () => {
    await assert.rejects(() => api.diff(effort, ""), /diff: effort and block id/);
    const local = await api.diff(effort, "block:local");
    assert.equal(local.source, "checkout");
    assert.deepEqual(local.files.map(file => file.path), ["file.txt"]);
    assert.equal((await api.diff(effort, "block:remote")).note, "This block runs on another host.");
    assert.equal((await api.diff(effort, "block:closed")).base, pr.url);
    assert.equal((await api.diff(effort, "block:closed")).source, "pr");
    await assert.rejects(() => api.diff(effort, "block:missing"), /no block block:missing in Fixture/);
    assert.deepEqual(requests, ["board", "board", "board", "archived", "board", "archived", "board", "archived"]
      .map(op => [op, { effort }]));
    const git = ["git", "-c", "core.quotepath=off", "-c", "core.fsmonitor=false"];
    const paths = ["--", ".", ":(exclude,icase,glob)**/.jj", ":(exclude,icase,glob)**/.jj/**"];
    assert.deepEqual(callLog(), [
      [...git, "rev-parse", "--show-toplevel"], [...git, "symbolic-ref", "--quiet", "--short", "HEAD"],
      [...git, "remote"], [...git, "rev-parse", "--verify", "HEAD"],
      [...git, "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--find-renames", "--src-prefix=a/", "--dst-prefix=b/", "HEAD", ...paths],
      [...git, "ls-files", "--others", "--exclude-standard", "-z", ...paths],
      ["gh", "pr", "diff", "42", "--repo", pr.repo, "--color=never"],
    ]);
    mkdirSync(join(cwd, ".jj"));
    assert.equal((await api.diff(effort, "block:local", true)).source, "jj");
    assert.deepEqual(requests.slice(-3), [
      ["board", { effort }], ["project.config", { effort }], ["project.inspect", { host: "local", checkout: cwd }],
    ]);
    assert.deepEqual(callLog().at(-1), [
      "jj", "--at-op=@", "--ignore-working-copy", "--no-pager", "--color=never", "diff", "--git", "-r", "@",
    ]);
    assert.deepEqual(changes, []);
  });

  await t.test("Run keeps the Rex argv, first block result, error, and Board notification", async () => {
    const command = "/bin/tool   first\nprintf second";
    assert.equal(await api.run(effort, "block:local", cwd, command), "block:run");
    assert.deepEqual(changes, []);
    assert.deepEqual(callLog().at(-1), [
      "rex", "window", "new", "-s", "block:local", "run bin tool first", "-c", cwd,
      "--focus=false", "--json", "--", "zsh", "-ilc", command + "\nexec zsh -il",
    ]);
    await delay(350);
    assert.deepEqual(changes.splice(0), [{ effort }]);
    await assert.rejects(() => api.run(effort, "block:local", "", "fail"), /fixture Rex failed/);
    assert.deepEqual(callLog().at(-1), [
      "rex", "window", "new", "-s", "block:local", "run fail", "--focus=false", "--json", "--", "zsh", "-ilc", "fail\nexec zsh -il",
    ]);
    await delay(350);
    assert.deepEqual(changes, []);
  });

  await t.test("burst preserves engine params, receipt IDs, legacy calls, and patch versus invalidation", async () => {
    requests.length = 0;
    const where = { profile: "backend", name: "Worker", parent: "block:local", after: "Ahead", skills: ["dev"], without: ["docs"] };
    assert.deepEqual(await api.burstCheck(effort, where), { skills: [] });
    assert.deepEqual(await api.burst(effort, { ...where, task: "Fixture", requestId: "stable" }), started("stable"));
    const generated = await api.burst(effort, { task: "Fixture" });
    assert.equal(typeof generated, "object");
    assert.ok(typeof generated === "object" && /^[0-9a-f-]{36}$/.test(generated.requestId));
    assert.deepEqual(requests, [
      ["burst.check", { effort, ...where }],
      ["burst.create", { effort, ...where, task: "Fixture", requestId: "stable" }],
      ["burst.create", { effort, task: "Fixture", requestId: generated.requestId }],
    ]);
    await assert.rejects(() => api.burstCheck(effort, { after: "Ahead", dir: cwd }), /dependent burst uses/);
    await assert.rejects(() => api.burst(effort, { task: "Fixture", requestId: "invalid id" }), /Invalid burst request ID/);
    assert.equal(requests.length, 3);
    await assert.rejects(() => api.burst(effort, { task: "Fixture", requestId: "rejected" }),
      { code: "invalid_request", message: "fixture burst refused" });
    const beforeLookup = callLog().length;
    assert.equal(await api.operationLookup(effort, "stable"), null);
    assert.deepEqual(callLog().slice(beforeLookup), [
      ["stub.cjs", "desktop-workflow", "operation.lookup", JSON.stringify({ effort, requestId: "stable" })],
    ]);
    await delay(350);
    assert.deepEqual(changes.splice(0), [{ patch: boardPatch }, { patch: boardPatch }]);

    fallback = true;
    assert.deepEqual(await api.burst(effort, { task: "Fixture", requestId: "legacy-id" }), started("legacy-id"));
    assert.deepEqual(callLog().at(-1), [
      "stub.cjs", "desktop-workflow", "burst.create", JSON.stringify({ effort, task: "Fixture", requestId: "legacy-id" }),
    ]);
    assert.deepEqual(changes, []);
    await delay(350);
    assert.deepEqual(changes, [{ effort }]);
  });
});
