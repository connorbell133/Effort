import { existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { readJsonState, shape, withLock, writeJson, type Bag } from "./core.ts";

/**
 * An effort's state in SQLite (`state.db` beside `state.json`), for `state_store: "sqlite"`.
 *
 * One row per entry: `spawned`, `holds`, `transcripts` and every other map of the state is a section, and each of its
 * keys is a row holding JSON. An update is one transaction that writes only the rows it changed, so a crash leaves the
 * state before or after it, and a map can never be stored as anything but a map.
 *
 * `state.json` stays, as the copy everything else reads (the app's transcript history, the Python reference, a person)
 * and as the way back: it is rewritten after each commit. A `state.json` that something else wrote since is imported
 * again, and a database that cannot be used is set aside and rebuilt from it.
 */

const object = (v: unknown): v is Bag => !!v && typeof v === "object" && !Array.isArray(v);
export const dbPath = (cfg: Bag): string => String(cfg.state).replace(/\.json$/, "") + ".db";
export const usesDb = (cfg: Bag): boolean => (process.env.REX_EFFORT_STATE_STORE || cfg.state_store) === "sqlite";

const open = new Map<string, DatabaseSync>();
function connect(path: string): DatabaseSync {
  let db = open.get(path);
  if (db) return db;
  // Loaded on first use: Node 22 warns that the module is experimental, and an effort on the JSON store never needs it.
  // Its warning would land in the stderr or the JSON output of whatever command read the state.
  const emit = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: any[]) =>
    String(warning).includes("SQLite") ? undefined : (emit as any).call(process, warning, ...rest)) as typeof emit;
  let sqlite: typeof import("node:sqlite") | undefined;
  try {
    sqlite = process.getBuiltinModule("node:sqlite");
  } finally {
    process.emitWarning = emit;
  }
  if (!sqlite) throw new Error('state_store "sqlite" needs a Node with node:sqlite (22.5 or later)');
  mkdirSync(dirname(path), { recursive: true });
  db = new sqlite.DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 60000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
    const check = db.prepare("PRAGMA quick_check").all() as Bag[];
    if (check[0]?.quick_check !== "ok") throw new Error("quick_check: " + JSON.stringify(check).slice(0, 200));
    db.exec(
      "CREATE TABLE IF NOT EXISTS entry (section TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL CHECK (json_valid(value)), PRIMARY KEY (section, key)) WITHOUT ROWID;" +
        "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;",
    );
  } catch (e) {
    db.close();
    throw e;
  }
  open.set(path, db);
  return db;
}
function forget(path: string) {
  try {
    open.get(path)?.close();
  } catch {
    /* already closed */
  }
  open.delete(path);
}

/** A top-level map is a section of rows; anything else is one row of the section "". */
function rows(st: Bag): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, value] of Object.entries(st)) {
    if (!object(value)) {
      if (value !== undefined) out.set("\0" + name, JSON.stringify(value));
      continue;
    }
    out.set("\0" + name, "{}");
    for (const [key, v] of Object.entries(value)) if (v !== undefined) out.set(name + "\0" + key, JSON.stringify(v));
  }
  return out;
}
function select(db: DatabaseSync): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of db.prepare("SELECT section, key, value FROM entry").all() as Bag[]) out.set(r.section + "\0" + r.key, r.value);
  return out;
}
function build(stored: Map<string, string>): Bag {
  const st: Bag = {};
  for (const [id, value] of stored) if (id.startsWith("\0")) st[id.slice(1)] = JSON.parse(value);
  for (const [id, value] of stored) {
    const at = id.indexOf("\0");
    if (at > 0 && object(st[id.slice(0, at)])) st[id.slice(0, at)][id.slice(at + 1)] = JSON.parse(value);
  }
  shape(st);
  return st;
}
function put(db: DatabaseSync, before: Map<string, string>, after: Map<string, string>): number {
  const set = db.prepare("INSERT INTO entry (section, key, value) VALUES (?, ?, ?) ON CONFLICT (section, key) DO UPDATE SET value = excluded.value"),
    drop = db.prepare("DELETE FROM entry WHERE section = ? AND key = ?");
  let n = 0;
  const split = (id: string) => [id.slice(0, id.indexOf("\0")), id.slice(id.indexOf("\0") + 1)] as const;
  for (const id of before.keys()) if (!after.has(id)) (drop.run(...split(id)), n++);
  for (const [id, value] of after) if (before.get(id) !== value) (set.run(...split(id), value), n++);
  return n;
}
const meta = (db: DatabaseSync, key: string): string | undefined =>
  (db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as Bag | undefined)?.value;
const setMeta = (db: DatabaseSync, key: string, value: string) =>
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);
const stampOf = (path: string) => {
  const s = statSync(path, { throwIfNoEntry: false });
  return s ? s.mtimeMs + ":" + s.size : "";
};

function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* the failed statement already ended it */
    }
    throw e;
  }
}
/**
 * Takes in a state.json that is not the one this store last wrote: the first run, or a change by a JSON writer.
 * Only under the effort's state lock: between a writer's commit and its copy, state.json is the older of the two.
 */
function importJson(cfg: Bag, db: DatabaseSync, locked: boolean): void {
  if (!stampOf(cfg.state) || meta(db, "json") === stampOf(cfg.state)) return;
  if (!locked) return withLock(cfg.state + ".lock", () => importJson(cfg, db, true));
  const stamp = stampOf(cfg.state);
  transaction(db, () => {
    if (meta(db, "json") === stamp) return;
    const json = readJsonState(cfg);
    // A damaged state.json is no news: the database it was written from is the better copy.
    if (json.damage && meta(db, "json") !== undefined) return;
    put(db, select(db), rows(json.st));
    setMeta(db, "json", stamp);
  });
}
/** Runs FN on the effort's database. One that cannot be used is set aside and built again from state.json. */
function using<T>(cfg: Bag, locked: boolean, fn: (db: DatabaseSync) => T): T {
  const path = dbPath(cfg);
  for (let again = false; ; again = true) {
    try {
      const db = connect(path);
      importJson(cfg, db, locked);
      return fn(db);
    } catch (e) {
      const code = String((e as Bag).errstr ?? (e as Error).message);
      if (again || !/malformed|not a database|quick_check|file is encrypted|disk image/i.test(code)) throw e;
      forget(path);
      const kept = path + ".damaged-" + new Date().toISOString().replace(/[:.]/g, "-");
      if (existsSync(path)) renameSync(path, kept);
      for (const side of ["-wal", "-shm"]) if (existsSync(path + side)) renameSync(path + side, kept + side);
      console.error(`rex-effort: ${path} was damaged (${code.slice(0, 120)}); rebuilt from ${cfg.state}. The damaged database is kept at ${kept}`);
    }
  }
}
/** An effort that has stored nothing reads as empty, and reading it makes no file. */
export const dbRead = (cfg: Bag): Bag =>
  existsSync(dbPath(cfg)) || existsSync(cfg.state) ? using(cfg, false, (db) => build(select(db))) : build(new Map());
/** One transaction: FN's changes are all stored, or none. The caller holds the effort's state lock. */
export function dbUpdate<T>(cfg: Bag, fn: (st: Bag) => T): T {
  let changed: Bag | null = null;
  const result = using(cfg, true, (db) =>
    transaction(db, () => {
      const before = select(db),
        st = build(before);
      const out = fn(st);
      if (out instanceof Promise) throw new Error("state updates must be synchronous");
      const wrong = shape(st);
      if (wrong.length) throw new Error("state update refused: not the expected type: " + wrong.join(", "));
      if (put(db, before, rows(st))) changed = st;
      return out;
    }),
  );
  if (changed) {
    // The copy for every other reader. A crash before it leaves an older copy with the stamp we recorded: not imported.
    writeJson(cfg.state, changed, true);
    setMeta(connect(dbPath(cfg)), "json", stampOf(cfg.state));
  }
  return result;
}
export function dbClose(cfg: Bag) {
  forget(dbPath(cfg));
}
