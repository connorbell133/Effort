import type { ChatMessage, EffortAction } from "./effort.ts";

// The effort's recorded actions (README: Action log), as EffortHome.actions carries them, placed in a block's chat: its
// signals (DONE / NEEDS YOU) too. What another process wrote: validated, never thrown.

const STR_MAX = 2000; // a log line is under 2 KB: anything longer was not written by rex-effort
const LIST_MAX = 200;

type Json = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === "string" ? v.slice(0, STR_MAX) : undefined);
const opt = (v: unknown): string | null => str(v) ?? null;
const list = <T>(v: unknown, item: (x: Json) => T | null): T[] =>
  Array.isArray(v) ? v.slice(0, LIST_MAX).flatMap((x) => (x && typeof x === "object" ? (item(x as Json) ?? []) : [])) : [];
const named = (x: Json) => (str(x.block) !== undefined && str(x.name) !== undefined ? { block: str(x.block)!, name: str(x.name)! } : null);

/** One log line → an action, or null when it is not one this app knows (a newer CLI's, or garbage). */
export function validAction(d: unknown): EffortAction | null {
  if (!d || typeof d !== "object" || Array.isArray(d)) return null;
  const o = d as Json;
  const effort = str(o.effort);
  const at = str(o.at);
  if (effort === undefined || at === undefined || Number.isNaN(Date.parse(at))) return null;
  const base = { effort, at, by: opt(o.by), ...(o.cut === true ? { cut: true } : {}) };
  const who = named(o);
  switch (o.action) {
    case "burst":
      return who
        ? { ...base, action: "burst", ...who, profile: opt(o.profile), harness: opt(o.harness), branch: opt(o.branch), dir: opt(o.dir),
            brief: opt(o.brief), report: opt(o.report), task: opt(o.task) }
        : null;
    case "send": {
      const src = o.source as Json | undefined;
      const source = src && str(src.host) && str(src.effort) && str(src.block)?.startsWith("block:")
        ? { host: str(src.host)!, effort: str(src.effort)!, block: str(src.block)! } : undefined;
      return who && str(o.text) !== undefined
        ? { ...base, action: "send", ...who, text: str(o.text)!, ...(source && { source }) } : null;
    }
    case "retire":
      return who ? { ...base, action: "retire", ...who, screen: opt(o.screen) } : null;
    case "sweep":
      return {
        ...base,
        action: "sweep",
        retired: list(o.retired, named),
        removed: list(o.removed, (x) =>
          str(x.path) !== undefined ? { path: str(x.path)!, branch: str(x.branch) ?? "", pr: typeof x.pr === "number" ? x.pr : 0 } : null,
        ),
        kept: list(o.kept, (x) => (str(x.path) !== undefined ? { path: str(x.path)!, reason: str(x.reason) ?? "" } : null)),
        forgotten: list(o.forgotten, named),
      };
    case "archive":
      return str(o.session) !== undefined ? { ...base, action: "archive", session: str(o.session)!, closed: list(o.closed, named) } : null;
    case "note":
      return str(o.text) !== undefined
        ? { ...base, action: "note", text: str(o.text) }
        : typeof o.cleared === "number"
          ? { ...base, action: "note", cleared: o.cleared }
          : null;
    case "new":
      return str(o.session) !== undefined && str(o.path) !== undefined
        ? { ...base, action: "new", session: str(o.session)!, path: str(o.path)!, repo: str(o.repo) ?? "" }
        : null;
    case "done":
    case "ask":
      return who && str(o.text) !== undefined ? { ...base, action: o.action, ...who, text: str(o.text)!, via: opt(o.via) } : null;
    default:
      return null;
  }
}

/** A row placeActions made for an action no tool call of the chat holds: its cards alone, no call under them. */
export const isActionRow = (m: ChatMessage): boolean => m.id.startsWith("action:");

const COMMAND = /^(bash|shell|exec|command)/i; // a harness's command tool (MessagesTimeline's toolKind "command")
const time = (s: string | null | undefined): number => (s ? Date.parse(s) : NaN);

const isSignal = (a: EffortAction): a is Extract<EffortAction, { action: "done" | "ask" }> => a.action === "done" || a.action === "ask";
const fill = (template: string, name: string, what: string) => template.replaceAll("{name}", name).replaceAll("{what}", what);

/**
 * A block's chat with the effort's actions placed in it. An action this block ran (`by`) attaches to the tool call
 * whose run (its call's time to its result's; still running: open) holds the action's time: the latest such command
 * call, else the latest such call; one
 * with no such call, and in the orchestrator's chat one no block ran (the app, the Board, a plain shell) or another
 * block's signal, is a row of its own at its time. Each action once, from the log alone. `whole`: these messages start
 * the transcript; otherwise an action from before the first of them waits for the earlier page. `notices` (the
 * orchestrator's): the line the engine typed for a signal here (exactly its template, filled) is that signal's card, so
 * the message itself is not shown again.
 */
export function placeActions(
  messages: ChatMessage[],
  actions: ReadonlyArray<unknown> | undefined,
  block: string,
  orchestrator: boolean,
  whole: boolean,
  notices?: { done: string; ask: string },
): ChatMessage[] {
  const mine = (actions ?? [])
    .flatMap((x) => validAction(x) ?? [])
    .filter((a) => a.by === block || (a.action === "send" && a.block === block) || (orchestrator && (!a.by?.startsWith("block:") || isSignal(a))));
  if (!mine.length) return messages;
  if (orchestrator && notices) {
    const typed = new Set(mine.flatMap((a) => (isSignal(a) && a.by !== block ? [fill(notices[a.action], a.name, a.text)] : [])));
    if (typed.size) messages = messages.filter((m) => !(m.role === "user" && typed.has(m.text.trim())));
  }
  const first = time(messages.find((m) => m.at)?.at);
  const from = whole || Number.isNaN(first) ? -Infinity : first;
  const attach = new Map<number, EffortAction[]>();
  const loose: EffortAction[] = [];
  // A call with no result is running only until the human speaks again: after that it was interrupted, and holds
  // nothing (else an old one, arriving with an earlier page, would take a later action's card from its own row).
  const openUntil = (i: number): number => {
    const next = messages.slice(i + 1).find((m) => m.role === "user" && m.at);
    return next ? time(next.at) : Infinity;
  };
  for (const a of mine) {
    const at = time(a.at);
    let hit = -1;
    if (a.by === block) {
      // Parallel calls' runs overlap (their results are written together): a command holds it before a Read does.
      const holds = messages.flatMap((m, i) =>
        m.tool && !isActionRow(m) && time(m.at) <= at && at <= (m.tool.done ? time(m.tool.done) : openUntil(i)) ? [i] : [],
      );
      hit = holds.findLast((i) => COMMAND.test(messages[i]!.tool!.name)) ?? holds.at(-1) ?? -1;
    }
    if (hit >= 0) attach.set(hit, [...(attach.get(hit) ?? []), a]);
    else if (at >= from) loose.push(a);
  }
  loose.sort((a, b) => time(a.at) - time(b.at));
  const row = (a: EffortAction): ChatMessage => ({
    id: `action:${a.at}:${a.action}:${"block" in a ? a.block : ""}`,
    role: "tool",
    text: a.action,
    tool: { name: "rex-effort", input: "", actions: [a] },
    at: a.at,
  });
  const out: ChatMessage[] = [];
  let j = 0;
  messages.forEach((m, i) => {
    const mt = time(m.at);
    while (j < loose.length && !Number.isNaN(mt) && time(loose[j]!.at) < mt) out.push(row(loose[j++]!));
    const add = attach.get(i);
    out.push(add && m.tool ? { ...m, tool: { ...m.tool, actions: add } } : m);
  });
  while (j < loose.length) out.push(row(loose[j++]!));
  return out;
}
