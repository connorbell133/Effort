import type { Bridge, EffortSummary } from "../../../../../engine/node/src/shared/effort.ts";
import { projectGroups, projectLeadRoute, type SidebarProject } from "./Sidebar.logic.ts";

export function pickerProjects(efforts: readonly EffortSummary[], query: string) {
  const groups = projectGroups(efforts.filter((e) => !e.archived));
  const matches = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase());
  return {
    projects: groups.projects.filter((p) => matches(`${p.name} ${p.host} ${projectPath(p)}`)),
    ungrouped: groups.ungrouped.filter((e) => matches(`${e.session} ${e.host}`)),
  };
}

export function projectPath(project: SidebarProject): string {
  const key = (project.lead ?? project.efforts[0])?.projectKey ?? "";
  try {
    const identity: unknown = JSON.parse(key);
    if (Array.isArray(identity) && typeof identity[1] === "string") return identity[1];
  } catch { /* Older summaries may supply the path directly. */ }
  return key;
}

export async function openPickerProject(project: SidebarProject, api: Pick<Bridge, "openProjectLead" | "board">, reason = "item-press", agent?: "claude" | "codex") {
  if (reason !== "item-press") return null;
  const lead = project.lead;
  // A cached local summary may predate a Rex exit or archive. Resolve explicit opens under the creation lock.
  if (lead?.live && lead.orchestrator && (lead.host !== "local" || !api.openProjectLead))
    return { host: lead.host, effort: lead.name, block: lead.orchestrator };
  const member = lead ?? project.efforts[0];
  if (!member || !api.openProjectLead) throw new Error("The bridge cannot open a team lead. Open an existing effort from the sidebar.");
  return projectLeadRoute(await api.openProjectLead(member.name, member.host, agent), member.host, api.board);
}
