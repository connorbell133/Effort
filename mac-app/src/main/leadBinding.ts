import type { LeadBinding } from "../shared/projectOpen.ts";

import { ownsProjectLead } from "../engine/project.ts";
import type { Bag } from "../engine/core.ts";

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
