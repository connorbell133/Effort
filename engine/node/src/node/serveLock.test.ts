import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ProcessProbe } from "./serveLock.ts";

const dir = mkdtempSync("/tmp/effort-serve-lock-");
process.env.REX_EFFORT_STATE = dir;
after(() => rmSync(dir, { recursive: true, force: true }));
const { isEngineOwnerCommand, readOwnerRecord, recordServeOwner, recoverStaleOwner, STALE_OWNER_MS } = await import("./serveLock.ts");
const { serveLockPath } = await import("../engine/core.ts");

type Fake = ProcessProbe & { signals: [number, string][] };
function fake(processes: Record<number, { command: string; ignores?: string[] }>, { listed = true } = {}): Fake {
  const live = new Map(Object.entries(processes).map(([pid, p]) => [Number(pid), p]));
  const signals: [number, string][] = [];
  return {
    signals,
    openers: () => (listed ? [...live.keys()] : null),
    command: pid => live.get(pid)?.command ?? null,
    alive: pid => live.has(pid),
    signal(pid, signal) {
      signals.push([pid, signal]);
      if (!live.get(pid)?.ignores?.includes(signal)) live.delete(pid);
    },
    leaseFree: () => live.size === 0,
    listening: async () => false,
  };
}
const stale = { heldSince: Date.now() - STALE_OWNER_MS - 1, log: () => {} };

test("only an Effort engine owner's command line counts as an owner", () => {
  for (const command of [
    "node /Users/c/Development/core/Effort/bin/rex-effort-engine serve --daemon",
    "/Applications/Effort.app/Contents/MacOS/Effort /Applications/Effort.app/Contents/Resources/engine/bin/rex-effort-engine serve --daemon",
    "node /opt/effort/bin/rex-effort serve",
  ]) assert.ok(isEngineOwnerCommand(command), command);
  for (const command of [
    "node /opt/effort/bin/rex-effort-engine serve --connect",
    "node /opt/effort/bin/rex-effort-engine serve --connect-only",
    "node /opt/effort/bin/rex-effort-engine desktop-read board {}",
    "vim /Users/c/.local/state/rex-effort/serve.lock",
    "node /opt/other/bin/not-rex-effort-engine serve",
  ]) assert.ok(!isEngineOwnerCommand(command), command);
});

test("an owner records its pid and phase in the lease", () => {
  recordServeOwner("listening");
  assert.deepEqual({ ...readOwnerRecord(), at: 0 }, { pid: process.pid, phase: "listening", at: 0 });
  writeFileSync(serveLockPath, "");
  assert.equal(readOwnerRecord(), null, "an older owner leaves the lease empty");
});

test("a held lease is left alone while the holder may still bind or finish stopping", async () => {
  const probe = fake({ 4242: { command: "node /x/bin/rex-effort-engine serve --daemon" } });
  assert.equal(await recoverStaleOwner({ ...stale, heldSince: Date.now(), probe }), "waiting");
  writeFileSync(serveLockPath, JSON.stringify({ pid: 4242, phase: "stopping", at: Date.now() - 1_000 }));
  assert.equal(await recoverStaleOwner({ ...stale, probe }), "waiting");
  assert.deepEqual(probe.signals, []);
  writeFileSync(serveLockPath, "");
});

test("a stuck engine owner is stopped, with SIGKILL when it ignores SIGTERM", async () => {
  const polite = fake({ 4242: { command: "node /x/bin/rex-effort-engine serve --daemon" } });
  assert.equal(await recoverStaleOwner({ ...stale, probe: polite }), "recovered");
  assert.deepEqual(polite.signals, [[4242, "SIGTERM"]]);

  const stubborn = fake({ 4243: { command: "node /x/bin/rex-effort-engine serve --daemon", ignores: ["SIGTERM"] } });
  assert.equal(await recoverStaleOwner({ ...stale, probe: stubborn }), "recovered");
  assert.deepEqual(stubborn.signals, [[4243, "SIGTERM"], [4243, "SIGKILL"]]);

  // A listening record whose socket is gone is no reason to wait.
  writeFileSync(serveLockPath, JSON.stringify({ pid: 4244, phase: "listening", at: Date.now() }));
  const unreachable = fake({ 4244: { command: "node /x/bin/rex-effort-engine serve --daemon" } }, { listed: false });
  assert.equal(await recoverStaleOwner({ ...stale, probe: unreachable }), "recovered");
  assert.deepEqual(unreachable.signals, [[4244, "SIGTERM"]], "without lsof the recorded pid is used");
  writeFileSync(serveLockPath, "");
});

test("an owner that binds its socket while it is being identified is left running", async () => {
  const late = { ...fake({ 4245: { command: "node /x/bin/rex-effort-engine serve --daemon" } }), listening: async () => true };
  assert.equal(await recoverStaleOwner({ ...stale, probe: late }), "waiting");
  assert.deepEqual(late.signals, []);
});

test("a holder that is not an engine owner, or cannot be found, is reported and never signalled", async () => {
  const other = fake({ 5151: { command: "vim " + serveLockPath } });
  await assert.rejects(recoverStaleOwner({ ...stale, probe: other }),
    (error: any) => error.exitCode === 75 && /pid 5151 \(vim /.test(error.message) && /Quit that process/.test(error.message));
  assert.deepEqual(other.signals, []);

  const mixed = fake({ 5152: { command: "node /x/bin/rex-effort-engine serve --daemon" }, 5153: { command: "perl -e flock" } });
  await assert.rejects(recoverStaleOwner({ ...stale, probe: mixed }), { exitCode: 75 });
  assert.deepEqual(mixed.signals, []);

  const hidden = { ...fake({}, { listed: false }), leaseFree: () => false };
  await assert.rejects(recoverStaleOwner({ ...stale, probe: hidden }), (error: any) =>
    error.exitCode === 75 && /lsof is unavailable/.test(error.message) && error.message.includes(join(dir, "serve.lock")));
});
