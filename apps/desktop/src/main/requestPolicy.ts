import type { AdvancedWorkflowOperation, CheckoutCommand } from "@effort/ui/advanced-workflow";
import type { UpkeepAction, UpkeepSelection } from "@effort/ui/upkeep";

// The owner validates versioned requests. Desktop also checks the supported legacy parameters locally.
export const validSkillList = (value: unknown): value is string[] | undefined => value === undefined ||
  (Array.isArray(value) && value.every(s => typeof s === "string" && s.trim() && !s.includes("\0") && s.length <= 1024));

export const validOperationId = (value: unknown): value is string => typeof value === "string" && /^[a-z0-9_-]{1,128}$/i.test(value);
const ADVANCED_WORKFLOW_TIMEOUT_MS = 120_000;
const MAX_FORK_WORKER_TIMEOUT_MS = 2_147_483_647 - 10_000;

export function advancedWorkflowTimeout(operation: AdvancedWorkflowOperation, command?: CheckoutCommand["command"]) {
  // A remote caller does not know the host's configured writer wait. The fork worker enforces that deadline itself.
  const fork = (operation === "checkout.action" || operation === "checkout.run") && command === "fork";
  const workerMs = operation === "switch.check" ? 25_000
    : fork ? MAX_FORK_WORKER_TIMEOUT_MS : ADVANCED_WORKFLOW_TIMEOUT_MS;
  return { workerMs, timeoutMs: workerMs + 5_000 };
}

export const validUpkeepAction = (value: unknown): value is UpkeepAction =>
  value === "retire" || value === "sweep" || value === "close";

const fingerprint = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

export const validUpkeepSelection = (value: unknown): value is UpkeepSelection[] =>
  Array.isArray(value) && value.length <= 2000 && value.every(item => item && typeof item === "object"
    && Object.keys(item).length === 2 && fingerprint(item.id) && fingerprint(item.fingerprint))
    && new Set(value.map(item => item.id)).size === value.length;

export const validUpkeepSkip = (value: unknown): value is string[] | undefined =>
  value === undefined || (Array.isArray(value) && value.length <= 2000
    && value.every(item => typeof item === "string" && item.length <= 4096 && !item.includes("\0")));

export const UPKEEP_TIMEOUT_MS = 150_000;

// The scoped settings policy is shared with the renderer, which shows what it refuses as read-only (EFT-280).
export { scopedSettingEditable, scopedSettingSetEditable } from "@effort/ui/settings-policy";
