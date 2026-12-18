import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const closure = "2026-12-17T07:00:00.000Z";
const saved = "2026-12-17T06:59:59.000Z";

test("the private snapshot reads only the existing final handoff of the exact closed owner effort", async t => {
  const root = mkdtempSync(join(tmpdir(), "effort-handoff-snapshot-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  process.env.REX_EFFORT_HOME = root;
  process.env.REX_EFFORT_STATE = join(root, "state");
  const configs = join(root, "efforts");
  const state = join(root, "state", "Exact Effort");
  mkdirSync(configs);
  mkdirSync(state, { recursive: true });
  const configFile = join(configs, "Exact Effort.json");
  const stateFile = join(state, "state.json");
  const handoffFile = join(state, "handoff.md");
  writeFileSync(configFile, JSON.stringify({ session: "Other label", session_id: "session:fixture" }));
  utimesSync(configFile, new Date(saved), new Date(saved));
  writeFileSync(stateFile, JSON.stringify({ closed: closure }));
  writeFileSync(handoffFile, "# Final fixture\n");
  utimesSync(handoffFile, new Date(saved), new Date(saved));

  const { handoffSnapshot } = await import("./handoffSnapshot.ts");
  const observation = () => [configFile, stateFile, handoffFile].map(path => ({
    text: readFileSync(path, "utf8"), mtime: statSync(path).mtimeMs,
  }));
  const original = observation();
  const offline = async () => [];
  const standing = "Night Shift @ Ops: 🌙";
  const standingConfig = join(configs, standing + ".json");
  const standingDir = join(root, "state", standing);
  mkdirSync(standingDir);
  writeFileSync(standingConfig, JSON.stringify({ session: standing }));
  utimesSync(standingConfig, new Date(saved), new Date(saved));
  // The retired Python owner recorded whole/microseconds with an explicit +00:00 suffix.
  writeFileSync(join(standingDir, "state.json"), JSON.stringify({ closed: "2026-12-17T07:00:00.000123+00:00" }));
  writeFileSync(join(standingDir, "handoff.md"), "# Standing fixture\n");
  utimesSync(join(standingDir, "handoff.md"), new Date(saved), new Date(saved));
  assert.equal((await handoffSnapshot(standing, offline)).text, "# Standing fixture\n");
  writeFileSync(join(standingDir, "state.json"), JSON.stringify({ closed: "2026-12-32T07:00:00+00:00" }));
  await assert.rejects(handoffSnapshot(standing, offline), /closed/i);
  assert.deepEqual(await handoffSnapshot("Exact Effort", offline), {
    text: "# Final fixture\n", at: saved, final: true,
  });
  for (const effort of ["Other label", "exact effort", "missing", "../Exact Effort", "Exact Effort@peer", "session:fixture"]) {
    await assert.rejects(handoffSnapshot(effort, offline));
  }
  writeFileSync(join(configs, "Alias.json"), JSON.stringify({ state: stateFile }));
  await assert.rejects(handoffSnapshot("Alias", offline), /closed/i);
  await assert.rejects(handoffSnapshot("Exact Effort", async () => [
    { label: "Other label", session_id: "session:fixture" },
  ]), /closed/i);
  await assert.rejects(handoffSnapshot("Exact Effort", async () => [
    { label: "Other label", session_id: "session:replacement" },
  ]), /closed/i);
  assert.deepEqual(observation(), original);
  assert.deepEqual(readdirSync(state).sort(), ["handoff.md", "state.json"]);

  // Legacy reopen can take its lock before rebinding the session or modifying the state.
  await assert.rejects(handoffSnapshot("Exact Effort", async () => {
    writeFileSync(stateFile + ".reopen.lock", "");
    return [];
  }), /changed/i);
  await assert.rejects(handoffSnapshot("Exact Effort", offline), /closed/i);
  unlinkSync(stateFile + ".reopen.lock");
  utimesSync(configFile, new Date(closure), new Date(closure));
  await assert.rejects(handoffSnapshot("Exact Effort", offline), /closed/i);
  utimesSync(configFile, new Date(saved), new Date(saved));

  // Observe a concurrent writer exactly after the handoff read and before final verification.
  await assert.rejects(handoffSnapshot("Exact Effort", async () => {
    writeFileSync(stateFile, "{}");
    return [];
  }), /changed/i);
  assert.equal(readFileSync(stateFile, "utf8"), "{}");
  await assert.rejects(handoffSnapshot("Exact Effort", offline), /closed/i);

  writeFileSync(stateFile, JSON.stringify({ closed: closure }));
  await assert.rejects(handoffSnapshot("Exact Effort", async () => {
    writeFileSync(stateFile + ".replacement", JSON.stringify({ closed: closure }));
    renameSync(stateFile + ".replacement", stateFile);
    return [];
  }), /changed/i);
  await assert.rejects(handoffSnapshot("Exact Effort", async () => {
    writeFileSync(handoffFile, "Concurrent replacement");
    return [];
  }), /changed/i);
  assert.equal(readFileSync(handoffFile, "utf8"), "Concurrent replacement");
  utimesSync(handoffFile, new Date("2026-12-17T07:00:01.000Z"), new Date("2026-12-17T07:00:01.000Z"));
  await assert.rejects(handoffSnapshot("Exact Effort", offline), /handoff/i);

  writeFileSync(handoffFile, "x".repeat(256 * 1024 + 1));
  utimesSync(handoffFile, new Date(saved), new Date(saved));
  await assert.rejects(handoffSnapshot("Exact Effort", offline), /handoff/i);

  // A symlink could redirect the narrow read to another effort or private file.
  const foreign = join(root, "foreign.md");
  writeFileSync(foreign, "Foreign content");
  unlinkSync(handoffFile);
  await assert.rejects(handoffSnapshot("Exact Effort", offline), /handoff/i);
  symlinkSync(foreign, handoffFile);
  await assert.rejects(handoffSnapshot("Exact Effort", offline), /handoff/i);
});

test("a versioned private owner serves the snapshot with Rex offline and refuses an unversioned request", { timeout: 10_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "eft-handoff-wire-"));
  const configs = join(root, "efforts");
  const stateRoot = join(root, "state");
  const state = join(stateRoot, "Wire");
  const handoff = join(state, "handoff.md");
  mkdirSync(configs);
  mkdirSync(state, { recursive: true });
  const config = join(configs, "Wire.json");
  writeFileSync(config, JSON.stringify({ session: "Fixture wire" }));
  utimesSync(config, new Date(saved), new Date(saved));
  const stateFile = join(state, "state.json");
  writeFileSync(stateFile, JSON.stringify({ closed: closure }));
  const originalState = statSync(stateFile);
  writeFileSync(handoff, "# Wire fixture\n");
  utimesSync(handoff, new Date(saved), new Date(saved));

  const engine = fileURLToPath(new URL("../../bin/rex-effort-engine", import.meta.url));
  const child = spawn(process.execPath, [engine, "serve"], {
    cwd: root, env: { HOME: root, PATH: root, REX_EFFORT_HOME: root, REX_EFFORT_STATE: stateRoot },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const stopped = once(child, "close");
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  t.after(async () => {
    child.kill("SIGTERM");
    await stopped;
    rmSync(root, { recursive: true, force: true });
  });
  async function request(message: { id: number; [key: string]: unknown }) {
    child.stdin.write(JSON.stringify(message) + "\n");
    for (;;) {
      const line = await lines.next();
      assert.equal(line.done, false);
      const reply = JSON.parse(line.value!);
      if (reply.id === message.id) return reply;
    }
  }
  const ping = await request({ id: 1, op: "ping" });
  assert.equal(ping.result.link, false);
  assert.ok(ping.result.protocol.operations.includes("handoff.snapshot"));
  const op = "handoff.snapshot";
  const snapshot = await request({ version: 1, id: 2, op, params: { effort: "Wire" } });
  assert.deepEqual(snapshot.result, { text: "# Wire fixture\n", at: saved, final: true });
  const legacy = await request({ id: 3, op, effort: "Wire" });
  assert.match(legacy.error, /unknown op/);
  const wrongOwner = await request({ version: 1, id: 4, op, params: { effort: "Wire", host: "other" } });
  assert.equal(wrongOwner.code, "invalid_request");
  assert.equal(readFileSync(handoff, "utf8"), "# Wire fixture\n");
  assert.equal(statSync(handoff).mtime.toISOString(), saved);
  assert.equal(readFileSync(stateFile, "utf8"), JSON.stringify({ closed: closure }));
  assert.equal(statSync(stateFile).mtimeMs, originalState.mtimeMs);
  assert.equal(statSync(stateFile).ino, originalState.ino);
});
