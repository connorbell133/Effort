import { randomUUID } from "node:crypto";
import {
  appendFileSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, unlinkSync,
} from "node:fs";
import { join } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { STATE_DIR } from "../adapters/effortPaths.ts";
import { EngineError, engineRecord } from "../shared/engineProtocol.ts";
import { UnknownDelivery } from "../shared/signalProtocol.ts";
import { schema } from "./args.ts";
import { engineResources } from "./core.ts";

const outcomes = ["succeeded", "failed", "denied", "cancelled", "uncertain", "unknown"] as const;
const origins = ["interactive", "automation", "unknown"] as const;
const excluded = new Set(["serve", "tui", "supervise", "live", "transcript", "touched", "scorecard"]);
const filename = /^\d{4}-\d{2}-\d{2}\.jsonl$/;
const maxBytes = 1024 * 1024;
const retentionMs = 42 * 86_400_000;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const version = /^\d+\.\d+\.\d+(?:[-+][\da-z.+-]{1,64})?$/i;

function packagedRelease(): string {
  try {
    const { desktopRelease } = JSON.parse(readFileSync(join(engineResources, "engine-artifact.json"), "utf8"));
    if (typeof desktopRelease === "string" && version.test(desktopRelease)) return desktopRelease;
  } catch {
    // Source and standalone builds use the engine's own release.
  }
  return pkg.version;
}
const release = packagedRelease();

export interface CommandOutcome {
  kind: "command";
  id: string;
  at: number;
  observedAt: number;
  release: string | null;
  origin: (typeof origins)[number];
  command: string;
  outcome: (typeof outcomes)[number];
}

const directory = () => join(STATE_DIR, "command-outcomes");
const dateFile = (time: number) => new Date(time).toISOString().slice(0, 10) + ".jsonl";
const privateOwner = (status: { uid: number; mode: number }) =>
  status.uid === process.getuid?.() && !(status.mode & 0o077);

function validCommand(command: string): boolean {
  return Object.hasOwn(schema, command) && !excluded.has(command);
}

export function shouldCountCommand(command: string, switches: readonly string[]) {
  const separator = switches.indexOf("--");
  const options = separator < 0 ? switches : switches.slice(0, separator);
  if (!validCommand(command) || options.some(option => option === "--help" || option === "-h" || option === "--dry-run")) return false;
  // Preflight must leave even an empty Effort state directory untouched.
  return command !== "burst" || !options.includes("--check");
}

function commandOrigin(): CommandOutcome["origin"] {
  const actor = process.env.REX_EFFORT_BY;
  if (actor === "engine" || actor === "board" || actor === "automation") return "automation";
  if (actor === "app" || (process.stdin.isTTY && process.stdout.isTTY)) return "interactive";
  return "unknown";
}

export function commandFailure(error: unknown): CommandOutcome["outcome"] {
  if (error instanceof UnknownDelivery) return "uncertain";
  const engine = error instanceof EngineError ? error : error instanceof Error ? error.cause : undefined;
  if (engine instanceof EngineError) {
    if (engine.afterDispatch) return "uncertain";
    if (engine.code === "cancelled_before_dispatch") return "cancelled";
  }
  if (engineRecord(error)) {
    if (error.commandOutcome === "denied" || error.commandOutcome === "uncertain") return error.commandOutcome;
    if (error.exitCode === 130 || error.exitCode === 143) return "cancelled";
  }
  return "failed";
}

/** Count a settled CLI invocation independently of tracing. The destination is local and best-effort. */
export function recordCommandOutcome(command: string, at: number, outcome: CommandOutcome["outcome"]) {
  if (!validCommand(command)) return;
  try {
    const root = directory();
    mkdirSync(root, { mode: 0o700, recursive: true });
    const owner = lstatSync(root);
    if (!owner.isDirectory() || !privateOwner(owner)) return;
    const path = join(root, dateFile(at));
    const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_NONBLOCK | constants.O_NOFOLLOW;
    let fd: number;
    try {
      fd = openSync(path, flags | constants.O_CREAT | constants.O_EXCL, 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return;
      fd = openSync(path, flags);
    }
    try {
      const status = fstatSync(fd);
      if (!status.isFile() || !privateOwner(status) || status.nlink !== 1) return;
      const observedAt = Math.max(Date.now(), at);
      const record: CommandOutcome = {
        kind: "command", id: randomUUID(), at, observedAt, release: version.test(release) ? release : null,
        origin: commandOrigin(), command, outcome,
      };
      // Prefix a line break so a torn last row cannot absorb this record. Use one append for the entire record.
      if (status.size < maxBytes) appendFileSync(fd, "\n" + JSON.stringify(record) + "\n");
      if (status.size !== 0) return;
    } finally {
      closeSync(fd);
    }
    const oldest = dateFile(Date.now() - retentionMs);
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isFile() && filename.test(entry.name) && entry.name < oldest) unlinkSync(join(root, entry.name));
    }
  } catch { /* Analytics cannot change CLI behavior when storage is unavailable. */ }
}

function normalize(row: unknown): CommandOutcome | null {
  if (!engineRecord(row)) return null;
  const { kind, id, at, observedAt, release, origin, command, outcome } = row;
  if (kind !== "command" || typeof id !== "string" || !uuid.test(id)
    || typeof at !== "number" || !Number.isSafeInteger(at) || at < 0
    || typeof observedAt !== "number" || !Number.isSafeInteger(observedAt) || observedAt < at
    || (release !== null && (typeof release !== "string" || !version.test(release)))
    || typeof command !== "string" || !validCommand(command)) return null;
  const safeOrigin = origins.find(value => value === origin);
  const safeOutcome = outcomes.find(value => value === outcome);
  return safeOrigin && safeOutcome ? { kind, id, at, observedAt, release, origin: safeOrigin, command, outcome: safeOutcome } : null;
}

export function readCommandOutcomes(from: number, to: number): { records: CommandOutcome[]; available: boolean; incomplete: boolean } {
  const records: CommandOutcome[] = [];
  const root = directory();
  let available = false, incomplete = true;
  try {
    const owner = lstatSync(root);
    if (!owner.isDirectory() || !privateOwner(owner)) return { records, available, incomplete };
    const names = readdirSync(root).filter(name => filename.test(name)).sort();
    available = names.length > 0;
    incomplete = !available || names[0]! > dateFile(from) || to > Date.now();
    for (const name of names) {
      if (name < dateFile(from) || name > dateFile(to)) continue;
      try {
        const fd = openSync(join(root, name), constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
        try {
          const status = fstatSync(fd);
          if (!status.isFile() || !privateOwner(status) || status.nlink !== 1) { incomplete = true; continue; }
          if (status.size >= maxBytes) incomplete = true;
          const bytes = Buffer.alloc(Math.min(status.size, maxBytes));
          const length = readSync(fd, bytes, 0, bytes.length, 0);
          if (length !== bytes.length) incomplete = true;
          for (const line of bytes.toString("utf8", 0, length).split("\n")) {
            if (!line) continue;
            try {
              const row = normalize(JSON.parse(line));
              if (!row || dateFile(row.at) !== name) { incomplete = true; continue; }
              if (row.at >= from && row.at < to) records.push(row);
            } catch { incomplete = true; }
          }
        } finally { closeSync(fd); }
      } catch { incomplete = true; }
    }
  } catch { incomplete = true; }
  return { records, available, incomplete };
}
