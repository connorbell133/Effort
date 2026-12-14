import type { Client as SdkClient, EngineError as SdkError, EngineOperation as SdkOperation, EngineParams as SdkParams } from "@effort/client-ts";
import { ENGINE_PROTOCOL_VERSION, EngineError, engineCapabilities, validateEngineRequest, type EngineOperation, type EngineParams, type EngineRead, type EngineResult } from "../../../../engine/node/src/shared/engineProtocol.ts";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { patchSummaries, type BridgeEvent, type BurstCreateReceipt, type Change, type EffortSummary, type Patch } from "../../../../engine/node/src/shared/effort.ts";
import { cli, engineRelay, loginPath } from "./cli.ts";
import { coalesce, effortOf } from "./changes.ts";
import { canUseLegacyPath, serveLink, type RelayClient, type RelayOptions } from "./serve.ts";

let legacyOwner = false;
const versionedBoards = new Set<string>();
const relayOptions: RelayOptions = {
  start: () => {
    const child = engineRelay();
    child.once("exit", code => { if (code === 78) { legacyOwner = true; started(); changed({}); } });
    return child;
  },
  onEvent: (e) => {
    if (e.event === "effort.terminal_live_changed" && e.block) liveChanged(e.block);
    else rexEvent(e.session, e.block);
  },
  onPatch: patched,
  onState: (up) => {
    if (up) {
      legacyOwner = false;
      started();
      fallbackEvents(false);
      emit({ host: "local", setup: true }); // reconnect: refill local snapshots without touching other Boards
    } else {
      versionedBoards.clear();
      if (!stopped) { emit({ host: "local", setup: true }); setTimeout(() => serve.up() || fallbackEvents(true), 2000); } // a restart takes under a second
    }
  },
};

export interface SdkRelay {
  connect(options: RelayOptions): SdkClient;
  error: typeof SdkError;
  trace<T>(op: string, run: (carrier: { traceparent?: string }) => Promise<T>): Promise<T>;
}

function sdkLink(sdk: SdkRelay): RelayClient {
  const client = sdk.connect(relayOptions);
  return {
    start: client.start,
    stop: client.stop,
    up: client.up,
    ready: op => client.ready(op as SdkOperation),
    requestEngine<K extends EngineOperation>(
      op: K, params: EngineParams<K>, signal?: AbortSignal, options?: { timeoutMs?: number },
    ): Promise<EngineResult<K>> {
      const operation = engineCapabilities.operations.includes(op) ? op : "unknown";
      return sdk.trace(operation, async ({ traceparent }) => {
        if (signal?.aborted) throw new EngineError("cancelled_before_dispatch", "Engine request cancelled before dispatch");
        validateEngineRequest({ version: ENGINE_PROTOCOL_VERSION, id: 1, op, params });
        try {
          // The desktop contracts specialize the same wire values projected by the SDK.
          return await client.requestEngine(op as SdkOperation, params as SdkParams<SdkOperation>, signal,
            { ...options, traceparent }) as EngineResult<K>;
        } catch (error) {
          if (error instanceof sdk.error) throw new EngineError(error.code, error.message, {
            afterDispatch: error.afterDispatch, cause: error,
          });
          throw error;
        }
      });
    },
  };
}

let serve: RelayClient = serveLink({ ...relayOptions, engine: "typescript" });
let stopped = false;
export function start(sdk?: SdkRelay) {
  if (sdk) serve = sdkLink(sdk);
  void loginPath().then(() => { if (!stopped) serve.start(); });
  // Release the first reads after the same grace period even if this CLI never starts serve.
  setTimeout(() => {
    started();
    if (!serve.up()) fallbackEvents(true);
  }, 3000);
}
export function stop() {
  stopped = true;
  fallbackEvents(false);
  serve.stop();
}

// The app's first asks come before serve's first line (~0.2 s): they wait for it, up to 3 s, not for the process path.
let started = () => {};
const serveStarted = new Promise<void>((resolve) => { started = resolve; });

/** op answered by serve, else (not up, or it failed) by the process path. */
export async function viaServe<K extends EngineRead>(
  op: K, params: EngineParams<K>, fallback: () => Promise<EngineResult<K>>, mode?: "compatibility",
): Promise<EngineResult<K>> {
  await serveStarted;
  const ready = serve.ready(op);
  if (legacyOwner && !ready) {
    if (mode === "compatibility") return fallback();
    throw new Error("The previous rex-effort service is running. Restart it with the TypeScript CLI to connect this app.");
  }
  if (ready) {
    try {
      return await serve.requestEngine(op, params);
    } catch (e) {
      if (mode === "compatibility" && !canUseLegacyPath(e)) throw e;
      console.error(`rex-effort serve ${op}: ${e}`);
    }
  }
  return fallback();
}

export async function launchViaServe(
  params: EngineParams<"burst.create">, fallback: () => Promise<string>,
): Promise<EngineResult<"burst.create"> | string> {
  const useLegacy = async () => {
    try { return await fallback(); }
    catch (error) {
      return {
        phase: "failed" as const, effort: params.effort, requestId: params.requestId,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  };
  await serveStarted;
  if (!serve.up()) return useLegacy();
  try {
    return await serve.requestEngine("burst.create", params);
  } catch (error) {
    if (canUseLegacyPath(error)) return useLegacy();
    if (error instanceof EngineError && error.code === "invalid_request") throw error;
    return {
      phase: "uncertain", effort: params.effort, requestId: params.requestId,
      message: "The connection ended before the host confirmed the burst. Check the Board and Rex for this request.",
    };
  }
}

/** An adapter can fall back only while the operation has provably not been dispatched. */
export async function viaEngineMutation<K extends EngineOperation, F>(
  op: K, params: EngineParams<K>, fallback: () => Promise<F>, signal?: AbortSignal, options?: { timeoutMs?: number },
): Promise<EngineResult<K> | F> {
  await serveStarted;
  try {
    return await serve.requestEngine(op, params, signal, options);
  } catch (error) {
    if (canUseLegacyPath(error)) return fallback();
    throw error;
  }
}

const sessionLabels = new Map<string, string>(); // session id → label, from the last `rex session list`

/** Live session labels, noting each one's id for the event stream. */
async function loadSessionLabels(): Promise<void> {
  const { sessions } = await viaServe("call", { method: "session.list" }, async () =>
    JSON.parse(await cli("rex", "session", "list", "--json")),
  );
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
 * Something changed: the screens showing it refetch (a board from serve's memory; with serve down, from the process
 * path). One window's changes are emitted coalesced, per effort.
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
 * A Rex event, from serve or the process path: the effort it belongs to, so only that effort's board reloads. An event
 * outside any session: refetch what is shown. A session gone before it could be named (made and closed at once) has
 * nothing on screen: dropped.
 */
function rexEvent(sessionId: string | undefined, block: string | undefined) {
  if (!sessionId) return changed({});
  void effortOfSession(sessionId).then((effort) => effort && changed({ effort, block }));
}

// Client joins/leaves are every `rex` call (ours included): ignore them, or each refetch triggers the next.
const NOISE = /^client_/;

// The process path's events, only while serve is down: `rex events --all` is mostly client join / leave lines.
let eventsProc: ReturnType<typeof spawn> | null = null;
function fallbackEvents(on: boolean) {
  if (!on) {
    const p = eventsProc;
    eventsProc = null;
    p?.kill();
  } else if (!eventsProc) void events();
}

async function events() {
  await loginPath();
  if (stopped || eventsProc || serve.up()) return;
  const p = (eventsProc = spawn("rex", ["events", "--all", "--json"], { stdio: ["ignore", "pipe", "ignore"] }));
  createInterface({ input: p.stdout }).on("line", (line) => {
    try {
      const e = JSON.parse(line);
      const inner = e.type === "session_event" ? e.payload?.event : e;
      if (NOISE.test(e.type) || NOISE.test(inner?.type ?? "")) return;
      rexEvent(e.type === "session_event" ? e.payload?.session_id : undefined, inner?.payload?.block_id);
    } catch {
      // not JSON: ignore
    }
  });
  p.on("error", () => {});
  p.on("close", () => {
    if (eventsProc !== p) return; // stopped: serve is up
    eventsProc = null;
    setTimeout(events, 2000); // server restarted or rex missing: retry
  });
}

export const up = () => serve.up();
export async function poll(effort?: string) {
  if (serve.up()) await serve.requestEngine("poll", typeof effort === "string" ? { effort } : {});
}
export async function portfolio() {
  efforts = await viaServe("portfolio", {}, async () => JSON.parse(await cli("rex-effort", "portfolio", "--json")));
  return efforts;
}

export async function refreshLinearCredential() {
  if (!serve.up()) return false;
  await serve.requestEngine("linear-credential-changed", {});
  return true;
}
