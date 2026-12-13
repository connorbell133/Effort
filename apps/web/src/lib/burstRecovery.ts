type RequestStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

// Remote effort names already include their host. Keep only the request ID, never the burst input.
export const burstRequestKey = (effort: string) => "rex-effort:burst-request:" + effort;

export function burstRequestStore(storage: () => RequestStorage, changed: () => void) {
  const unsaved = new Map<string, string | null>();
  const get = (effort: string): string | null => {
    const key = burstRequestKey(effort);
    if (unsaved.has(key)) return unsaved.get(key) ?? null;
    try { return storage().getItem(key); } catch { return null; }
  };
  const save = (effort: string, requestId: string | null) => {
    const key = burstRequestKey(effort);
    try {
      if (requestId) storage().setItem(key, requestId);
      else storage().removeItem(key);
      unsaved.delete(key);
    } catch {
      // A browser that disables storage can still track the request until the window closes.
      unsaved.set(key, requestId);
    }
    changed();
  };
  return {
    get,
    reserve(effort: string, requestId: string): boolean {
      if (get(effort)) return false;
      save(effort, requestId);
      return true;
    },
    clear(effort: string, requestId: string) {
      if (get(effort) === requestId) save(effort, null);
    },
  };
}

const event = "effort-burst-request-change";
export const burstRequests = burstRequestStore(() => localStorage, () => window.dispatchEvent(new Event(event)));

export function subscribeBurstRequests(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener(event, notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener(event, notify);
  };
}

/** Keep other windows from dismissing a request while this window is awaiting its reply. */
export async function withBurstRequestLock(effort: string, effect: () => void | Promise<void>): Promise<boolean> {
  const run = async () => { await effect(); return true; };
  if (!navigator.locks) return run();
  return navigator.locks.request(burstRequestKey(effort), { ifAvailable: true }, lock => lock ? run() : false);
}
