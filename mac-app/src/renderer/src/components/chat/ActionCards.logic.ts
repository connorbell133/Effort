// What a chat card shows for a recorded rex-effort action (a DONE / NEEDS YOU signal among them): the block it names as the
// effort's board has it NOW (state, PR, CI), not as it was when the action was recorded.
import type { ArchivedBlock, Block, ChatMessage, EffortAction, EffortHome, EffortSummary, PR } from "../../../../../../engine/node/src/shared/effort";

export interface CardBlock {
  id: string | null; // null: a name the board does not know
  name: string;
  effort: string; // the effort whose chat route opens it
  /** On the effort's board now; null: closed (its archived chat opens) or another effort's. */
  live: Block | null;
  pr: PR | null; // its newest PR
}

export function cardBlock(home: EffortHome | null, effort: string, id: string | null, name: string): CardBlock {
  const mine = home && home.name === effort ? home : null;
  const live = mine?.blocks.find((b) => (id ? b.id === id : b.name === name)) ?? null;
  const pr = live?.prs.length ? live.prs.reduce((a, b) => (b.n > a.n ? b : a)) : null;
  return { id: id ?? live?.id ?? null, name, effort, live, pr };
}

/** Match the same saved identities as the chat route, including harness replacements. */
export function recipientBlock<T extends Pick<Block | ArchivedBlock, "id" | "predecessor"> & { previous?: string[] }>(rows: T[] | undefined | null, id: string) {
  // Any block the agent ran in before (a harness switch, a reopen) still names it.
  return id ? rows?.find(b => b.predecessor === id || b.previous?.includes(id)) ?? rows?.find(b => b.id === id) : undefined;
}

type Send = Extract<EffortAction, { action: "send" }>;
type Endpoint = { host: string; effort: string; block: string; name?: string };

export function sendDirection(action: Send, home: EffortHome | null, viewing: string | null) {
  const target = { host: home?.host ?? "", effort: action.effort, block: action.block, name: action.name };
  const incoming = home?.name === action.effort && !!viewing &&
    (action.block === viewing || recipientBlock(home.blocks, action.block)?.id === viewing);
  // Legacy within-effort receipts retain the calling Rex block in by. A loose log
  // entry shown in the orchestrator's timeline does not make the orchestrator its author.
  const source = action.source ?? (action.by?.startsWith("block:") && home?.name === action.effort
    ? { host: home.host, effort: home.name, block: action.by } : null);
  const self = incoming && source?.host === home?.host && source?.effort === home?.name &&
    (source?.block === viewing || (!!source && recipientBlock(home!.blocks, source.block)?.id === viewing));
  return { received: incoming && !self, endpoint: incoming && !self ? source : target, self };
}

export function conversationDestination(endpoint: Endpoint, home: EffortHome | null, summary: EffortSummary | undefined,
  recipient: Block | ArchivedBlock | undefined) {
  const verified = home && home.name === endpoint.effort && home.host === endpoint.host;
  const block = verified ? recipient : undefined;
  const lead = summary?.isProjectLead && summary.name === home?.name && summary.host === home?.host;
  const label = block?.role === "orchestrator" ? (lead ? "Team Lead" : "Orchestrator") : block?.name ?? endpoint.name ?? "Sender";
  const route = block && home ? { host: home.host, effort: home.name, block: block.id } : null;
  return { label, session: verified ? home.session : endpoint.effort, route };
}

/** The card's heading. */
export function actionTitle(a: EffortAction, own = false): string {
  switch (a.action) {
    case "burst":
      return "Burst started";
    case "send":
      return "Sent";
    case "retire":
      return "Retired";
    case "key":
      return "Keys pressed";
    case "sweep":
      return "Swept";
    case "archive":
      return "Effort archived";
    case "note":
      return a.cleared ? `Note ${a.cleared} removed` : "Note added";
    case "new":
      return "New effort";
    case "done":
      return own ? "Reported done" : "Done";
    case "ask":
      return own ? "Asked the orchestrator" : "Needs you";
  }
}

export interface SweepItem {
  kind: "retired" | "removed" | "kept" | "forgotten";
  label: string; // a block name, or a worktree path
  detail: string | null; // removed: the branch and PR; kept: why
  block: string | null; // a block id to open, for retired and forgotten
}

/** A sweep as one list: retired, removed, kept (with the reason), forgotten. Empty: there was nothing to sweep. */
export function sweepItems(a: Extract<EffortAction, { action: "sweep" }>): SweepItem[] {
  return [
    ...a.retired.map((b) => ({ kind: "retired" as const, label: b.name, detail: null, block: b.block })),
    ...a.removed.map((r) => ({ kind: "removed" as const, label: r.path, detail: `${r.branch}${r.pr ? ` · #${r.pr} merged` : ""}`, block: null })),
    ...a.kept.map((k) => ({ kind: "kept" as const, label: k.path, detail: k.reason, block: null })),
    ...a.forgotten.map((b) => ({ kind: "forgotten" as const, label: b.name, detail: null, block: b.block })),
  ];
}

/** A DONE's text is its report path or one line: the path, when it is one. */
export const reportPath = (a: EffortAction): string | null => (a.action === "done" && /^[~/]\S*$/.test(a.text) ? a.text : null);

/** Files the cards in these messages name (brief, report, screen, config), for the chat's file links to ask about. */
export function actionPaths(messages: ReadonlyArray<ChatMessage>): string[] {
  const out: string[] = [];
  for (const m of messages)
    for (const a of m.tool?.actions ?? []) {
      if (a.action === "burst") out.push(a.brief ?? "", a.report ?? "");
      else if (a.action === "retire") out.push(a.screen ?? "");
      else if (a.action === "new") out.push(a.path);
      else if (a.action === "done") out.push(reportPath(a) ?? "");
    }
  return out.filter(Boolean);
}
