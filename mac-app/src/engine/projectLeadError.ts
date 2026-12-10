type FailureCode = "rex_missing" | "harness_missing" | "harness_sign_in" | "harness_exited" | "lead_starting" | "lead_identity" | "codex_daemon";

/** Printed on stderr for project-lead --json. The desktop maps these codes to recovery actions. */
export class ProjectLeadError extends Error {
  projectLead: { code: FailureCode; message: string; session?: string; agent?: string };
  constructor(code: FailureCode, message: string, context: { session?: string; agent?: string } = {}) {
    super(message);
    this.projectLead = { code, message, ...context };
  }
}
