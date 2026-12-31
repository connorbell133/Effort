import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { serveLockPath, serveSocketPath, tryAcquireLock } from "../engine/core.ts";

/**
 * serve.lock is the owner's lease and serve.sock is how clients reach it. A process that holds the lease without a
 * socket blocks every client and every new owner, so a starter that sees that state for long enough stops the holder.
 *
 * An owner records its pid and phase in serve.lock. An owner from an older build records nothing, so the holder is
 * found by who has the file open (lsof), and only a process whose command line is an Effort engine owner is stopped.
 */

/** How long a held lease without a socket is left alone. Startup binds the socket within milliseconds of the lease. */
export const STALE_OWNER_MS = 3_000;
/** A recorded owner that is starting or stopping gets this long from its record, then counts as stuck. */
export const OWNER_PHASE_GRACE_MS = 15_000;
const TERM_WAIT_MS = 2_000;
const KILL_WAIT_MS = 2_000;

export type OwnerPhase = "starting" | "listening" | "stopping";
export type OwnerRecord = { pid: number; phase: OwnerPhase; at: number };

/** Exit code for a client that found the lease held by a process it could not stop, or an owner that never answers (EX_TEMPFAIL). */
export const STUCK_OWNER_EXIT = 75;
const stuck = (message: string) => Object.assign(new Error(message), { exitCode: STUCK_OWNER_EXIT, code: "engine_lock_held" });

/** Record this owner in the lease it holds. Best effort: a failed write leaves recovery to lsof. */
export function recordServeOwner(phase: OwnerPhase, path = serveLockPath) {
  try {
    writeFileSync(path, JSON.stringify({ pid: process.pid, phase, at: Date.now() }) + "\n", { mode: 0o600 });
  } catch {}
}

export function readOwnerRecord(path = serveLockPath): OwnerRecord | null {
  try {
    const record = JSON.parse(readFileSync(path, "utf8"));
    if (Number.isInteger(record?.pid) && record.pid > 1 && ["starting", "listening", "stopping"].includes(record.phase)
      && Number.isFinite(record.at)) return record;
  } catch {}
  return null;
}

/** An Effort engine owner: `… rex-effort[-engine] serve …`, never a `serve --connect` relay. */
export function isEngineOwnerCommand(command: string) {
  return /(?:^|[\s/])rex-effort(?:-engine)?(?:\.[cm]?[jt]s)?\s+serve(?:\s|$)/.test(command) && !/\s--connect(?:-only)?(?:\s|$)/.test(command);
}

export type ProcessProbe = {
  /** The pids with the file open, or null when that cannot be listed on this machine. */
  openers(path: string): number[] | null;
  command(pid: number): string | null;
  alive(pid: number): boolean;
  signal(pid: number, signal: NodeJS.Signals): void;
  /** Whether the lease is free now. */
  leaseFree(): boolean;
  /** Whether an owner accepts connections on serve.sock now. */
  listening(): Promise<boolean>;
};

function firstRun(files: string[], args: string[]) {
  for (const file of files) {
    const result = spawnSync(file, args, { encoding: "utf8", timeout: 3_000, stdio: ["ignore", "pipe", "ignore"] });
    if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") continue;
    return result;
  }
  return null;
}

export const systemProbe: ProcessProbe = {
  openers(path) {
    // A GUI app's PATH may lack /usr/sbin, where macOS keeps lsof.
    const result = firstRun(["/usr/sbin/lsof", "/usr/bin/lsof", "lsof"], ["-t", "--", path]);
    if (!result || result.error || (result.status !== 0 && result.status !== 1)) return null;
    return result.stdout.split(/\s+/).filter(Boolean).map(Number).filter(pid => Number.isInteger(pid) && pid > 1);
  },
  command(pid) {
    const result = firstRun(["/bin/ps", "/usr/bin/ps", "ps"], ["-o", "command=", "-p", String(pid)]);
    return result?.status === 0 ? result.stdout.trim() || null : null;
  },
  alive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  },
  signal(pid, signal) {
    try { process.kill(pid, signal); } catch {}
  },
  leaseFree() {
    const release = tryAcquireLock(serveLockPath);
    release?.();
    return !!release;
  },
  listening() {
    return new Promise(resolve => {
      const socket = createConnection({ path: serveSocketPath });
      const done = (up: boolean) => {
        clearTimeout(timer);
        socket.destroy();
        resolve(up);
      };
      const timer = setTimeout(() => done(false), 1_000);
      socket.once("connect", () => done(true));
      socket.once("error", () => done(false));
    });
  },
};

async function holders(probe: ProcessProbe, record: OwnerRecord | null) {
  const first = probe.openers(serveLockPath);
  if (first === null) return { listed: false, pids: record && probe.alive(record.pid) ? [record.pid] : [] };
  // Another client probing the lease has the file open for a moment: keep the pids seen twice.
  await delay(250);
  const second = new Set(probe.openers(serveLockPath) ?? first);
  return { listed: true, pids: [...new Set(first)].filter(pid => second.has(pid)) };
}

async function waitFor(done: () => boolean, ms: number, signal?: AbortSignal) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (done()) return true;
    await delay(100, undefined, { signal });
  }
  return done();
}

export type StaleOwnerOptions = {
  /** When this client first saw the lease held with no socket. */
  heldSince: number;
  signal?: AbortSignal;
  probe?: ProcessProbe;
  log?: (line: string) => void;
  now?: () => number;
};

/**
 * Called while the lease is held and serve.sock does not answer. Resolves "waiting" while the holder may still be
 * starting or stopping, and "recovered" once a stuck engine owner was stopped and the lease is free. Throws an
 * error with exit code 75 when the holder cannot be identified as an engine owner or does not stop.
 */
export async function recoverStaleOwner({
  heldSince, signal, probe = systemProbe, log = line => console.error(line), now = Date.now,
}: StaleOwnerOptions): Promise<"waiting" | "recovered"> {
  const at = now();
  if (at - heldSince < STALE_OWNER_MS) return "waiting";
  const record = readOwnerRecord();
  if (record && record.phase !== "listening" && at - record.at < OWNER_PHASE_GRACE_MS && probe.alive(record.pid)) return "waiting";

  const found = await holders(probe, record);
  signal?.throwIfAborted();
  if (probe.leaseFree()) return "recovered";
  const others = found.pids.filter(pid => pid !== process.pid);
  const described = others.map(pid => ({ pid, command: probe.command(pid) ?? "" }));
  const owners = described.filter(({ command }) => isEngineOwnerCommand(command));
  const where = `${serveLockPath} is held but nothing answers on ${serveSocketPath}`;
  if (owners.length !== 1 || owners.length !== described.length) {
    const list = described.length ? described.map(({ pid, command }) => `pid ${pid}${command ? ` (${command})` : ""}`).join(", ") : null;
    throw stuck(list
      ? `The Effort engine cannot start: ${where}, and Effort will not stop ${list} itself. Quit that process and retry.`
      : `The Effort engine cannot start: ${where}, and Effort could not find the process holding it`
        + (found.listed ? "." : " (lsof is unavailable).") + ` Run lsof ${serveLockPath}, quit that process and retry.`);
  }

  const { pid, command } = owners[0];
  // The holder may have bound the socket while it was being identified: then it is healthy, not stuck.
  if (await probe.listening()) return "waiting";
  log(`rex-effort: stopping engine pid ${pid}, which holds ${serveLockPath} without listening on ${serveSocketPath} (${command})`);
  probe.signal(pid, "SIGTERM");
  if (!await waitFor(() => !probe.alive(pid) || probe.leaseFree(), TERM_WAIT_MS, signal)) {
    log(`rex-effort: engine pid ${pid} did not stop after SIGTERM; sending SIGKILL`);
    probe.signal(pid, "SIGKILL");
    if (!await waitFor(() => !probe.alive(pid) || probe.leaseFree(), KILL_WAIT_MS, signal))
      throw stuck(`The Effort engine cannot start: engine pid ${pid} holds ${serveLockPath} without listening and did not stop. Quit it and retry.`);
  }
  return "recovered";
}

/** How long a standby waits between tries for serve.lock while a healthy owner answers: doubling, then steady. */
export const STANDBY_WAIT_MS = { first: 100, max: 1_000 } as const;

export type LeaseWait<T> = {
  /** Try for serve.lock once: its release, or null while another process holds it. */
  acquire(): Promise<(() => void) | null>;
  /** True when the holder answers on serve.sock (a healthy owner). */
  ownerAnswers(): Promise<boolean>;
  /** The holder does not answer: recoverStaleOwner, with when it was first seen that way. */
  recover(heldSince: number): Promise<"waiting" | "recovered">;
  /** Asked before each try: something other than the lease to end the wait with, such as a client connection. */
  instead?(): Promise<T | null>;
  /** Asked after a failed try: true to stop waiting with nothing. */
  giveUp?(): boolean;
  wait?(ms: number): Promise<unknown>;
  now?(): number;
};

/**
 * Wait until this process owns serve.lock, or `instead` gives something else. Every failed try waits before the next,
 * a healthy owner included: a standby (the launch agent's daemon while the app's engine runs) checks back once a
 * second at most and uses no CPU between, rather than reconnecting to the owner's socket in a tight loop (EFT-338).
 */
export async function awaitServeLease<T>(o: LeaseWait<T>): Promise<{ lease: () => void } | { instead: T } | null> {
  const wait = o.wait ?? (ms => delay(ms)), now = o.now ?? Date.now;
  let heldSince = now();
  let pause: number = STANDBY_WAIT_MS.first;
  for (;;) {
    const other = o.instead ? await o.instead() : null;
    if (other !== null) return { instead: other };
    const lease = await o.acquire();
    if (lease) return { lease };
    if (o.giveUp?.()) return null;
    if (await o.ownerAnswers()) {
      heldSince = now();
      await wait(pause);
      pause = Math.min(pause * 2, STANDBY_WAIT_MS.max);
      continue;
    }
    // A holder that never binds the socket would keep this owner waiting forever: recover it once it is stale.
    pause = STANDBY_WAIT_MS.first;
    if (await o.recover(heldSince) === "recovered") heldSince = now();
    else await wait(STANDBY_WAIT_MS.first);
  }
}
