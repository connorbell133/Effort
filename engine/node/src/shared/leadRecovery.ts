const codes = ["folder_unavailable", "rex_missing", "harness_missing", "harness_sign_in", "harness_exited", "lead_starting", "lead_identity", "codex_daemon"] as const;
type Code = typeof codes[number] | "unknown";
export type RecoveryAgent = "claude" | "codex";
export function recoveryAgentArgs(agent: unknown): string[] {
  if (agent == null) return [];
  if (agent === "claude" || agent === "codex") return ["--agent", agent];
  throw Error("Choose Claude or Codex for this Team Lead.");
}
export type LeadFailure = { code: Code; message: string; session?: string; savedLead?: { effort: string; block: string }; agent?: string; installAgent?: RecoveryAgent };
const prefix = "Effort project lead: ";
const unknown: LeadFailure = { code: "unknown", message: "Effort could not open this Team Lead. Check the Rex connection and agent in Setup, then retry." };

function parse(value: string): LeadFailure | null {
  try {
    const data = JSON.parse(value);
    if (!codes.some(code => code === data?.code) || typeof data.message !== "string" || !data.message.trim()) return null;
    return { code: data.code, message: data.message,
      ...(data.code === "harness_missing" && ["codex", "claude"].includes(data.installAgent) && { installAgent: data.installAgent }), ...(typeof data.session === "string" && { session: data.session }),
      ...(typeof data.savedLead?.effort === "string" && typeof data.savedLead?.block === "string" &&
        { savedLead: { effort: data.savedLead.effort, block: data.savedLead.block } }),
      ...(typeof data.agent === "string" && { agent: data.agent }) };
  } catch { return null; }
}

/** IPC preserves Error.message, but strips custom properties. HTTP also transmits the message. */
export function leadFailureMessage(stderr: string) {
  const last = stderr.trimEnd().split("\n").at(-1) ?? "";
  return prefix + JSON.stringify(parse(last) ?? unknown);
}

export function readLeadFailure(error: unknown): LeadFailure {
  const message = error instanceof Error ? error.message : String(error);
  const start = message.indexOf(prefix);
  return start < 0 ? unknown : parse(message.slice(start + prefix.length)) ?? unknown;
}

export const canChooseRecoveryAgent = (failure: LeadFailure) => !failure.savedLead &&
  ["harness_missing", "harness_exited", "harness_sign_in"].includes(failure.code);
