// Block control: wait for a block, press a key in it, guard a send against unsent typing, replace a block, read-only
// profiles and the ticket list. The pure parts are exported for the tests; the Rex calls are thin around them.
import { readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { actions, findBlock, loadState, promptLine, rawBlocks, rex, run, effortSessionId, sessions, successor, type Bag } from "./core.ts";
import { worded } from "./audience.ts";
import { fill } from "./burst.ts";
import type { Until } from "../shared/signalProtocol.ts";

export { untils, type Until } from "../shared/signalProtocol.ts";

/** Terminal escape sequences: CSI (colours are the ones ending in m) and OSC. */
const ESCAPE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g;

type Style = { bold?: boolean; dim?: boolean; inverse?: boolean; color?: string };
/** The style after a colour code's parameters (`0;2`, `38;5;244`). */
function restyle(style: Style, sgr: string): Style {
  const codes = sgr.split(";");
  let next = { ...style };
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i]!,
      n = parseInt(code) || 0;
    if (n === 0) next = {};
    else if (n === 1) next.bold = true;
    else if (n === 2) next.dim = true;
    else if (n === 7) next.inverse = true;
    else if (n === 22) next.bold = next.dim = false;
    else if (n === 27) next.inverse = false;
    else if (n === 39) next.color = undefined;
    else if ((n >= 30 && n <= 37) || (n >= 90 && n <= 97)) next.color = code;
    else if (n === 38 || n === 48 || n === 58) {
      // An extended colour's own numbers are not codes: the 2 in 38;2;r;g;b is not dim.
      const end = code.includes(":") ? i : i + (codes[i + 1] === "5" ? 2 : 4);
      if (n === 38) next.color = codes.slice(i, end + 1).join(";");
      i = end;
    }
  }
  return next;
}

/** Whether the last prompt line of a VT capture holds typed text, in any style but a placeholder's dim. */
export function typingIn(vt: string, marker: string): boolean {
  const { prompt: prefix, typed } = promptLine(marker);
  const line = vt
    .trimEnd()
    .split(/\r?\n/)
    .slice(-12)
    // The raw line too: a user's own marker may spell out the escape sequences.
    .filter((s) => prefix.test(s) || prefix.test(s.replace(ESCAPE, "")))
    .at(-1);
  if (!line) return false;
  if (typed.test(line)) return true;
  const plain = line.replace(ESCAPE, "");
  const start = typed.exec(plain);
  if (!start) return false;
  const styles: Style[] = [];
  let style: Style = {};
  for (const [token] of line.matchAll(new RegExp(ESCAPE.source + "|[^]", "g"))) {
    if (token.length === 1) styles.push(style);
    else if (/^\x1b\[[\d;:]*m$/.test(token)) style = restyle(style, token.slice(2, -1));
  }
  const first = start[0].length - 1,
    mark = styles[prefix.exec(plain)![0].trimEnd().length - 1] ?? {},
    text = styles[first]!;
  // A dialog's selected row keeps its marker's style: nobody typed it.
  if (text === mark ? Object.values(mark).some(Boolean) : text.color && text.color === mark.color) return false;
  // The cursor is drawn over the first character, so the next one has the text's own style.
  return !(text.inverse ? styles[first + 1] ?? text : text).dim;
}
export function typing(id: string, marker: string): boolean {
  return typingIn(rex("block", "capture", "-b", id, "--format=vt", "--trim"), marker);
}

/** A send starts work a moment later: until then an idle block has not yet answered it. */
export const SEND_GRACE_MS = 10_000;

/**
 * What `wait` has reached, or null to keep waiting. idle: the block is not working (done and asking count);
 * done: it signalled DONE; ask: it asks the human or a dialog waits on its screen.
 */
export function reached(b: Bag, until: Until, seen: { working: boolean; sentAt?: number | null; now: number }): string | null {
  const ask = b.ask || b.question || "";
  if (until === "done") return b.done ? "done: " + b.done : null;
  if (until === "ask") return ask ? "asks: " + ask : null;
  if (b.done) return "done: " + b.done;
  if (ask) return "asks: " + ask;
  if (b.state === "working") return null;
  // A block with no agent status (a plain command) is idle once Rex reports no state for it.
  if (!seen.working && seen.sentAt != null && seen.now - seen.sentAt < SEND_GRACE_MS) return null;
  return "idle" + (b.now ? ": " + String(b.now).slice(0, 160) : "");
}

export async function waitFor(
  cfg: Bag, spec: string, until: Until, timeoutS: number, intervalMs = 2000,
  signal?: AbortSignal, snapshot?: () => Promise<Bag[]>, screen: "observe" | "recorded" = "observe",
) {
  const { roles, signals } = await import("./model.ts");
  const sid = snapshot ? undefined : effortSessionId(cfg);
  const read = snapshot ?? (async () => rawBlocks(sid!, cfg));
  const deadline = Date.now() + timeoutS * 1000;
  let working = false,
    id = "";
  for (;;) {
    signal?.throwIfAborted();
    const st = loadState(cfg);
    const bl = roles(cfg, await read(), st);
    signal?.throwIfAborted();
    let b: Bag | undefined;
    if (id) b = bl.find((x) => x.id === successor(st, id));
    else b = findBlock(bl, successor(st, spec));
    if (!b) throw Error(spec + " is gone: its block closed");
    id = b.id;
    const log = actions(cfg, null);
    signals(cfg, [b], st, false, log, screen);
    // A send, a key press or the burst itself starts work a moment later.
    const sentAt = log.findLast((a) => ["send", "key", "burst"].includes(a.action) && a.block === b.id)?.at;
    working ||= b.state === "working";
    const hit = reached(b, until, { working, sentAt: sentAt ? Date.parse(sentAt) : null, now: Date.now() });
    if (hit) return b.name + " " + hit;
    if (Date.now() >= deadline)
      throw Object.assign(Error(`timeout: ${b.name} is not ${until} after ${timeoutS}s (state ${b.state || "none"})`), {
        exitCode: 124,
      });
    await delay(Math.min(intervalMs, Math.max(0, deadline - Date.now())), undefined, { signal });
  }
}

/** Friendly key names to Rex's key binding syntax; anything else passes through (ctrl+c, shift+tab, 1, y). */
const keyNames: Record<string, string> = { return: "enter", del: "delete", bs: "backspace" };
export function keyArgs(keys: string[]): string[] {
  if (!keys.length) throw Error("name a key: enter, esc, up, down, tab, y, n, ctrl+c, …");
  return keys.map((k) => {
    const s = k.trim();
    if (!s || /\s/.test(s)) throw Error(JSON.stringify(k) + " is not a key: use send for text");
    return keyNames[s.toLowerCase()] ?? s;
  });
}

/** Wait (or refuse) while a block's prompt holds typed text nobody sent. */
export async function sendGuard(
  b: Bag,
  marker: string,
  opts: { force?: boolean; queue?: boolean; timeout?: number },
  isTyping: (id: string) => boolean | Promise<boolean> = (id) => typing(id, marker),
  intervalMs = 2000,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (opts.force || !await isTyping(b.id)) return;
  if (!opts.queue)
    throw Error(`${b.name} has unsent text at its prompt (someone is typing there). ` + worded({
      cli: "--queue waits until it is sent or cleared; --force sends anyway.",
      // The renderer reads "Nothing was sent" as a refusal, not a doubt (leadDelivery.ts).
      app: "Nothing was sent. Send or clear that text in its terminal, then send again.",
    }));
  const deadline = Date.now() + (opts.timeout ?? 600) * 1000;
  while (await isTyping(b.id)) {
    signal?.throwIfAborted();
    if (Date.now() >= deadline)
      throw Object.assign(Error(`timeout: ${b.name} still has unsent text at its prompt; nothing sent`), { exitCode: 124 });
    await delay(intervalMs, undefined, { signal });
  }
}

/** Paths in `git status --porcelain -z`, a rename's new path only. */
export function statusPaths(out: string): string[] {
  const parts = out.split("\0"),
    paths: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    if (p.length < 4) continue;
    paths.push(p.slice(3));
    if (/^[RC]/.test(p)) i++;
  }
  return paths;
}
/** The files a harness transcript says the agent edited: Claude's Edit/Write/MultiEdit/NotebookEdit, Codex's patches. */
export function editedIn(transcript: string): string[] {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") {
      if (typeof v === "string" && v.includes("*** "))
        for (const m of v.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) out.add(m[1]!.trim());
      return;
    }
    const o = v as Bag;
    if (o.type === "tool_use" && ["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(o.name)) {
      const p = o.input?.file_path ?? o.input?.notebook_path;
      if (typeof p === "string") out.add(p);
    }
    Object.values(o).forEach(walk);
  };
  for (const line of transcript.split("\n")) {
    if (!line.trim()) continue;
    try {
      walk(JSON.parse(line));
    } catch {
      /* a torn line */
    }
  }
  return [...out];
}

export interface ReadonlyInput {
  top: string; // the checkout's top level
  cwd?: string; // the block's directory, which a relative transcript path is relative to; default top
  baseline: { dirty: string[] }; // when the block started
  dirty: string[]; // now
  alone: boolean; // no other block works in the checkout
  edited: string[] | null; // from its transcript; null when unreadable
}
/** What a read-only block changed. Alone: every path changed since it started. Shared: what its own transcript edited.
 * Never a path already changed when it started, nor a commit: it may not undo work it cannot be sure is its own. */
export function readonlyChanges(i: ReadonlyInput): string[] {
  const rel = (p: string) => relative(i.top, resolve(i.cwd ?? i.top, p));
  const edited = (i.edited ?? []).map(rel);
  return i.dirty.filter((p) => !i.baseline.dirty.includes(p) && (i.alone || edited.includes(p))).sort();
}
export function readonlyBaseline(dir: string): { dirty: string[] } | null {
  try {
    // Every untracked file by itself: a new file in a folder that was already untracked is a change too.
    return { dirty: statusPaths(run("git", "-C", dir, "status", "--porcelain", "-z", "--untracked-files=all")) };
  } catch {
    return null; // not a Git checkout: nothing to compare
  }
}
/** The refusal `done` gives a read-only block that changed its checkout, or "" when it changed nothing. */
export function readonlyRefusal(cfg: Bag, st: Bag, bid: string, texts: Bag): string {
  const sp = st.spawned[bid];
  if (!sp?.readonly || !sp.dir) return "";
  const now = readonlyBaseline(sp.dir);
  if (!now) return "";
  const top = run("git", "-C", sp.dir, "rev-parse", "--show-toplevel").trim();
  let alone = true;
  try {
    // Every Rex session: a block of another effort in this checkout is someone else's writer too.
    alone = !sessions().some((s) => rawBlocks(s.session_id, cfg).some((b) => b.id !== bid && b.cwd && b.app && runTop(b.cwd) === top));
  } catch {
    /* outside Rex: judge it alone */
  }
  const path = st.transcripts[bid]?.transcript_path;
  let edited: string[] | null = null;
  try {
    if (path && statSync(path).size < 64 << 20) edited = editedIn(readFileSync(path, "utf8"));
  } catch {
    /* unreadable */
  }
  const changed = readonlyChanges({ top, cwd: sp.dir, baseline: sp.readonly, dirty: now.dirty, alone, edited });
  return changed.length
    ? fill(texts.readonly_changed, { name: sp.name, profile: sp.profile || "", checkout: sp.dir, paths: changed.join(", ") })
    : "";
}
function runTop(cwd: string) {
  try {
    return run("git", "-C", cwd, "rev-parse", "--show-toplevel").trim();
  } catch {
    return "";
  }
}

/** The blocks a burst into a checkout shares it with, and whether one writer per checkout refuses it. A replacement
 * takes over its predecessor's part: the writer's (the helpers left stay helpers), or a helper's. */
export function checkoutPart(sharing: string[], replaces: { shared?: boolean } | undefined, shared: boolean) {
  if (replaces) return { sharing: replaces.shared ? sharing : [], refuse: false };
  return { sharing, refuse: sharing.length > 0 && !shared };
}

/** The brief as the burst wrote it, without the conventions footer burst adds (a replacement gets a fresh one). */
export function ownBrief(text: string): string {
  const i = text.indexOf("\n---\n## rex-effort conventions");
  return (i < 0 ? text : text.slice(0, i)).trimEnd();
}
/** The brief of a block that replaces another: config text filled with the old brief, the report's path, branch and what is left. */
export function replacementBrief(texts: Bag, v: { old: string; brief: string; report: string; branch: string | null; checkout: string; left: string[]; prs: string[] }) {
  return fill(texts.replace_brief, {
    old: v.old,
    brief: v.brief.trim() || "(none)",
    report: v.report || "(none)",
    branch: v.branch || "(none)",
    checkout: v.checkout,
    left: v.left.length ? v.left.join("; ") : "(nothing recorded)",
    prs: v.prs.length ? v.prs.join(", ") : "none",
  });
}

/** `rex-effort tickets [PARENT]`: the effort's tickets (or PARENT's subtickets) with status, PRs and the burst on each. */
export function ticketTable(rows: Bag[], blocks: Bag[], parent?: string): Bag[] {
  const want = parent?.toUpperCase();
  return rows
    .filter((t) => (want ? String(t.parent || "").toUpperCase() === want : true))
    .map((t) => {
      const id = String(t.id).toUpperCase();
      const b = blocks.find(
        (b) => (b.role === "agent" || !!b.spawn?.name) && (String(b.name).toUpperCase() === id || (b.tickets || []).some((x: string) => x.toUpperCase() === id)),
      );
      return { id: t.id, title: t.title || "", state: t.state || "", parent: t.parent ?? null, prs: t.prs || [], burst: b?.name ?? null };
    });
}
export function ticketLines(rows: Bag[]): string[] {
  return rows.map((t) =>
    [
      String(t.id).padEnd(12),
      (t.state || "-").slice(0, 12).padEnd(12),
      (t.burst || "-").slice(0, 22).padEnd(22),
      (t.prs.length ? t.prs.map((u: string) => "#" + u.split("/").at(-1)).join(",") : "-").padEnd(10),
      String(t.title).slice(0, 80),
    ].join(" "),
  );
}
