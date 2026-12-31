import { execFile } from "node:child_process";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { UnknownDelivery, type DeliveryResult, type LocalCaller, type SignalOperations } from "../shared/signalProtocol.ts";
import { sendGuard, typingIn } from "./blockControl.ts";
import { recordSentFor } from "../adapters/sentLedger.ts";
import type { MessageSender } from "../shared/effort.ts";
import {
  recordedSession, acquireLock, configFiles, DamagedFileError, findBlock, loadConfig, loadState, rawBlocks, rex, record,
  effortSessionId, snapshotArgs, staleAcceptanceWhenUnlocked, successor, workLockPath, type Bag,
} from "./core.ts";

type Send = SignalOperations["block.sendLocal"][0];
type Origin = { session: string; block: string };
type Shell = (...args: string[]) => Promise<string>;
const run = promisify(execFile);
export async function rexOutput(args: string[], signal?: AbortSignal) {
  return (await run("rex", args, { signal, encoding: "utf8", timeout: 30_000, maxBuffer: 64 << 20 })).stdout;
}
export const hostRex: Shell = (...args) => rexOutput(args);

/** Whether a block's prompt holds typed text nobody sent, read from its screen now. */
export const promptHolds = (shell: Shell, marker: string) => async (id: string) =>
  typingIn(await shell("block", "capture", "-b", id, "--format=vt", "--trim"), marker);

export async function lockDeliveryWork(cfg: Bag, block: string, signal?: AbortSignal) {
  const release = (await acquireLock(workLockPath(cfg, block), false, signal))!;
  return { release, mark: () => staleAcceptanceWhenUnlocked(cfg, block, signal) };
}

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

async function sender(cfg: Bag, live: Bag[], shell: Shell, caller?: LocalCaller, origin?: Origin) {
  try {
    const block = caller?.block;
    if (origin || block) {
      if (!origin && live.some(row => row.id === block)) return { cfg, block: block! };
      const sourceId = origin?.session ??
        JSON.parse(await shell(...snapshotArgs({ name: block, block, session: "" }))).here;
      if (!sourceId) return;
      const id = origin?.block ?? block!;
      const sessions = JSON.parse(await shell("session", "list", "--json")).sessions as Bag[];
      const label = sessions.find(row => row.session_id === sourceId)?.label;
      const source = configFiles().map(path => loadConfig(path))
        .find(candidate => recordedSession(candidate) ? recordedSession(candidate) === sourceId : [sourceId, label].includes(candidate.session));
      if (source) return { cfg: source, block: id };
    } else if (caller?.codexThread) {
      // Only current, unique Codex registrations can identify a caller outside Rex.
      const matches = configFiles().flatMap(path => {
        let candidate: Bag, st: Bag;
        try {
          candidate = loadConfig(path);
          st = loadState(candidate);
        } catch (e) {
          if (e instanceof DamagedFileError) return []; // another effort's damaged files attribute nothing
          throw e;
        }
        return Object.entries(st.transcripts as Record<string, Bag>)
          .filter(([id, t]) => !st.archived[id] && successor(st, id) === id
            && t.kind === "codex" && t.session_id === caller.codexThread)
          .map(([block]) => ({ cfg: candidate, block }));
      });
      if (matches.length === 1) return matches[0];
    }
  } catch { /* Missing provenance leaves the delivery unattributed. */ }
}

function recordDelivery(cfg: Bag, block: Bag, text: string, actor: Awaited<ReturnType<typeof sender>>, by?: string) {
  const source = actor && { host: "local", effort: actor.cfg.name, block: actor.block };
  const fields = { effort: cfg.name, block: block.id, name: block.name, text, ...(source && { source }) };
  const sameLog = actor && resolve(dirname(actor.cfg.state)) === resolve(dirname(cfg.state));
  record(cfg, "send", { ...fields, by: sameLog ? actor!.block : by ?? null }, true);
  if (actor && !sameLog) {
    try { record(actor.cfg, "send", { ...fields, by: actor.block }, true); }
    catch (error) { console.warn("Message delivered. Could not record the sender's chat card:", String(error)); }
  }
}

/** Who the recipient's chat names as the sender: the calling block, Effort itself, or no one (the person, from the app). */
function sentBy(actor: Awaited<ReturnType<typeof sender>>, live: Bag[], by?: string): MessageSender | undefined {
  if (actor) {
    // `live` is the recipient's effort: a sender in another effort is named from its own state.
    let name = live.find(row => row.id === actor.block)?.name;
    if (typeof name !== "string") {
      try { name = loadState(actor.cfg).spawned?.[actor.block]?.name; } catch { /* named by the chat instead */ }
    }
    return { kind: "block", effort: actor.cfg.name, block: actor.block, ...(typeof name === "string" && { name }) };
  }
  return by === "engine" ? { kind: "effort", purpose: "notice" } : undefined;
}

export function environmentCaller(): LocalCaller {
  const block = process.env.REX_BLOCK, actor = process.env.REX_EFFORT_BY;
  return {
    block,
    codexThread: block || actor ? undefined : process.env.CODEX_THREAD_ID,
    actor: actor === "app" || actor === "engine" ? actor : undefined,
  };
}

export async function sendFromCli(
  cfg: Bag, input: Omit<Send, "effort">, options: {
    signal?: AbortSignal; snapshot?: () => Promise<Bag[]>; shell?: Shell; origin?: Origin; by?: string;
  } = {},
): Promise<DeliveryResult> {
  const { signal, origin, by, shell = async (...args) => rex(...args) } = options;
  const snapshot = options.snapshot ?? (async () => rawBlocks(effortSessionId(cfg), cfg));
  signal?.throwIfAborted();
  const live = await snapshot();
  const block = findBlock(live, successor(loadState(cfg), input.target));
  const actor = await sender(cfg, live, shell, input.caller, origin);
  const deadline = Date.now() + input.timeout * 1000;
  const isTyping = promptHolds(shell, cfg.typing_marker);
  try {
    for (;;) {
      await sendGuard(block, cfg.typing_marker, { ...input, timeout: (deadline - Date.now()) / 1000 }, isTyping, undefined, signal);
      const work = await lockDeliveryWork(cfg, block.id, signal);
      try {
        signal?.throwIfAborted();
        const latest = (await snapshot()).find(row => row.id === block.id);
        if (!latest || successor(loadState(cfg), block.id) !== block.id)
          throw Error("The block changed before delivery. Check the Board before sending again.");
        if (!input.force && await isTyping(block.id)) {
          // Release the shared work lock before waiting on another person's draft.
          if (input.queue) continue;
          await sendGuard(latest, cfg.typing_marker, input, () => true);
        }
        await work.mark();
        signal?.throwIfAborted();
        const from = sentBy(actor, live, by ?? input.caller?.actor);
        if (from) recordSentFor(cfg.state, block.id, input.text, from);
        await terminalDelivery(shell, ["-b", block.id, "--", input.text], ["-b", block.id, "enter"],
          String(latest.app).toLowerCase() === "codex" ? 300 : 0);
        try { recordDelivery(cfg, latest, input.text, actor, by ?? input.caller?.actor); }
        catch (error) { console.warn("Message delivered. Could not record the recipient's chat card:", String(error)); }
        return { status: "delivered", message: "sent to " + latest.name };
      } finally {
        work.release();
      }
    }
  } catch (error) {
    if (error instanceof Error && (error as Error & { exitCode?: number }).exitCode === 124)
      return { status: "timeout", message: error.message };
    if (error instanceof UnknownDelivery) return { status: "unknown", message: error.message };
    throw error;
  }
}
