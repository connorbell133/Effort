import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createClient, EngineError } from "@effort/client-ts";
import type { BridgeEvent, BurstCreateReceipt, EffortSummary, Patch } from "@effort/ui/bridge";
import { bridgeMethods } from "@effort/ui/bridge-methods";
import type { SdkRelay } from "./rexConnection.ts";

const fileChange = {
  path: "block:notes", old_path: null, status: "modified", additions: 1, deletions: 1,
  binary: false, patch: "@@ -1 +1 @@\n-before\n+after\n", truncated: false,
};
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
const preview = { agent: "codex", kind: "codex", model: null, model_source: "default",
  skills: [], unavailable: [], discoverable: [] };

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
    REX_EFFORT_ENGINE_ENTRY: entry, PATH: dir, REX_EFFORT_BRIDGE_PASSWORD: "fixture-password",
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

  writeFileSync(log, "");
  writeFileSync(entry, `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const { basename } = require("node:path");
const cmd = basename(process.argv[1]);
const args = process.argv.slice(2);
const reply = value => console.log(JSON.stringify(value));
appendFileSync(${JSON.stringify(log)}, JSON.stringify([cmd, ...args]) + "\\n");
switch (cmd) {
  case "git":
  case "jj":
  case "gh": process.exit(1); break;
  case "rex": process.exit(1); break;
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
  const diffResult = {
    source: "checkout", base: "origin/main", branch: "worker", files: [fileChange], note: null,
  };
  const jjProject = { projectKey: '["local","/fixture/project"]', enabled: true, colocated: true };
  const recordedFailure = {
    source: "jj", base: null, branch: null, files: [], jj: jjProject,
    note: "This repository has multiple operation heads. The recorded jj change is ambiguous.",
  };
  let burstOwner: "current" | "older-node" | "other-engine" = "current";
  let olderDiffOwner = false;
  const sdk: SdkRelay = {
    trace: (_method, run) => run({}),
    connect: ({ onState, onPatch }) => {
      const client = createClient({
        onState, onPatch: patch => onPatch?.(patch as Patch),
        connect(receiver) {
          const send = (value: object) => receiver.line(JSON.stringify(value));
          queueMicrotask(() => send({ version: 1, link: "up", engine: "typescript" }));
          return {
            close() {},
            write(line) {
              const { id, op, params } = JSON.parse(line);
              const result = (value: unknown) => send({ id, version: 1, result: value });
              if (op === "ping") {
                return send({ id, result: { runtime: "typescript", protocol: { version: 1, operations: ["block.diff", "window.run", "burst.check", "burst.create",
                  "effort.diagnosis", "setup.skills", "settings.editor.set", "hosts.routes.set"] } } });
              }
              requests.push([op, params]);
              if (op === "block.diff") {
                if (params.block === "block:missing") return result({
                  status: "unavailable", reason: "block_unavailable",
                  diff: { source: null, base: null, branch: null, files: [], note: "Block missing." },
                });
                if (params.block === "block:closed") return result({
                  status: "ready", diff: { ...diffResult, source: "pr", base: pr.url },
                });
                if (params.block === "block:no-pr") return result({
                  status: "unavailable", reason: "no_archived_pr",
                  diff: { source: null, base: null, branch: null, files: [], note: "Its worktree is gone and it has no recorded PR." },
                });
                if (params.block === "block:pr-error") return result({
                  status: "unavailable", reason: "read_failed",
                  diff: { source: "pr", base: pr.url, branch: "closed", files: [], note: "GitHub CLI could not authenticate on this host." },
                });
                if (params.block === "block:jj-error") return result(params.recorded
                  ? { status: "unavailable", reason: "jj_ambiguous", diff: recordedFailure }
                  : { status: "ready", diff: { ...diffResult, jj: jjProject } });
                return result({ status: "ready", diff: params.recorded ? { ...diffResult, source: "jj" } : diffResult });
              }
              if (op === "window.run") {
                if (params.command === "fail")
                  return result({ status: "uncertain", message: "Check the Board for the Run window." });
                send({ version: 1, event: { event: "window_created", session: "session:fixture", block: "block:run" } });
                return result({ status: "done", value: { session: "session:fixture", block: "block:run" } });
              }
              if (op === "burst.check") return result(preview);
              if (op === "burst.create") {
                if (params.requestId === "rejected") {
                  return send({ id, version: 1, error: "fixture burst refused", code: "invalid_request" });
                }
                send({ version: 1, patch: boardPatch });
                return result(started(params.requestId));
              }
              if (op === "effort.diagnosis") return result({ session: effort, problems: ["Fixture problem."] });
              if (op === "setup.skills") return result(true);
              if (op === "settings.editor.set") return result([]);
              if (op === "hosts.routes.set") return result({ ok: true });
              assert.fail(`Unexpected engine operation ${op}`);
            },
          };
        },
      });
      return {
        ...client,
        requestEngine(op, params, signal, options) {
          if (op === "block.diff" && olderDiffOwner)
            return Promise.reject(new EngineError("unsupported_operation", "Fixture owner predates block.diff"));
          if (op === "burst.create" && burstOwner !== "current") {
            return Promise.reject(new EngineError("unsupported_operation", "Fixture owner lacks burst.create", {
              ownerImplementation: burstOwner === "older-node" ? null : "effort-python-peer",
            }));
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

  const callLog = () => readFileSync(log, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as string[]);
  await t.test("diff renders host changes and unavailable outcomes with no desktop tool fallback", async () => {
    await assert.rejects(() => api.diff(effort, ""), /diff: an effort and exact block id/);
    await assert.rejects(() => api.diff(cwd, "block:local"), /diff: an effort and exact block id/);
    assert.deepEqual(await api.diff(effort, "block:local"), diffResult);
    assert.equal((await api.diff(effort, "block:closed")).base, pr.url);
    assert.equal((await api.diff(effort, "block:closed")).source, "pr");
    assert.equal((await api.diff(effort, "block:no-pr")).note, "Its worktree is gone and it has no recorded PR.");
    assert.deepEqual(await api.diff(effort, "block:pr-error"), {
      source: null, base: pr.url, branch: "closed", files: [], note: "GitHub CLI could not authenticate on this host.",
    });
    await assert.rejects(() => api.diff(effort, "block:missing"), /no block block:missing in Fixture/);
    assert.equal((await api.diff(effort, "block:local", true)).source, "jj");
    assert.deepEqual(await api.diff(effort, "block:jj-error", true), recordedFailure);
    assert.deepEqual(await api.diff(effort, "block:jj-error", false), { ...diffResult, jj: jjProject });
    assert.deepEqual(requests, [
      ["block.diff", { effort, block: "block:local" }],
      ["block.diff", { effort, block: "block:closed" }],
      ["block.diff", { effort, block: "block:closed" }],
      ["block.diff", { effort, block: "block:no-pr" }],
      ["block.diff", { effort, block: "block:pr-error" }],
      ["block.diff", { effort, block: "block:missing" }],
      ["block.diff", { effort, block: "block:local", recorded: true }],
      ["block.diff", { effort, block: "block:jj-error", recorded: true }],
      ["block.diff", { effort, block: "block:jj-error", recorded: false }],
    ]);
    olderDiffOwner = true;
    await assert.rejects(() => api.diff(effort, "block:local"), /Start or update the engine/);
    olderDiffOwner = false;
    assert.deepEqual(callLog(), []);
    assert.deepEqual(changes, []);
  });

  await t.test("the desktop HTTP bridge requires authentication and keeps peer requests on this host", async t => {
    const server = bridge.listen(0);
    t.after(() => { server.closeAllConnections(); server.close(); });
    await new Promise<void>(resolve => server.listening ? resolve() : server.once("listening", resolve));
    const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/bridge/diff";
    const call = (args: unknown[], headers: Record<string, string> = {}) => fetch(url, {
      method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(args),
    });
    const peer = { authorization: "Bearer fixture-password", "x-effort-via": "studio" };
    const { sessionToken } = await import("./bridgeAuth.ts");
    const browser = { cookie: "effort_session=" + sessionToken("fixture-password") };
    const target = [effort, "block:local"];
    const start = requests.length;
    assert.equal((await call(target)).status, 401);
    assert.equal((await call(target, { "x-effort-via": "studio" })).status, 401);
    assert.equal((await call([effort + "@studio", "block:local@studio"], peer)).status, 500);
    assert.equal((await call([cwd, "block:local"], browser)).status, 500);
    assert.equal(requests.length, start);
    for (const headers of [browser, peer]) {
      const reply = await call(target, headers);
      assert.equal(reply.status, 200);
      assert.deepEqual(await reply.json(), diffResult);
    }
    const run = (method: string, args: unknown[], headers: Record<string, string> = {}) =>
      fetch(url.replace(/diff$/, method), {
        method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(args),
      });
    const receiptArgs = [effort, "block:local", true, "printf fixture", "peer-request"];
    assert.equal((await run("run", [effort, "block:local", cwd, "printf fixture"])).status, 401);
    assert.equal((await run("runReceipt", receiptArgs, { "x-effort-via": "studio" })).status, 401);
    assert.equal((await run("runReceipt", receiptArgs, browser)).status, 404);
    const reply = await run("runReceipt", receiptArgs, peer);
    assert.equal(reply.status, 200);
    assert.deepEqual(await reply.json(), { status: "done", value: { session: "session:fixture", block: "block:run" } });
    changes.length = 0;
  });

  await t.test("Run forwards the command to the owner, without a desktop Rex call", async () => {
    const command = "/bin/tool   first\nprintf second";
    requests.length = 0;
    assert.equal(await api.run(effort, "block:local", cwd, command), "block:run");
    await assert.rejects(() => api.run(effort, "block:local", "", "fail"), /Check the Board/);
    const [[op, first], [failedOp, second]] = requests as [string, { requestId: string }][];
    assert.match(first.requestId, /^[0-9a-f-]{36}$/);
    assert.match(second.requestId, /^[0-9a-f-]{36}$/);
    assert.deepEqual([op, first], ["window.run", {
      effort, block: "block:local", command, requestId: first.requestId, requireCwd: true,
    }]);
    assert.deepEqual([failedOp, second], ["window.run", {
      effort, block: "block:local", command: "fail", requestId: second.requestId, requireCwd: false,
    }]);
    assert.deepEqual(callLog(), []);
    changes.length = 0;
  });

  await t.test("burst preserves engine params, receipt IDs, legacy calls, and patch versus invalidation", async () => {
    requests.length = 0;
    const where = { profile: "backend", name: "Worker", parent: "block:local", after: "Ahead", skills: ["dev"], without: ["docs"] };
    assert.deepEqual(await api.burstCheck(effort, where), preview);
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

    // Another engine implementation that lacks the operation never hands it to the supplied Node helper.
    burstOwner = "other-engine";
    const helperCalls = callLog().length;
    assert.deepEqual(await api.burst(effort, { task: "Fixture", requestId: "peer-id" }), {
      phase: "failed", effort, requestId: "peer-id", message: "The running engine does not launch bursts, so this burst was not sent.",
    });
    assert.equal(callLog().length, helperCalls);
    await delay(350);
    changes.splice(0);

    burstOwner = "older-node";
    assert.deepEqual(await api.burst(effort, { task: "Fixture", requestId: "legacy-id" }), started("legacy-id"));
    assert.deepEqual(callLog().at(-1), [
      "stub.cjs", "desktop-workflow", "burst.create", JSON.stringify({ effort, task: "Fixture", requestId: "legacy-id" }),
    ]);
    assert.deepEqual(changes, []);
    await delay(350);
    assert.deepEqual(changes, [{ effort }]);
  });

  await t.test("Doctor, the Agents editor and host connections use the owner's local operations", async () => {
    requests.splice(0);
    const helperCalls = callLog().length;
    assert.deepEqual(await api.doctor(effort), ["Fixture problem."]);
    await api.configSet(effort, "burst.agents.claude.cmd", "claude --custom", true);
    const { viaServe } = await import("./rexConnection.ts");
    assert.equal(await viaServe("setup.skills", { kind: "claude" }, () => assert.fail("no helper"), "compatibility"), true);
    assert.deepEqual(requests, [
      ["effort.diagnosis", { effort }],
      ["settings.editor.set", { scope: { kind: "global" }, key: "burst.agents.claude.cmd", value: "claude --custom" }],
      ["setup.skills", { kind: "claude" }],
    ]);
    assert.equal(callLog().length, helperCalls, "no private engine helper runs on a current owner");
  });
});
