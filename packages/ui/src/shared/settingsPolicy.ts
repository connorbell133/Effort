// The scoped settings policy: which keys `settings.set`, `settings.patch` and `settings.unset` accept from a client
// that is not on the host (a browser on `rex-effort serve --http`). The engine enforces its own copy
// (engine/node/src/shared/settingsPolicy.ts, kept in step by apps/desktop policyParity.test.ts); the desktop app sends
// what is outside it through the local editor operations, and the UI shows it read-only where the client cannot.

export function scopedSettingEditable(key: string, global: boolean) {
  if (key.split(".").some(part => ["__proto__", "prototype", "constructor"].includes(part))) return false;
  if (!key.startsWith("burst.")) return !global && [
    "theme", "auto_detach", "notify_orchestrator", "nudge_after", "nudge_max", "interval", "pr_poll_seconds",
    "since_days", "merge_ready", "board_window", "dictation_vocabulary",
  ].includes(key);
  if (global && ["burst.model_favorites", "burst.dictation_model"].includes(key)) return true;
  return /^burst\.(?:default|profiles\.[\w-]+(?:\.(?:agent|model|effort|until|place|dir|shared|skills|prompt|proof|plugin|tools|readonly))?|checkout_policy(?:\.[\w-]+)?|texts(?:\.[\w-]+)+)$/.test(key);
}

export const isWholeProfileSetting = (key: string) => /^burst\.profiles\.[\w-]+$/.test(key);

export function profileFieldExample(field: string): string | boolean | string[] {
  if (field === "skills") return [];
  if (["proof", "shared", "readonly"].includes(field)) return false;
  return "";
}

/** Accept the editor's typed profile fields. Custom legacy fields require the CLI config route. */
export function scopedProfileObject(key: string, input: string): Record<string, unknown> | undefined {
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
