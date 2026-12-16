import { serial } from "./serial.ts";

export interface Loaded<T> {
  loading: boolean;
  value: T | null; // the last value loaded; kept when a later load fails
  error: string | null; // the last load's error, null once one succeeds
  /** The last error's code, when the bridge gave one (not_found, engine_stopped, …); absent after a success. */
  errorCode?: string | null;
}

type Reconcile<T> = (current: T | null, incoming: T | null) => T | null;

/**
 * One load shared by every screen that shows it: it runs when the first subscriber arrives (unless the value is
 * younger than `everyMs`), every `everyMs` while anyone subscribes, and on `refresh()`; never twice at once.
 * `refreshIfStale(ms)` loads only when nothing is loading and the value is older than ms (for window focus, which
 * also fires as the page opens).
 * `everyMs` 0: no timer, and each first subscriber loads again (unless a load is running).
 * `patch(fn)` applies a pushed replacement to the current value and any snapshot in flight. The function must
 * be safe to apply to a snapshot that already includes it. Returning null requests a fresh snapshot.
 * With `reconcile`, a null load is pending and keeps the last value. The next change can trigger a fresh load.
 * Shaped for React's useSyncExternalStore (subscribe, get).
 */
export function sharedLoad<T>(load: () => Promise<T>, everyMs: number, now = () => Date.now(), reconcile?: Reconcile<T>) {
  let state: Loaded<T> = { value: null, error: null, loading: false };
  let loadedAt = -Infinity;
  const subs = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | undefined;
  type Patch = (value: T) => T | null;
  let duringLoad: Patch[] | null = null;
  let retryingPending = false;
  const refresh = serial(async () => {
    const allowPendingRetry = !retryingPending;
    retryingPending = false;
    duringLoad = [];
    state = { ...state, loading: true };
    for (const s of subs) s();
    try {
      const incoming = await load();
      // HTTP 202 is waiting for a snapshot. If a gap arrived in flight, allow one repair even if it was the host's
      // final observation. After that a change or reconnect must trigger the next read.
      if (reconcile && incoming === null) {
        const current = state.value;
        if (allowPendingRetry && duringLoad.some((apply) => current === null || apply(current) === null)) {
          retryingPending = true;
          void refresh();
        }
        return;
      }
      let value: T | null = reconcile ? reconcile(state.value, incoming) : incoming;
      for (const apply of duringLoad) {
        value = value === null ? null : apply(value);
        if (value === null) {
          void refresh();
          return;
        }
      }
      state = { value, error: null, loading: true };
      loadedAt = now();
    } catch (e) {
      const code = (e as { code?: unknown } | null)?.code;
      state = { ...state, error: e instanceof Error ? e.message : String(e), errorCode: typeof code === "string" ? code : null };
    } finally {
      duringLoad = null;
      state = { ...state, loading: false };
      for (const s of subs) s();
    }
  });
  const refreshIfStale = (ms: number) => (duringLoad || now() - loadedAt < ms ? Promise.resolve() : refresh());
  const patch = (fn: Patch) => {
    duringLoad?.push(fn);
    const value = state.value === null ? null : fn(state.value);
    if (value === null) {
      if (!duringLoad && subs.size) void refresh();
      return;
    }
    if (value === state.value) return;
    state = { ...state, value };
    for (const s of subs) s();
  };
  return {
    get: () => state,
    refresh,
    refreshIfStale,
    patch,
    subscribe(cb: () => void) {
      subs.add(cb);
      if (subs.size === 1) {
        void refreshIfStale(everyMs); // not while loading: StrictMode subscribes, leaves and comes back at once
        if (everyMs) timer = setInterval(() => void refresh(), everyMs);
      }
      return () => {
        subs.delete(cb);
        if (subs.size === 0) clearInterval(timer);
      };
    },
  };
}

/**
 * One sharedLoad per key, for as long as anyone subscribes to it: every screen showing a key shares one load, and one
 * reload per `listen` call. `listen(key, reload)` is subscribed while the key has subscribers and returns its
 * unsubscribe. A key nobody subscribes to is dropped (a tick later, so StrictMode's leave-and-return keeps it):
 * its next subscriber loads it afresh.
 */
export function keyedLoad<T>(load: (key: string) => Promise<T>, listen: (key: string, reload: () => void) => () => void, reconcile?: Reconcile<T>) {
  const stores = new Map<string, Pick<ReturnType<typeof sharedLoad<T>>, "get" | "refresh" | "subscribe" | "patch">>();
  const of = (key: string) => {
    let s = stores.get(key);
    if (s) return s;
    const inner = sharedLoad(() => load(key), 0, undefined, reconcile);
    let subs = 0;
    let off = () => {};
    s = {
      get: inner.get,
      refresh: inner.refresh,
      patch: inner.patch,
      subscribe(cb: () => void) {
        const unsub = inner.subscribe(cb);
        if (subs++ === 0) off = listen(key, () => void inner.refresh());
        return () => {
          unsub();
          if (--subs) return;
          off();
          setTimeout(() => subs || (stores.get(key) === s && stores.delete(key)), 0);
        };
      },
    };
    stores.set(key, s);
    return s;
  };
  /** Patches the key's value if anyone shows it; a key nobody holds loads fresh when next shown. */
  of.patch = (key: string, fn: (v: T) => T | null) => stores.get(key)?.patch(fn);
  return of;
}
