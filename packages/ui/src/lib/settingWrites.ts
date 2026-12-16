import { scopedSettingEditable } from "../shared/settingsPolicy.ts";
import { api } from "./bridge.ts";

/**
 * Whether this client can change a setting at a scope. Per key, not per method: a browser on `rex-effort serve --http`
 * has configSet, but its host takes only the scoped settings policy's keys from it (harness commands and flags run on
 * the host, so they change there). Settings shows the rest read-only rather than failing on save (EFT-280).
 */
export function canWriteSetting(key: string, global: boolean): boolean {
  if (!api.configSet || !api.configUnset) return false;
  return api.settingsWrites !== "scoped" || scopedSettingEditable(key, global);
}
