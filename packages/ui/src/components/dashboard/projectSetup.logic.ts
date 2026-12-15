import type { ProjectFolder } from "../../shared/effort";

/** The engine refuses a longer project name (projectConfig.ts validate). */
export const PROJECT_NAME_LIMIT = 128;

export interface ProjectSetupDraft {
  name: string;
  folders: ProjectFolder[];
  linear: { id: string; name?: string }[];
}

/** Why Save is unavailable, keyed by field so each reason shows beside its input. */
export interface ProjectSetupProblems {
  name?: string;
  folders?: string;
  folder: Record<number, { path?: string; repo?: string; prefixes?: string }>;
  linear: Record<number, string>;
}

/** Mirrors the engine's project setup rules so Save is never offered for a value the engine will refuse. */
export function projectSetupProblems(draft: ProjectSetupDraft): ProjectSetupProblems {
  const problems: ProjectSetupProblems = { folder: {}, linear: {} };
  if (!draft.name.trim()) problems.name = "Enter a project name.";
  else if (draft.name.length > PROJECT_NAME_LIMIT)
    problems.name = `Use ${PROJECT_NAME_LIMIT} characters or fewer (now ${draft.name.length}).`;
  if (!draft.folders.length) problems.folders = "Add at least one context folder.";
  draft.folders.forEach((folder, i) => {
    const found: ProjectSetupProblems["folder"][number] = {};
    const path = folder.path.trim();
    if (!path) found.path = "Enter the folder's full path.";
    else if (!path.startsWith("/")) found.path = "Use a full path that starts with /.";
    const repo = folder.repo?.trim();
    if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) found.repo = "Use owner/repository.";
    const bad = folder.prefixes?.filter((p) => !/^[A-Z][A-Z0-9]*(?:-\d+)?$/.test(p));
    if (bad?.length) found.prefixes = `Use Linear team keys such as APP (not ${bad.join(", ")}).`;
    if (Object.keys(found).length) problems.folder[i] = found;
  });
  draft.linear.forEach((project, i) => {
    if (!project.id.trim()) problems.linear[i] = "Enter the Linear project ID.";
    else if (!/^[\w-]+$/.test(project.id)) problems.linear[i] = "Use only letters, numbers, - and _.";
  });
  return problems;
}

export function hasProjectSetupProblems(problems: ProjectSetupProblems): boolean {
  return Boolean(
    problems.name || problems.folders || Object.keys(problems.folder).length || Object.keys(problems.linear).length,
  );
}
