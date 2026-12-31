// What the effort dashboard counts and orders, from `board --json`. Pure, so it is tested without a DOM.
import { burstValueProblem } from "../../shared/configRules.ts";
import { upkeepSentence } from "./archive.logic.ts";
import type { Block, EffortHome, InboxItem } from "../../shared/effort";
import { burstTree, hasChat, isAgent } from "../../lib/blocks.ts";
import { UNMANAGED_SESSION_NOTE, type SessionKind } from "../../lib/effortState.logic.ts";
import { actionable } from "../../lib/notifications.logic.ts";
import { doneStatus, liveStatus, statusIn } from "../../shared/blockStatus.ts";

/**
 * The Board's KPIs, from each block's one status (shared/blockStatus): blocks working, everything Needs you lists (the
 * inbox), bursts done or accepted, open PRs ready to merge, and bursts still live (not done, accepted or exited).
 */
export function effortKpis(home: EffortHome) {
  const status = new Map(home.blocks.map((b) => [b.id, statusIn(b, home.inbox)]));
  const bursts = home.blocks.filter(isAgent);
  return {
    working: home.blocks.filter((b) => hasChat(b) && status.get(b.id) === "working").length,
    needsYou: needsYou(home).filter(actionable).length,
    done: bursts.filter((b) => doneStatus(status.get(b.id)!)).length,
    mergeReady: home.prs.filter((p) => p.state === "open" && p.merge_ready).length,
    liveBursts: bursts.filter((b) => liveStatus(status.get(b.id)!)).length,
  };
}

/**
 * The dashboard's Engine metric, from who acts for the effort (`home.engine`: the engine serving it, a Board, or no
 * one). No one acting means the engine is stopped only for an effort: a plain Rex session (`adopted` false) is shown by
 * the running engine, which watches it but acts for no session until it is made an effort, so it is not a warning.
 * `adopted` is undefined while the portfolio row is unknown.
 */
export function engineMetric(engine: EffortHome["engine"], kind: SessionKind | null): { value: string; warn: boolean; title?: string } {
  if (engine === "serve") return { value: "Running", warn: false };
  if (engine === "board") return { value: "Board", warn: false };
  if (kind === "session")
    return { value: "Watching", warn: false, title: "The engine shows this session but doesn't act for it until it is made an effort." };
  return { value: "Stopped", warn: true };
}

export type DashboardUpkeep = "doctor" | "sweep" | "retire" | "close";
/**
 * The upkeep a session's dashboard offers: Doctor where the host runs it, and Sweep, Retire and Archive effort only for
 * an effort. A plain Rex session has no effort records for them to act on and the engine refuses them for it, and a row
 * not listed yet offers them only once the portfolio says it is an effort (EFT-318).
 */
export const dashboardUpkeeps = (kind: SessionKind | null, doctor: boolean): DashboardUpkeep[] => [
  ...(doctor ? ["doctor" as const] : []),
  ...(kind === "effort" ? (["sweep", "retire", "close"] as const) : []),
];

/** What a session's dashboard says it is under its title, and whether it offers Make this an effort. */
export const dashboardIntro = (kind: SessionKind | null): { description: string; makeEffort: boolean } =>
  kind === "session"
    ? { description: UNMANAGED_SESSION_NOTE, makeEffort: true }
    : { description: "Effort dashboard · Current work toward this outcome.", makeEffort: false };

/** Whether a link to a block's chat points at a block the Blocks table lists (a live one), not a closed burst's. */
export const listed = (home: EffortHome, id: string | null): id is string => !!id && home.blocks.some((b) => b.id === id);

const INBOX_ORDER: InboxItem["kind"][] = ["ask", "merge"];

/** Asks first, then merge-ready PRs; each kind keeps the inbox's own order. */
export function needsYou(home: EffortHome): InboxItem[] {
  return INBOX_ORDER.flatMap((kind) => home.inbox.filter((i) => i.kind === kind));
}

/** The Blocks table: the orchestrator, then every burst after its parent (depth = nesting under it). */
export function agentRows(home: EffortHome): Array<{ block: Block; depth: number }> {
  const orchestrator = home.blocks.find((b) => b.id === home.orchestrator);
  return [...(orchestrator ? [{ block: orchestrator, depth: 0 }] : []), ...burstTree(home.blocks)];
}

const OTHER_ORDER: Block["role"][] = ["service", "recorder", "shell"];

/** Services, recorders and shells, in that order (the Board block itself is left out, as the Board does). */
export function otherBlocks(home: EffortHome): Block[] {
  return OTHER_ORDER.flatMap((role) => home.blocks.filter((b) => b.role === role && b.id !== home.orchestrator));
}

/** The `config set` key of a profile field: under the effort's `burst` key, or (global) relative to burst.json. */
export const profileKey = (profile: string, field: string, global = false) =>
  `${global ? "" : "burst."}profiles.${profile}.${field}`;

/** A value as the edit box shows it and `config set` takes it back: strings bare, everything else as JSON. */
export const editText = (value: unknown) =>
  value === null || value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);

/** id: what `sweep --skip` takes to leave it alone (block or burst name, worktree path); none when it cannot be picked. */
export type PlanItem = { name: string; detail?: string; title?: string; id?: string };
export type PlanSection = { key: "retire" | "remove" | "forget" | "update" | "kept" | "other"; label: string; items: PlanItem[] };

const PLAN_LABELS: Record<PlanSection["key"], string> = {
  retire: "Retire",
  remove: "Remove worktree and branch",
  forget: "Forget finished bursts",
  update: "Update checkouts",
  kept: "Kept",
  other: "Other",
};
/** What `sweep --skip` takes to leave the holds of gone blocks alone (the engine's GONE_HOLDS). */
export const GONE_HOLDS = "holds of gone blocks";
const base = (path: string) => path.replace(/\/+$/, "").split("/").pop() || path;

/**
 * Sweep and retire lines (`rex-effort sweep`, dry or done) as sections: what happens, then what is kept and why. Folders
 * show by name, with the full path as a tooltip; a line it does not know stays whole under Other.
 */
export function upkeepPlan(lines: readonly string[]): PlanSection[] {
  const out = new Map<PlanSection["key"], PlanItem[]>();
  const add = (k: PlanSection["key"], item: PlanItem) => {
    const items = out.get(k) ?? [];
    if (!items.some((i) => i.name === item.name && i.detail === item.detail)) items.push(item);
    out.set(k, items);
  };
  for (const line of lines) {
    let m: RegExpMatchArray | null;
    if (/^rex-effort \S+ --yes does it$/.test(line)) continue;
    if ((m = line.match(/^(?:would )?retire (.+?)(?: → (.+))?$/))) add("retire", { name: m[1]!, id: m[1]!, ...(m[2] ? { title: m[2] } : {}) });
    else if ((m = line.match(/^(?:would )?remove (\/.+?) and branch (\S+) \((#\d+) merged\)(; ignored files go with it: .+)?$/)))
      add("remove", { name: base(m[1]!), detail: `${m[2]} · ${m[3]} merged${m[4] ?? ""}`, title: m[1]!, id: m[1]! });
    else if ((m = line.match(/^(?:would )?remove fork (.+?): (\/.+?) and branch (\S+) \(merged back into ([^)]+)\)(; ignored files go with it: .+)?$/)))
      add("remove", { name: m[1]!, detail: `${m[3]} · merged into ${m[4]}${m[5] ?? ""}`, title: m[2]!, id: m[1]! });
    else if ((m = line.match(/^would archive fork (.+?) \((\/.+?)\) with its files and a recovery bookmark$/)))
      add("other", { name: m[1]!, detail: "Archive files and create a recovery bookmark", title: m[2]!, id: m[1]! });
    else if ((m = line.match(/^would update (\/.+) \(([^()]+)\)$/)))
      add("update", { name: base(m[1]!), detail: `Fast-forward ${m[2]}`, title: m[1]!, id: m[1]! });
    else if ((m = line.match(/^(?:would )?free the holds of (\d+) blocks? that (?:is|are) gone$/)))
      add("other", { name: `Holds of ${m[1]} gone block${m[1] === "1" ? "" : "s"}`, id: GONE_HOLDS });
    else if ((m = line.match(/^kept (\/.+?): (.+)$/))) add("kept", { name: base(m[1]!), detail: m[2]!, title: m[1]! });
    else if ((m = line.match(/^kept (.+?): (.+)$/))) add("kept", { name: m[1]!, detail: m[2]! });
    else if ((m = line.match(/^(?:would )?forget \d+ finished bursts?: (.+)$/))) for (const n of m[1]!.split(", ")) add("forget", { name: n, id: n });
    else if ((m = line.match(/^(\/.+?): (on .+, fetched only)$/))) add("kept", { name: base(m[1]!), detail: m[2]!, title: m[1]! });
    else if ((m = line.match(/^(\/\S+): (.+)$/))) add("update", { name: base(m[1]!), detail: m[2]!, title: m[1]! });
    // A line the plan does not know yet still reads as the app's own words, never the CLI's `would …`.
    else add("other", { name: upkeepSentence(line) });
  }
  return (Object.keys(PLAN_LABELS) as PlanSection["key"][]).flatMap((key) => (out.has(key) ? [{ key, label: PLAN_LABELS[key], items: out.get(key)! }] : []));
}

/** One page of a list: its slice, the page clamped into range (a list that shrank shows its last page) and the page count. */
export function pageOf<T>(items: readonly T[], page: number, size: number) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const p = Math.min(Math.max(0, page), pages - 1);
  return { items: items.slice(p * size, (p + 1) * size), page: p, pages };
}

/**
 * Why `text`, typed into the edit box of the config key `key` (as EditableValue writes it: JSON, else a plain string),
 * breaks one of the engine's burst content rules (shared/configRules.ts); null when it doesn't. Only burst keys have such
 * rules; an empty box is a reset, never a problem.
 */
export function burstDraftProblem(key: string, text: string): string | null {
  if (!key.startsWith("burst.") || !text.trim()) return null;
  let value: unknown = text;
  try { value = JSON.parse(text); } catch { /* a plain string, as the engine reads it */ }
  return burstValueProblem(key.split(".").slice(1), value);
}

/**
 * What a cleanup preview reads that the effort's Board also shows: its blocks, queued bursts and checkouts. When it
 * changes (a burst retired by the orchestrator, a burst writing files), the open preview is out of date and loads again.
 * A block's status is left out: no cleanup does something different because a block went from working to idle.
 */
export function upkeepInputs(home: Pick<EffortHome, "blocks" | "queue" | "checkouts"> | null): string | null {
  if (!home) return null;
  return JSON.stringify([
    home.blocks.map((b) => [b.id, b.role, b.name]).sort(),
    (home.queue ?? []).map((q) => [q.name, q.status]),
    (home.checkouts ?? []).map((c) => [c.path, c.branch, c.head, c.changes, c.blocks.toSorted()]).sort(),
  ]);
}
