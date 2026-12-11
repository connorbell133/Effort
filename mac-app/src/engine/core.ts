import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  createReadStream,
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { STATE_DIR, effortHome as homePath } from "../main/effortPaths.ts";
import { blockChain } from "../shared/blockChain.ts";
import { dbRead, dbUpdate, usesDb } from "./stateDb.ts";

/** Persisted records are extensible: older and user-defined keys survive updates. */
export type Bag = Record<string, any>;
export const root = fileURLToPath(new URL("../../../", import.meta.url));
export const effortHome = homePath();
export const stateDir = STATE_DIR;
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
  nudge_after: 60,
  pr_poll_seconds: 45,
  board_window: false,
  dictation_vocabulary: [],
  lock_wait: 900,
  state_store: "json",
};

export function run(cmd: string, ...args: string[]): string {
  const p = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 << 20 });
  if (p.error) throw p.error;
  if (p.status !== 0) throw new Error(`${cmd}: ${(p.stderr || p.signal || `exit ${p.status}`).trim().slice(0, 500)}`);
  return p.stdout;
}

export const rex = (...args: string[]) => run("rex", ...args);
export const api = (sid: string, method: string, args: Bag = {}): Bag =>
  JSON.parse(rex("api", "call", "-s", sid, method, JSON.stringify(args)) || "{}");
export const sessions = (): Bag[] => JSON.parse(rex("session", "list", "--json")).sessions;
export function locate(name = ""): Bag {
  const block = name.startsWith("block:") ? name : process.env.REX_BLOCK || "";
  return JSON.parse(
    rex(
      "do",
      join(root, "rex_effort/snap.lua"),
      "--json",
      "--args",
      JSON.stringify({
        name,
        block,
        session: process.env.REX_SESSION || "",
      }),
    ),
  );
}
export function sessionId(name = ""): string {
  if (name.startsWith("session:")) return name;
  const { sid } = locate(name);
  if (sid) return sid;
  throw new Error(name ? `no Rex session named ${name}` : "not in a Rex session; name one with -e");
}
export const sessionLabel = (id: string): string => sessions().find((s) => s.session_id === id)?.label ?? id;
export function scope(cfg: Bag) {
  const { sid, here } = locate(cfg.session);
  if (sid && sid !== here) {
    const block = process.env.REX_BLOCK;
    process.env.REX_SESSION = sid;
    delete process.env.REX_BLOCK;
    if (block && here) return { session: String(here), block };
  }
  return null;
}
const absent = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";
const object = (v: unknown): v is Bag => !!v && typeof v === "object" && !Array.isArray(v);
/** A persisted file that cannot be used as it is. The message names the file and any last good copy. */
export class DamagedFile extends Error {
  path: string;
  why: string;
  constructor(path: string, why: string) {
    why = why.replace(/[\x00-\x1f\x7f]+/g, " ").slice(0, 160);
    const good = [lastGood(path), path + ".bak"].find((f) => existsSync(f));
    super(`${path}: ${why}` + (good ? `; the last good copy is ${good}` + (good.endsWith(".bak") ? "" : " (rex-effort config repair puts it back)") : ""));
    this.path = path;
    this.why = why;
  }
}
export function readJson(path: string): any {
  const text = readFileSync(path, "utf8");
  try {
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (e) {
    throw new DamagedFile(path, text.trim() ? "not valid JSON (" + (e as Error).message + ")" : "the file is empty");
  }
}
/** A config or state file: always a JSON object. */
export function readObject(path: string): Bag {
  const data = readJson(path);
  if (!object(data)) throw new DamagedFile(path, "expected a JSON object");
  return data;
}
/** Where the last clean read of a config file is kept: in the state folder, so the folders a person edits hold only their files. */
export const lastGood = (path: string) =>
  join(stateDir, ".last-good", createHash("sha256").update(resolve(path)).digest("hex").slice(0, 12) + "-" + basename(path));
const stale = new Map<string, string>();
/** Config files this process is reading from their last good copy, with what is wrong with each. */
export const staleConfigs = (): [string, string][] => [...stale];
/**
 * A config file a person edits. Each clean read is kept as lastGood(PATH). When the file is damaged, a reader
 * (Board, serve, the app) gets that copy, or EMPTY when there is none yet, and staleConfigs lists the file; whatever
 * acts on the config calls requireLive first. CHECK throws DamagedFile for content that parses but cannot be used.
 */
export function readConfig(path: string, check?: (data: Bag) => void, empty?: Bag): Bag {
  const good = lastGood(path);
  try {
    const data = readObject(path);
    check?.(data);
    stale.delete(path);
    try {
      const at = statSync(path).mtimeMs;
      if ((statSync(good, { throwIfNoEntry: false })?.mtimeMs ?? -1) <= at) {
        mkdirSync(dirname(good), { recursive: true, mode: 0o700 });
        const tmp = good + "." + randomUUID();
        try {
          copyFileSync(path, tmp);
          renameSync(tmp, good);
        } finally {
          rmSync(tmp, { force: true });
        }
      }
    } catch {
      /* Without a writable state folder there is no last good copy. */
    }
    return data;
  } catch (e) {
    if (!(e instanceof DamagedFile)) throw e;
    let data: Bag;
    try {
      data = readObject(good);
      check?.(data);
    } catch {
      if (!empty) throw e;
      data = structuredClone(empty);
    }
    if (stale.get(path) !== e.why) console.error("rex-effort: " + e.message + ". Reading that copy until the file is fixed.");
    stale.set(path, e.why);
    return data;
  }
}
/** Refuses to act when one of these config files, or a config in one of these folders, is read from its last good copy. */
export function requireLive(...paths: string[]) {
  for (const [path, why] of stale)
    if (paths.some((p) => path === p || path.startsWith(p + "/")))
      throw new DamagedFile(path, why + ". Nothing is started or changed from a damaged config: fix the file, or put its last good copy back with rex-effort config repair");
}
/**
 * Puts a damaged config file back: its last good copy, or FRESH when there is none. The damaged file is kept in the
 * state folder. Returns what was done, or null for a file that is fine.
 */
export function repairConfig(path: string, check?: (data: Bag) => void, fresh?: Bag): string | null {
  if (!existsSync(path)) return null;
  return withLock(path + ".lock", () => {
    let why: string;
    try {
      const data = readObject(path);
      check?.(data);
      stale.delete(path);
      return null;
    } catch (e) {
      if (!(e instanceof DamagedFile)) throw e;
      why = e.why;
    }
    const good = lastGood(path);
    let from = "";
    try {
      const data = readObject(good);
      check?.(data);
      from = "its last good copy, read " + statSync(good).mtime.toISOString();
    } catch {
      if (!fresh)
        throw new Error(`${path}: ${why}. There is no last good copy to put back: it was damaged before rex-effort ever read it. Write it again by hand, or remove it.`);
    }
    const kept = good + ".damaged-" + new Date().toISOString().replace(/[:.]/g, "-");
    mkdirSync(dirname(kept), { recursive: true, mode: 0o700 });
    copyFileSync(path, kept);
    if (from) {
      // The copy's own bytes: the comments-free JSON a person wrote, in their order and spacing.
      const tmp = join(dirname(path), "." + basename(path) + "." + randomUUID());
      try {
        copyFileSync(good, tmp);
        renameSync(tmp, path);
      } finally {
        rmSync(tmp, { force: true });
      }
    } else writeJson(path, fresh);
    stale.delete(path);
    return `${path}: was damaged (${why}); ${from ? "put back from " + from : "no last good copy, so it starts again empty"}. The damaged file is kept at ${kept}`;
  });
}
/** What a burst, switch or reopen in this effort reads: its own config, burst.json and the project files. */
export const requireLiveFor = (cfg: Bag) =>
  requireLive(cfg._path || "", join(effortHome, "burst.json"), join(effortHome, "projects"));
function syncDir(dir: string) {
  try {
    const fd = openSync(dir, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    /* Not every filesystem syncs a directory. The file itself is already synced. */
  }
}
/** The file as it stands becomes PATH.bak, if it is usable: a damaged file never replaces a good backup. */
function keepBackup(path: string) {
  try {
    readObject(path);
  } catch {
    return;
  }
  const tmp = join(dirname(path), "." + basename(path) + ".bak." + randomUUID());
  try {
    try {
      linkSync(path, tmp);
    } catch {
      copyFileSync(path, tmp);
    }
    renameSync(tmp, path + ".bak");
  } catch {
    /* A backup is best effort: the write it precedes still happens. */
  } finally {
    rmSync(tmp, { force: true });
  }
}
/** Replaces PATH in one step with data that is already on disk, so a crash or power loss leaves the old or the new file. */
export function writeJson(path: string, data: unknown, backup = false) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), "." + basename(path) + "." + randomUUID());
  try {
    const fd = openSync(tmp, "wx", 0o600);
    try {
      writeSync(fd, JSON.stringify(data, null, 2) + "\n");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (backup) keepBackup(path);
    renameSync(tmp, path);
    syncDir(dirname(path));
  } finally {
    rmSync(tmp, { force: true });
  }
  // A writer killed before its rename leaves its temporary file. No write takes a minute.
  const prefix = "." + basename(path) + ".";
  try {
    for (const name of readdirSync(dirname(path))) {
      const old = join(dirname(path), name);
      if (name.startsWith(prefix) && Date.now() - (statSync(old, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > 60_000)
        rmSync(old, { force: true });
    }
  } catch {
    /* tidying is best effort */
  }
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
export function loadConfig(spec = ""): Bag {
  const named = join(effortHome, "efforts", spec + ".json");
  let path: string | undefined;
  if (spec && (spec.includes("/") || spec.endsWith(".json")) && statSync(spec, { throwIfNoEntry: false })?.isFile())
    path = spec;
  else if (spec && existsSync(named)) path = named;
  let label = spec;
  if (!path) {
    if (!spec || /^(session|block):/.test(spec)) label = sessionLabel(sessionId(spec));
    path = configFiles().find((f) => {
      try {
        return readConfig(f).session === label;
      } catch {
        return false; // doctor reports another effort's unreadable config
      }
    });
  }
  const raw = path ? readConfig(path) : {};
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
/** Every effort config that can be read. Not for a caller that decides who owns something: a skipped file may own it. */
export function loadConfigs(): Bag[] {
  return configFiles().sort().flatMap((file) => {
    try {
      return [loadConfig(file)];
    } catch {
      return [];
    }
  });
}
export function initConfig(label: string, name = label.replace(/[^A-Za-z0-9_.-]+/g, "-"), fields: Bag = {}) {
  const dir = join(effortHome, "efforts");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name + ".json");
  writeFileSync(
    path,
    JSON.stringify({ session: label, orchestrator: null, tickets_dir: null, recorder: null, ...fields }, null, 2) + "\n",
    { flag: "wx", mode: 0o600 },
  );
  return path;
}

export class LockTimeout extends Error {}
const stamp = () => `pid ${process.pid} ${new Date().toISOString()} ${process.argv.slice(2, 6).join(" ").slice(0, 120)}\n`;
/** Who holds a lock, from the note its holder left in the file. Only meaningful while the lock is busy. */
export function lockOwner(path: string): string {
  let pid = 0, at = "", what = "";
  try {
    const m = readFileSync(path, "utf8").match(/^(?:pid|serve|board) (\d+)(?: (\S+))?(?: (.*))?/);
    if (m) [pid, at, what] = [Number(m[1]), m[2] ?? "", (m[3] ?? "").trim()];
  } catch {
    /* no note */
  }
  let alive = false;
  try {
    alive = pid > 0 && (process.kill(pid, 0), true);
  } catch (e) {
    alive = (e as NodeJS.ErrnoException).code === "EPERM";
  }
  if (!alive) return "a process that left no note";
  const age = Math.round((Date.now() - Date.parse(at)) / 1000);
  return `pid ${pid}` + (what ? ` (rex-effort ${what})` : "") + (age >= 0 ? `, for ${age}s` : "");
}
// flock belongs to the open file description. Perl acquires it on an inherited descriptor;
// Node holds the same kernel lock until close or process exit, including alongside legacy writers.
// WAIT bounds a blocking request in seconds. NOTE leaves the holder's pid in the file for whoever waits.
function lock(path: string, flags: number, create = true, wait = 0, note = create): (() => void) | null {
  if (create) mkdirSync(dirname(path), { recursive: true });
  const program =
    '$SIG{ALRM}=sub{exit 43}; open(my $f,"<&=3") or die $!; alarm($ARGV[1]); flock($f,$ARGV[0]) or exit(($!{EWOULDBLOCK} || $!{EAGAIN}) ? 42 : 1);';
  for (let again = 0; ; again++) {
    let fd: number;
    try {
      fd = openSync(path, create ? "a+" : "r", 0o600);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EISDIR") throw new Error(`cannot lock ${path}: it is a directory; remove it`);
      throw e;
    }
    const result = spawnSync("/usr/bin/perl", ["-e", program, String(flags), String(wait)], {
      stdio: ["ignore", "ignore", "pipe", fd],
    });
    if (result.status === 0) {
      // A lock file removed and made again while we waited is a different lock: ours would exclude nobody.
      if (fstatSync(fd).ino !== statSync(path, { throwIfNoEntry: false })?.ino && again < 5) {
        closeSync(fd);
        continue;
      }
      if (note) {
        try {
          ftruncateSync(fd, 0);
          writeSync(fd, stamp());
        } catch {
          /* the note is for people; the lock is held without it */
        }
      }
      return () => closeSync(fd);
    }
    closeSync(fd);
    if (result.status === 42) return null;
    if (result.status === 43)
      throw new LockTimeout(`${path} is still held after ${wait}s by ${lockOwner(path)}. If that process is stuck, stop it: the lock frees itself when its holder exits.`);
    if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") throw new Error("cannot lock " + path + ": /usr/bin/perl is missing");
    throw result.error || new Error("cannot lock " + path + ": " + String(result.stderr || "").trim());
  }
}
/** Runs FN holding PATH. These are short critical sections, so a holder that outlasts WAIT seconds is stuck: say who. */
export function withLock<T>(path: string, fn: () => T, wait = 60): T {
  const release = lock(path, 2, true, wait)!;
  try {
    return fn();
  } finally {
    release();
  }
}
export interface LockOptions {
  /** Seconds to wait for a busy lock before giving up. Default: for ever. */
  wait?: number;
  /** Told once, after a few seconds of waiting, who holds the lock. */
  waiting?: (owner: string) => void;
  /** False for a lock file whose content means something else (engine.lock). */
  note?: boolean;
}
export async function acquireLock(path: string, nonblocking = false, options: LockOptions = {}): Promise<(() => void) | null> {
  const note = options.note ?? true;
  if (nonblocking) return lock(path, 6, true, 0, note);
  const began = Date.now();
  for (let told = false; ; ) {
    const release = lock(path, 6, true, 0, note);
    if (release) return release;
    const waited = (Date.now() - began) / 1000;
    if (options.wait != null && waited >= options.wait)
      throw new LockTimeout(`${path} is still held after ${Math.round(waited)}s by ${lockOwner(path)}. If that process is stuck, stop it: the lock frees itself when its holder exits.`);
    if (!told && waited >= 5) {
      told = true;
      options.waiting?.(lockOwner(path));
    }
    await new Promise((r) => setTimeout(r, waited < 5 ? 50 : 250));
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
const stateMaps = [
  "requested",
  "compare",
  "answered",
  "done_seen",
  "pushed",
  "waited",
  "spawned",
  "holds",
  "nudged",
  "transcripts",
  "archived",
  "predecessors",
  "bursting",
];
/** Gives every known key its type. Returns the keys that held something else: a string or list there loses writes silently. */
export function shape(st: Bag): string[] {
  const wrong: string[] = [];
  for (const k of stateMaps) {
    if (st[k] != null && !object(st[k])) wrong.push(k);
    if (!object(st[k])) st[k] = {};
  }
  if (st.notes != null && !Array.isArray(st.notes)) wrong.push("notes");
  if (!Array.isArray(st.notes)) st.notes = [];
  return wrong;
}
export interface StateRead {
  st: Bag;
  /** What was wrong with state.json, or null. */
  damage: string | null;
  source: "file" | "backup" | "empty";
}
/**
 * An effort's state, whatever happened to state.json. A file that cannot be used is read from its last good copy
 * (state.json.bak, one write behind), or as a new effort's state when there is none. Reading changes nothing on disk:
 * the next updateState keeps the damaged file aside and writes the recovered state.
 */
export function readState(cfg: Bag): StateRead {
  return usesDb(cfg) ? { st: dbRead(cfg), damage: null, source: "file" } : readJsonState(cfg);
}
/** The state as state.json has it. */
export function readJsonState(cfg: Bag): StateRead {
  let st: Bag,
    damage: string | null = null,
    source: StateRead["source"] = "file";
  try {
    st = readObject(cfg.state);
  } catch (e) {
    if (!absent(e) && !(e instanceof DamagedFile)) throw e;
    st = {};
    if (e instanceof DamagedFile) {
      damage = e.why;
      source = "empty";
      try {
        st = readObject(cfg.state + ".bak");
        source = "backup";
      } catch {
        /* no usable backup */
      }
    }
  }
  const wrong = shape(st);
  if (wrong.length && !damage) damage = "not the expected type: " + wrong.join(", ");
  return { st, damage, source };
}
export const loadState = (cfg: Bag): Bag => readState(cfg).st;
/** Bursts that began to start and whose process is gone: a worktree, a branch or a block may be left with no record. */
export function interrupted(st: Bag): [string, Bag][] {
  return Object.entries<Bag>(st.bursting ?? {}).filter(([, b]) => {
    try {
      process.kill(b.pid, 0);
      return false;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code !== "EPERM";
    }
  });
}
/** Damaged state files this effort has recovered from, oldest first. */
export function keptStates(cfg: Bag): string[] {
  const dir = dirname(cfg.state),
    prefix = basename(cfg.state) + ".damaged-";
  try {
    return readdirSync(dir).filter((f) => f.startsWith(prefix)).sort().map((f) => join(dir, f));
  } catch {
    return [];
  }
}
export function updateState<T>(cfg: Bag, fn: (st: Bag) => T): T {
  return withLock(cfg.state + ".lock", () => {
    if (usesDb(cfg)) return dbUpdate(cfg, fn);
    const { st, damage, source } = readJsonState(cfg);
    let kept = "";
    if (damage) {
      // A copy, not a rename: until the recovered state is written, the damaged file is still the only one.
      kept = cfg.state + ".damaged-" + new Date().toISOString().replace(/[:.]/g, "-");
      copyFileSync(cfg.state, kept);
      for (const old of keptStates(cfg).slice(0, -5)) rmSync(old, { force: true });
    }
    const before = damage ? "" : JSON.stringify(st);
    const result = fn(st);
    if (result instanceof Promise) throw new Error("state updates must be synchronous");
    if (JSON.stringify(st) !== before) writeJson(cfg.state, st, true);
    if (damage) {
      console.error(`rex-effort: ${cfg.state} was damaged (${damage}); recovered from ${source === "backup" ? "its last good copy" : source === "file" ? "the rest of the file" : "nothing: the state starts empty"}. The damaged file is kept at ${kept}`);
      try {
        record(cfg, "state_recovered", { damage, source, kept });
      } catch {
        /* the recovery stands without its log line */
      }
    }
    return result;
  });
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
export function sendText(bid: string, text: string, app = "") {
  rex("send", "-b", bid, "--", text);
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
export function record(cfg: Bag, action: string, fields: Bag = {}): string {
  const item = {
    action,
    effort: cfg.name,
    at: new Date().toISOString(),
    by: process.env.REX_BLOCK || process.env.REX_EFFORT_BY || null,
    ...fields,
  };
  let line = JSON.stringify(item);
  for (let n = 1024; n && Buffer.byteLength(line) >= 2048; n >>= 1)
    line = JSON.stringify({ ...clipped(item, n), cut: true });
  const path = join(dirname(cfg.state), "actions.jsonl");
  withLock(path + ".lock", () => {
    if ((statSync(path, { throwIfNoEntry: false })?.size ?? 0) >= 128 * 1024)
      renameSync(path, join(dirname(path), "actions.1.jsonl"));
    appendFileSync(path, line + "\n", { mode: 0o600 });
  });
  return line;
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
const marker = (text: string) => new RegExp("^[\\s•⏺]*" + text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*(.+)");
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
  const prompt = new RegExp(cfg.typing_marker ?? defaults.typing_marker);
  const submitted = new RegExp((cfg.typing_marker ?? defaults.typing_marker) + " ?\\S");
  return list(snapshot.blocks)
    .filter((raw) => raw.block.creator_name === "com.superlogical.terminal")
    .map((raw) => {
      const b = raw.block,
        id = b.block_id,
        label: string = b.label || "";
      const where = locations.get(id) || { window: null, wlabel: null, nblocks: 0 };
      const slash = label.lastIndexOf("/");
      const records = list(raw.status?.records);
      const status = records.find((r) => r.state === "blocked") ?? records.find((r) => !r.id) ?? records[0] ?? {};
      const fg = raw.process?.foreground ?? raw.process?.child ?? {};
      const screen: string = raw.screen?.content ?? "",
        lines = screen.split(/\r?\n/);
      const clean = lines.map((l) => l.trim()).filter(Boolean);
      const app = status.app || "",
        state = status.state || "";
      const msg =
        status.msg ||
        (app &&
          lines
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
          ? cmd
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
        question: sure
          ? now
          : app && ["idle", "blocked", "done"].includes(state) && msg.trimEnd().endsWith("?")
            ? msg.trim()
            : "",
      };
    });
}
export function rawBlocks(sid: string, cfg: Bag = defaults): Bag[] {
  const snap = rex("do", "-s", sid, join(root, "rex_effort/snap.lua"), "--json", "--args", JSON.stringify({ sid }));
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
