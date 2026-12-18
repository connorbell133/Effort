import { connectionStoreFile } from "../shared/connectionProtocol.ts";
import { changePlacement } from "./terminalPlacement.ts";
import { createHash } from "node:crypto";
import { projectConfigUpdate, projectIdentity, projectOwnedKey } from "./projectConfig.ts";
import { EngineError } from "../shared/engineProtocol.ts";
import { decodeSetting, settingProblem, unsetProblem, type SettingsFile } from "../shared/settingsSchema.ts";
import { existsSync, lstatSync } from "node:fs";
import { changeHold, holdLines, holdMessage, holdsIn, leasePort, startService } from "./checkoutRuntime.ts";
import { dirname, join, resolve } from "node:path";
import {
  api,
  effortHome,
  findBlock,
  loadConfig,
  loadState,
  rawBlocks,
  readJson,
  record,
  rex,
  effortSessionId,
  type scope,
  successor,
  updateState,
  withLock,
  writeJson,
  type Bag,
} from "./core.ts";
import { keyArgs, readonlyRefusal } from "./blockControl.ts";
import { fill, loadBurst, starter } from "./burst.ts";
import { noteProblem, type Note } from "../shared/effort.ts";
import { burstValueProblem, configNameProblem, UNSAFE_CONFIG_KEYS } from "../shared/configRules.ts";

const object = (v: unknown): v is Bag => !!v && typeof v === "object" && !Array.isArray(v);
/** A value the settings schema refuses is the caller's mistake: every client hears it as an invalid request. */
const refuse = (problem: string) => { if (problem) throw new EngineError("invalid_request", problem); };

export function config(cfg: Bag, a: Bag, effortOnly = false) {
  if (!a.op) return JSON.stringify(cfg, null, 2);
  if (!a.key || (a.value === undefined && a.op !== "unset"))
    throw Error("usage: rex-effort config set KEY VALUE | patch KEY OBJECT | unset KEY");
  if (!a.glob && projectOwnedKey(a.key) && projectIdentity(cfg)) {
    if (effortOnly) throw Error("Use project.config.update for a project-owned key.");
    if (a.op === "patch") {
      let fields;
      try { fields = JSON.parse(a.value); } catch { throw Error("patch: expected an object"); }
      if (!object(fields)) throw Error("patch: expected an object");
      projectConfigUpdate(cfg, Object.fromEntries(Object.entries(fields).map(([k,v]) => [a.key + "." + k, JSON.stringify(v)])));
    } else projectConfigUpdate(cfg, { [a.key]: a.op === "unset" ? null : a.value });
    return "project: " + a.key + " updated";
  }
  const path = a.glob ? join(effortHome, "burst.json") : cfg._path;
  if (!path) throw Error("run rex-effort init first");
  const key: string = a.glob ? a.key.replace(/^burst\./, "") : a.key;
  const keys = key.split(".");
  if (keys.some((k) => !k || UNSAFE_CONFIG_KEYS.includes(k))) throw Error("invalid config key");
  // The key path below burst: ["profiles", "ui", "dir"] for both burst.json and an effort's `burst`.
  const named = a.glob ? keys : keys[0] === "burst" ? keys.slice(1) : [];
  // Every client's write comes through here: the schema refuses an unknown key, an engine-owned one and a bad value
  // before the file is read, so nothing is written. Only the key written is judged: a bad value beside it stays put
  // (settings and doctor report it) rather than blocking an unrelated edit.
  const file: SettingsFile = a.glob ? "global" : "effort";
  let decoded: unknown;
  if (a.op === "unset") refuse(unsetProblem(file, key));
  else if (a.op === "patch") {
    try { decoded = JSON.parse(a.value); } catch { throw new EngineError("invalid_request", key + ": expected an object"); }
    if (!object(decoded)) throw new EngineError("invalid_request", key + ": expected an object");
    for (const [field, value] of Object.entries(decoded)) refuse(settingProblem(file, key + "." + field, value));
  } else {
    const { value, problem } = decodeSetting(file, key, a.value);
    refuse(problem);
    decoded = value;
  }
  return withLock(path + ".lock", () => {
    if (a.glob && keys[0] === "hosts" && lstatSync(join(effortHome, connectionStoreFile), { throwIfNoEntry: false }))
      throw new EngineError("invalid_request", "Connections now belong to the private local owner.");
    const data = a.glob && !existsSync(path) ? {} : readJson(path);
    if (!object(data)) throw Error(path + ": expected an object");
    // A profile or harness is named by its key: a new one follows the name rule the editors show at the field. One saved
    // before the rule keeps working, so only a name this write adds is judged: one known at this file or any layer below
    // (an effort's override of a global profile) is not new.
    // A new name must also differ by more than case from every known one (configNameProblem).
    const names = (layer: unknown) => object(layer) && object(layer[named[0]!]) ? Object.keys(layer[named[0]!]) : [];
    // A name at this file or the starter is known without resolving the layers, which refuses while member efforts
    // conflict: an edit of such a profile or harness must not depend on an unrelated conflict (PR 298 review).
    const near = [a.glob ? data : data.burst, starter].flatMap(names);
    // The names this write brings: the one in its key, or each name of a whole map (`burst.profiles` set or patched).
    const brought = a.op === "unset" || !["profiles", "agents"].includes(named[0]!) ? []
      : named[1] !== undefined ? [named[1]] : named.length === 1 && object(decoded) ? Object.keys(decoded) : [];
    const fresh = brought.filter(name => !near.includes(name));
    if (fresh.length) {
      const taken = [...near, ...names(loadBurst(cfg, undefined, { initialize: false }))];
      const noun = named[0] === "profiles" ? "profile" : "harness";
      for (const name of fresh) {
        if (taken.includes(name)) continue;
        const problem = configNameProblem(name, { noun, taken: [...taken, ...brought.filter(other => other !== name)] });
        if (problem) throw Error(`${noun === "profile" ? "Profile" : "Harness"} name ${JSON.stringify(name)}: ${problem}`);
      }
    }
    let node = data;
    const chain = [node];
    for (const k of keys.slice(0, -1)) {
      if (!Object.hasOwn(node, k)) node[k] = {};
      if (!object(node[k])) throw Error(key + ": " + k + " is not an object");
      node = node[k];
      chain.push(node);
    }
    const last = keys.at(-1)!;
    if (a.op === "unset") {
      delete node[last];
      for (let i = chain.length - 1; i > 0 && !Object.keys(chain[i]!).length; i--) delete chain[i - 1]![keys[i - 1]!];
    } else {
      let val = decoded;
      // Only what this write brings is judged: a value saved before the rule beside it is reported, not a reason to refuse.
      const problem = burstValueProblem(named, val);
      if (problem) throw new EngineError("invalid_request", problem);
      if (a.op === "patch") {
        if (Object.hasOwn(node, last) && node[last] !== null && !object(node[last])) throw Error(key + ": expected an object");
        val = { ...node[last], ...(val as Bag) };
      }
      node[last] = val;
    }
    writeJson(path, data);
    return path + ": " + key + (a.op === "unset" ? " removed" : " = " + JSON.stringify(node[last]));
  });
}

function noteRows(notes: string[]): Note[] {
  return notes.map((s, i) => {
    const m = /^(\d{4}-\d\d-\d\d \d\d:\d\d) (.*)$/s.exec(s);
    return { n: i + 1, at: m?.[1] ?? null, text: m?.[2] ?? s };
  }).reverse();
}

export const readNotes = (cfg: Bag) => noteRows(loadState(cfg).notes);

export function note(cfg: Bag, a: Bag, requestId?: string) {
  // Every client's note comes here (the CLI, the app and the browser through notes.append), so the length rule is
  // kept here and nowhere less: a note ends every handoff, and a huge one is re-read after each compaction (EFT-330).
  if (a.clear === undefined && a.text !== undefined && a.text !== "") refuse(noteProblem(a.text));
  let repeated = false;
  const change = (st: Bag): string[] => {
    const notes: string[] = st.notes;
    if (a.clear !== undefined) {
      if (a.clear < 1 || a.clear > notes.length) throw Error("no note " + a.clear);
      notes.splice(a.clear - 1, 1);
    } else if (a.text) {
      if (requestId !== undefined) {
        // The receipt and note share one locked state rename. Keep the receipt
        // even after a user clears the note so a lost reply cannot restore it.
        const digest = (value: string) => createHash("sha256").update(value).digest("hex");
        const key = digest(JSON.stringify([cfg.name, requestId]));
        const input = digest(JSON.stringify(a.text));
        const receipts = st.noteRequests ??= {};
        if (!object(receipts)) throw Error("Invalid note request history.");
        if (Object.hasOwn(receipts, key)) {
          if (receipts[key] !== input) throw Error("This note request ID already has different text.");
          repeated = true;
          return notes;
        }
        receipts[key] = input;
      }
      const now = new Date();
      const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16)
        .replace("T", " ");
      notes.push(local + " " + a.text.trim());
    }
    return notes;
  };
  const mutating = a.clear !== undefined || !!a.text;
  const notes: string[] = mutating ? updateState(cfg, change) : loadState(cfg).notes;
  if (mutating && !repeated) record(cfg, "note", a.clear !== undefined ? { cleared: a.clear } : { text: a.text });
  if (!a.json) return notes.map((s, i) => i + 1 + ". " + s).join("\n") || "no notes";
  return JSON.stringify(noteRows(notes));
}

/** The calling block's id and burst record: what it was started on. Null for a block no burst started. */
export function callerBurst(cfg: Bag, texts: Bag, block = process.env.REX_BLOCK): { id: string; rec: Bag | null } {
  if (!block) throw Error(texts.no_block);
  if (!cfg._path) throw Error(cfg.session + " is not a configured effort");
  const st = loadState(cfg),
    id = successor(st, block);
  return { id, rec: st.spawned[id] ?? null };
}

/** `texts.finish_commands`, or the starter's when the burst settings do not load: `ask` must work even then. */
export function finishTexts(cfg: Bag, path?: string): Bag {
  try {
    return loadBurst(cfg, path).texts.finish_commands;
  } catch {
    return starter.texts.finish_commands;
  }
}

/** The effort's block this command runs in ($REX_BLOCK, across switches and reopens): its id and name. */
export function callerBlock(cfg: Bag, cmd: string, texts: Bag = finishTexts(cfg), block = process.env.REX_BLOCK): { id: string; name: string; rec: Bag | null } {
  if (!block) throw Error(texts.no_block || "run rex-effort " + cmd + " in the agent's block ($REX_BLOCK is not set)");
  const { id, rec } = callerBurst(cfg, texts, block);
  const name = rec?.name || rawBlocks(effortSessionId(cfg), cfg).find((b) => b.id === id)?.name;
  if (!name) throw Error(id + " is not in " + cfg.session);
  return { id, name, rec };
}

/** `rex-effort done|ask TEXT`; `texts` is `texts.finish_commands`. */
export function signal(cfg: Bag, kind: string, text: string, texts: Bag = finishTexts(cfg), block = process.env.REX_BLOCK) {
  const { id, name, rec } = callerBlock(cfg, kind, texts, block);
  if (kind === "done" && rec?.readonly) {
    const refusal = readonlyRefusal(cfg, loadState(cfg), id, loadBurst(cfg).texts);
    if (refusal) throw Error(refusal);
  }
  record(cfg, kind, { by: id, block: id, name, text: text.trim() || "finished" });
  return fill(texts.recorded, { kind, name });
}
export async function blockCommand(cmd: string, cfg: Bag, a: Bag, caller: ReturnType<typeof scope> = null) {
  if (cmd === "holds") return holdLines(holdsIn(cfg));
  if (cmd === "hold" || cmd === "release")
    return holdMessage(await changeHold(cfg, cmd, a.items, a.for_block, process.env.REX_BLOCK, a.wait));
  if (cmd === "send") {
    const { environmentCaller, sendFromCli } = await import("./signalDelivery.ts");
    const result = await sendFromCli(cfg, {
      target: a.name, text: a.text, queue: !!a.queue, force: !!a.force, timeout: a.timeout ?? 600, caller: environmentCaller(),
    }, { origin: caller ?? undefined, by: process.env.REX_EFFORT_BY });
    if (result.status !== "delivered") throw Object.assign(Error(result.message), { exitCode: result.status === "timeout" ? 124 : 1 });
    return result.message;
  }
  if (cmd === "place") return (await changePlacement(cfg, false)).join("\n") || "nothing detached";
  const sid = effortSessionId(cfg);
  const bl = rawBlocks(sid, cfg);
  const st = loadState(cfg);
  if (cmd === "service") {
    const r = await startService(cfg, a.name, a.command, a.dir ? resolve(a.dir) : process.cwd());
    return a.json ? JSON.stringify(r) : r.label + " " + r.block + " on port " + r.port;
  }
  if (cmd === "port") {
    const b = findBlock(bl, successor(st, a.for_block || self()));
    const port = await leasePort(cfg, bl, b.id);
    return a.json ? JSON.stringify({ block: b.id, name: b.name, port }) : String(port);
  }
  const b = findBlock(bl, successor(st, a.name));
  if (cmd === "capture")
    return rex("capture", "-b", b.id, "--trim", "--unwrap")
      .replace(/\r?\n$/, "")
      .split(/\r?\n/)
      .slice(-a.n)
      .join("\n");
  if (cmd === "key") {
    const keys = keyArgs(a.keys);
    rex("send-key", "-b", b.id, ...keys);
    record(cfg, "key", { block: b.id, name: b.name, keys });
    return "pressed " + keys.join(" ") + " in " + b.name;
  }
  throw Error("unknown command: " + cmd);
}
function self() {
  if (!process.env.REX_BLOCK) throw Error("name the block (--for BLOCK), or run it in an agent's block ($REX_BLOCK)");
  return process.env.REX_BLOCK;
}
