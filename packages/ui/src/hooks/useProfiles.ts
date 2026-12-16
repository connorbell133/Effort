import { useRef } from "react";
import { configChanged, type Profile } from "../shared/effort";
import * as fixtures from "../shared/fixtures";
import { api, useLive } from "../lib/api";

/**
 * The effort's profiles; fixtures when the bridge has no `profiles`. `stamp` reloads after an edit, keeping the last
 * list on screen meanwhile.
 */
export function useProfiles(effort: string | null, stamp: number) {
  const last = useRef<{ effort: string; value: Profile[] } | null>(null);
  const live = useLive<Profile[]>(
    effort === null ? null : `${effort}#${stamp}`,
    () => (api.profiles ? api.profiles(effort!) : Promise.resolve(fixtures.profiles)),
    // config changes by our own edit (stamp), a save from any client (config) or by hand (focus); not with Rex events
    { onFocus: true, onChange: configChanged, keep: `profiles\n${effort}` },
  );
  if (live && effort !== null) last.current = { effort, value: live };
  return effort === null ? null : live ?? (last.current?.effort === effort ? last.current.value : null);
}
