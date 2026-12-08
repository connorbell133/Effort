import { useRef } from "react";
import type { Profile } from "../../../shared/effort";
import * as fixtures from "../../../shared/fixtures";
import { api, useLive } from "~/lib/api";

/**
 * The effort's profiles; fixtures when the bridge has no `profiles`. `stamp` reloads after an edit, keeping the last
 * list on screen meanwhile.
 */
export function useProfiles(effort: string, stamp: number) {
  const last = useRef<Profile[] | null>(null);
  const live = useLive<Profile[]>(
    `${effort}#${stamp}`,
    () => (api.profiles ? api.profiles(effort) : Promise.resolve(fixtures.profiles)),
    { onFocus: true }, // config changes by our own edit (stamp) or by hand (focus), not with Rex events
  );
  if (live) last.current = live;
  return live ?? last.current;
}
