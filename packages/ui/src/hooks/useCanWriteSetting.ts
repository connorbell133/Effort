import { remoteHost } from "../lib/api";
import { canWriteSetting, settingsWritesFor } from "../lib/settingWrites";
import { useHosts } from "./useHosts";

/** canWriteSetting for `effort`'s own host, rendering again as its connection's report changes (EFT-285). */
export function useCanWriteSetting(effort: string | null | undefined): (key: string, global: boolean) => boolean {
  const { value } = useHosts();
  const writes = settingsWritesFor(remoteHost(effort), value);
  return (key, global) => canWriteSetting(key, global, writes);
}
