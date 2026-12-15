import { lstatSync } from "node:fs";
import { createConnection } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { canUseLegacyPath, serveLink } from "../node/engineClient.ts";
import { ensureEngineSocket, type EngineConnectionMode } from "../node/engineLifecycle.ts";
import { DIRECT_ENGINE_ENV, EngineError, type EngineOperation, type EngineParams, type EngineResult } from "../shared/engineProtocol.ts";
import { effortHome, serveSocketPath, type Bag } from "./core.ts";

/** Only canonical configured efforts enter the host. Explicit local config paths keep their existing scope. */
export async function requestLocalOperation<K extends EngineOperation>(
  cfg: Bag | null, op: K, params: EngineParams<K>, signal?: AbortSignal,
  options?: { timeoutMs?: number; disconnectOnAbort?: boolean; mode?: EngineConnectionMode; startupTimeoutMs?: number },
): Promise<{ result: EngineResult<K> } | undefined> {
  const cancelled = () => new EngineError("cancelled_before_dispatch", "Engine request cancelled before dispatch");
  if (signal?.aborted) throw cancelled();
  if (process.env[DIRECT_ENGINE_ENV] === "1" || options?.mode === "offline") return;
  if (cfg ? !cfg._path || resolve(cfg._path) !== resolve(effortHome, "efforts", `${cfg.name}.json`)
    || ("effort" in params && params.effort !== cfg.name) : "effort" in params) return;
  const start = options?.mode === "start-if-needed";
  const startupTimeout = start ? options?.startupTimeoutMs ?? 10_000 : 500;
  const deadline = performance.now() + startupTimeout;
  let path = serveSocketPath;
  if (start) {
    const ready = await ensureEngineSocket({ mode: "start-if-needed", target: "local", timeoutMs: startupTimeout, signal })
      .catch(error => { if (signal?.aborted) throw cancelled(); throw error; });
    if (!ready) return;
    path = ready;
  } else {
    const socket = lstatSync(path, { throwIfNoEntry: false });
    if (!socket?.isSocket() || socket.uid !== process.getuid?.()) return;
  }

  const connection = serveLink({
    start: () => createConnection(path), engine: "typescript", onEvent() {}, onState() {},
  });
  const disconnect = () => connection.stop();
  try {
    connection.start();
    while (!connection.ready(op) && performance.now() < deadline) {
      await delay(20, undefined, { signal }).catch(error => { if (signal?.aborted) throw cancelled(); throw error; });
    }
    if (signal?.aborted) throw cancelled();
    if (!connection.ready(op)) return;
    if (options?.disconnectOnAbort) signal?.addEventListener("abort", disconnect, { once: true });
    return { result: await connection.requestEngine(op, params, signal, options) };
  } catch (error) {
    if (canUseLegacyPath(error)) return;
    throw error;
  } finally {
    signal?.removeEventListener("abort", disconnect);
    connection.stop();
  }
}
