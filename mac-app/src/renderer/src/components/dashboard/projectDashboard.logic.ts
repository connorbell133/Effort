import type { EffortSummary } from "../../../../shared/effort.ts";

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
