import { lstatSync } from "node:fs";
import { createConnection } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { canUseLegacyPath, serveLink } from "../node/engineClient.ts";
import { DIRECT_ENGINE_ENV, EngineError, type EngineOperation, type EngineParams, type EngineResult } from "../shared/engineProtocol.ts";
import { effortHome, serveSocketPath, type Bag } from "./core.ts";

/** Only canonical configured efforts enter the host. Explicit local config paths keep their existing scope. */
export async function requestLocalOperation<K extends EngineOperation>(
  cfg: Bag | null, op: K, params: EngineParams<K>, signal?: AbortSignal,
  options?: { timeoutMs?: number; disconnectOnAbort?: boolean },
): Promise<{ result: EngineResult<K> } | undefined> {
  const cancelled = () => new EngineError("cancelled_before_dispatch", "Engine request cancelled before dispatch");
  if (signal?.aborted) throw cancelled();
  if (process.env[DIRECT_ENGINE_ENV] === "1") return;
  if (cfg ? !cfg._path || resolve(cfg._path) !== resolve(effortHome, "efforts", `${cfg.name}.json`)
    || ("effort" in params && params.effort !== cfg.name) : "effort" in params) return;
  const socket = lstatSync(serveSocketPath, { throwIfNoEntry: false });
  if (!socket?.isSocket() || socket.uid !== process.getuid?.()) return;

  const connection = serveLink({
    start: () => createConnection(serveSocketPath), engine: "typescript", onEvent() {}, onState() {},
  });
  const disconnect = () => connection.stop();
  try {
    connection.start();
    const deadline = performance.now() + 500;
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
