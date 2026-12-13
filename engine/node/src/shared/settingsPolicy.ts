// The local CLI remains the authority for credentials, command templates,
// host trust and arbitrary file paths. Only editor-owned keys cross this API.
export function scopedSettingEditable(key: string, global: boolean) {
  if (key.split(".").some(part => ["__proto__", "prototype", "constructor"].includes(part))) return false;
  if (!key.startsWith("burst.")) return !global && [
    "theme", "auto_detach", "notify_orchestrator", "nudge_after", "nudge_max", "interval", "pr_poll_seconds",
    "since_days", "merge_ready", "board_window", "dictation_vocabulary",
  ].includes(key);
  if (global && ["burst.model_favorites", "burst.dictation_model"].includes(key)) return true;
  return /^burst\.(?:default|profiles\.[\w-]+(?:\.(?:agent|model|effort|until|place|dir|shared|skills|prompt|proof|plugin|tools|readonly))?|checkout_policy(?:\.[\w-]+)?|texts(?:\.[\w-]+)+)$/.test(key);
}

