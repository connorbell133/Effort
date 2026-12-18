import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, type BigIntStats } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { configFiles, effortHome, effortSession, loadConfig, loadState, sessionRef, stateDir, type Bag } from "./core.ts";
import { validHandoffEffort, type HandoffSnapshot } from "../shared/engineProtocol.ts";

const MAX_HANDOFF_BYTES = 256 * 1024;
const unavailable = () => Error("No saved final handoff for that exact closed effort.");
const changed = () => Error("The closed effort or its saved handoff changed during the read.");

function regular(path: string): BigIntStats {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isFile()) throw unavailable();
  return stat;
}

function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

/** Read the existing final file in a bounded buffer. The caller fences the read with the owner's closed state. */
function readFinal(path: string, expected: BigIntStats): string {
  if (expected.size === 0n || expected.size > MAX_HANDOFF_BYTES) throw unavailable();
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!sameFile(expected, fstatSync(fd, { bigint: true }))) throw changed();
    const bytes = Buffer.alloc(Number(expected.size));
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) throw changed();
      offset += count;
    }
    if (!sameFile(expected, fstatSync(fd, { bigint: true }))) throw changed();
    return bytes.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

export async function handoffSnapshot(effort: string, observeSessions: () => Promise<Bag[]>): Promise<HandoffSnapshot> {
  if (!validHandoffEffort(effort)) throw unavailable();
  const config = join(effortHome, "efforts", effort + ".json");
  // Use the actual registered spelling even on a case-insensitive volume. Never fall back to a Rex label.
  if (!configFiles().includes(config)) throw unavailable();
  const configBefore = regular(config);
  const cfg = loadConfig(effort, { allowPath: false, exactName: true });
  const session: unknown = sessionRef(cfg);
  if (cfg._path !== config || cfg.name !== effort || typeof cfg.state !== "string"
    || typeof session !== "string" || !session.length) throw unavailable();

  if (resolve(cfg.state) !== resolve(stateDir, effort, "state.json")) throw unavailable();
  const directory = dirname(cfg.state);
  // Reopen's existing lock file persists after its owner releases it. It can be reused by an old engine,
  // and reopening does not clear state.closed. Its presence cannot prove which operation came last.
  const reopenLock = cfg.state + ".reopen.lock";
  const reopenPossible = () => lstatSync(reopenLock, { throwIfNoEntry: false }) !== undefined;
  if (reopenPossible()) throw unavailable();
  const stateBefore = regular(cfg.state);
  const canonical = join(realpathSync(stateDir), effort);
  if (realpathSync(directory) !== canonical) throw unavailable();
  const { closed } = loadState(cfg);
  const closedAt = typeof closed === "string" ? Date.parse(closed) : NaN;
  if (!Number.isFinite(closedAt) || new Date(closedAt).toISOString() !== closed) throw unavailable();
  const path = join(directory, "handoff.md");
  const handoffBefore = regular(path);
  // The close operation saves the handoff before recording closed. A later rewrite is ambiguous.
  const closureBoundary = BigInt(closedAt) * 1_000_000n;
  // A later config rewrite can be a session rebind, even if Rex is now offline.
  if (configBefore.mtimeNs >= closureBoundary || handoffBefore.nlink !== 1n
    || handoffBefore.mtimeNs >= closureBoundary) throw unavailable();
  const text = readFinal(path, handoffBefore);
  const sessions = await observeSessions();
  if (effortSession(cfg, sessions) || sessions.some(row => row.label === cfg.session)) throw unavailable();
  if (realpathSync(directory) !== canonical || !sameFile(configBefore, regular(config)) || !sameFile(stateBefore, regular(cfg.state))
    || !sameFile(handoffBefore, regular(path)) || reopenPossible()) throw changed();

  return { text, at: handoffBefore.mtime.toISOString(), final: true };
}
