type FailureCode = "folder_unavailable" | "rex_missing" | "harness_missing" | "harness_sign_in" | "harness_exited" | "lead_starting" | "lead_identity" | "codex_daemon";

interface LeadContext {
  session?: string;
  savedLead?: { effort: string; block: string };
  agent?: string;
  installAgent?: "codex" | "claude";
}

/** Printed on stderr for project-lead --json. The desktop maps these codes to recovery actions. */
export class ProjectLeadError extends Error {
  projectLead: LeadContext & { code: FailureCode; message: string };
  constructor(code: FailureCode, message: string, context: LeadContext = {}) {
    super(message);
    this.projectLead = { code, message, ...context };
  }
}
