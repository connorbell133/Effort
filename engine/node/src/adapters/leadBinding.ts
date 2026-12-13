import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import type { LeadBinding, LeadBindingResult } from "../shared/projectOpen.ts";

import { ownsProjectLead } from "../engine/project.ts";
import type { Bag } from "../engine/core.ts";
import { blockHarness } from "./commands.ts";
import { harnessFor } from "./harness/index.ts";

type SavedLead = {
  closed?: unknown;
  archived?: Record<string, unknown>;
  project_lead?: { block?: string; starting?: boolean; failed_start?: boolean };
  transcripts?: Record<string, { session_id?: string; kind?: string; transcript_path?: string }>;
};

/** Both native chat and terminal input must still target the project's registered, active lead. */
export function ownsActiveLead(block: string, project: string, config: Bag, state: SavedLead) {
  const lead = state.project_lead;
  return ownsProjectLead(config, project) && !state.closed && !state.archived?.[block] &&
    lead?.block === block && !lead.starting && !lead.failed_start;
}

export function recordedLead(effort: string, block: string, project: string, config: Bag, state: SavedLead) {
  const log = state.transcripts?.[block];
  if (!ownsActiveLead(block, project, config, state) || !log?.session_id || !log.transcript_path) return null;
  const kind = log.kind ?? "claude";
  if (kind !== "claude" && kind !== "codex") return null;
  const binding: LeadBinding = { effort, block, project, session: log.session_id, kind };
  return { binding, path: log.transcript_path };
}

export async function resolveLeadBinding(
  effort: string, block: string, project: string, cfg: Bag, state: SavedLead,
  foreground: () => Promise<Parameters<typeof blockHarness>[1]>,
): Promise<LeadBindingResult> {
  const saved = recordedLead(effort, block, project, cfg, state);
  if (!saved) return null;
  const { binding, path } = saved;
  const current = blockHarness(undefined, await foreground());
  if (current !== binding.kind || !(await stat(path).catch(() => null))?.isFile()) return null;
  const server = harnessFor(current)?.server;
  if (server) {
    const readiness = await server.readiness(homedir(), binding.session);
    if (readiness === "notLoaded" && current === "codex") return { detached: { ...binding, kind: current, terminal: true } };
    if (readiness !== "ready") return null;
  }
  return binding;
}
