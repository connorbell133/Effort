export type CheckoutCommand =
  | { command: "fork"; name: string; from?: string; base?: string; branch?: string; fromLastCommit?: boolean; askWriter?: boolean }
  | { command: "checkpoint"; what: string }
  | { command: "merge-back"; name: string; resolve?: "parent" | "fork" }
  | { command: "catch-up"; checkout?: string; allowConflicts?: boolean }
  | { command: "abandon"; name: string; force?: boolean };

/** A local CLI caller's own context. The public bridge's checkout action cannot supply these fields. */
export interface CheckoutCaller {
  cwd: string;
  block?: string;
  actor?: string;
}

export interface CheckoutResult {
  command: CheckoutCommand["command"];
  /** Original checkout even if merge-back or abandon removed it. */
  path: string | null;
  parent: string | null;
  branch: string | null;
  commit: string | null;
  state: string | null;
  conflicts: string[];
  /** The existing CLI JSON contract for the selected command and backend. */
  output: Record<string, unknown>;
  text: string;
  exitCode: 0 | 1;
}

export type CheckoutActionName = Exclude<CheckoutCommand["command"], "checkpoint">;
export type AdvancedWorkflowOperation = "checkout.action" | "checkout.run" | "switch.check" | "switch.harness";
export const CHECKOUT_BOOTSTRAP_TIMEOUT_MS = 600_000;
const ADVANCED_WORKFLOW_TIMEOUT_MS = 120_000;
const MAX_FORK_WORKER_TIMEOUT_MS = 2_147_483_647 - 10_000;

export function advancedWorkflowTimeout(operation: AdvancedWorkflowOperation, command?: CheckoutCommand["command"]) {
  // A remote caller does not know the host's configured writer wait. The fork worker enforces that deadline itself.
  const fork = (operation === "checkout.action" || operation === "checkout.run") && command === "fork";
  const workerMs = operation === "switch.check" ? 25_000
    : fork ? MAX_FORK_WORKER_TIMEOUT_MS : ADVANCED_WORKFLOW_TIMEOUT_MS;
  return { workerMs, timeoutMs: workerMs + 5_000 };
}

export function forkWorkerTimeout(checkpointSeconds: unknown): number {
  const seconds = Number(checkpointSeconds ?? 90);
  const checkpointMs = Number.isNaN(seconds) ? 0 : Math.max(0, seconds * 1000);
  return Math.min(MAX_FORK_WORKER_TIMEOUT_MS, Math.ceil(checkpointMs + CHECKOUT_BOOTSTRAP_TIMEOUT_MS + ADVANCED_WORKFLOW_TIMEOUT_MS));
}

/** The Board selection must still refer to this checkout when the host executes the action. */
export interface CheckoutIdentity {
  main: string;
  branch: string | null;
  head: string | null;
  parent: string | null;
  baseCommit: string | null;
  fork: string | null;
}

export interface SwitchOperation {
  effort: string;
  target: string;
  agent: string;
  model?: string;
  level?: string;
  without?: string[];
  interrupt?: boolean;
  caller?: CheckoutCaller;
  /** The public bridge always names an exact live Rex block. The local CLI also allows names and predecessor IDs. */
  exact?: boolean;
}

export interface SwitchResult {
  block: string;
  previousBlock: string;
  session: string;
  checkout: string | null;
  warnings?: string[];
}
