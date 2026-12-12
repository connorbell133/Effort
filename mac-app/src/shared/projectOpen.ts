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

export type CodexTerminalLead = LeadBinding & { kind: "codex"; terminal: true };

/** Explicit input to the Rex terminal, for OpenCode or for a Codex thread the daemon does not hold. */
export type TerminalLead = (Pick<LeadBinding, "project" | "effort" | "block"> & { kind: "opencode" }) | CodexTerminalLead;

export type LeadBindingResult = LeadBinding | { detached: CodexTerminalLead } | null;

export function sameBinding(a: LeadBinding, b: LeadBinding | null): boolean {
  return !!b && a.project === b.project && a.effort === b.effort && a.block === b.block &&
    a.session === b.session && a.kind === b.kind;
}
