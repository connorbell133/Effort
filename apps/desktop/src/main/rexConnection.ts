import { canUseLegacyPath, canUseNodeHelper, EngineError, operations, type Client, type EngineOperation, type EngineParams, type EngineResult as SdkResult } from "@effort/client-ts";
import type { EngineRead, EngineResult } from "./engineContracts.ts";
import { patchSummaries, type BridgeEvent, type BurstCreateReceipt, type Change, type EffortSummary, type Patch } from "@effort/ui/bridge";
import { engineRelay, legacyDesktopRead, loginPath } from "./cli.ts";
import { coalesce, effortOf } from "./changes.ts";
import { sdkRelay, type RelayOptions } from "./sdkRelay.ts";
import { engineRequired } from "./engineRequired.ts";
import { watchEngine, type EngineAvailability, type EngineLink, type EngineWatch } from "@effort/gateway/node";
import { FOREIGN_OWNER_EXIT, STUCK_OWNER_EXIT, stuckOwnerMessage, watchRelayExit } from "./relayExit.ts";

let legacyOwner = false;
/** Why no engine can start, from the relay that last gave up: shown instead of an endless wait. */
let stuckOwner: string | null = null;
const versionedBoards = new Set<string>();
const relayOptions: RelayOptions = {
  start: () => {
    const child = engineRelay();
    watchRelayExit(child, (code, lastLine) => {
      if (code === FOREIGN_OWNER_EXIT) { legacyOwner = true; started(); changed({}); }
      else if (code === STUCK_OWNER_EXIT) {
        const first = stuckOwner === null;
        stuckOwner = stuckOwnerMessage(lastLine);
        started();
        if (first) emit({ host: "local", setup: true });
      }
    });
    return child;
  },
  onEvent: (e) => {
    if (e.event === "effort.terminal_live_changed" && e.block) liveChanged(e.block);
    // Settings or a project's setup were saved, by this app or another client (EFT-290, EFT-307).
    else if (e.event === "effort.config_changed") changed({ config: true });
    else rexEvent(e.session, e.block);
  },
  onPatch: patched,
  onState: (up) => {
    if (up) {
      legacyOwner = false;
      stuckOwner = null;
      started();
      emit({ host: "local", setup: true }); // reconnect: refill local snapshots without touching other Boards
    } else {
      versionedBoards.clear();
      if (!stopped) emit({ host: "local", setup: true }); // Boards show that the engine is required until it returns
    }
  },
};

export interface SdkRelay {
  connect(options: RelayOptions): Client;
  trace<T>(op: string, run: (carrier: { traceparent?: string }) => Promise<T>): Promise<T>;
}

function sdkLink(sdk: SdkRelay) {
  const client = sdk.connect(relayOptions);
  const stateListeners = new Set<(state: EngineLink) => void>();
  // An identified owner ends the stuck-lock error even while Rex is down: host-only reads work again.
  client.subscribe?.({
    onConnectionState(state) {
      for (const listener of stateListeners) listener(state);
      if (state === "disconnected") return;
      if (state !== "rex-down" && stuckOwner === null) return;
      stuckOwner = null;
      emit({ host: "local", setup: true });
    },
  });
  return {
    connectionState: (): EngineLink => client.connectionState?.() ?? (client.up() ? "ready" : "disconnected"),
    /** One client subscription serves every listener here. */
    onConnectionState: (listener: (state: EngineLink) => void) => {
      stateListeners.add(listener);
      return () => { stateListeners.delete(listener); };
    },
    start: client.start,
    stop: client.stop,
    up: client.up,
    ready: client.ready,
    ownerLink: client.ownerLink,
    requestEngine<K extends EngineOperation>(
      op: K, params: EngineParams<K>, signal?: AbortSignal, options?: { timeoutMs?: number },
    ): Promise<EngineResult<K>> {
      const operation = operations.includes(op) ? op : "unknown";
      return sdk.trace(operation, ({ traceparent }) =>
        client.requestEngine(op, params, signal, { ...options, traceparent }) as Promise<EngineResult<K>>);
    },
  };
}

let serve = sdkLink({ ...sdkRelay, trace: (_operation, run) => run({}) });
let stopped = false;
let engineWatch: EngineWatch | null = null;
export function start(sdk?: SdkRelay) {
  if (sdk) serve = sdkLink(sdk);
  engineWatch?.stop();
  const link = serve;
  // Browsers on this bridge are told when the engine stays away, not left loading (gateway engineAvailability.ts).
  engineWatch = watchEngine({
    link: link.connectionState,
    subscribe: link.onConnectionState,
    settled: () => { if (!stopped) emit({ host: "local", setup: true, portfolio: true }); },
  });
  void loginPath().then(() => { if (!stopped) serve.start(); });
  // Release the first reads after the same grace period even if this CLI never starts serve.
  setTimeout(() => started(), 3000);
}
export function stop() {
  stopped = true;
  engineWatch?.stop();
  serve.stop();
}

// The app's first asks come before serve's first line (~0.2 s): they wait for it, up to 3 s.
let started = () => {};
const serveStarted = new Promise<void>((resolve) => { started = resolve; });

/** While no owner is identified and the last relay could not start one, say why instead of waiting. */
function throwIfStuck() {
  if (stuckOwner && serve.connectionState() === "disconnected") throw new EngineError("unavailable_before_dispatch", stuckOwner);
}

const foreignOwner = () =>
  new Error("The previous rex-effort service is running. Restart it with the TypeScript CLI to connect this app.");

/** The handshake describes the daemon; the selected executable determines whether private helpers are available. */
export async function desktopOwner(host: string, signal?: AbortSignal) {
  if (host !== "local") throw new EngineError("unsupported_operation", "Connect through the selected transcript host.");
  const legacyHelperAvailable = !process.env.REX_EFFORT_ENGINE_EXECUTABLE;
  return { ...await serve.ownerLink(signal), host, legacyHelperAvailable };
}

/**
 * A read answered by the owner. The fallback runs the supplied Node engine's private helper, so it is chosen only when a
 * connected Node owner refused the operation before dispatch (`canUseNodeHelper`). An unreachable owner, an
 * unidentified or unsupported owner, or another engine implementation gets the error instead.
 */
export async function viaServe<K extends EngineRead>(
  op: K, params: EngineParams<K>, fallback: () => Promise<EngineResult<K>>, _mode: "compatibility",
): Promise<EngineResult<K>> {
  await serveStarted;
  if (legacyOwner) throw foreignOwner();
  throwIfStuck();
  try {
    return await serve.requestEngine(op, params);
  } catch (error) {
    if (canUseNodeHelper(error)) return fallback();
    if (canUseLegacyPath(error)) return engineRequired();
    throw error;
  }
}

/** A read only the owner answers: while it is unavailable the app shows that the engine is required, not a Rex read. */
export function ownerRead<K extends EngineRead>(op: K, params: EngineParams<K>): Promise<EngineResult<K>> {
  return viaServe(op, params, engineRequired, "compatibility");
}

/** Wait for the local owner and let the SDK select the managed launch route. */
export async function requestOwner<K extends EngineOperation>(
  op: K, params: EngineParams<K>, signal?: AbortSignal, options?: { timeoutMs?: number },
) {
  await serveStarted;
  throwIfStuck();
  return serve.requestEngine(op, params, signal, options) as Promise<SdkResult<K>>;
}

/** The private Node helper may serve a mutation only for a connected Node owner that refused it before dispatch. */
export async function viaEngineMutation<K extends EngineOperation, F>(
  op: K, params: EngineParams<K>, fallback: () => Promise<F>, signal?: AbortSignal, options?: { timeoutMs?: number },
): Promise<EngineResult<K> | F> {
  await serveStarted;
  throwIfStuck();
  try {
    return await serve.requestEngine(op, params, signal, options);
  } catch (error) {
    if (canUseNodeHelper(error)) return fallback();
    throw error;
  }
}

const sessionLabels = new Map<string, string>(); // session id → label, from the owner's last session list

/** Live session labels, noting each one's id for the event stream. */
async function loadSessionLabels(): Promise<void> {
  const { sessions } = await ownerRead("call", { method: "session.list" });
  for (const s of sessions) sessionLabels.set(s.session_id, s.label);
}
let listing: Promise<void> | null = null;
/** The effort a Rex session id belongs to; a session not seen yet lists the sessions once (shared while it runs). */
async function effortOfSession(sessionId: string): Promise<string | undefined> {
  if (!sessionLabels.has(sessionId)) await (listing ??= loadSessionLabels().finally(() => (listing = null))).catch(() => {});
  const label = sessionLabels.get(sessionId);
  return label === undefined ? undefined : effortOf(label, efforts);
}

const subscribers = new Set<(event: BridgeEvent) => void>();
export function subscribe(listener: (event: BridgeEvent) => void) {
  subscribers.add(listener);
  return () => subscribers.delete(listener);
}
function emit(event: BridgeEvent) {
  for (const cb of subscribers) cb(event);
}

/** The efforts by name and session, from the last portfolio and its patches: which effort a Rex session's event is for. */
let efforts: EffortSummary[] = [];

/** serve's model changed: on to every screen at once (the renderer's store applies it), not debounced as changes are. */
function patched(p: Patch) {
  if ("summary" in p) {
    efforts = patchSummaries(efforts, p.summary);
    if (!p.summary.live || !p.summary.effort) versionedBoards.delete(p.summary.name);
    else if (p.boardRevision) versionedBoards.add(p.summary.name);
  } else if (p.revision) versionedBoards.add(p.effort);
  emit({ patch: p });
}

/** A live configured board receives state changes from its owner after a confirmed typed launch. */
export function burstChanged(effort: string, receipt: BurstCreateReceipt | string) {
  const configured = efforts.find(row => row.effort && row.live && (row.name === effort || row.session === effort));
  const phase = typeof receipt === "object" ? receipt?.phase : undefined;
  if ((phase === "started" || phase === "queued" || phase === "starting") && serve.up() && configured && versionedBoards.has(configured.name)) return;
  changed({ effort });
}
let pending: Change[] = [];
let timer: NodeJS.Timeout | undefined;
/**
 * Something changed: the screens showing it refetch from the owner. One window's changes are emitted coalesced, per
 * effort.
 */
export function changed(c: Change) {
  pending.push(c);
  clearTimeout(timer);
  timer = setTimeout(() => {
    for (const out of coalesce(pending)) emit(out);
    pending = [];
  }, 300);
}

/**
 * A block's live state changed (a question, streamed text): at most one change per block every 250 ms, sent while it
 * goes on. Not `changed`: its debounce would hold every change back until the text stopped.
 */
const liveTimers = new Map<string, NodeJS.Timeout>();
export function liveChanged(block: string) {
  if (liveTimers.has(block)) return;
  liveTimers.set(block, setTimeout(() => (liveTimers.delete(block), emit({ block })), 250));
}

/**
 * A Rex event relayed by the owner: the effort it belongs to, so only that effort's board reloads. An event
 * outside any session: refetch what is shown. A session gone before it could be named (made and closed at once) has
 * nothing on screen: dropped.
 */
function rexEvent(sessionId: string | undefined, block: string | undefined) {
  if (!sessionId) return changed({});
  void effortOfSession(sessionId).then((effort) => effort && changed({ effort, block }));
}

export const up = () => serve.up();
/** Whether this host's engine can answer the HTTP bridge, and why not (gateway engineAvailability.ts). */
export const availability = (): EngineAvailability => engineWatch?.availability() ?? (serve.up() ? "ready" : "starting");
export async function poll(effort?: string) {
  if (serve.up()) await serve.requestEngine("poll", typeof effort === "string" ? { effort } : {});
}
export async function portfolio() {
  efforts = await viaServe("portfolio", {}, () => legacyDesktopRead("portfolio", {}), "compatibility");
  return efforts;
}

export async function refreshLinearCredential() {
  if (!serve.up()) return false;
  await serve.requestEngine("linear-credential-changed", {});
  return true;
}
