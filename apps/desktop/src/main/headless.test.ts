import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { test } from "node:test";
import type { OperationReceipt } from "../../../../engine/node/src/shared/effort.ts";
import { httpHandlers } from "@effort/gateway";

// `rex-effort serve --http` runs these modules by Node alone: an Electron import anywhere in what they load would
// make a host need the desktop app again.
test("the bridge's handlers load with no Electron", async () => {
  const [{ handlers }, { startBridge, bridgePort }] = await Promise.all([
    import("./handlers.ts"),
    import("./bridgeServer.ts"),
  ]);
  assert.equal(typeof startBridge, "function");
  assert.equal(bridgePort(), Number(process.env.REX_EFFORT_HTTP_PORT) || 5199);
  // Over HTTP nothing that needs the desktop is offered: no Keychain writes, no Terminal window.
  const offered = Object.keys(httpHandlers(handlers, { ready: () => true }));
  for (const name of ["portfolio", "board", "send", "burst", "setupStatus"]) assert.ok(offered.includes(name), name);
  for (const name of ["saveLinearKey", "removeLinearKey", "openSetupTerminal", "serve", "supervise", "touched", "guard", "repair", "scorecard"]) assert.ok(!offered.includes(name), name);
  await assert.rejects(() => handlers.openSetupTerminal("codex-install"), /desktop app/);
});

test("checkout actions match the engine inventory and reject an unknown action before Rex is asked", async () => {
  const { handlers } = await import("./handlers.ts");
  const commands = Object.keys((await import("../../../../engine/node/src/engine/commands.json", { with: { type: "json" } })).default);
  const offered = await handlers.checkoutActions("fixture");
  assert.ok(offered.includes("fork"));
  for (const id of offered) assert.ok(commands.includes(id), id);
  await assert.rejects(() => handlers.checkoutAction("fixture", "sweep", "/r"), /not a checkout command/);
  await assert.rejects(() => handlers.checkoutActions("-e"), /a name, not a path/);
});

test("bridge checkout actions send exact typed selections and do not replay a mutation after disconnect", async (t) => {
  const dir = mkdtempSync("/tmp/effort-checkout-route-");
  const requests: unknown[] = [];
  const server = createServer(socket => {
    socket.write('{"link":"up","engine":"typescript"}\n');
    createInterface({ input: socket }).on("line", line => {
      const { op, id, params } = JSON.parse(line);
      if (op === "ping") {
        socket.write(JSON.stringify({ id, result: { runtime: "typescript", protocol: { version: 1, operations: ["checkout.action"] } } }) + "\n");
        return;
      }
      requests.push({ op, params });
      if (params.action === "abandon") socket.destroy();
      else socket.write(JSON.stringify({ id, version: 1, result: {
        command: "fork", path: "/repo/side", parent: "/repo", branch: "Side", commit: "abc123",
        state: null, conflicts: [], output: {}, text: "fork created", exitCode: 0,
      } }) + "\n");
    });
  });
  server.listen(join(dir, "serve.sock"));
  await once(server, "listening");
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, SHELL: "/bin/sh", PATH: "/usr/bin:/bin" };
  const script = `
    import assert from "node:assert/strict";
    import { handlers } from ${JSON.stringify(new URL("./handlers.ts", import.meta.url).href)};
    import { start, stop } from ${JSON.stringify(new URL("./rexConnection.ts", import.meta.url).href)};
    start();
    try {
      assert.equal(await handlers.checkoutAction("Fixture", "fork", "/repo", "Side"), "fork created");
      await assert.rejects(() => handlers.checkoutAction("Fixture", "abandon", "/repo/side"), { code: "disconnected_after_dispatch" });
    } finally { stop(); }
  `;
  await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { env, timeout: 12_000 });
  assert.deepEqual(requests, [
    { op: "checkout.action", params: { effort: "Fixture", path: "/repo", action: "fork", name: "Side" } },
    { op: "checkout.action", params: { effort: "Fixture", path: "/repo/side", action: "abandon" } },
  ]);
});

test("desktop terminal writes stay scoped and interrupted sends stay uncertain", async t => {
  const dir = mkdtempSync("/tmp/effort-terminal-route-");
  const requests: { op: string; params: Record<string, unknown> }[] = [];
  const operations = ["terminal.key", "terminal.live", "terminal.answer", "terminal.reopen", "block.send"];
  const server = createServer(socket => {
    const send = (entry: object) => socket.write(JSON.stringify(entry) + "\n");
    send({ link: "up", engine: "typescript", version: 1 });
    createInterface({ input: socket }).on("line", line => {
      const { op, id, params } = JSON.parse(line);
      if (op === "ping") {
        send({ id, result: { runtime: "typescript", protocol: { version: 1, operations } } });
        return;
      }
      requests.push({ op, params });
      if (op === "block.send") { socket.destroy(); return; }
      if (op === "terminal.live") {
        send({ version: 1, id, result: { approvals: [], text: "streamed by the owner" } });
        send({ version: 1, event: { event: "effort.terminal_live_changed", block: "block:worker" } });
        return;
      }
      const value = op === "terminal.key" ? { block: params.block, name: "Worker", keys: params.keys }
        : op === "terminal.answer" ? { applied: false }
        : { effort: "Fixture", block: "block:replacement", session: "session:fixture", agent: "block:worker", reopened: true };
      send({ version: 1, id, result: { status: "done", value } });
    });
  });
  server.listen(join(dir, "serve.sock"));
  await once(server, "listening");
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, SHELL: "/bin/sh", PATH: "/usr/bin:/bin" };
  const script = `
    import assert from "node:assert/strict";
    import { handlers } from ${JSON.stringify(new URL("./handlers.ts", import.meta.url).href)};
    import { start, stop, subscribe } from ${JSON.stringify(new URL("./rexConnection.ts", import.meta.url).href)};
    start();
    let off;
    const liveChange = new Promise(resolve => { off = subscribe(event => { if (event.block === "block:worker") resolve(); }); });
    try {
      assert.equal((await handlers.live("block:worker")).text, "streamed by the owner");
      await liveChange;
      await handlers.key("Fixture", "block:worker", "enter");
      await assert.rejects(() => handlers.answerPrompt("Fixture", "block:worker", "codex-hooks", "Review hooks"), /no longer on/);
      assert.equal((await handlers.reopen("Fixture", "block:worker")).block, "block:replacement");
      await assert.rejects(() => handlers.approve("Fixture", "block:worker", 7, "accept"), /connected Effort engine/);
      await assert.rejects(() => handlers.upkeepApply("Fixture", "sweep", [{ id: "a".repeat(64), fingerprint: "b".repeat(64) }]),
        /connected Effort engine/);
      await assert.rejects(() => handlers.send("Fixture", "block:worker", "one message"), { name: "UnknownDelivery" });
    } finally { off(); stop(); }
  `;
  await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { env, timeout: 12_000 });
  assert.deepEqual(requests.map(({ op, params }) => [op, params.effort, params.block]), [
    ["terminal.live", undefined, "block:worker"],
    ["terminal.key", "Fixture", "block:worker"],
    ["terminal.answer", "Fixture", "block:worker"],
    ["terminal.reopen", "Fixture", "block:worker"],
    ["block.send", "Fixture", "block:worker"],
  ]);
  assert.deepEqual(requests[1]!.params.keys, ["enter"]);
  assert.equal(requests[2]!.params.label, "Review hooks");
  const ids = requests.filter(({ op }) => ["terminal.key", "terminal.answer", "terminal.reopen"].includes(op)).map(({ params }) => params.requestId);
  for (const id of ids) assert.match(String(id), /^[a-f0-9-]{36}$/);
  assert.equal(new Set(ids).size, 3);
});

test("the app path and version are read without Electron", async () => {
  const { appPath, appVersion, effortRoot, setAppPath } = await import("./appPath.ts");
  assert.match(appPath(), /apps\/desktop$/);
  assert.match(appVersion(), /^\d+\.\d+\.\d+/);
  assert.equal(effortRoot(), resolve(appPath(), "../.."));
  setAppPath("/nowhere");
  assert.equal(appVersion(), "unknown");
  setAppPath(undefined);
  assert.match(appPath(), /apps\/desktop$/);
});

test("the browser bridge uses installed engine preflight when an older host lacks burst.check", async (t) => {
  const dir = mkdtempSync("/tmp/effort-legacy-");
  const ops: string[] = [];
  const server = createServer(socket => {
    socket.write('{"link":"up","engine":"typescript"}\n');
    createInterface({ input: socket }).on("line", line => {
      const { id, op } = JSON.parse(line);
      ops.push(op);
      if (op === "ping") socket.write(JSON.stringify({
        id, result: { runtime: "typescript", protocol: { version: 1, operations: ["board"] } },
      }) + "\n");
      else socket.end();
    });
  });
  server.listen(join(dir, "serve.sock"));
  await once(server, "listening");
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });

  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, SHELL: "/bin/sh", PATH: "/usr/bin:/bin" };
  const entry = fileURLToPath(new URL("../../../../engine/node/bin/rex-effort-engine", import.meta.url));
  // Asynchronous, so this process's fixture owner can answer the helper's owner probe.
  const { stdout: expected } = await promisify(execFile)(process.execPath,
    [entry, "desktop-workflow", "burst.check", JSON.stringify({ effort: "Fixture", dir })], { env, encoding: "utf8" });
  assert.ok(JSON.parse(expected).ok, expected);
  ops.length = 0;
  const script = `
    import { startBridge } from ${JSON.stringify(new URL("./bridgeServer.ts", import.meta.url).href)};
    import { once } from "node:events";
    const bridge = startBridge();
    const server = bridge.listen(0);
    await once(server, "listening");
    try {
      const response = await fetch("http://127.0.0.1:" + server.address().port + "/bridge/burstCheck", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(["Fixture", { dir: ${JSON.stringify(dir)} }]),
      });
      if (response.status !== 200) throw Error(await response.text());
      console.log(JSON.stringify(await response.json()));
    } finally {
      bridge.stop();
      server.close();
    }
  `;
  const result = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { env, timeout: 10_000 });
  assert.deepEqual(JSON.parse(result.stdout), JSON.parse(expected).result);
  assert.equal(ops.filter(op => op === "ping").length, 3,
    "the relay identifies the host, the client negotiates and the helper confirms the older owner");
  assert.ok(ops.every(op => op === "ping"));
});

test("a lost reply from a supporting engine returns an uncertain receipt and sends one launch", async (t) => {
  const dir = mkdtempSync("/tmp/effort-lost-reply-");
  const sends: string[] = [];
  const server = createServer(socket => {
    socket.write('{"link":"up","engine":"typescript"}\n');
    createInterface({ input: socket }).on("line", line => {
      const { id, op, params } = JSON.parse(line);
      if (op === "ping") socket.write(JSON.stringify({
        id, result: { runtime: "typescript", protocol: { version: 1, operations: ["burst.create"] } },
      }) + "\n");
      if (op === "burst.create") {
        sends.push(params.requestId);
        socket.destroy();
      }
    });
  });
  server.listen(join(dir, "serve.sock"));
  await once(server, "listening");
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, SHELL: "/bin/sh", PATH: "/usr/bin:/bin" };
  const program = `
    import { startBridge } from ${JSON.stringify(new URL("./bridgeServer.ts", import.meta.url).href)};
    import { once } from "node:events";
    const bridge = startBridge();
    const http = bridge.listen(0);
    await once(http, "listening");
    try {
      const reply = await fetch("http://127.0.0.1:" + http.address().port + "/bridge/burst", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(["Fixture", { task: "Do the task", requestId: "known-id" }]),
      });
      if (reply.status !== 200) throw Error(await reply.text());
      console.log(JSON.stringify(await reply.json()));
    } finally {
      bridge.stop();
      http.close();
    }
  `;
  const result = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", program], { env, timeout: 10_000 });
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.phase, "uncertain");
  assert.equal(receipt.requestId, "known-id");
  assert.deepEqual(sends, ["known-id"]);
  assert.doesNotMatch(result.stderr, /rex-effort -e Fixture burst/);
});

test("confirmed bursts use an observed configured Board stream and keep legacy or uncertain invalidation", async t => {
  const dir = mkdtempSync("/tmp/effort-burst-refresh-");
  const revision = { host: "local", epoch: "current-host", sequence: 1, observedAt: "2026-12-13T00:00:00Z" };
  const server = createServer(socket => {
    const send = (value: object) => socket.write(JSON.stringify(value) + "\n");
    send({ link: "up", engine: "typescript", version: 1 });
    createInterface({ input: socket }).on("line", line => {
      const { id, op, params } = JSON.parse(line);
      if (op === "ping") {
        send({ id, result: { runtime: "typescript", protocol: { version: 1, operations: ["portfolio", "burst.create"] } } });
      } else if (op === "portfolio") {
        send({ version: 1, patch: { effort: "Fixture", fields: { at: revision.observedAt }, revision } });
        send({ id, version: 1, result: ["Fixture", "Older"].map(name => ({
          name, session: name, host: "local", effort: true, live: true, problems: [],
          needs_you: 0, live_bursts: 0, merge_ready: 0, last_activity: null, orchestrator: null, archived: null,
        })) });
      } else if (op === "burst.create") {
        const { requestId, effort } = params;
        const result = requestId === "uncertain"
          ? { phase: "uncertain", effort, requestId, message: "confirmation lost" }
          : { phase: "started", effort, requestId, block: "block:fixture", name: "Burst", label: "Burst", harness: "settled" };
        send({ id, version: 1, result });
      }
    });
  });
  server.listen(join(dir, "serve.sock"));
  await once(server, "listening");
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, SHELL: "/bin/sh", PATH: "/usr/bin:/bin" };
  const program = `
    import assert from "node:assert/strict";
    import { setTimeout as delay } from "node:timers/promises";
    import * as rex from ${JSON.stringify(new URL("./rexConnection.ts", import.meta.url).href)};
    import { handlers } from ${JSON.stringify(new URL("./handlers.ts", import.meta.url).href)};
    const changes = [];
    const off = rex.subscribe(event => { if (event.effort) changes.push(event.effort); });
    rex.start();
    try {
      await handlers.portfolio();
      assert.equal((await handlers.burst("Fixture", { task: "Normal", requestId: "known" })).phase, "started");
      await delay(350);
      assert.deepEqual(changes, []);
      assert.equal((await handlers.burst("Fixture", { task: "Uncertain", requestId: "uncertain" })).phase, "uncertain");
      assert.equal((await handlers.burst("Older", { task: "Older host", requestId: "older" })).phase, "started");
      await delay(350);
      assert.deepEqual(changes, ["Fixture", "Older"]);
    } finally { off(); rex.stop(); }
    process.exit(0);
  `;
  await promisify(execFile)(process.execPath, ["--input-type=module", "-e", program], { env, timeout: 10_000 });
});

test("the browser bridge returns a saved receipt while the engine is disconnected from Rex", async (t) => {
  const dir = mkdtempSync("/tmp/effort-offline-receipt-");
  const params = { effort: "Fixture", requestId: "known-id" };
  const receipt: OperationReceipt = {
    operation: "burst.create", host: "fixture-host", createdAt: "2026-12-13T00:00:00Z", updatedAt: "2026-12-13T00:00:00Z",
    result: { phase: "uncertain", ...params, message: "Launch confirmation was lost." }, evidence: { rexBlock: "unavailable" },
  };
  const requests: object[] = [];
  const server = createServer(socket => {
    socket.write('{"link":"down","engine":"typescript","version":1}\n');
    createInterface({ input: socket }).on("line", line => {
      const message = JSON.parse(line);
      if (message.op === "ping") socket.write(JSON.stringify({
        id: message.id, result: { runtime: "typescript", protocol: { version: 1, operations: ["operation.lookup"] } },
      }) + "\n");
      else {
        requests.push(message);
        socket.write(JSON.stringify({ id: message.id, version: 1, result: receipt }) + "\n");
      }
    });
  });
  server.listen(join(dir, "serve.sock"));
  await once(server, "listening");
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, SHELL: "/bin/sh", PATH: "/usr/bin:/bin" };
  const program = `
    import { startBridge } from ${JSON.stringify(new URL("./bridgeServer.ts", import.meta.url).href)};
    import { once } from "node:events";
    const bridge = startBridge();
    const http = bridge.listen(0);
    await once(http, "listening");
    try {
      const reply = await fetch("http://127.0.0.1:" + http.address().port + "/bridge/operationLookup", {
        method: "POST", headers: { "content-type": "application/json" },
        body: ${JSON.stringify(JSON.stringify([params.effort, params.requestId]))},
      });
      if (reply.status !== 200) throw Error(await reply.text());
      console.log(JSON.stringify(await reply.json()));
    } finally {
      bridge.stop();
      http.close();
    }
  `;
  const result = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", program], { env, timeout: 10_000 });
  assert.deepEqual(JSON.parse(result.stdout), receipt);
  assert.deepEqual(requests, [{ id: 2, op: "operation.lookup", version: 1, params }]);
});
