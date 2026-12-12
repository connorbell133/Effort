import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fill } from "./burst.ts";
import {
  findBlock,
  loadConfig,
  loadState,
  rawBlocks,
  scope,
  sessionId,
  successor,
  updateState,
  type Bag,
} from "./core.ts";

/** Where an effort's kickoff lives: briefs/team-lead-kickoff.md beside its state file. */
export const kickoffPath = (state: string) => join(dirname(state), "briefs", "team-lead-kickoff.md");

/** `--kickoff FILE|TEXT`: an existing file's contents, else the text itself; a missing file is an error. */
export function kickoffText(value: string, cwd = process.cwd()): string {
  const file = resolve(cwd, value);
  let isFile = false;
  try {
    isFile = !!value && statSync(file).isFile();
  } catch {
    /* not a file name (missing, too long, a NUL byte): the text itself */
  }
  // One word that looks like a file name is a mistyped path, not a kickoff.
  if (!isFile && /^\S*(\/\S*|\.(md|txt))$/.test(value)) throw Error("--kickoff: no file " + file);
  const text = isFile ? readFileSync(file, "utf8") : value;
  if (!text.trim()) throw Error("--kickoff: the kickoff is empty");
  return text;
}

/**
 * The effort and block a kickoff comes from: the effort whose session `new` runs in, and its block `from` (a name or
 * id; default $REX_BLOCK). Null outside an effort, where there is no one to acknowledge to.
 */
export function kickoffSource(from?: string): Bag | null {
  let here: Bag | null = null;
  try {
    const current = loadConfig();
    if (current._path) here = current;
  } catch {
    /* outside Rex or an effort */
  }
  if (!here) {
    if (from) throw Error("--from names a block of the effort you run new in, and this session is not an effort");
    return null;
  }
  const spec = from || process.env.REX_BLOCK;
  if (!spec) return { host: "local", effort: here.name, session: here.session, block: null, name: null };
  const b = findBlock(rawBlocks(sessionId(here.session), here), successor(loadState(here), spec));
  return { host: "local", effort: here.name, session: here.session, block: b.id, name: b.name };
}

/** Write a child's kickoff and its source into its state before its orchestrator starts. */
export function writeKickoff(state: string, text: string, source: Bag | null): string {
  const path = kickoffPath(state);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text.endsWith("\n") ? text : text + "\n", { mode: 0o600 });
  updateState({ state }, (st) => {
    st.kickoff = { path, source, at: new Date().toISOString() };
  });
  return path;
}

/** texts.new_orchestrator_kickoff: what the child's orchestrator is told in its first message. */
export function kickoffLine(texts: Bag, path: string, source: Bag | null, session: string): string {
  return fill(texts.new_orchestrator_kickoff, {
    kickoff: path,
    session,
    source: source
      ? source.effort + (source.block ? " (block " + source.block + (source.name ? ", " + source.name : "") + ")" : "")
      : "no source effort (started outside an effort)",
  });
}

/** This effort's kickoff: what `new --kickoff` recorded, or a kickoff file written by hand. */
export function readKickoff(cfg: Bag): Bag | null {
  const st = loadState(cfg);
  const path = st.kickoff?.path || kickoffPath(cfg.state);
  if (!existsSync(path)) return null;
  return {
    path,
    text: readFileSync(path, "utf8"),
    source: st.kickoff?.source ?? null,
    at: st.kickoff?.at ?? null,
    acked: st.kickoff?.acked ?? null,
  };
}

export function showKickoff(cfg: Bag, json = false): string {
  const k = readKickoff(cfg);
  if (json) return JSON.stringify(k);
  if (!k) return "no kickoff for " + cfg.session;
  const src = k.source;
  return (
    "kickoff: " +
    k.path +
    "\nfrom: " +
    (src ? src.effort + (src.block ? " " + src.block + (src.name ? " (" + src.name + ")" : "") : "") : "unknown") +
    (k.acked ? "\nacknowledged: " + k.acked.at : "\nacknowledged: not yet (rex-effort kickoff --ack \"goal; first action\")") +
    "\n\n" +
    k.text.trimEnd()
  );
}

/**
 * `kickoff --ack "goal; first action"`: deliver the reply to the block the kickoff came from (a recorded `send` in
 * both efforts) and note the acknowledgement in this effort's state. `deliver` sends it; tests replace it.
 */
export async function ackKickoff(
  cfg: Bag,
  text: string,
  texts: Bag,
  deliver: (source: Bag, message: string) => Promise<string> = sendToSource,
): Promise<string> {
  if (!text.trim()) throw Error("kickoff --ack: say the goal and your first action");
  const k = readKickoff(cfg);
  if (!k) throw Error("no kickoff for " + cfg.session + " to acknowledge");
  const src = k.source;
  if (!src?.effort || !src.block)
    throw Error("this kickoff has no recorded source block: reply to its sender with rex-effort -e SOURCE send BLOCK");
  const message = fill(texts.kickoff_ack, { effort: cfg.name, session: cfg.session, text: text.trim() });
  const sent = await deliver(src, message);
  updateState(cfg, (st) => {
    st.kickoff ??= { path: k.path, source: src, at: k.at };
    st.kickoff.acked = { at: new Date().toISOString(), text: text.trim() };
  });
  return sent;
}

async function sendToSource(src: Bag, message: string): Promise<string> {
  const { blockCommand } = await import("./localCommands.ts");
  const target = loadConfig(src.effort);
  if (!target._path) throw Error("the kickoff's source effort " + src.effort + " is gone");
  return blockCommand("send", target, { name: src.block, text: message }, scope(target));
}
