export type ProjectOwner = { key: string; name: string; host: string; root: string };
export type LeadRoute = { host: string; effort: string; block: string };
export type ProjectSelection = ProjectOwner & {
  selected: string;
  ticket?: string;
  known: LeadRoute | null;
};
export type LeadBinding = {
  project: string;
  effort: string;
  block: string;
  session: string;
  kind: "codex" | "claude";
};

/** A terminal-only lead has a Rex block and no native transcript session. */
export type TerminalLead = Pick<LeadBinding, "project" | "effort" | "block"> & { kind: "opencode" };

export function sameBinding(a: LeadBinding, b: LeadBinding | null): boolean {
  return !!b && a.project === b.project && a.effort === b.effort && a.block === b.block &&
    a.session === b.session && a.kind === b.kind;
}
