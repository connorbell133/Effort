import type { EffortHome, PR, Ticket } from "../../../../../engine/node/src/shared/effort";

export function workPrs(home: EffortHome) {
  const prsByUrl = new Map(home.prs.map((p) => [p.url, p]));
  const ticketed = new Set(home.tickets.flatMap((t) => t.prs));
  const loose = home.prs.filter((p) => !ticketed.has(p.url));
  return { prsByUrl, loosePrs: loose.filter((p) => p.via), otherPrs: loose.filter((p) => !p.via) };
}

export type Stage = "done" | "review" | "doing" | "todo";

/** `tickets.progress()`'s rule: a merged PR or a done state is done, an open PR is review, a started state is doing. */
export function ticketStage(t: Ticket, prsByUrl: ReadonlyMap<string, PR>): Stage {
  const prs = t.prs.flatMap((url) => prsByUrl.get(url) ?? []);
  const state = t.state.toLowerCase();
  if (prs.some((p) => p.state === "merged") || /done|complete|merged/.test(state)) return "done";
  if (prs.some((p) => p.state === "open") || state === "review") return "review";
  if (/progress|started|review|doing/.test(state)) return "doing";
  return "todo";
}

export interface WorkParent {
  ticket: Ticket;
  children: Array<{ ticket: Ticket; stage: Stage }>;
  counts: Record<Stage, number>;
}

/**
 * Parent tickets with their children's stages, then the PRs no ticket names. A ticket whose parent is not listed is a
 * parent itself, so nothing is dropped.
 */
/** otherPrs: PRs of yours in these repos that are not the effort's (`via` null), for a folded list. */
export function workTree(home: EffortHome): { parents: WorkParent[]; loosePrs: PR[]; otherPrs: PR[] } {
  const { prsByUrl, loosePrs, otherPrs } = workPrs(home);
  const ids = new Set(home.tickets.map((t) => t.id));
  const parents = home.tickets
    .filter((t) => t.parent === null || !ids.has(t.parent))
    .map((ticket) => {
      const children = home.tickets
        .filter((c) => c.parent === ticket.id)
        .map((c) => ({ ticket: c, stage: ticketStage(c, prsByUrl) }));
      const counts: Record<Stage, number> = { done: 0, review: 0, doing: 0, todo: 0 };
      for (const c of children) counts[c.stage]++;
      return { ticket, children, counts };
    });
  return { parents, loosePrs, otherPrs };
}
