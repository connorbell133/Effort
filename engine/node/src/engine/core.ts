import { commandTimeout } from "./commandDeadline.ts";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { createInterface } from "node:readline";
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  createReadStream,
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { STATE_DIR, effortHome as homePath } from "../adapters/effortPaths.ts";
import { blockChain } from "../shared/blockChain.ts";
import { DamagedFileError, parseJsonFile } from "../shared/damagedFile.ts";
import type { MessageSender, TerminalPrompt, TerminalKey } from "../shared/effort.ts";
import { recordSentFor } from "../adapters/sentLedger.ts";

/** Persisted records are extensible: older and user-defined keys survive updates. */
export type Bag = Record<string, any>;
function locateResources() {
  // The source, a standalone artifact, and an Electron bundle all load this module.
  let directory = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(join(directory, "engine-artifact.json"))) return { engineResources: directory, root: directory };
    const source = join(directory, "engine", "node");
    if (existsSync(join(source, "starter", "burst.json"))) {
      const packaged = existsSync(join(source, "engine-artifact.json"));
      return { engineResources: source, root: packaged ? source : directory };
    }
    const parent = dirname(directory);
    if (parent === directory) throw Error("Cannot find the Effort engine resources");
    directory = parent;
  }
}
export const { engineResources, root } = locateResources();
export const engineExecutable = join(engineResources, "bin", "rex-effort-engine");
export const effortHome = homePath();
export const stateDir = STATE_DIR;
export const serveSocketPath = join(stateDir, "serve.sock");
export const serveLockPath = join(stateDir, "serve.lock");
export const defaults: Bag = {
  ticket: "\\b[A-Z][A-Z0-9]+-\\d+\\b",
  since_days: 14,
  repos: [],
  project: null,
  project_lead: null,
  orchestrator: null,
  ask_marker: "NEEDS YOU:",
  kickoff: "Work through {ticket} and all its subtickets.",
  interval: 45,
  folders: [],
  tickets: [],
  tickets_dir: null,
  recorder: null,
  theme: "tokyo-night",
  auto_detach: true,
  agent_cmd: null,
  burst: {},
  done_marker: "DONE:",
  notify_orchestrator: true,
  nudge_max: 3,
  proof_marker: "user-attachments/assets",
  roles: [],
  role_folders: {
    recorder: "Recorders",
    service: "Services",
    shell: "Shells",
  },
  merge_ready: ["ready", "green", "approved", "proof"],
  typing_marker: "^[❯›] ?",
  screen_chrome: ["Jump to bottom"],
  nudge_after: 60,
  pr_poll_seconds: 45,
  board_window: false,
  dictation_vocabulary: [],
  port_range: [4100, 4999],
};

export function run(cmd: string, ...args: string[]): string {
  const p = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 << 20, ...commandTimeout() });
  if (p.error) throw p.error;
  if (p.status !== 0) throw new Error(`${cmd}: ${(p.stderr || p.signal || `exit ${p.status}`).trim().slice(0, 500)}`);
  return p.stdout;
}

export const rex = (...args: string[]) => run("rex", ...args);
export const api = (sid: string, method: string, args: Bag = {}): Bag =>
  JSON.parse(rex("api", "call", "-s", sid, method, JSON.stringify(args)) || "{}");
export const sessions = (): Bag[] => JSON.parse(rex("session", "list", "--json")).sessions;
export function snapshotArgs(query: Bag): string[] {
  return ["do", ...(query.sid ? ["-s", query.sid] : []), join(engineResources, "rex_effort/snap.lua"), "--json", "--args", JSON.stringify(query)];
}
export function locate(name = ""): Bag {
  const block = name.startsWith("block:") ? name : process.env.REX_BLOCK || "";
  return JSON.parse(rex(...snapshotArgs({ name, block, session: process.env.REX_SESSION || "" })));
}
export function sessionId(name = ""): string {
  if (name.startsWith("session:")) return name;
  const { sid } = locate(name);
  if (sid) return sid;
  // A block id names a block, not a session: say which is missing (EFT-322 showed "no Rex session named block:…").
  if (name.startsWith("block:")) throw new Error(`no Rex session has block ${name}`);
  throw new Error(name ? `no Rex session named ${name}` : "not in a Rex session; name one with -e");
}
export const sessionLabel = (id: string): string => sessions().find((s) => s.session_id === id)?.label ?? id;

// An effort's link to its Rex session (EFT-299). A label is display text that anyone can rename in Rex; the session's id
// is fixed for its life. An effort records the id when it creates or first finds its session and follows that id after
// it. `session` stays the current label (what people see and type), kept in step by followSession.
const isSessionId = (value: unknown): value is string => typeof value === "string" && value.startsWith("session:");
/** The Rex session id this effort recorded, if it has one. Older configs only have a label. */
export function recordedSession(cfg: Bag): string | undefined {
  for (const id of [cfg.session_id, cfg._provisioning?.session, cfg.session]) if (isSessionId(id)) return id;
}
/** What names this effort's session to Rex: its id when recorded, else its label. snap.lua and sessionId take either. */
export const sessionRef = (cfg: Bag): string => recordedSession(cfg) ?? cfg.session;
/** This effort's live Rex session among `live` (session.list rows), or undefined when Rex has no such session.
 * A recorded id is the only identity: another session that now carries the old label is not this effort's. */
export function effortSession(cfg: Bag, live: Bag[]): Bag | undefined {
  const id = recordedSession(cfg);
  if (id) return live.find((s) => s.session_id === id);
  return cfg.session ? live.find((s) => s.label === cfg.session) : undefined;
}
/** Record the session's id and follow its current label into the effort's config. The label stays put when another
 * effort's config already uses the new one: the id still links this effort. */
export function followSession(cfg: Bag, session: Bag, configs?: Bag[]): boolean {
  if (!cfg._path || !isSessionId(session.session_id)) return false;
  const recorded = recordedSession(cfg);
  if (recorded && recorded !== session.session_id) return false;
  const label = typeof session.label === "string" && session.label ? session.label : undefined;
  const needsId = cfg.session_id !== session.session_id;
  const relabel = !!label && label !== cfg.session;
  if (!needsId && !relabel) return false;
  const others = (configs ?? configFiles().flatMap((path) => {
    try { return [{ ...readJson(path), _path: path }]; } catch { return []; }
  })).filter((other) => other._path !== cfg._path);
  const takeLabel = relabel && !others.some((other) => other.session === label);
  if (!needsId && !takeLabel) return false;
  const next = withLock(cfg._path + ".lock", () => {
    const raw = readJson(cfg._path);
    const id = recordedSession(raw);
    if (id && id !== session.session_id) return null; // The config now names another session: leave it.
    const updated = { ...raw, session_id: session.session_id, ...(takeLabel && { session: label }) };
    if (updated.session === raw.session && raw.session_id === session.session_id) return raw;
    writeJson(cfg._path, updated);
    return updated;
  });
  if (!next) return false;
  cfg.session_id = next.session_id;
  cfg.session = next.session;
  return true;
}
/** Point the effort at a session Effort just made for it (a reopen after Rex lost the old one). Unlike followSession,
 * this replaces a recorded id: the old session is gone and this one is the effort's now. */
export function bindSession(cfg: Bag, sessionId: string) {
  if (!cfg._path || !isSessionId(sessionId)) return;
  withLock(cfg._path + ".lock", () => {
    const raw = readJson(cfg._path);
    if (raw.session_id !== sessionId) writeJson(cfg._path, { ...raw, session_id: sessionId });
  });
  cfg.session_id = sessionId;
}
/** This effort's live Rex session id, following a rename. Throws when Rex has no session for it. */
export function effortSessionId(cfg: Bag): string {
  if (!cfg._path || isSessionId(cfg.session)) return sessionId(cfg.session);
  // One Rex call, as a label lookup was: snap.lua checks a session id against Rex's list and answers its label.
  const { sid, label } = locate(sessionRef(cfg));
  if (!sid) throw new Error(`no Rex session named ${cfg.session}`);
  followSession(cfg, { session_id: sid, label });
  return sid;
}
export function scope(cfg: Bag) {
  const { sid, here } = locate(sessionRef(cfg));
  if (sid && sid !== here) {
    const block = process.env.REX_BLOCK;
    process.env.REX_SESSION = sid;
    delete process.env.REX_BLOCK;
    if (block && here) return { session: String(here), block };
  }
  return null;
}
const absent = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";
export { DamagedFileError };
/** One effort's state file is damaged. Every reader over all efforts reports it and carries on with the others. */
export class DamagedStateError extends DamagedFileError {
  readonly effort: string;
  constructor(effort: string, path: string, reason: string) {
    super(path, reason, `effort ${effort}: its state file ${path} is damaged (${reason}). ` +
      `Repair it with: rex-effort -e ${effort} doctor --repair`);
    this.name = "DamagedStateError";
    this.effort = effort;
  }
}
export function readJson(path: string): Bag {
  return parseJsonFile(path, readFileSync(path, "utf8"));
}
function syncPath(path: string) {
  const fd = openSync(path, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
/**
 * Replace `path` with `data` so that a reader or a crash sees the old file or the new one, never part of either: the new
 * file is written and flushed beside it, then renamed over it, and the directory is flushed so the rename lasts.
 * `previous` keeps the replaced file under that name (a hard link, so it costs no copy).
 */
export function writeJson(path: string, data: unknown, { previous }: { previous?: string } = {}) {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, "." + basename(path) + "." + randomUUID());
  try {
    const fd = openSync(tmp, "wx", 0o600);
    try {
      writeFileSync(fd, JSON.stringify(data, null, 2) + "\n");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (previous) {
      rmSync(previous, { force: true });
      try { linkSync(path, previous); } catch (e) { if (!absent(e)) throw e; }
    }
    renameSync(tmp, path);
    syncPath(dir);
  } finally {
    rmSync(tmp, { force: true });
  }
}
/** The last state an effort wrote before its current one: what `doctor --repair` restores. */
export const previousState = (cfg: Bag) => cfg.state + ".prev";
/** Every write of an effort's state. The caller holds the state lock. */
export function writeState(cfg: Bag, st: Bag) {
  writeJson(cfg.state, st, { previous: previousState(cfg) });
}
export function configFiles(): string[] {
  const dir = join(effortHome, "efforts");
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => join(dir, f));
  } catch (e) {
    if (absent(e)) return [];
    throw e;
  }
}
/**
 * The config of the effort that runs in the Rex session `label`. Another effort's damaged config does not stop the
 * lookup; it is named only when no readable config matches, since that one might have been the match.
 */
/** The effort config `owns` picks. A damaged config could be the owner, so it fails the lookup rather than be skipped. */
function configForSession(label: string, owns: (raw: Bag) => boolean = (raw) => raw.session === label): string | undefined {
  let damaged: DamagedFileError | undefined;
  for (const file of configFiles()) {
    try {
      if (owns(readJson(file))) return file;
    } catch (e) {
      if (!(e instanceof DamagedFileError)) throw e;
      damaged ??= e;
    }
  }
  if (damaged) throw new DamagedFileError(damaged.path, damaged.reason,
    `cannot tell whether an effort runs in ${label}: the effort config ${damaged.path} is damaged (${damaged.reason})`);
}
export function loadConfig(spec = "", {
  allowPath = true, exactName = false,
}: { allowPath?: boolean; exactName?: boolean } = {}): Bag {
  const named = join(effortHome, "efforts", spec + ".json");
  let path: string | undefined;
  if (!exactName && allowPath && spec && (spec.includes("/") || spec.endsWith(".json")) && statSync(spec, { throwIfNoEntry: false })?.isFile())
    path = spec;
  else if (spec && existsSync(named)) path = named;
  if (exactName && !path) throw Error("No configured effort has that exact name.");
  let label = spec;
  let found: Bag | undefined;
  if (!path) {
    if (!spec || /^(session|block):/.test(spec)) {
      // A block runs `rex-effort` with its own session: find the effort by the session's id first, so a renamed
      // session still belongs to its effort (EFT-299), then by its current label for configs that predate the id.
      const sid = sessionId(spec);
      found = sessions().find((s) => s.session_id === sid) ?? { session_id: sid, label: sid };
      label = found.label;
      path = configForSession(label, (raw) => recordedSession(raw) === sid) ??
        configForSession(label, (raw) => !recordedSession(raw) && raw.session === label);
    } else path = configForSession(label);
  }
  const cfg = configOf(path ? readJson(path) : {}, path, label);
  if (path && found && found.label !== found.session_id) followSession(cfg, found);
  return cfg;
}
/** A Rex session no effort owns, as a config with no file. It never resolves an effort's name or label (EFT-299). */
export const plainSessionConfig = (label: string): Bag => configOf({}, undefined, label);
function configOf(raw: Bag, path: string | undefined, label: string): Bag {
  if ("orchestrators" in raw) {
    raw.orchestrator ??= raw.orchestrators?.[0] ?? null;
    delete raw.orchestrators;
  }
  if ("pr_cache_seconds" in raw) {
    raw.pr_poll_seconds ??= raw.pr_cache_seconds;
    delete raw.pr_cache_seconds;
  }
  const cfg: Bag = {
    ...structuredClone(defaults),
    name: path ? basename(path, ".json") : label,
    session: label,
    ...raw,
  };
  if (path) cfg._path = path;
  cfg.state ??= join(stateDir, cfg.name, "state.json");
  cfg.archive ??= join(stateDir, cfg.name, "archive");
  return cfg;
}
/**
 * Whether a config is an effort: `loadConfig` found an effort config file for it. A plain Rex session (a session label
 * with no config) is not one until `init` makes it one. This is the one answer: the portfolio reports it as `effort` on
 * every row, every screen reads it there, and every effort-only operation refuses a plain session through requireEffort.
 */
export const isEffort = (cfg: Bag): boolean => typeof cfg._path === "string" && cfg._path !== "";
export function requireEffort(cfg: Bag): void {
  if (!isEffort(cfg)) throw Error((cfg.session || "this session") + " is not a configured effort");
}
export function initConfig(label: string, name = label.replace(/[^A-Za-z0-9_.-]+/g, "-"), fields: Bag = {}) {
  const dir = join(effortHome, "efforts");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name + ".json");
  // Written whole beside it, then linked into place: link refuses an existing name, as "wx" did, and never shows a part.
  const tmp = join(dir, "." + name + ".json." + randomUUID());
  try {
    writeJson(tmp, { session: label, orchestrator: null, tickets_dir: null, recorder: null, ...fields });
    linkSync(tmp, path);
    syncPath(dir);
  } finally {
    rmSync(tmp, { force: true });
  }
  return path;
}

// flock belongs to the open file description. Perl acquires it on an inherited descriptor;
// Node holds the same kernel lock until close or process exit, including alongside legacy writers.
function lock(path: string, flags: number, create = true): (() => void) | null {
  if (create) mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, create ? "a+" : "r", 0o600);
  const program = 'open(my $f,"<&=3") or die $!; flock($f,$ARGV[0]) or exit(($!{EWOULDBLOCK} || $!{EAGAIN}) ? 42 : 1);';
  // Inside an engine command, a blocking wait ends at the command's deadline instead of holding its worker forever.
  const result = spawnSync("/usr/bin/perl", ["-e", program, String(flags)], {
    stdio: ["ignore", "ignore", "pipe", fd], ...commandTimeout(),
  });
  if (result.status === 0) return () => closeSync(fd);
  closeSync(fd);
  if (result.status === 42) return null;
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT")
    throw Error("Another rex-effort command is still holding " + path + ". Try again.");
  throw result.error || new Error("cannot lock " + path);
}
export function withLock<T>(path: string, fn: () => T): T {
  const release = lock(path, 2)!;
  try {
    return fn();
  } finally {
    release();
  }
}
export const tryAcquireLock = (path: string): (() => void) | null => lock(path, 6);
export async function acquireLock(path: string, nonblocking = false, signal?: AbortSignal): Promise<(() => void) | null> {
  signal?.throwIfAborted();
  if (nonblocking) return lock(path, 6);
  for (;;) {
    const release = lock(path, 6);
    if (release) return release;
    await delay(50, undefined, { signal });
    signal?.throwIfAborted();
  }
}
export function engineOf(cfg: Bag): string | null {
  const path = join(dirname(cfg.state), "engine.lock");
  try {
    const release = lock(path, 5, false);
    if (release) {
      release();
      return null;
    }
    return readFileSync(path, "utf8").trim().split(/\s+/)[0] || "serve";
  } catch (e) {
    if (absent(e)) return null;
    throw e;
  }
}
export function loadState(cfg: Bag): Bag {
  let st: Bag;
  try {
    st = readJson(cfg.state);
  } catch (e) {
    if (e instanceof DamagedFileError) throw new DamagedStateError(cfg.name, cfg.state, e.reason);
    if (!absent(e)) throw e;
    st = {};
  }
  const wrong = stateShapeProblem(st);
  if (wrong) throw new DamagedStateError(cfg.name, cfg.state, wrong);
  return withStateDefaults(st);
}
/** The state of an effort that has none yet. */
export const emptyState = (): Bag => withStateDefaults({});
/** A JSON type that a state key, or each entry in it, must have. */
type Shape = "object" | "list" | "string" | "strings";
/**
 * The keys every state has: whether each holds an object (records by id) or a list, and, where the engine reads its
 * entries, what each entry must be. Keys whose entries vary by version (answered, done_seen, pushed) leave them open.
 * Absent or null keys are filled in.
 */
const stateKeys: Record<string, { kind: "object" | "list"; entries?: Shape }> = {
  requested: { kind: "object", entries: "object" }, compare: { kind: "object", entries: "strings" },
  answered: { kind: "object" }, done_seen: { kind: "object" }, pushed: { kind: "object" },
  waited: { kind: "object", entries: "object" }, spawned: { kind: "object", entries: "object" },
  holds: { kind: "object", entries: "strings" }, nudged: { kind: "object", entries: "object" },
  transcripts: { kind: "object", entries: "object" }, archived: { kind: "object", entries: "object" },
  predecessors: { kind: "object", entries: "string" }, verdicts: { kind: "object", entries: "object" },
  notes: { kind: "list", entries: "string" }, queue: { kind: "list", entries: "object" },
};
const kindOf = (value: unknown) =>
  Array.isArray(value) ? "a list" : value === null ? "null" : typeof value === "object" ? "an object" : typeof value === "string" ? "a string" : "a " + typeof value;
const shapeName: Record<Shape, string> = { object: "an object", list: "a list", string: "a string", strings: "a list of strings" };
function hasShape(value: unknown, shape: Shape): boolean {
  switch (shape) {
    case "object": return !!value && typeof value === "object" && !Array.isArray(value);
    case "list": return Array.isArray(value);
    case "string": return typeof value === "string";
    case "strings": return Array.isArray(value) && value.every(item => typeof item === "string");
  }
}
/**
 * Why a parsed state cannot be used, or null when it can. Every reader relies on these types, so a file that breaks
 * them is damaged like one that does not parse (EFT-334, EFT-346): doctor names the key and entry, --repair replaces it.
 */
function stateShapeProblem(st: unknown): string | null {
  if (!hasShape(st, "object")) return "it holds " + kindOf(st) + ", not an object";
  for (const [key, { kind, entries }] of Object.entries(stateKeys)) {
    const value = (st as Bag)[key];
    if (value === undefined || value === null) continue;
    if (!hasShape(value, kind)) return `its "${key}" holds ${kindOf(value)}, not ${shapeName[kind]}`;
    if (!entries) continue;
    for (const [at, entry] of kind === "list" ? (value as unknown[]).entries() : Object.entries(value)) {
      if (!hasShape(entry, entries)) {
        const where = kind === "list" ? `item ${Number(at) + 1}` : JSON.stringify(at);
        const what = entries === "strings" && Array.isArray(entry) ? "a list with " + kindOf(entry.find(item => typeof item !== "string")) : kindOf(entry);
        return `its "${key}" entry ${where} holds ${what}, not ${shapeName[entries]}`;
      }
    }
  }
  return null;
}
function withStateDefaults(st: Bag): Bag {
  for (const [key, { kind }] of Object.entries(stateKeys)) st[key] ??= kind === "list" ? [] : {};
  return st;
}
export function updateState<T>(cfg: Bag, fn: (st: Bag) => T): T {
  return withLock(cfg.state + ".lock", () => editState(cfg, fn));
}
export function tryUpdateState<T>(cfg: Bag, fn: (st: Bag) => T): T | undefined {
  const release = tryAcquireLock(cfg.state + ".lock");
  if (!release) return;
  try { return editState(cfg, fn); }
  finally { release(); }
}
export async function updateStateWhenUnlocked<T>(cfg: Bag, fn: (st: Bag) => T, signal?: AbortSignal): Promise<T> {
  const release = (await acquireLock(cfg.state + ".lock", false, signal))!;
  try {
    signal?.throwIfAborted();
    return editState(cfg, fn);
  }
  finally { release(); }
}
/**
 * Make a damaged state file readable again: set it aside beside itself (state.json.damaged-TIME, never deleted) and put
 * back the last good state this effort wrote, or start empty when there is none. A readable state is left alone.
 */
export function repairState(cfg: Bag): string | null {
  return withLock(cfg.state + ".lock", () => {
    try {
      loadState(cfg);
      return null;
    } catch (e) {
      if (!(e instanceof DamagedStateError)) throw e;
    }
    let last: Bag | null = null;
    try {
      const prev = readJson(previousState(cfg));
      if (!stateShapeProblem(prev)) last = prev;
    } catch { /* no good copy: start empty */ }
    const aside = cfg.state + ".damaged-" + new Date().toISOString().replace(/[:.]/g, "-");
    renameSync(cfg.state, aside);
    writeJson(cfg.state, last ?? {});
    return last
      ? `restored ${cfg.state} from the last good copy; the damaged file is now ${aside}`
      : `no good copy of ${cfg.state} was kept, so it starts empty (this effort forgets its bursts, holds and chats); the damaged file is now ${aside}`;
  });
}
function editState<T>(cfg: Bag, fn: (st: Bag) => T): T {
  const st = loadState(cfg);
  const before = JSON.stringify(st);
  const result = fn(st);
  if (result instanceof Promise) throw new Error("state updates must be synchronous");
  if (JSON.stringify(st) !== before) writeState(cfg, st);
  return result;
}
/** The current block for any block an agent once ran in (a full id, or its last 6+ characters), across switches and reopens. */
export function successor(st: Bag, spec: string): string {
  if (!spec) return spec;
  const matches = Object.values<string>(st.predecessors ?? {}).filter(
    (old) => old === spec || (spec.length >= 6 && String(old).endsWith(spec)),
  );
  return matches.length === 1 ? blockChain(st, matches[0]!).at(-1)! : spec;
}
export function findBlock(bl: Bag[], spec: string): Bag {
  const name = spec.toLowerCase();
  let hits = bl.filter(
    (b) => b.name.toLowerCase() === name || b.id === name || (spec.length >= 6 && b.id.endsWith(spec)),
  );
  if (!hits.length) hits = bl.filter((b) => b.name.toLowerCase().includes(name));
  if (hits.length !== 1)
    throw new Error(
      `${hits.length} blocks match ${JSON.stringify(spec)}: ${(hits.length ? hits : bl).map((b) => b.name).join(", ")}`,
    );
  return hits[0]!;
}
/**
 * Type a message the effort wrote (not the person) into a block: its sender goes in the effort's sent ledger first,
 * so the block's chat shows who sent it (adapters/sentLedger.ts). The person's own replies use sendText.
 */
export function deliverText(cfg: Bag, bid: string, text: string, app: string, from: MessageSender, typed?: () => void) {
  recordSentFor(cfg.state, bid, text, from);
  sendText(bid, text, app, typed);
}
export function sendText(bid: string, text: string, app = "", typed?: () => void) {
  rex("send", "-b", bid, "--", text);
  typed?.();
  if (app.toLowerCase() === "codex") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
  rex("send-key", "-b", bid, "enter");
}
function clipped(value: any, n: number): any {
  if (typeof value === "string") return value.length <= n ? value : value.slice(0, n) + "…";
  if (Array.isArray(value)) return value.slice(0, Math.max(1, n >> 4)).map((v) => clipped(v, n));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clipped(v, n)]));
  return value;
}
export function record(cfg: Bag, action: string, fields: Bag = {}, workRecorded = false): string {
  return recordAction(cfg, action, fields, workRecorded);
}

export type DeliveryWatermark = { latest: string; copies: number } | null;

/** The last answer and its multiplicity distinguish distinct appends even within the same millisecond. */
export function deliveryWatermark(log: Bag[], block: string): DeliveryWatermark {
  const answers = log.filter(a => a.block === block && (a.action === "send" || a.action === "reject"));
  if (!answers.length) return null;
  const latest = JSON.stringify(answers.at(-1));
  return { latest, copies: answers.filter(answer => JSON.stringify(answer) === latest).length };
}

/** The host must yield while a delivery owns this block's work lock. */
export async function recordScreenSignal(
  cfg: Bag, action: "done" | "ask", fields: Bag, observed: DeliveryWatermark, signal: AbortSignal,
): Promise<boolean> {
  const release = (await acquireLock(workLockPath(cfg, fields.by), false, signal))!;
  try {
    signal.throwIfAborted();
    // Hosted CLI delivery and verdict rejection append under this lock. A marker captured before that append answers older work.
    const current = deliveryWatermark(actions(cfg, null), fields.by);
    if (current && (!observed || current.latest !== observed.latest || current.copies > observed.copies)) return false;
    if (successor(loadState(cfg), fields.by) !== fields.by) return false;
    recordAction(cfg, action, fields, false, true);
    return true;
  } finally {
    release();
  }
}

function recordAction(cfg: Bag, action: string, fields: Bag, workRecorded: boolean, workLocked = false): string {
  const item = {
    action,
    effort: cfg.name,
    at: new Date().toISOString(),
    by: process.env.REX_BLOCK || process.env.REX_EFFORT_BY || null,
    ...fields,
  } as Bag;
  const append = () => {
    let line = JSON.stringify(item);
    for (let n = 1024; n && Buffer.byteLength(line) >= 2048; n >>= 1)
      line = JSON.stringify({ ...clipped(item, n), cut: true });
    const path = join(dirname(cfg.state), "actions.jsonl");
    withLock(path + ".lock", () => {
      const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
      let separator = "";
      if (size >= 128 * 1024) {
        renameSync(path, join(dirname(path), "actions.1.jsonl"));
      } else if (size > 0) {
        // Preserve a torn tail while keeping the next JSON record on its own line.
        const file = openSync(path, "r");
        try {
          const last = Buffer.alloc(1);
          if (readSync(file, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a) separator = "\n";
        } finally {
          closeSync(file);
        }
      }
      appendFileSync(path, separator + line + "\n", { mode: 0o600 });
    });
    return line;
  };
  const worked = action === "send" ? fields.block : action === "done" || action === "ask" ? item.by : null;
  if (!worked || !cfg.state || workRecorded) return append();
  const recordWork = () => {
    if (fields.via === "screen") {
      const recorded = actions(cfg, null).filter(a => a.by === worked && a.action === action && typeof a.text === "string");
      const previous = recorded.findLast(a => !a.via) ?? recorded.at(-1);
      if (previous && (!previous.via || previous.text === item.text)) return JSON.stringify(previous);
    }
    item.at = new Date().toISOString();
    if (action === "ask") return append();
    const done = action === "done" ? String(item.text ?? "") : undefined;
    const fresh = updateState(cfg, (st) => {
      // The same words after the block worked again report the new work. A marker still on screen does not.
      if (done !== undefined && fields.via !== "screen" && reportSuperseded(st, worked)) advanceWork(st, worked, item.at);
      return advanceWork(st, worked, item.at, done);
    });
    return fresh ? append() : JSON.stringify(item);
  };
  return workLocked ? recordWork() : withLock(workLockPath(cfg, worked), recordWork);
}

interface WorkRound {
  number: number;
  startedAt?: string;
  done?: { digest: string; at: string };
}
const workIdentity = (st: Bag, block: string) => blockChain(st, block)[0] ?? block;
export function workRound(st: Bag, block: string): WorkRound {
  return st.work_rounds?.[workIdentity(st, block)] ?? { number: 0 };
}
export function workLockPath(cfg: Bag, block: string): string {
  const identity = workIdentity(loadState(cfg), block);
  const key = createHash("sha256").update(identity).digest("hex");
  return join(dirname(cfg.state), "work-locks", key + ".lock");
}

/** Whether something newer than this round's DONE was observed on the block (`waited`): a later question, or a Rex
 * turn you started in its terminal, which no send records. */
export function reportSuperseded(st: Bag, block: string): boolean {
  const done = workRound(st, block).done, waited = st.waited?.[block];
  if (!done || !waited) return false;
  const after = Date.parse(waited.at) - Date.parse(done.at);
  return after > 0 || (after === 0 && !!waited.over);
}

export function advanceWork(st: Bag, block: string, at: string, done?: string): boolean {
  const round = workRound(st, block);
  const digest = done === undefined ? null : createHash("sha256").update(done.trim()).digest("hex");
  if (digest && digest === round.done?.digest) return false;
  (st.work_rounds ??= {})[workIdentity(st, block)] = {
    number: round.number + 1,
    startedAt: at,
    ...(digest ? { done: { digest, at } } : {}),
  };
  // Older readers still look at the stale marker.
  const verdict = st.verdicts?.[successor(st, block)];
  if (verdict?.verdict === "accepted" && !verdict.stale_at) verdict.stale_at = at;
  return true;
}

/** The caller holds the work lock from invalidation through dispatch. */
export function staleAcceptance(cfg: Bag, block: string, at = new Date().toISOString()) {
  updateState(cfg, (st) => advanceWork(st, block, at));
}
export function staleAcceptanceWhenUnlocked(cfg: Bag, block: string, signal?: AbortSignal) {
  return updateStateWhenUnlocked(cfg, st => advanceWork(st, block, new Date().toISOString()), signal);
}

/** Invalidate before delivering a message that could start work. Engine nudges use sendText directly. */
export function sendWork(cfg: Bag, block: string, text: string, app: string, from?: MessageSender) {
  withLock(workLockPath(cfg, block), () => {
    staleAcceptance(cfg, block);
    if (from) deliverText(cfg, block, text, app, from);
    else sendText(block, text, app);
  });
}

export function actions(cfg: Bag, n: number | null = 200): Bag[] {
  const rows: Bag[] = [];
  for (const name of ["actions.1.jsonl", "actions.jsonl"]) {
    let text: string;
    try {
      text = readFileSync(join(dirname(cfg.state), name), "utf8");
    } catch (e) {
      if (absent(e)) continue;
      throw e;
    }
    for (const line of text.split("\n")) {
      try {
        const a = JSON.parse(line);
        if (typeof a?.action === "string" && typeof a.at === "string") rows.push(a);
      } catch {
        /* ignore torn or hand-written lines */
      }
    }
  }
  const result = n ? rows.slice(-n) : rows;
  const ids = new Map(Object.entries(loadState(cfg).predecessors).map(([id, old]) => [old, id]));
  for (const a of result) for (const key of ["by", "block"]) if (ids.has(a[key])) a[key] = ids.get(a[key]);
  return result;
}

const list = (value: any): Bag[] => (Array.isArray(value) ? value : []);

/**
 * Codex's startup "Hooks need review" picker, when it is the bottom-most thing on the visible screen. Choices 1 and 3
 * take effect on their number; "Trust all" needs its number, then Enter (Codex asks for explicit confirmation).
 * Trusting stays the human's call: rex-effort only says what is asked and presses what they pick. The whole picker
 * must close the screen (its heading, its three choices in order, its footer last), so a copy printed earlier by an
 * agent, with Codex's own composer or approval below it, is not taken for it.
 */
export function codexHooksPrompt(screen: string): TerminalPrompt | null {
  const lines = screen.split("\n").map((l) => l.trim());
  const head = lines.findLastIndex((l) => l === "Hooks need review");
  if (head < 0) return null;
  const rest = lines.slice(head + 1).filter(Boolean);
  if (!/^enter confirm\b/.test(rest.at(-1) ?? "")) return null;
  const choice = (n: number, text: string) => rest.findIndex((l) => new RegExp(`^(?:›\\s*)?${n}\\. ${text}`).test(l));
  const one = choice(1, "Review hooks"), two = choice(2, "Trust all and continue"), three = choice(3, "Continue without trusting");
  if (one < 0 || two !== one + 1 || three !== two + 1) return null;
  // After the choices only the third choice's wrapped tail and the footer.
  if (rest.slice(three + 1, -1).some((l) => !/^won't run\)$/.test(l))) return null;
  const n = Number(rest.slice(0, one).join(" ").match(/(\d+) hooks? (?:is|are) new or changed/)?.[1] ?? 0);
  const what = n ? `${n} new or changed hook${n === 1 ? "" : "s"}` : "new or changed hooks";
  return {
    kind: "codex-hooks",
    text: `Codex wants you to trust ${what} before it goes on. Hooks can run outside the sandbox once trusted.`,
    choices: [
      { label: "Review hooks", keys: ["1"] as TerminalKey[] },
      { label: "Trust all and continue", keys: ["2", "enter"] as TerminalKey[], trust: true },
      { label: "Continue without trusting", keys: ["3"] as TerminalKey[] },
    ],
  };
}
/** A prompt of `kind` on this screen now, or null: what the bridge checks again just before it presses a choice's keys. */
export function terminalPrompt(screen: string, kind: string): TerminalPrompt | null {
  const p = kind === "codex-hooks" ? codexHooksPrompt(screen) : null;
  return p?.kind === kind ? p : null;
}
/**
 * Codex shows a question of its own on the visible screen: an approval modal, a request_user_input question (which
 * Codex leaves to the terminal), or the hooks picker.
 */
const codexAsks = (screen: string) =>
  /Would you like to (?:run|make|grant|send)\b/.test(screen) ||
  (/^\s*Question \d+\/\d+\b/m.test(screen) && /enter to submit (?:answer|all)\b/.test(screen)) ||
  codexHooksPrompt(screen) !== null;

/**
 * The block's status record. Rex can hold a "blocked" record that outlives the prompt that raised it (Codex's hooks
 * picker answered or scrolled away): a blocked record wins only while it is the block's own record or no older than it.
 */
export function statusRecord(records: Bag[]): Bag {
  const own = records.find((r) => !r.id) ?? records[0] ?? {};
  const blocked = records.find((r) => r.state === "blocked");
  if (!blocked || blocked === own) return own;
  const at = (r: Bag) => Date.parse(r.updated_at ?? "");
  return at(own) > at(blocked) ? own : blocked;
}
const marker = (text: string) => new RegExp("^[\\s•⏺]*" + text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*(.+)");
/** A prompt line by its `typing_marker`, and one with text after it. Claude puts a no-break space between the two. */
export const promptLine = (marker: string) => ({
  prompt: new RegExp("^(?:" + marker + ")"),
  typed: new RegExp("^(?:" + marker + ")\\s*(?!\\x1b)\\S"),
});
export function projectBlocks(snapshot: Bag, cfg: Bag = defaults): Bag[] {
  const locations = new Map<string, Bag>();
  for (const w of list(snapshot.view?.windows)) {
    const blocks = list(w.layers).flatMap((layer) => list(layer.blocks));
    for (const b of blocks)
      locations.set(b.block_id, {
        window: w.window_id,
        wlabel: w.label || "Window " + w.window_id.slice(-8),
        nblocks: blocks.length,
      });
  }
  const askMark = marker(cfg.ask_marker ?? defaults.ask_marker);
  const doneMark = marker(cfg.done_marker ?? defaults.done_marker);
  const { prompt, typed: submitted } = promptLine(cfg.typing_marker ?? defaults.typing_marker);
  const chrome: string[] = (cfg.screen_chrome ?? defaults.screen_chrome ?? []).filter((t: unknown): t is string => typeof t === "string" && t !== "");
  return list(snapshot.blocks)
    .filter((raw) => raw.block.creator_name === "com.superlogical.terminal")
    .map((raw) => {
      const b = raw.block,
        id = b.block_id,
        label: string = b.label || "";
      const where = locations.get(id) || { window: null, wlabel: null, nblocks: 0 };
      const slash = label.lastIndexOf("/");
      const records = list(raw.status?.records);
      const status = statusRecord(records);
      const fg = raw.process?.foreground ?? raw.process?.child ?? {};
      const screen: string = raw.screen?.content ?? "",
        lines = screen.split(/\r?\n/);
      // A line the terminal drew its own UI over (a scroll hint) has lost the agent's words: the status line skips it.
      const said = lines.filter((l) => !chrome.some((t) => l.includes(t)));
      const clean = said.map((l) => l.trim()).filter(Boolean);
      const app = status.app || "";
      let state = status.state || "";
      // Codex: Rex's "blocked" with no question of Codex's own on screen is stale; the screen says whether it works.
      const hooks = app === "codex" && screen ? codexHooksPrompt(screen) : null;
      if (hooks) state = "blocked";
      else if (app === "codex" && state === "blocked" && screen.trim() && !codexAsks(screen))
        state = /Working \(.*esc to interrupt\)/.test(screen) ? "working" : "idle";
      const msg =
        status.msg ||
        (app &&
          said
            .filter((l) => /^• /.test(l) && !/^• (Ran|Edited|Explored|Working|Waiting|Called)\b/.test(l))
            .at(-1)
            ?.slice(2)
            .trim()) ||
        "";
      const cmd =
        clean.find((l) => l.startsWith("$ "))?.slice(2) || clean.find((l) => /^(Bash|Edit|Write|Read)\(/.test(l));
      const last = clean
        .filter((l) => /^[•⏺] /.test(l) && !/^(Working|Waiting) \(/.test(l.slice(2)))
        .at(-1)
        ?.slice(2);
      const now =
        state === "blocked"
          ? hooks
            ? hooks.text
            : cmd
            ? "approve: " + cmd
            : msg || "waiting for approval"
          : app
            ? last || msg
            : clean.at(-1) || "";
      const askAt = lines.findLastIndex((l) => askMark.test(l)),
        after = lines.slice(askAt + 1);
      const answered =
        after.some((l) => doneMark.test(l)) ||
        after
          .filter((l) => prompt.test(l))
          .slice(0, -1)
          .some((l) => submitted.test(l));
      const ports = list(raw.ports?.ports).filter((p) => (p.protocol ?? "tcp") === "tcp" && p.port < 49152);
      const sure = !!app && state === "blocked";
      return {
        ...where,
        id,
        label,
        folder: slash === -1 ? "" : label.slice(0, slash),
        name: label && label !== "shell" ? label.slice(slash + 1) : where.wlabel || id.slice(-8),
        placed: b.placement === "placed",
        state,
        app,
        msg,
        since: Number.isFinite(Date.parse(status.updated_at)) ? status.updated_at : null,
        cwd: fg.cwd || "",
        proc: fg.name || "",
        pid: (raw.process?.child || fg).pid ?? null,
        screen,
        now,
        ports: [...new Set(ports.map((p) => p.port))].sort((a, b) => a - b),
        screen_done:
          lines
            .map((l) => doneMark.exec(l)?.[1]?.trim())
            .filter(Boolean)
            .at(-1) || "",
        screen_ask: askAt >= 0 && !answered ? askMark.exec(lines[askAt]!)![1]!.trim() : "",
        done: "",
        ask: "",
        signal: null,
        sure,
        ...(hooks ? { prompt: hooks } : {}),
        question: sure
          ? now
          : app && ["idle", "blocked", "done"].includes(state) && msg.trimEnd().endsWith("?")
            ? msg.trim()
            : "",
      };
    });
}
export function rawBlocks(sid: string, cfg: Bag = defaults): Bag[] {
  const snap = rex(...snapshotArgs({ sid }));
  return projectBlocks(JSON.parse(snap), cfg);
}

export function putTranscript(st: Bag, bid: string, hook: Bag, kind?: string | null) {
  if (!hook.session_id) return;
  const { previous = [], ...old } = st.transcripts[bid] || {};
  const same = hook.session_id === old.session_id && (kind || "claude") === (old.kind || "claude");
  const history = !same && old.session_id ? [...previous, old] : previous;
  st.transcripts[bid] = {
    session_id: hook.session_id,
    transcript_path: hook.transcript_path || (same ? old.transcript_path : null) || null,
    ...(kind ? { kind } : {}),
    ...(history.length ? { previous: history } : {}),
    ...(same && old.switch_at ? { switch_at: old.switch_at } : {}),
    ...(same && old.switch_model ? { switch_model: old.switch_model } : {}),
  };
}
export function recordTranscript(cfg: Bag, bid: string, hook: Bag, kind?: string | null, token?: string) {
  updateState(cfg, (st) => {
    if (token && Object.hasOwn(st.starting ?? {}, token))
      st.starting[token] = { session_id: hook.session_id, transcript_path: hook.transcript_path };
    else if ((token ?? null) === (st.generation?.[bid] ?? null)) putTranscript(st, bid, hook, kind);
  });
}

function physicalPath(path: string) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}
export async function findRollout(
  cwd: string,
  since: string,
  needle: string,
  base = join(homedir(), ".codex", "sessions"),
): Promise<Bag | null> {
  const start = Date.parse(since) - 5000,
    now = new Date();
  const expectedCwd = physicalPath(cwd);
  const firstDay = new Date(start);
  firstDay.setHours(0, 0, 0, 0);
  for (let day = firstDay; day <= now; day.setDate(day.getDate() + 1)) {
    const dir = join(
      base,
      String(day.getFullYear()),
      String(day.getMonth() + 1).padStart(2, "0"),
      String(day.getDate()).padStart(2, "0"),
    );
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).sort()) {
      if (!name.startsWith("rollout-") || !name.endsWith(".jsonl")) continue;
      const path = join(dir, name);
      if ((statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) < start) continue;
      const stream = createReadStream(path);
      const lines = createInterface({ input: stream });
      try {
        let meta: Bag | undefined,
          count = 0;
        for await (const line of lines) {
          if (++count > 400) break;
          if (!meta && line.slice(0, 160).includes("session_meta")) {
            const d = JSON.parse(line);
            if (d.type === "session_meta") meta = d.payload;
          } else if (line.includes("UserMessage")) {
            const item = JSON.parse(line).payload?.item;
            if (item?.type !== "UserMessage") continue;
            const text = list(item.content)
              .map((c) => c?.text || "")
              .join("");
            if (
              meta &&
              Date.parse(meta.timestamp) >= start &&
              meta.id &&
              typeof meta.cwd === "string" &&
              physicalPath(meta.cwd) === expectedCwd &&
              text.includes(needle)
            )
              return { session_id: meta.id, transcript_path: path };
            break;
          }
        }
      } catch {
        /* A rollout may still be written. Try again at the next collect. */
      } finally {
        lines.close();
        stream.destroy();
      }
    }
  }
  return null;
}
export async function recordRollouts(cfg: Bag, blocks: Bag[]): Promise<Bag> {
  const st = loadState(cfg);
  for (const b of blocks) {
    const sp = b.spawn;
    if (sp?.kind !== "codex" || !sp.at || !sp.brief || st.transcripts[b.id]) continue;
    const hook = await findRollout(sp.dir || b.cwd, sp.at, sp.brief);
    if (hook) {
      st.transcripts = updateState(cfg, (latest) => {
        const current = latest.spawned[b.id];
        if (
          !latest.transcripts[b.id] &&
          current?.kind === "codex" &&
          current.brief === sp.brief &&
          current.at === sp.at &&
          latest.generation?.[b.id] === st.generation?.[b.id]
        )
          putTranscript(latest, b.id, hook, "codex");
        return latest.transcripts;
      });
    }
  }
  return st.transcripts;
}
