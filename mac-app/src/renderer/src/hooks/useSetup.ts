import { useEffect, useState, useSyncExternalStore } from "react";
import { sharedLoad } from "../../../../../engine/node/src/shared/sharedLoad";
import { api, everything } from "../lib/api";
import { subscribeSetupReminders, setupRemindersVersion } from "../lib/setupReminders.store";
let explicit = false;
const setup = sharedLoad(() => { const requested = explicit; explicit = false; return api.setupStatus(requested); }, 0);
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
api.onChange(c => {
  if (!c.setup && !everything(c)) return;
  if (c.setup) setup.patch(value => ({...value,items:value.items.map(i => i.id === "rex-link" ? {...i,state:"unknown",detail:"Setup changed; checking current connection…"} : i)}));
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => void (c.setup ? setup.refresh() : setup.refreshIfStale(30_000)), 300);
});
export function useSetup() {
  useSyncExternalStore(subscribeSetupReminders, setupRemindersVersion);
  const state = useSyncExternalStore(setup.subscribe, setup.get);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const refresh = () => void setup.refreshIfStale(10_000);
    window.addEventListener("focus", refresh);
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => {window.removeEventListener("focus", refresh);clearInterval(timer);};
  }, []);
  return {...state, stale: !!state.value && now-Date.parse(state.value.checkedAt)>60_000, retry: () => { explicit = true; void setup.refresh(); }, onOpen: () => void setup.refreshIfStale(10_000)};
}
