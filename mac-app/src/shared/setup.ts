export type SetupState = "ready" | "missing" | "attention" | "unknown" | "optional";
export interface SetupAction { label: string; command: string }
export interface SetupItem { id: string; label: string; state: SetupState; detail: string; required: boolean; evidence?: string; action?: SetupAction }
export interface SetupSnapshot {
  checkedAt: string;
  items: SetupItem[];
  canManageLinearKey: boolean;
  canOpenSetupTerminal: boolean;
  linearSource: "saved" | "environment" | "none" | "unavailable";
  engineRefreshPending: boolean;
}
export const setupMissing = (items: SetupItem[]) => items.filter(i => i.required && (i.state !== "ready" || !i.evidence)).length;
export const credentialWriteMethods = new Set(["saveLinearKey", "removeLinearKey"]);
export const desktopSetupMethods = new Set([...credentialWriteMethods, "openSetupTerminal"]);
export function publicHandlers<T extends Record<string, unknown>>(handlers: T): Omit<T, "saveLinearKey" | "removeLinearKey" | "openSetupTerminal"> {
  return Object.fromEntries(Object.entries(handlers).filter(([name]) => !desktopSetupMethods.has(name))) as Omit<T, "saveLinearKey" | "removeLinearKey" | "openSetupTerminal">;
}

export function setupPresentation(item: SetupItem, stale = false) {
  if (!stale && item.state === "ready" && item.evidence) return {tone:"success",label:"Complete",evidence:item.evidence} as const;
  return {tone:item.required ? "danger" : "warning",label:item.required ? "Needs setup" : "Optional",evidence:stale ? "Check again to verify" : item.state === "ready" ? "Verification details unavailable" : "Not verified"} as const;
}

/** The sidebar only surfaces problems; optional integrations without configuration are not failures. */
export const setupIssues = (items: SetupItem[], isDismissed: (item: SetupItem) => boolean = () => false) => items.filter(i => (i.required || !isDismissed(i)) && i.state !== "optional" && (i.state !== "ready" || !i.evidence));

export function setupProgress(value: SetupSnapshot | null, error: string | null, _stale: boolean, _loading: boolean, isDismissed: (item: SetupItem) => boolean = () => false) {
  const steps = value?.items.filter(item => item.state !== "optional" && (item.required || !isDismissed(item))) ?? [];
  // Keep previous completion during connection invalidation; the connection row stays unverified.
  const retainedLink = steps.find(i => i.id === "rex-link" && i.state === "unknown" && i.evidence);
  const complete = steps.filter(item => (item.state === "ready" || item === retainedLink) && item.evidence).length;
  // Refresh metadata never changes the presentation of a retained result.
  const status = value ? "" : error ? "Check failed · Status unknown" : "Checking…";
  return {complete: value ? complete : null, total: steps.length, status};
}

export const setupGuideNeedsAttention = (items: SetupItem[], isDismissed: (item: SetupItem) => boolean = () => false) => setupMissing(items) > 0 || setupIssues(items,isDismissed).length > 0;
