import type { EffortSummary } from "../../../../../../engine/node/src/shared/effort.ts";
import { attentionCount } from "../../lib/notifications.logic.ts";

/** Route identity is the backend key; sidebar grouping adds its own wrapper. */
export const projectMembers = (
  efforts: readonly EffortSummary[],
  key: string,
) => efforts.filter((e) => e.projectKey === key);

export const effortSetting = (key: string) =>
  ![
    "project",
    "project_lead",
    "checkout",
    "repos",
    "tickets_dir",
    "linear_projects",
    "burst",
  ].some((k) => key === k || key.startsWith(`${k}.`));

/** One row of the project's Needs you: an effort (the Team Lead too) with open asks or merge decisions, or problems. */
export type ProjectNeed = { effort: EffortSummary; asks: number; problems: readonly string[] };

/**
 * What needs you across a project's efforts that are not archived: their asks and merge decisions, and their
 * problems (a lost connection, a failed collect, a session that is gone). "Nothing needs you" only when this is empty.
 */
export function projectNeeds(active: readonly EffortSummary[]): ProjectNeed[] {
  return active.flatMap((effort) => {
    const asks = attentionCount(effort);
    return asks > 0 || effort.problems.length ? [{ effort, asks, problems: effort.problems }] : [];
  });
}

/** A Needs you row's line: its asks and merge decisions, then its first problem. */
export function needLine({ effort, asks, problems }: ProjectNeed): string {
  const parts = [
    ...(asks ? [`${asks} need${asks === 1 ? "s" : ""} attention`] : []),
    ...(effort.merge_ready ? [`${effort.merge_ready} ready to merge`] : []),
    ...(problems.length ? [`Problem: ${problems[0]}${problems.length > 1 ? ` (+${problems.length - 1} more)` : ""}`] : []),
  ];
  return parts.join(" · ");
}
