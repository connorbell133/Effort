import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createClient, type Client, type Receiver } from "@effort/client-ts";
import { burstCases, dependentError, dependentOverrides, effort, lostReplyError, parent, provisioning, started, task }
  from "./fixtures/burst-parity/cases.ts";

type Call = { op: string; params: Record<string, unknown> };
type Reply = { result: unknown } | { code: string; error: string } | "rex-link-down" | "withhold";
type BurstHandlers = Pick<typeof import("./handlers.ts").handlers, "burst" | "burstCheck" | "newEffort" | "operationLookup">;
const capabilities = ["burst.check", "burst.create", "operation.lookup", "project.inspect", "effort.create", "provisioning.resume"];

function scriptedPeer() {
  const calls: Call[] = [];
  let replies: Reply[] = [];
  let receiver: Receiver;
  let advertised = capabilities;
  const send = (frame: object) => receiver.line(JSON.stringify(frame));
  const link = (state: "up" | "down") => send({ link: state, engine: "typescript", version: 1 });
  return {
    connect(next: Receiver) {
      receiver = next;
      queueMicrotask(() => link("up"));
      return {
        write(line: string) {
          const { id, op, params, version } = JSON.parse(line);
          if (op === "ping") {
            send({ id, result: { runtime: "typescript", protocol: { version: 1, operations: advertised } } });
            return;
          }
          calls.push({ op, params });
          assert.equal(version, 1, "Expected a negotiated request for " + op);
          const reply = replies.shift();
          assert.ok(reply, "Unexpected engine request: " + op);
          if (reply === "rex-link-down") {
            link("down");
            link("up");
          } else if (reply !== "withhold") {
            send({ id, version: 1, ...reply });
          }
        },
        close() {},
      };
    },
    expect(...next: Reply[]) {
      assert.equal(replies.length, 0, "Previous script did not receive its expected requests");
      replies = next;
    },
    observed() {
      assert.equal(replies.length, 0, "Script did not receive its expected requests");
      return calls.splice(0);
    },
    removeBurstCapability() {
      advertised = capabilities.filter(op => op !== "burst.create");
      link("down");
      link("up");
    },
  };
}

test("desktop and gateway share the same burst and provisioning cases", { timeout: 20_000 }, async t => {
  const dir = mkdtempSync("/tmp/effort-burst-parity-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fallbackLog = join(dir, "fallback.jsonl");
  const projectKey = JSON.stringify(["local", dir]);
  const env = process.env;
  process.env = {
    ...env, HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, SHELL: "/bin/sh", PATH: "/usr/bin:/bin",
    REX_EFFORT_ENGINE_ENTRY: fileURLToPath(new URL("./fixtures/burst-parity/installed-engine.cjs", import.meta.url)),
  };
  t.after(() => { process.env = env; });

  const [{ handlers: desktop, setSetupJournal }, rex] = await Promise.all([import("./handlers.ts"), import("./rexConnection.ts")]);
  const gatewayModule = new URL("browserOperations.js", import.meta.resolve("@effort/gateway"));
  const { browserSdkHandlers } = await import(gatewayModule.href) as {
    browserSdkHandlers(client: Client, changed: () => void, journal: unknown): { handlers: BurstHandlers };
  };
  const { gatewayProvisioningJournal } = await import(new URL("provisioningJournal.js", gatewayModule).href);
  const socket = join(dir, "serve.sock");
  setSetupJournal(dir);
  const peers = { desktop: scriptedPeer(), gateway: scriptedPeer() };
  const local = createClient({ connect: peers.gateway.connect });
  const gateway = browserSdkHandlers(local, () => {}, gatewayProvisioningJournal(dir, socket)).handlers;
  local.start();
  rex.start({
    connect({ onEvent, onState }) {
      return createClient({ onEvent, onState, connect: peers.desktop.connect });
    },
    trace: (_op, run) => run({}),
  });
  t.after(() => { local.stop(); rex.stop(); });
  const surfaces = { desktop, gateway } as const;
  const names = ["desktop", "gateway"] as const;

  for (const row of burstCases) {
    await t.test(row.id, async () => {
      const request = { ...row.options, task, requestId: row.id };
      const result = { effort, requestId: row.id, ...row.result };
      for (const name of names) {
        peers[name].expect({ result });
        assert.deepEqual(await surfaces[name].burst(effort, request), result, name);
        assert.deepEqual(peers[name].observed(), [{ op: "burst.create", params: { effort, ...request } }], name);
      }
    });
  }

  await t.test("dependent preflight preserves the predecessor and disallows checkout overrides", async () => {
    const selection = { after: parent, parent, profile: "Backend" };
    const result = {
      agent: "codex", kind: "codex", model: null, model_source: "default",
      skills: [], unavailable: [], discoverable: [], layout: { refused: null },
    };
    for (const name of names) {
      const api = surfaces[name];
      peers[name].expect({ result });
      assert.deepEqual(await api.burstCheck(effort, selection), result, name);
      assert.deepEqual(peers[name].observed(), [{ op: "burst.check", params: { effort, ...selection } }], name);
      for (const option of dependentOverrides) {
        const invalid = { ...selection, ...option };
        await assert.rejects(api.burstCheck(effort, invalid), { message: dependentError }, name);
        await assert.rejects(api.burst(effort, { ...invalid, task, requestId: "invalid-checkout" }), { message: dependentError }, name);
      }
      assert.deepEqual(peers[name].observed(), [], name);
    }
  });

  await t.test("engine admission denial is preserved", async () => {
    const request = { task, requestId: "denied" };
    const message = "The selected block no longer owns the checkout.";
    for (const name of names) {
      peers[name].expect({ error: message, code: "invalid_request" });
      await assert.rejects(surfaces[name].burst(effort, request), { code: "invalid_request", message });
      assert.deepEqual(peers[name].observed(), [{ op: "burst.create", params: { effort, ...request } }], name);
    }
  });

  await t.test("a late refusal or malformed write reply leaves the original burst uncertain", async () => {
    for (const reply of [
      { error: "Operation refused after dispatch.", code: "unsupported_operation" },
      { result: { phase: "started", invalid: "missing the started receipt fields" } },
    ]) {
      for (const name of names) {
        const peer = peers[name];
        const requestId = "late-reply";
        const request = { task, requestId };
        const target = { effort, requestId };
        peer.expect(reply, { result: null });
        assert.deepEqual(await surfaces[name].burst(effort, request), { ...target, phase: "uncertain", message: lostReplyError });
        assert.equal(await surfaces[name].operationLookup(effort, requestId), null);
        assert.deepEqual(peer.observed(), [
          { op: "burst.create", params: { effort, ...request } },
          { op: "operation.lookup", params: target },
        ], name);
      }
    }
  });

  const nativeTimeout = globalThis.setTimeout;
  let shortenDeadlines = false;
  const deadlines: number[] = [];
  t.mock.method(globalThis, "setTimeout", (callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    if (shortenDeadlines && delay !== undefined && delay >= 120_000) {
      deadlines.push(delay);
      return nativeTimeout(callback, 0, ...args);
    }
    return nativeTimeout(callback, delay, ...args);
  });

  for (const scenario of ["rex-link-down", "withhold"] as const) {
    const cause = scenario === "withhold" ? "the reply deadline" : "the Rex link drops";
    await t.test("reconcile the original burst after " + cause, async () => {
      const request = { task, requestId: "burst-" + scenario };
      const id = { effort, requestId: request.requestId };
      const receipt = {
        operation: "burst.create", host: "local", createdAt: "2026-12-13T00:00:00Z", updatedAt: "2026-12-13T00:00:01Z",
        result: { ...id, ...started }, evidence: { rexBlock: "present" },
      };
      for (const name of names) {
        const api = surfaces[name];
        const peer = peers[name];
        peer.expect(scenario, { result: receipt });
        shortenDeadlines = scenario === "withhold";
        try {
          assert.deepEqual(await api.burst(effort, request), { ...id, phase: "uncertain", message: lostReplyError }, name);
        } finally { shortenDeadlines = false; }
        assert.deepEqual(deadlines.splice(0), scenario === "withhold" ? [125_000] : []);
        assert.deepEqual(await api.operationLookup(effort, request.requestId), receipt);
        assert.deepEqual(peer.observed(), [
          { op: "burst.create", params: { effort, ...request } },
          { op: "operation.lookup", params: id },
        ], name);
      }
    });
  }

  await t.test("provisioning retry only checks the original receipt at the shared deadline", async () => {
    const proposal = { name: effort, dir };
    const inspect = { op: "project.inspect", params: { host: "local", checkout: dir } };
    const project = { result: { host: "local", key: projectKey, name: effort, root: dir, selected: dir, known: null } };
    for (const name of names) {
      const api = surfaces[name];
      const peer = peers[name];
      const options = proposal;
      peer.expect(project, "withhold");
      shortenDeadlines = true;
      let requestId = "";
      try {
        await assert.rejects(api.newEffort(options), error => {
          assert.ok(error instanceof Error);
          const id = error.message.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i);
          assert.ok(id, "An uncertain provisioning outcome must identify the original request");
          requestId = id[0];
          assert.equal(error.message, `Effort has not confirmed this setup request. Retry the same action to check its receipt (${requestId}).`);
          return true;
        });
      } finally { shortenDeadlines = false; }
      const create = { op: "effort.create", params: {
        host: "local", name: effort, checkout: dir, expectedProject: projectKey, requestId,
      } };
      assert.deepEqual(peer.observed(), [inspect, create], name);
      assert.deepEqual(deadlines.splice(0), [provisioning.deadline], name);
      const lookup = { op: "provisioning.resume", params: { requestId } };
      const afterRestart = name === "desktop" ? api : browserSdkHandlers(local, () => {}, gatewayProvisioningJournal(dir, socket)).handlers;
      const completed = { result: { phase: "complete", operation: "effort.create", requestId, effort: provisioning.effort } };
      for (const result of [
        null,
        { ...completed.result, requestId: "other-request" },
        { ...completed.result, operation: "effort.init" },
        { phase: "in_progress", operation: "effort.create", requestId, message: "Busy." },
      ]) {
        peer.expect({ result });
        await assert.rejects(afterRestart.newEffort(options), new RegExp(requestId));
        assert.deepEqual(peer.observed(), [lookup], name);
      }
      peer.expect(completed);
      assert.deepEqual(await afterRestart.newEffort(options), provisioning.effort);
      assert.deepEqual(peer.observed(), [lookup], name);
    }
  });

  await t.test("browser-supplied provisioning IDs stay bound to the prepared intent and need owner attestation", async () => {
    const peer = peers.gateway;
    const explicit = { name: effort, dir, requestId: "browser-provisioning" };
    const project = { host: "local", key: projectKey, name: effort, root: dir, selected: dir, known: null };
    const inspect = { op: "project.inspect", params: { host: "local", checkout: dir } };
    const create = { op: "effort.create", params: { host: "local", name: effort, checkout: dir,
      expectedProject: projectKey, requestId: explicit.requestId } };
    peer.expect({ result: project }, "rex-link-down");
    await assert.rejects(gateway.newEffort(explicit), /browser-provisioning/);
    assert.deepEqual(peer.observed(), [inspect, create]);

    const restarted = browserSdkHandlers(local, () => {}, gatewayProvisioningJournal(dir, socket)).handlers;
    await assert.rejects(restarted.newEffort(explicit), /browser-provisioning/);
    await assert.rejects(restarted.newEffort({ ...explicit, name: "Other" }), /different setup action/);
    assert.deepEqual(peer.observed(), []);

    const attested = { ...explicit, name: "Attested", requestId: "browser-attested" };
    peer.expect({ result: project }, { result: {
      phase: "uncertain", operation: "effort.create", requestId: attested.requestId, message: "The request is recorded.",
    } });
    await assert.rejects(restarted.newEffort(attested), /browser-attested/);
    assert.deepEqual(peer.observed(), [inspect, { ...create, params: {
      ...create.params, name: attested.name, requestId: attested.requestId,
    } }]);
    const result = { ...provisioning.effort, name: attested.name };
    peer.expect({ result: { phase: "complete", operation: "effort.create", requestId: attested.requestId, effort: result } });
    assert.deepEqual(await gateway.newEffort(attested), result);
    assert.deepEqual(peer.observed(), [{ op: "provisioning.resume", params: { requestId: attested.requestId } }]);
  });

  await t.test("only the local desktop can fall back before dispatch", async () => {
    assert.equal(existsSync(fallbackLog), false, "supported or uncertain writes must never reach standalone fallback");
    const request = { task, requestId: "older-owner" };
    for (const name of names) peers[name].removeBurstCapability();
    assert.deepEqual(await desktop.burst(effort, request), { ...started, effort, requestId: request.requestId });
    assert.deepEqual(await gateway.burst(effort, request), {
      phase: "failed", effort, requestId: request.requestId, message: "The running engine does not launch bursts, so this burst was not sent.",
    });
    for (const name of names) assert.deepEqual(peers[name].observed(), [], name);
    const fallback = readFileSync(fallbackLog, "utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(fallback, [{ op: "burst.create", params: { effort, ...request } }]);
  });
});
