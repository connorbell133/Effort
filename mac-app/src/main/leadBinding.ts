import type { LeadBinding } from "../shared/projectOpen.ts";

import { ownsProjectLead } from "../engine/project.ts";
import type { Bag } from "../engine/core.ts";

type SavedLead = {
  closed?: unknown;
  archived?: Record<string, unknown>;
  project_lead?: { block?: string; starting?: boolean; failed_start?: boolean };
  transcripts?: Record<string, { session_id?: string; kind?: string; transcript_path?: string }>;
};

/** An archived, replaced, or unrecorded lead cannot receive a message through a cached route. */
export function recordedLead(effort: string, block: string, project: string, config: Bag, state: SavedLead) {
  const lead = state.project_lead;
  const log = state.transcripts?.[block];
  if (!ownsProjectLead(config, project) || state.closed || state.archived?.[block] || lead?.block !== block ||
      lead.starting || lead.failed_start || !log?.session_id || !log.transcript_path) return null;
  const kind = log.kind ?? "claude";
  if (kind !== "claude" && kind !== "codex") return null;
  const binding: LeadBinding = { effort, block, project, session: log.session_id, kind };
  return { binding, path: log.transcript_path };
}
