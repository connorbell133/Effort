import { lstat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { EngineError, engineRecord, type TerminalAttachParams, type TerminalAttachment } from "../shared/engineProtocol.ts";
import { sessionRef, loadConfig } from "./core.ts";
import { rexOutput } from "./signalDelivery.ts";

const nativeRevision = 31;
const terminalCreator = "com.superlogical.terminal";
const validSession = (value: unknown): value is string => typeof value === "string" && /^session:[\w-]{1,64}$/.test(value);

function socketPathOf(endpoint: unknown): string {
  if (typeof endpoint === "string" && endpoint.startsWith("unix://")) {
    try {
      const url = new URL(endpoint);
      const path = decodeURIComponent(url.pathname);
      if ((!url.hostname || url.hostname === "localhost") && !url.username && !url.password && !url.port &&
          !url.search && !url.hash && isAbsolute(path) && !path.includes("\0")) return path;
    } catch {
      // The Rex status response did not contain a usable local endpoint.
    }
  }
  throw new EngineError("operation_failed", "Rex did not report a local Unix terminal socket.");
}

/** Authorize a native connection through the owner-only host interface. The desktop keeps the byte stream. */
export async function authorizeTerminalAttach(
  { host, effort, block, session: expectedSession }: TerminalAttachParams, localNative: boolean, signal?: AbortSignal,
): Promise<TerminalAttachment> {
  if (host !== "local" || !localNative)
    throw new EngineError("invalid_request", "Native terminal attachment requires the trusted local host.");
  if (typeof effort !== "string" || !/^[^/\\\-\0][^/\\\0]*$/.test(effort) ||
      typeof block !== "string" || !/^block:[\w-]{1,64}$/.test(block) ||
      expectedSession !== undefined && !validSession(expectedSession))
    throw new EngineError("invalid_request", "Invalid native terminal selection.");

  const cfg = loadConfig(effort, { allowPath: false });
  if (typeof cfg.session !== "string" || !cfg.session || cfg.session.startsWith("-"))
    throw new EngineError("operation_failed", "The selected effort does not identify a Rex session.");

  const deadline = AbortSignal.timeout(5000);
  const limits = signal ? AbortSignal.any([deadline, signal]) : deadline;
  const inspect = async (...args: string[]) => {
    const result: unknown = JSON.parse(await rexOutput([...args, "--json"], limits));
    if (!engineRecord(result)) throw new EngineError("operation_failed", "Rex returned invalid terminal metadata.");
    return result;
  };
  const [session, status] = await Promise.all([inspect("session", "inspect", sessionRef(cfg)), inspect("server", "status")]);
  const sid = session.session_id;
  if (!validSession(sid) || validSession(sessionRef(cfg)) && sid !== sessionRef(cfg) || expectedSession && sid !== expectedSession)
    throw new EngineError("operation_failed", "The selected Rex terminal session changed.");
  if (status.api_revision !== nativeRevision || typeof status.host_id !== "string" || !status.host_id)
    throw new EngineError("operation_failed", "This Rex terminal needs a compatible local server.");

  const socketPath = socketPathOf(status.endpoint);
  const [terminal, socket] = await Promise.all([
    inspect("block", "inspect", "-s", sid, block),
    lstat(socketPath).catch(() => undefined),
  ]);
  const endpointOwner = process.getuid?.();
  if (!socket?.isSocket() || endpointOwner !== undefined && socket.uid !== endpointOwner)
    throw new EngineError("operation_failed", "Rex did not report a usable local Unix terminal socket.");
  if (terminal.session_id !== sid || !engineRecord(terminal.block) || terminal.block.block_id !== block ||
      terminal.block.creator_name !== terminalCreator || terminal.block.host_id !== status.host_id)
    throw new EngineError("operation_failed", "The selected block is not a local Rex terminal in this effort.");

  limits.throwIfAborted();
  return { host, effort, block, session: sid, rexHost: status.host_id, socketPath, apiRevision: status.api_revision };
}
