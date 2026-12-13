import { useRef } from "react";
import type { Profile } from "../../../../../engine/node/src/shared/effort";
import * as fixtures from "../../../../../engine/node/src/shared/fixtures";
import { api, useLive } from "~/lib/api";

/**
 * The effort's profiles; fixtures when the bridge has no `profiles`. `stamp` reloads after an edit, keeping the last
 * list on screen meanwhile.
 */
export function useProfiles(effort: string | null, stamp: number) {
  const last = useRef<{ effort: string; value: Profile[] } | null>(null);
  const live = useLive<Profile[]>(
    effort === null ? null : `${effort}#${stamp}`,
    () => (api.profiles ? api.profiles(effort!) : Promise.resolve(fixtures.profiles)),
    { onFocus: true }, // config changes by our own edit (stamp) or by hand (focus), not with Rex events
  );
  if (live && effort !== null) last.current = { effort, value: live };
  return effort === null ? null : live ?? (last.current?.effort === effort ? last.current.value : null);
}
