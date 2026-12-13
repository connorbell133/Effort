import { projectConfigUpdate, projectIdentity, projectOwnedKey } from "./projectConfig.ts";
import { existsSync } from "node:fs";
import { hold, holdTarget, leasePort, releaseTarget, startService } from "./checkoutRuntime.ts";
import { dirname, join, resolve } from "node:path";
import {
  api,
  effortHome,
  configFiles,
  findBlock,
  loadConfig,
  loadState,
  rawBlocks,
  readJson,
  record,
  rex,
  sendWork,
  sessionId,
  type scope,
  successor,
  updateState,
  withLock,
  writeJson,
  type Bag,
} from "./core.ts";
import { keyArgs, readonlyRefusal, sendGuard } from "./blockControl.ts";
import { fill, loadBurst, starter } from "./burst.ts";

const object = (v: unknown): v is Bag => !!v && typeof v === "object" && !Array.isArray(v);
export function config(cfg: Bag, a: Bag) {
  if (!a.op) return JSON.stringify(cfg, null, 2);
  if (!a.key || (a.value === undefined && a.op !== "unset"))
    throw Error("usage: rex-effort config set KEY VALUE | patch KEY OBJECT | unset KEY");
  if (!a.glob && projectOwnedKey(a.key) && projectIdentity(cfg)) {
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
  if (keys.some((k) => !k || ["__proto__", "constructor", "prototype"].includes(k))) throw Error("invalid config key");
  return withLock(path + ".lock", () => {
    const data = a.glob && !existsSync(path) ? {} : readJson(path);
    if (!object(data)) throw Error(path + ": expected an object");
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
      let val = a.value;
      try {
        val = JSON.parse(val);
      } catch {
        /* Config accepts plain strings. */
      }
      if (a.op === "patch") {
        if (!object(val) || (Object.hasOwn(node, last) && !object(node[last])))
          throw Error(key + ": expected an object");
        val = { ...node[last], ...val };
      }
      node[last] = val;
    }
    writeJson(path, data);
    return path + ": " + key + (a.op === "unset" ? " removed" : " = " + JSON.stringify(node[last]));
  });
}

export function note(cfg: Bag, a: Bag) {
  const change = (st: Bag): string[] => {
    const notes: string[] = st.notes;
    if (a.clear !== undefined) {
      if (a.clear < 1 || a.clear > notes.length) throw Error("no note " + a.clear);
      notes.splice(a.clear - 1, 1);
    } else if (a.text) {
      const now = new Date();
      const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16)
        .replace("T", " ");
      notes.push(local + " " + a.text);
    }
    return notes;
  };
  const mutating = a.clear !== undefined || !!a.text;
  const notes: string[] = mutating ? updateState(cfg, change) : loadState(cfg).notes;
  if (mutating) record(cfg, "note", a.clear !== undefined ? { cleared: a.clear } : { text: a.text });
  if (!a.json) return notes.map((s, i) => i + 1 + ". " + s).join("\n") || "no notes";
  return JSON.stringify(
    notes
      .map((s, i) => {
        const m = /^(\d{4}-\d\d-\d\d \d\d:\d\d) (.*)$/s.exec(s);
        return { n: i + 1, at: m?.[1] ?? null, text: m?.[2] ?? s };
      })
      .reverse(),
  );
}

/** The calling block's id and burst record: what it was started on. Null for a block no burst started. */
export function callerBurst(cfg: Bag, texts: Bag, env = process.env.REX_BLOCK): { id: string; rec: Bag | null } {
  if (!env) throw Error(texts.no_block);
  if (!cfg._path) throw Error(cfg.session + " is not a configured effort");
  const st = loadState(cfg),
    id = successor(st, env);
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
export function callerBlock(cfg: Bag, cmd: string, texts: Bag = finishTexts(cfg), env = process.env.REX_BLOCK): { id: string; name: string; rec: Bag | null } {
  if (!env) throw Error(texts.no_block || "run rex-effort " + cmd + " in the agent's block ($REX_BLOCK is not set)");
  const { id, rec } = callerBurst(cfg, texts, env);
  const name = rec?.name || rawBlocks(sessionId(cfg.session), cfg).find((b) => b.id === id)?.name;
  if (!name) throw Error(id + " is not in " + cfg.session);
  return { id, name, rec };
}

/** `rex-effort done|ask TEXT`; `texts` is `texts.finish_commands`. */
export function signal(cfg: Bag, kind: string, text: string, texts: Bag = finishTexts(cfg)) {
  const { id, name, rec } = callerBlock(cfg, kind, texts);
  if (kind === "done" && rec?.readonly) {
    const refusal = readonlyRefusal(cfg, loadState(cfg), id, loadBurst(cfg).texts);
    if (refusal) throw Error(refusal);
  }
  record(cfg, kind, { by: id, block: id, name, text: text.trim() || "finished" });
  return fill(texts.recorded, { kind, name });
}
export async function blockCommand(cmd: string, cfg: Bag, a: Bag, caller: ReturnType<typeof scope> = null) {
  const sid = sessionId(cfg.session);
  const bl = rawBlocks(sid, cfg);
  const st = loadState(cfg);
  if (cmd === "place") {
    const moved = [];
    for (const b of bl.filter((b) => !b.placed)) {
      const made = JSON.parse(rex("window", "new", b.name, "-s", sid, "--focus=false", "--json"));
      api(sid, "session.move_block", { block_id: b.id, anchor_block_id: made.block_ids[0] });
      rex("block", "close", made.block_ids[0]);
      moved.push(b.name);
    }
    return moved.join("\n") || "nothing detached";
  }
  if (cmd === "holds")
    return (
      bl
        .flatMap((b) => {
          const text = [...b.ports.map((n: number) => ":" + n), ...(st.holds[b.id] || [])].join(" ");
          return text ? [b.name.padEnd(22) + " " + text] : [];
        })
        .join("\n") || "nothing held"
    );
  if (cmd === "service") {
    const r = await startService(cfg, a.name, a.command, a.dir ? resolve(a.dir) : process.cwd());
    return a.json ? JSON.stringify(r) : r.label + " " + r.block + " on port " + r.port;
  }
  if (cmd === "port") {
    const b = findBlock(bl, successor(st, a.for_block || self()));
    const port = await leasePort(cfg, bl, b.id);
    return a.json ? JSON.stringify({ block: b.id, name: b.name, port }) : String(port);
  }
  if (cmd === "hold" || cmd === "release") {
    const words: string[] = a.items;
    const target = (cmd === "hold" ? holdTarget : releaseTarget)(bl, words, process.env.REX_BLOCK, a.for_block);
    const b = findBlock(bl, successor(st, target.spec));
    const holds =
      cmd === "hold"
        ? await hold(cfg, () => (a.wait ? rawBlocks(sid, cfg) : bl), b.id, target.items, a.wait)
        : updateState(cfg, (s) => {
            const old: string[] = s.holds[b.id] ?? [];
            const left = old.filter((k) => target.items.length && !target.items.includes(k));
            if (left.length) s.holds[b.id] = left;
            else delete s.holds[b.id];
            return left;
          });
    return b.name + " holds " + (holds.join(" ") || "nothing declared");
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
  if (cmd === "send") {
    await sendGuard(b, cfg.typing_marker, a);
    sendWork(cfg, b.id, a.text, b.app);
    let actor: { cfg: Bag; block: string } | undefined;
    try {
      if (caller) {
        const source = loadConfig(caller.session);
        if (source._path) actor = { cfg: source, block: caller.block };
      } else if (process.env.REX_BLOCK && bl.some(row => row.id === process.env.REX_BLOCK)) {
        actor = { cfg, block: process.env.REX_BLOCK };
      } else if (!process.env.REX_BLOCK && !process.env.REX_EFFORT_BY && process.env.CODEX_THREAD_ID) {
        // Daemon-backed Codex tools can run outside Rex. Only current, unique thread
        // registrations identify their caller. Never search conversations or match a cwd.
        const matches = configFiles().flatMap(path => {
          const candidate = loadConfig(path);
          return Object.entries(loadState(candidate).transcripts as Record<string, Bag>)
            .filter(([, t]) => t.kind === "codex" && t.session_id === process.env.CODEX_THREAD_ID)
            .map(([block]) => ({ cfg: candidate, block }));
        });
        if (matches.length === 1) actor = matches[0];
      }
    } catch { /* Missing provenance leaves the delivery unattributed. */ }
    const source = actor && { host: "local", effort: actor.cfg.name, block: actor.block };
    const fields = { effort: cfg.name, block: b.id, name: b.name, text: a.text, ...(source && { source }) };
    const sameLog = actor && resolve(dirname(actor.cfg.state)) === resolve(dirname(cfg.state));
    record(cfg, "send", { ...fields, ...(sameLog && { by: actor!.block }) }, true);
    if (actor && !sameLog) {
      try {
        record(actor.cfg, "send", { ...fields, by: actor.block }, true);
      } catch (error) {
        console.warn("Message delivered. Could not record the sender's chat card:", String(error));
      }
    }
    return "sent to " + b.name;
  }
  throw Error("unknown command: " + cmd);
}
function self() {
  if (!process.env.REX_BLOCK) throw Error("name the block (--for BLOCK), or run it in an agent's block ($REX_BLOCK)");
  return process.env.REX_BLOCK;
}
