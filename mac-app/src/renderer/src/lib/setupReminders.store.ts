import type { SetupItem } from "../../../../../engine/node/src/shared/setup.ts";

const PREFIX = "rex-effort:setup-reminder-dismissed:";
const listeners = new Set<() => void>();
let version = 0;

// Labels and fixed action commands distinguish targets even when a profile keeps its name.
export const setupReminderKey = (item: SetupItem) => PREFIX + JSON.stringify([item.id, item.label, item.action?.command ?? ""]);

export function isSetupReminderDismissed(item: SetupItem): boolean {
  if (item.required) return false;
  try { return localStorage.getItem(setupReminderKey(item)) === "1"; }
  catch { return false; }
}

export function setSetupReminderDismissed(item: SetupItem, dismissed: boolean) {
  if (item.required) return;
  try {
    if (dismissed) localStorage.setItem(setupReminderKey(item), "1");
    else localStorage.removeItem(setupReminderKey(item));
  } catch {
    // Unavailable storage leaves the reminder visible.
  }
  version++;
  for (const listener of listeners) listener();
}

export function subscribeSetupReminders(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const setupRemindersVersion = () => version;
