import { canUseLegacyPath, canUseNodeHelper, EngineError, operations, type Client, type EngineOperation, type EngineParams } from "@effort/client-ts";
import type { EngineRead, EngineResult } from "./engineContracts.ts";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { patchSummaries, type BridgeEvent, type BurstCreateReceipt, type Change, type EffortSummary, type Patch } from "@effort/ui/bridge";
import { cli, engineRelay, legacyDesktopRead, loginPath } from "./cli.ts";
import { coalesce, effortOf } from "./changes.ts";
import { sdkRelay, type RelayOptions } from "./sdkRelay.ts";
import { engineRequired } from "./engineRequired.ts";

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
  connect(options: RelayOptions): Client;
  trace<T>(op: string, run: (carrier: { traceparent?: string }) => Promise<T>): Promise<T>;
}

function sdkLink(sdk: SdkRelay) {
  const client = sdk.connect(relayOptions);
  return {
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

const foreignOwner = () =>
  new Error("The previous rex-effort service is running. Restart it with the TypeScript CLI to connect this app.");

/** The handshake describes the daemon; the selected executable determines whether private helpers are available. */
export async function desktopOwner(host: string, signal?: AbortSignal) {
  if (host !== "local") throw new EngineError("unsupported_operation", "Connect through the selected transcript host.");
  const legacyHelperAvailable = !process.env.REX_EFFORT_ENGINE_EXECUTABLE;
  return { ...await serve.ownerLink(signal), host, legacyHelperAvailable };
}

/**
 * A read answered by the owner. In "compatibility" mode the fallback runs the supplied Node engine's private helper, so
 * it is chosen only when a connected Node owner refused the operation before dispatch (`canUseNodeHelper`). An
 * unreachable owner, an unidentified or unsupported owner, or another engine implementation gets the error instead.
 * Without a mode the fallback is a direct Rex read, used while the owner is unavailable.
 */
export async function viaServe<K extends EngineRead>(
  op: K, params: EngineParams<K>, fallback: () => Promise<EngineResult<K>>, mode?: "compatibility",
): Promise<EngineResult<K>> {
  await serveStarted;
  if (mode === "compatibility") {
    if (legacyOwner) throw foreignOwner();
    try {
      return await serve.requestEngine(op, params);
    } catch (error) {
      if (canUseNodeHelper(error)) return fallback();
      if (canUseLegacyPath(error)) return engineRequired();
      throw error;
    }
  }
  const ready = serve.ready(op);
  if (legacyOwner && !ready) throw foreignOwner();
  if (ready) {
    try {
      return await serve.requestEngine(op, params);
    } catch (e) {
      console.error(`rex-effort serve ${op}: ${e}`);
    }
  }
  return fallback();
}

export async function launchViaServe(
  params: EngineParams<"burst.create">, fallback: () => Promise<EngineResult<"burst.create">>,
): Promise<EngineResult<"burst.create">> {
  const useLegacy = async () => {
    try { return await fallback(); }
    catch (error) {
      if (error instanceof EngineError && error.code === "invalid_request") throw error;
      return {
        phase: "uncertain" as const, effort: params.effort, requestId: params.requestId,
        message: "The installed engine did not confirm the burst. Check the Board and Rex for this request.",
      };
    }
  };
  await serveStarted;
  try {
    return await serve.requestEngine("burst.create", params);
  } catch (error) {
    if (canUseNodeHelper(error)) return useLegacy();
    if (error instanceof EngineError && error.code === "invalid_request") throw error;
    // Nothing was sent, so the burst definitely did not start. No other executor may launch it.
    if (canUseLegacyPath(error)) return {
      phase: "failed", effort: params.effort, requestId: params.requestId,
      message: error instanceof EngineError && error.code === "unsupported_operation"
        ? "The running engine does not launch bursts, so this burst was not sent."
        : "The engine is not available, so this burst was not sent. Retry once the Board reconnects.",
    };
    return {
      phase: "uncertain", effort: params.effort, requestId: params.requestId,
      message: "The connection ended before the host confirmed the burst. Check the Board and Rex for this request.",
    };
  }
}

/** The private Node helper may serve a mutation only for a connected Node owner that refused it before dispatch. */
export async function viaEngineMutation<K extends EngineOperation, F>(
  op: K, params: EngineParams<K>, fallback: () => Promise<F>, signal?: AbortSignal, options?: { timeoutMs?: number },
): Promise<EngineResult<K> | F> {
  await serveStarted;
  try {
    return await serve.requestEngine(op, params, signal, options);
  } catch (error) {
    if (canUseNodeHelper(error)) return fallback();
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
  efforts = await viaServe("portfolio", {}, () => legacyDesktopRead("portfolio", {}), "compatibility");
  return efforts;
}

export async function refreshLinearCredential() {
  if (!serve.up()) return false;
  await serve.requestEngine("linear-credential-changed", {});
  return true;
}
