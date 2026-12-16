import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ArchivedBlock, BlockDiff, BlockLive, BlockModels, BlockSession, Change, EffortHome, EffortSummary, SettingRow, SlashCommand } from "../shared/effort";
import { configChanged, everything, patchSummaries } from "../shared/effort";
import { applyBoardPatch, checkBoardWatermark, reconcileBoard, type BoardObservation } from "../shared/boardRevisions";
import * as fixtures from "../shared/fixtures";
import { serial } from "../shared/serial";
import { favoriteKey } from "../shared/favorites";
import { keyedLoad, sharedLoad } from "../shared/sharedLoad";
import { keptValues } from "./keptValues";
import { api, need } from "./bridge";

export { api, sampleData } from "./bridge";
export { everything } from "../shared/effort";

export interface Live<T> {
  value: T | null; // the last value loaded under this key; kept when a later load fails
  error: string | null; // the last load's error, null once one succeeds
  /** The last error's code, where the load records one (shared stores): not_found, engine_stopped, … */
  errorCode?: string | null;
  retry: () => void;
}

// The last value of each load named by `keep`, for a screen that mounts again.
const kept = keptValues();

/**
 * Loads `load()` under `key` (null = nothing to load) and reloads it when `refresh` says: on a bridge change that
 * `onChange` accepts, every `everyMs`, and on window focus. Loads never overlap (see `serial`); the last value stays
 * on screen while the next one runs, and when it fails (with the error beside it).
 * `keep` names what is loaded (the load and what it reads, not a reload stamp): the last value under that name
 * outlives the screen, and the screen that mounts again shows it at once while its first load runs.
 */
export function useLiveState<T>(
  key: string | null,
  load: () => Promise<T>,
  refresh: { onChange?: (c: Change) => boolean; everyMs?: number; onFocus?: boolean; paused?: boolean; keep?: string },
): Live<T> {
  const [data, setData] = useState<{ key: string; value: T | null; error: string | null } | null>(() =>
    key !== null && refresh.keep !== undefined && kept.has(refresh.keep)
      ? { key, value: kept.get<T>(refresh.keep), error: null }
      : null,
  );
  const runRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    if (key === null || refresh.paused) return;
    let live = true;
    const keep = refresh.keep;
    const run = serial(async () => {
      if (!live) return;
      try {
        const value = await load();
        if (live && keep !== undefined) kept.set(keep, value);
        // The same text again (a screen asked every 250 ms): no new state, no re-render.
        if (live) setData((d) => (d?.key === key && d.error === null && d.value === value ? d : { key, value, error: null }));
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        if (live) setData((d) => ({ key, value: d?.key === key ? d.value : null, error }));
      }
    });
    runRef.current = run;
    void run();
    const offs: (() => void)[] = [];
    if (refresh.onChange) offs.push(api.onChange((c) => void (refresh.onChange!(c) && run())));
    if (refresh.everyMs) {
      const t = setInterval(() => void run(), refresh.everyMs);
      offs.push(() => clearInterval(t));
    }
    if (refresh.onFocus) {
      const f = () => void run();
      window.addEventListener("focus", f);
      offs.push(() => window.removeEventListener("focus", f));
    }
    return () => {
      live = false;
      for (const off of offs) off();
    };
    // load and refresh are rebuilt each render; key names what they read.
  }, [key, refresh.paused]);
  const mine = data && data.key === key ? data : null;
  return { value: mine?.value ?? null, error: mine?.error ?? null, retry: () => void runRef.current() };
}

/** useLiveState's value alone, for screens that show nothing different on an error. */
export function useLive<T>(...args: Parameters<typeof useLiveState<T>>): T | null {
  return useLiveState(...args).value;
}

// The hooks screens read. Each names what it loads and when it reloads.

/**
 * The portfolio, one value shared by every screen: loaded from serve's model when first shown, and on a change that
 * names it or a resync ({}); in between, serve's {summary} patches keep it current.
 */
const portfolio = sharedLoad(() => api.portfolio(), 0, undefined, (current, incoming) => incoming ?? current);
api.onChange((c) => void ((c.portfolio || everything(c)) && portfolio.refresh()));
/** The shared portfolio outside React (notifications): subscribing keeps it loading, as a screen showing it does. */
export const effortsStore = { subscribe: portfolio.subscribe, get: portfolio.get };
/**
 * The other host an effort is on (undefined on this machine), from the portfolio: for the few calls that name no effort
 * or block and still mean that host's harnesses, models or setup.
 */
export const remoteHost = (effort: string | null | undefined): string | undefined => {
  const host = effort ? portfolio.get().value?.find((e) => e.name === effort)?.host : undefined;
  return host && host !== "local" ? host : undefined;
};
/** After an action that changes the list (init): load it now. */
export const refreshEfforts = () => portfolio.refresh();
export function useEffortsState(): Live<EffortSummary[]> {
  const s = useSyncExternalStore(portfolio.subscribe, portfolio.get);
  // Keep the original diagnostic in the store. Older engines report a missing Rex executable through stderr.
  const error = s.error && /\bspawnSync rex ENOENT\b/.test(s.error)
    ? "Install and open Rex, then retry to load your projects. Settings → Setup has the installation steps."
    : s.error;
  return { ...s, error, retry: () => void portfolio.refresh() };
}
export const useEfforts = () => useEffortsState().value;

/**
 * One board per effort, shared by every screen showing it (sidebar row, dashboard, chat): one load, and one reload on
 * each change of that effort. A transcript write ({block}) or another effort's change does not reload it.
 */
const legacyBoards = new Map<string, symbol>();
const boardOf = keyedLoad<BoardObservation | null>(
  async (effort) => {
    const reconnect = legacyBoards.get(effort);
    const home = await api.board(effort);
    if (!home) return null;
    const fromLegacyReconnect = !!reconnect && legacyBoards.get(effort) === reconnect;
    if (fromLegacyReconnect) legacyBoards.delete(effort);
    return { home, retiredEpochs: [], fromLegacyReconnect };
  },
  (effort, reload) => {
    const off = api.onChange((c) => {
      if (c.host) {
        const host = boardOf(effort).get().value?.home.host ?? remoteHost(effort);
        if (host ? host !== c.host : c.host !== "local" && !effort.endsWith(`@${c.host}`)) return;
        if (c.legacyBoards) legacyBoards.set(effort, Symbol());
        else if (c.legacyBoards === false) legacyBoards.delete(effort);
        reload();
      } else if (c.effort === effort || everything(c)) reload();
    });
    return () => {
      legacyBoards.delete(effort);
      off();
    };
  },
  reconcileBoard,
);
export const refreshEffortHome = (effort: string) => boardOf(effort).refresh();
const NO_BOARD = { value: null, error: null, loading: false };
const noBoard = { subscribe: () => () => {}, get: () => NO_BOARD, refresh: async () => {} };
export function useEffortHomeState(effort: string | null): Live<EffortHome> {
  const store = effort === null ? noBoard : boardOf(effort);
  const s = useSyncExternalStore(store.subscribe, store.get);
  return { ...s, value: s.value?.home ?? null, retry: () => void store.refresh() };
}
export const useEffortHome = (effort: string | null) => useEffortHomeState(effort).value;

/**
 * Several efforts' boards at once (the checkout map reads a whole project), from the same shared stores as
 * useEffortHomeState: no second load of a board another screen shows. null where one is not loaded yet.
 */
export function useEffortHomes(efforts: readonly string[]): (EffortHome | null)[] {
  const key = efforts.join("\n");
  const stores = useMemo(() => efforts.map((e) => boardOf(e)), [key]);
  const last = useRef<(EffortHome | null)[]>([]);
  const subscribe = useCallback((cb: () => void) => {
    const offs = stores.map((s) => s.subscribe(cb));
    return () => offs.forEach((off) => off());
  }, [stores]);
  const get = useCallback(() => {
    const now = stores.map((s) => s.get().value?.home ?? null);
    if (now.length !== last.current.length || now.some((v, i) => v !== last.current[i])) last.current = now;
    return last.current;
  }, [stores]);
  return useSyncExternalStore(subscribe, get);
}

/** The one store serve's patches apply to: a board shown, or the portfolio. A patch it can not apply loads again. */
api.onPatch?.((p) => {
  if ("summary" in p) {
    portfolio.patch((l) => l && patchSummaries(l, p.summary));
    const revision = p.boardRevision;
    if (revision) boardOf.patch(p.summary.name, (h) => h && checkBoardWatermark(h, revision));
  } else boardOf.patch(p.effort, (h) => h && applyBoardPatch(h, p));
});
/** GitHub now: when the window comes back (a PR may have moved while away), as after a merge. */
window.addEventListener("focus", () => void api.poll?.().catch(() => {}));

/** The slash commands a block's harness takes, for the composer's menu; null while loading or without the bridge method. */
export const useCommands = (blockId: string | null, harness: string | null = null) =>
  useLive<SlashCommand[]>(api.commands && blockId ? `${blockId}#${harness}` : null, () => api.commands!(blockId!, harness), { onFocus: true });

/** A chat block's models and current choice, for the composer's picker: on the block's changes (its transcript). */
export const useModels = (blockId: string | null, harness: string | null = null) =>
  useLive<BlockModels | null>(api.models && blockId ? `${blockId}#${harness}` : null, () => api.models!(blockId!, harness), {
    onChange: (c) => !c.block || c.block === blockId,
    onFocus: true,
  });

/** What a block asks (approvals) and writes (streamed text) now, when its channel has them: on its own changes. */
export const useBlockLive = (blockId: string | null) =>
  useLive<BlockLive>(api.live && blockId ? blockId : null, () => api.live!(blockId!), {
    onChange: (c) => c.block === blockId || everything(c),
    onFocus: true,
  });

/**
 * The block's current harness session, for the Session tab: on its own changes (a write to its transcript), and every
 * 30 s so "resets in" and "ago" stay true. Keyed by block, so another block's session never shows under this one.
 */
export const useBlockSessionState = (blockId: string | null) =>
  // false: loaded, and the block has none (null stays "not loaded yet").
  useLiveState<BlockSession | false>(api.session && blockId ? blockId : null, async () => (await api.session!(blockId!)) ?? false, {
    onChange: (c) => c.block === blockId || everything(c),
    everyMs: 30_000,
    onFocus: true,
  });

/**
 * A block's screen: on its own change events, and every 250 ms while it is shown, since output is no Rex event (one
 * request on the main process's Rex link, under a millisecond in Rex). null blockId, or no capture: nothing to load.
 */
export const useScreenState = (blockId: string | null, paused = false) =>
  useLiveState(api.capture ? blockId : null, () => api.capture!(blockId!), {
    onChange: (c) => c.block === blockId || everything(c),
    everyMs: 250,
    paused,
    onFocus: true,
  });

/**
 * What a block changed, for the Changes tab: on its own change events (a transcript append is one) and on window focus.
 * null blockId, or a bridge without diff: nothing to load.
 */
export const useDiffState = (effort: string, blockId: string | null, recorded = false) => {
  const last = useRef<{ effort: string; blockId: string | null; value: BlockDiff } | null>(null);
  const state = useLiveState<BlockDiff>(api.diff && blockId ? `${effort}\n${blockId}\n${recorded}` : null, () => api.diff!(effort, blockId!, recorded), {
    onChange: (c) => c.block === blockId || (!c.block && (!c.effort || c.effort === effort)),
    onFocus: true,
  });

  // Keep the current file, keyboard focus and scroll container mounted while switching comparisons.
  useEffect(() => {
    if (state.value) last.current = { effort, blockId, value: state.value };
  }, [effort, blockId, state.value]);
  if (!state.value && !state.error && last.current?.effort === effort && last.current.blockId === blockId)
    return { ...state, value: last.current.value };
  return state;
};

export const useSettingRows = (effort: string | null) =>
  useLive<SettingRow[]>(effort, () => (api.settings ? api.settings(effort!) : Promise.resolve(fixtures.settings)), {
    onFocus: true, onChange: configChanged,
  });

/**
 * An effort's closed blocks, newest first; [] with a bridge that has no `archived`. Only a block leaving the board
 * changes the archive, so it reloads when one does (and on focus), not on every Rex event.
 */
const archives = keyedLoad(
  (effort) => api.archived ? api.archived(effort) : Promise.resolve([]),
  (effort, reload) => {
    const board = boardOf(effort);
    let previous = board.get().value?.home.blocks;
    const off = board.subscribe(() => {
      const blocks = board.get().value?.home.blocks;
      if (!blocks || blocks === previous) return;
      const kept = new Set(blocks.map(b => b.id));
      if (previous?.some(b => !kept.has(b.id))) reload();
      previous = blocks;
    });
    window.addEventListener("focus", reload);
    return () => { off(); window.removeEventListener("focus", reload); };
  },
);
const noArchive = { subscribe: () => () => {}, get: () => null };
export function useArchived(home: EffortHome | null): ArchivedBlock[] | null {
  const store = home ? archives(home.name) : noArchive;
  return useSyncExternalStore(store.subscribe, store.get)?.value ?? null;
}
/**
 * The model favourites ("kind/model id"), one list for every picker: loaded when one opens, toggled at once on screen
 * and then written (burst.json, so the phone sees the same). [] while unknown or without the bridge method.
 */
const favoritesStore = sharedLoad(() => (api.favorites ? api.favorites() : Promise.resolve([])), 0);
export function useFavorites(): [string[], (kind: string, model: string, on: boolean) => Promise<void>] {
  const { value } = useSyncExternalStore(favoritesStore.subscribe, favoritesStore.get);
  const toggle = async (kind: string, model: string, on: boolean) => {
    const key = favoriteKey(kind, model);
    favoritesStore.patch((l) => (on ? [...l.filter((f) => f !== key), key] : l.filter((f) => f !== key)));
    try {
      const list = await need("favorite")(kind, model, on);
      favoritesStore.patch(() => list);
    } catch (e) {
      void favoritesStore.refresh();
      throw e;
    }
  };
  return [value ?? [], toggle];
}
