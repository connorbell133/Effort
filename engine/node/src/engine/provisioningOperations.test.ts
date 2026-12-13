import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { basename, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { serveLink } from "../node/engineClient.ts";
import type { EngineOperation, EngineParams, EngineResult } from "../shared/engineProtocol.ts";
import { acquireLock } from "./core.ts";

async function send<K extends EngineOperation>(peer: ReturnType<typeof serveLink>, op: K, params: EngineParams<K>): Promise<EngineResult<K>> {
  for (let attempt = 0; ; attempt++) {
    try { return await peer.requestEngine(op, params); }
    catch (error) {
      // A worker can reply before releasing its slot. Retry only the explicit pre-admission rejection.
      if (attempt === 20 || !(error instanceof Error) || error.message !== "The engine is busy running commands. Try again.") throw error;
      await delay(30);
    }
  }
}

async function waitFor(predicate: () => boolean) {
  for (let i = 0; i < 250; i++) {
    if (predicate()) return;
    await delay(30);
  }
  throw Error("The provisioning fixture did not reach its expected state");
}

test("typed provisioning deduplicates effort and project ownership and never resends a lost Rex create", { timeout: 40_000 }, async t => {
  const dir = realpathSync(mkdtempSync("/tmp/effort-provision-"));
  const repo = join(dir, "repo");
  const socket = join(dir, "state", "serve.sock");
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: join(dir, "state"),
    PATH: dir + ":/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  const entry = fileURLToPath(new URL("../../bin/rex-effort", import.meta.url));
  const rexDB = join(dir, "sessions.json");
  const rows = (): { label: string; session_id: string; block: string }[] => JSON.parse(readFileSync(rexDB, "utf8"));
  let daemon: ChildProcess | undefined;
  let connection: ReturnType<typeof serveLink> | undefined;
  t.after(async () => {
    connection?.stop();
    writeFileSync(join(dir, "release-create"), "");
    if (daemon && daemon.exitCode === null && daemon.signalCode === null) {
      const done = once(daemon, "exit", { signal: AbortSignal.timeout(5000) });
      daemon.kill("SIGTERM");
      await done.catch(() => daemon?.kill("SIGKILL"));
    }
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { env });
  git("init", "-qb", "main");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "fixture");
  writeFileSync(join(dir, "sessions.json"), "[]");
  writeFileSync(join(dir, "burst.json"), JSON.stringify({
    agents: { fixture: { cmd: "fixture", kind: "opencode", resume: "fixture --resume {thread}" } }, profiles: { fixture: { agent: "fixture" } },
    default: "fixture", worktrees: join(dir, "trees"),
  }));
  writeFileSync(join(dir, "fixture"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  writeFileSync(join(dir, "rex"), "#!" + process.execPath + "\n" + readFileSync(new URL("./fixtures/provisioning-rex.cjs", import.meta.url), "utf8"), { mode: 0o700 });
  async function start() {
    daemon = spawn(process.execPath, [entry, "serve", "--daemon"], { cwd: repo, env, stdio: ["ignore", "ignore", "inherit"] });
    await waitFor(() => existsSync(socket));
    const peer = serveLink({ start: () => createConnection(socket), engine: "typescript", onEvent() {}, onState() {} });
    connection = peer;
    peer.start();
    await waitFor(peer.up);
    return peer;
  }
  const peer = await start();
  const selection = { host: "local" as const, checkout: repo };
  const project = await send(peer, "project.inspect", selection);
  assert.equal(project.key, JSON.stringify(["local", repo]));
  const command = { ...selection, expectedProject: project.key, name: "Typed Effort", requestId: "one-effort", agent: "fixture" };
  const [a, b] = await Promise.all([send(peer, "effort.create", command), send(peer, "effort.create", command)]);
  assert.ok([a.phase, b.phase].includes("complete"), JSON.stringify([a, b]));
  const created = await send(peer, "effort.create", command);
  assert.equal(created.phase, "complete");
  assert.equal(rows().filter(row => row.label === command.name).length, 1);
  await assert.rejects(send(peer, "effort.create", { ...command, name: "Different" }), /already belongs/);

  const lead = { ...selection, expectedProject: project.key, agent: "fixture" };
  const [leadA, leadB] = await Promise.all([
    send(peer, "project.lead.open", { ...lead, requestId: "lead-a" }),
    send(peer, "project.lead.open", { ...lead, requestId: "lead-b" }),
  ]);
  assert.equal(leadA.phase, "complete", JSON.stringify(leadA));
  assert.equal(leadB.phase, "complete", JSON.stringify(leadB));
  if (leadA.phase === "complete" && leadB.phase === "complete") assert.equal(leadA.effort.orchestrator, leadB.effort.orchestrator);
  assert.equal(rows().filter(row => row.label.includes(" lead-")).length, 1);

  const interrupted = { ...command, name: "Interrupted", requestId: "lost-effort" };
  const pending = send(peer, "effort.create", interrupted).then(() => false, error => error.afterDispatch === true);
  await waitFor(() => existsSync(join(dir, "created-without-ack")));
  const exited = once(daemon!, "exit");
  daemon!.kill("SIGKILL");
  await exited;
  peer.stop();
  assert.equal(await pending, true);
  writeFileSync(join(dir, "release-create"), "");
  const after = await start();
  assert.equal((await send(after, "provisioning.lookup", { requestId: interrupted.requestId }))?.phase, "uncertain");
  assert.equal((await send(after, "provisioning.resume", { requestId: interrupted.requestId }))?.phase, "uncertain");
  assert.equal((await send(after, "effort.create", interrupted)).phase, "uncertain");
  assert.equal(rows().filter(row => row.label === interrupted.name).length, 1);
  assert.equal(rows().length, 3, "one effort, one lead, and the single unacknowledged session");

  const oldLead = rows().find(row => row.label.includes(" lead-"))!;
  if (leadA.phase !== "complete") throw Error("Missing original lead");
  const statePath = join(dir, "state", basename(leadA.effort.path, ".json"), "state.json");
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  state.transcripts[oldLead.block] = { session_id: "fixture-conversation", kind: "opencode" };
  writeFileSync(statePath, JSON.stringify(state));
  writeFileSync(rexDB, JSON.stringify(rows().filter(row => row.session_id !== oldLead.session_id)));

  const reopened = { ...lead, requestId: "lead-reopen" };
  writeFileSync(join(dir, "delay-lead"), "");
  const preparing = await send(after, "project.lead.open", reopened);
  assert.equal(preparing.phase, "uncertain", JSON.stringify(preparing));
  if (preparing.phase === "uncertain") assert.equal(preparing.problem?.code, "lead_starting", JSON.stringify(preparing));
  const replacement = rows().find(row => row.label === oldLead.label)!;
  assert.notEqual(replacement.session_id, oldLead.session_id);
  rmSync(join(dir, "delay-lead"));
  const finished = await send(after, "provisioning.resume", { requestId: reopened.requestId });
  assert.equal(finished?.phase, "complete", JSON.stringify(finished));
  if (finished?.phase === "complete") assert.equal(finished.effort.orchestrator, replacement.block);
  assert.deepEqual(await send(after, "project.lead.open", reopened), finished);
  assert.deepEqual(rows().filter(row => row.label.includes(" lead-")), [replacement]);

  const manual = { label: "Manual Effort", session_id: "session:manual-fixture", block: "block:manual-fixture" };
  writeFileSync(rexDB, JSON.stringify([...rows(), manual]));
  const registration = { host: "local" as const, requestId: "register-effort", session: manual.session_id };
  const registered = await send(after, "effort.init", registration);
  assert.equal(registered.phase, "complete", JSON.stringify(registered));
  assert.deepEqual(await send(after, "provisioning.lookup", { requestId: registration.requestId }), registered);
  assert.deepEqual(rows().filter(row => row.label === manual.label), [manual]);

  const blocked = { label: "Blocked Effort", session_id: "session:blocked-fixture", block: "block:blocked-fixture" };
  writeFileSync(rexDB, JSON.stringify([...rows(), blocked]));
  const requestId = "cancel-registration";
  const release = (await acquireLock(join(dir, "effort-creation", "Blocked-Effort.lock")))!;
  try {
    const waiting = send(after, "effort.init", { host: "local", requestId, session: blocked.session_id }).catch(() => null);
    await waitFor(() => existsSync(join(dir, "state", "provisioning-receipts", requestId + ".json")));
    const cleanExit = once(daemon!, "exit", { signal: AbortSignal.timeout(5000) });
    daemon!.kill("SIGTERM");
    assert.deepEqual(await cleanExit, [0, null], "shutdown drains the registration with the name still locked");
    after.stop();
    await waiting;
    assert.equal(existsSync(join(dir, "efforts", "Blocked-Effort.json")), false);
    const restarted = await start();
    assert.equal((await send(restarted, "provisioning.lookup", { requestId }))?.phase, "failed");
  } finally { release(); }
});
