import type { AdvancedWorkflowOperation, CheckoutCommand } from "@effort/ui/advanced-workflow";
import type { BurstRequest } from "@effort/ui/bridge";
import type { UpkeepAction, UpkeepSelection } from "@effort/ui/upkeep";

// The owner validates versioned requests. Desktop also checks the supported legacy parameters locally.
export const validSkillList = (value: unknown): value is string[] | undefined => value === undefined ||
  (Array.isArray(value) && value.every(s => typeof s === "string" && s.trim() && !s.includes("\0") && s.length <= 1024));
export function checkDependentPlacement(req: Omit<BurstRequest, "task">) {
  if (req.after && (req.repo || req.dir || req.base)) throw Error("A dependent burst uses the preceding burst's checkout.");
}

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

export function scopedSettingEditable(key: string, global: boolean) {
  if (key.split(".").some(part => ["__proto__", "prototype", "constructor"].includes(part))) return false;
  if (!key.startsWith("burst.")) return !global && [
    "theme", "auto_detach", "notify_orchestrator", "nudge_after", "nudge_max", "interval", "pr_poll_seconds",
    "since_days", "merge_ready", "board_window", "dictation_vocabulary",
  ].includes(key);
  if (global && ["burst.model_favorites", "burst.dictation_model"].includes(key)) return true;
  return /^burst\.(?:default|profiles\.[\w-]+(?:\.(?:agent|model|effort|until|place|dir|shared|skills|prompt|proof|plugin|tools|readonly))?|checkout_policy(?:\.[\w-]+)?|texts(?:\.[\w-]+)+)$/.test(key);
}

const isWholeProfileSetting = (key: string) => /^burst\.profiles\.[\w-]+$/.test(key);

function profileFieldExample(field: string): string | boolean | string[] {
  if (field === "skills") return [];
  if (["proof", "shared", "readonly"].includes(field)) return false;
  return "";
}

/** Accept the editor's typed profile fields. Custom legacy fields require the CLI config route. */
function scopedProfileObject(key: string, input: string): Record<string, unknown> | undefined {
  if (!isWholeProfileSetting(key) || !scopedSettingEditable(key, false)) return;
  let value: unknown;
  try { value = JSON.parse(input); } catch { return; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  for (const [field, entry] of Object.entries(value)) {
    if (!scopedSettingEditable(key + "." + field, false)) return;
    const expected = profileFieldExample(field);
    const valid = Array.isArray(expected)
      ? Array.isArray(entry) && entry.every(item => typeof item === "string")
      : typeof entry === typeof expected;
    if (!valid) return;
  }
  return value as Record<string, unknown>;
}

export function scopedSettingSetEditable(key: string, value: string, global: boolean) {
  return scopedSettingEditable(key, global)
    && (!isWholeProfileSetting(key) || scopedProfileObject(key, value) !== undefined);
}
