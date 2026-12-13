import { useSyncExternalStore } from "react";
import type { HostStatus } from "../../../../../engine/node/src/shared/hostIds";
import { sharedLoad } from "../../../../../engine/node/src/shared/sharedLoad";
import { api, everything } from "../lib/api";

/** The connections to other hosts and their state: one list for every screen, read again when a connection changes. */
const hosts = sharedLoad<HostStatus[]>(() => (api.hosts ? api.hosts() : Promise.resolve([])), 0);
api.onChange((c) => void ((c.hosts || c.setup || everything(c)) && hosts.refresh()));

export function useHosts() {
  const state = useSyncExternalStore(hosts.subscribe, hosts.get);
  return { ...state, set: (list: HostStatus[]) => hosts.patch(() => list), retry: () => void hosts.refresh() };
}
