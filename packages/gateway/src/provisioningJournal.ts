import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, readdirSync,
  rmSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { ProvisioningAttempt, ProvisioningOperation } from "@effort/client-ts";

export type ProvisioningJournal = (operation: ProvisioningOperation, intent: object, suppliedId?: string) => ProvisioningAttempt;

type Reservation = { id: string; generated: boolean };
const idPattern = /^[a-z0-9_-]{1,128}$/i;
const hashPattern = /^[a-f0-9]{64}$/;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const digest = (operation: string, value: object) => hash(JSON.stringify([operation,
  Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
]));

function read(path: string): string | undefined {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > 1024) throw Error("Invalid gateway setup recovery file.");
    return readFileSync(fd, "utf8");
  } finally { closeSync(fd); }
}

function syncDirectory(directory: string) {
  const parent = openSync(directory, "r");
  try { fsyncSync(parent); }
  finally { closeSync(parent); }
}

function prepareDirectory(directory: string) {
  const first = mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!first) return;
  const stop = dirname(first);
  for (let current = dirname(directory); ; current = dirname(current)) {
    syncDirectory(current);
    if (current === stop) break;
  }
}

/** Publish a complete record only if no process has already decided this step. */
function publish(path: string, data: string): boolean {
  const directory = dirname(path);
  const temp = join(directory, randomUUID() + ".tmp");
  const fd = openSync(temp, "wx", 0o600);
  try {
    try { writeFileSync(fd, data); fsyncSync(fd); }
    finally { closeSync(fd); }
    try { linkSync(temp, path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      syncDirectory(directory);
      return false;
    }
    syncDirectory(directory);
    return true;
  } finally { rmSync(temp, { force: true }); }
}

function generation(directory: string) {
  let latest = 0;
  for (const entry of readdirSync(directory)) {
    const match = /^(\d+)\.reservation$/.exec(entry);
    if (match) latest = Math.max(latest, Number(match[1]));
  }
  if (!Number.isSafeInteger(latest + 1)) throw Error("Invalid gateway setup recovery generation.");
  return latest;
}

function existingAttempt(base: string, suppliedId?: string): ProvisioningAttempt | undefined {
  const saved = read(base + ".reservation");
  if (saved === undefined) throw Error("Missing gateway setup recovery reservation.");
  const reservation = JSON.parse(saved) as Reservation;
  if (!reservation || typeof reservation.id !== "string" || !idPattern.test(reservation.id)
    || typeof reservation.generated !== "boolean") throw Error("Invalid gateway setup recovery identity.");

  const { id, generated } = reservation;
  const seal = base + ".seal";
  const settled = base + ".settled";
  const admitted = base + ".admitted";
  let payload = read(seal);
  if (payload === "abandoned" || read(settled) !== undefined) return;
  if (payload !== undefined && !hashPattern.test(payload)) throw Error("Invalid gateway setup recovery seal.");
  if (suppliedId !== undefined && suppliedId !== id)
    throw Error("This setup action already has a pending request (" + id + ").");

  let canResume = generated || read(admitted) === "admitted";
  return {
    id,
    sealed: payload !== undefined,
    get canResume() { return canResume; },
    seal(prepared) {
      const next = digest("prepared", prepared);
      if (payload !== undefined || !publish(seal, next))
        throw Error("This setup action already has a pending request (" + id + ").");
      payload = next;
    },
    confirm() {
      if (!canResume) {
        publish(admitted, "admitted");
        canResume = true;
      }
    },
    forget() {
      try {
        // If preparation failed, race the seal through the same immutable file. A stale attempt
        // can only change its own generation and cannot abandon another process's winning seal.
        if (payload === undefined) publish(seal, "abandoned");
        else publish(settled, "settled");
      } catch { /* Retain the original recovery identity when cleanup fails. */ }
    },
  };
}

export function gatewayProvisioningJournal(state: string, socket: string, makeId: () => string = randomUUID): ProvisioningJournal {
  const owner = join(resolve(state), "gateway-setup", hash(resolve(socket)));
  const identities = join(owner, "ids");
  return (operation, intent, suppliedId) => {
    const key = digest(operation, intent);
    const directory = join(owner, key);
    prepareDirectory(directory);
    prepareDirectory(identities);

    // Keep settled generations as immutable markers. A competing process can never claim a
    // prior generation, even if it observed the directory immediately before another process.
    for (;;) {
      const latest = generation(directory);
      if (latest > 0) {
        const attempt = existingAttempt(join(directory, String(latest)), suppliedId);
        if (attempt) return attempt;
      }
      const id = suppliedId ?? makeId();
      if (!idPattern.test(id)) throw Error("Invalid setup request ID.");
      const identity = join(identities, hash(id));
      if (!publish(identity, key) && read(identity) !== key)
        throw Error("This request ID already belongs to a different setup action.");
      const base = join(directory, String(latest + 1));
      if (publish(base + ".reservation", JSON.stringify({ id, generated: suppliedId === undefined }))) {
        const attempt = existingAttempt(base, suppliedId);
        if (attempt) return attempt;
      }
    }
  };
}
