import { execFile } from "node:child_process";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { UnknownDelivery, type DeliveryResult, type LocalCaller, type SignalOperations } from "../shared/signalProtocol.ts";
import { sendGuard, typingIn } from "./blockControl.ts";
import {
  acquireLock, configFiles, findBlock, loadConfig, loadState, locate, rawBlocks, rex, record,
  sessionId, staleAcceptance, successor, workLockPath, type Bag,
} from "./core.ts";

type Send = SignalOperations["block.sendLocal"][0];
type Origin = { session: string; block: string };
type Shell = (...args: string[]) => Promise<string>;
const run = promisify(execFile);
export async function rexOutput(args: string[], signal?: AbortSignal) {
  return (await run("rex", args, { signal, encoding: "utf8", timeout: 30_000, maxBuffer: 64 << 20 })).stdout;
}
export const hostRex: Shell = (...args) => rexOutput(args);

/** Once input may have reached Rex, keep the message and Enter together and surface ambiguous delivery. */
export async function terminalDelivery(io: (...args: string[]) => Promise<unknown>, send: string[], enter: string[], pause = 0) {
  try {
    await io("send", ...send);
    if (pause) await delay(pause);
    await io("send-key", ...enter);
  } catch (error) {
    throw new UnknownDelivery(error);
  }
}

function sender(cfg: Bag, live: Bag[], caller?: LocalCaller, origin?: Origin) {
  try {
    const block = caller?.block;
    if (origin || block) {
      if (!origin && live.some(row => row.id === block) && cfg._path) return { cfg, block: block! };
      const sourceId = origin?.session ?? locate(block!).here;
      if (!sourceId) return;
      const source = loadConfig(sourceId);
      const id = origin?.block ?? block!;
      if (source._path && rawBlocks(sourceId, source).some(row => row.id === id)) return { cfg: source, block: id };
    } else if (caller?.codexThread) {
      // Only current, unique Codex registrations can identify a caller outside Rex.
      const matches = configFiles().flatMap(path => {
        const candidate = loadConfig(path);
        const st = loadState(candidate);
        return Object.entries(st.transcripts as Record<string, Bag>)
          .filter(([id, t]) => !st.archived[id] && successor(st, id) === id
            && t.kind === "codex" && t.session_id === caller.codexThread)
          .map(([block]) => ({ cfg: candidate, block }));
      });
      if (matches.length === 1) return matches[0];
    }
  } catch { /* Missing provenance leaves the delivery unattributed. */ }
}

function recordDelivery(cfg: Bag, block: Bag, text: string, actor: ReturnType<typeof sender>, by?: string) {
  const source = actor && { host: "local", effort: actor.cfg.name, block: actor.block };
  const fields = { effort: cfg.name, block: block.id, name: block.name, text, ...(source && { source }) };
  const sameLog = actor && resolve(dirname(actor.cfg.state)) === resolve(dirname(cfg.state));
  record(cfg, "send", { ...fields, by: sameLog ? actor!.block : by ?? null }, true);
  if (actor && !sameLog) {
    try { record(actor.cfg, "send", { ...fields, by: actor.block }, true); }
    catch (error) { console.warn("Message delivered. Could not record the sender's chat card:", String(error)); }
  }
}

export function environmentCaller(): LocalCaller {
  return { block: process.env.REX_BLOCK,
    codexThread: process.env.REX_BLOCK || process.env.REX_EFFORT_BY ? undefined : process.env.CODEX_THREAD_ID };
}

export async function sendFromCli(
  cfg: Bag, input: Omit<Send, "effort">, options: {
    signal?: AbortSignal; snapshot?: () => Promise<Bag[]>; shell?: Shell; origin?: Origin; by?: string;
  } = {},
): Promise<DeliveryResult> {
  const { signal, origin, by, shell = async (...args) => rex(...args) } = options;
  const snapshot = options.snapshot ?? (async () => rawBlocks(sessionId(cfg.session), cfg));
  signal?.throwIfAborted();
  const live = await snapshot();
  const block = findBlock(live, successor(loadState(cfg), input.target));
  try {
    await sendGuard(block, cfg.typing_marker, input, async id =>
      typingIn(await shell("block", "capture", "-b", id, "--format=vt", "--trim"), cfg.typing_marker),
    undefined, signal);
  } catch (error) {
    if (error instanceof Error && (error as Error & { exitCode?: number }).exitCode === 124)
      return { status: "timeout", message: error.message };
    throw error;
  }
  const actor = sender(cfg, live, input.caller, origin);
  const release = (await acquireLock(workLockPath(cfg, block.id), false, signal))!;
  try {
    signal?.throwIfAborted();
    staleAcceptance(cfg, block.id);
    await terminalDelivery(shell, ["-b", block.id, "--", input.text], ["-b", block.id, "enter"],
      String(block.app).toLowerCase() === "codex" ? 300 : 0);
    try { recordDelivery(cfg, block, input.text, actor, by); }
    catch (error) { console.warn("Message delivered. Could not record the recipient's chat card:", String(error)); }
    return { status: "delivered", message: "sent to " + block.name };
  } catch (error) {
    if (error instanceof UnknownDelivery) return { status: "unknown", message: error.message };
    throw error;
  } finally {
    release();
  }
}
